/* eslint-disable */
const { db } = require("../config/firebase");

// =============================================================
// Custom Error Class
// =============================================================
class ShiftScheduleError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ShiftScheduleError";
    this.code = code;
  }
}

// =============================================================
// resolveUserShift
// Cari schedule aktif untuk user pada tanggal tertentu.
// Mendukung dua mode:
//   1. Master Shift  — schedule.shiftId ada → fetch dari collection "shifts"
//   2. Inline Shift  — schedule.shiftId null → pakai startTime/endTime langsung
//                      dari dokumen schedule (tidak perlu buat master shift dulu)
// =============================================================
/**
 * @param {string} companyId  - ID perusahaan
 * @param {string} userId     - ID karyawan (email / uid)
 * @param {Date}   targetDate - Tanggal check-in (biasanya new Date())
 * @param {string} zone       - Timezone, default "Asia/Jakarta"
 * @returns {Promise<{ schedule: object, shift: object }>}
 */
async function resolveUserShift(companyId, userId, targetDate, zone = "Asia/Jakarta") {
  // 1. Hitung day-of-week di timezone yang diminta
  //    0 = Minggu, 1 = Senin, ... 6 = Sabtu  (sesuai getDay())
  const localDateStr = targetDate.toLocaleDateString("en-CA", { timeZone: zone }); // "YYYY-MM-DD"
  const localDate = new Date(localDateStr + "T00:00:00"); // midnight lokal sebagai Date
  const dayOfWeek = localDate.getDay(); // 0-6

  // 2. Query semua schedule aktif di company ini
  const schedulesSnap = await db
    .collection("companies")
    .doc(companyId)
    .collection("schedules")
    .where("isActive", "==", true)
    .get();

  if (schedulesSnap.empty) {
    throw new ShiftScheduleError(
      "NO_ACTIVE_SCHEDULE",
      "Tidak ada jadwal shift aktif. Hubungi admin untuk mengatur jadwal."
    );
  }

  // 3. Filter di application level
  const matchingSchedules = [];

  schedulesSnap.forEach((doc) => {
    const data = doc.data();

    // a) User ada di userIds?
    if (!Array.isArray(data.userIds) || !data.userIds.includes(userId)) return;

    // b) Hari ini ada di days?
    if (!Array.isArray(data.days) || !data.days.includes(dayOfWeek)) return;

    // c) Tanggal dalam rentang startDate - endDate?
    const start = data.startDate?.toDate ? data.startDate.toDate() : new Date(data.startDate);
    const end = data.endDate?.toDate ? data.endDate.toDate() : new Date(data.endDate);

    // Bandingkan hanya tanggal (tanpa jam) agar inklusif.
    // ⚠️  WAJIB pakai toLocaleDateString + zone yang sama (bukan toISOString/UTC)
    //     agar Timestamp "9 Agustus 00:00 WIB" tidak terbaca sebagai "8 Agustus UTC".
    const targetOnly = new Date(localDateStr + "T00:00:00");
    const startOnly  = new Date(start.toLocaleDateString("en-CA", { timeZone: zone }) + "T00:00:00");
    const endOnly    = new Date(end.toLocaleDateString("en-CA", { timeZone: zone }) + "T00:00:00");

    if (targetOnly < startOnly || targetOnly > endOnly) return;

    matchingSchedules.push({ id: doc.id, ...data });
  });

  if (matchingSchedules.length === 0) {
    throw new ShiftScheduleError(
      "NO_ACTIVE_SCHEDULE",
      "Anda tidak memiliki jadwal shift aktif hari ini."
    );
  }

  // 4. Jika lebih dari satu, ambil yang paling baru (createdAt desc)
  if (matchingSchedules.length > 1) {
    console.warn(
      `[ShiftSchedule] User ${userId} memiliki ${matchingSchedules.length} schedule cocok. Menggunakan yang terbaru.`
    );
    matchingSchedules.sort((a, b) => {
      const aTime = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : 0;
      const bTime = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : 0;
      return bTime - aTime; // descending
    });
  }

  const schedule = matchingSchedules[0];

  // 5. Resolve shift data — dua mode didukung:
  //    MODE A (Master Shift): schedule.shiftId ada → fetch dokumen dari collection "shifts"
  //    MODE B (Inline Shift): schedule.shiftId null → ambil startTime/endTime langsung dari schedule
  let shift;

  if (schedule.shiftId) {
    // ── Mode A: Master Shift ──
    const shiftDoc = await db
      .collection("companies")
      .doc(companyId)
      .collection("shifts")
      .doc(schedule.shiftId)
      .get();

    if (!shiftDoc.exists) {
      throw new ShiftScheduleError(
        "SHIFT_NOT_FOUND",
        `Data master shift '${schedule.shiftId}' tidak ditemukan. Hubungi admin.`
      );
    }

    shift = { id: shiftDoc.id, ...shiftDoc.data() };
  } else {
    // ── Mode B: Inline Shift ──
    // Data jam langsung dari schedule, tidak perlu master shift
    if (!schedule.startTime) {
      throw new ShiftScheduleError(
        "SHIFT_NOT_FOUND",
        "Schedule tidak memiliki referensi shift atau data waktu (startTime). Hubungi admin."
      );
    }

    shift = {
      id: null,
      // Prioritas nama: title (jika event/manual) → name → fallback default
      name: schedule.title || schedule.name || "Jadwal Kerja",
      startTime: schedule.startTime,
      endTime: schedule.endTime || null,
      lateTolerance: typeof schedule.lateTolerance === "number" ? schedule.lateTolerance : 0,
      type: schedule.type || "manual",
    };
  }

  return { schedule, shift };
}

// =============================================================
// calculateLateness
// Hitung apakah check-in terlambat berdasarkan data shift.
// =============================================================
/**
 * @param {object} shift       - { startTime: "07:00", lateTolerance: 15 }
 * @param {Date}   checkInTime - Waktu check-in
 * @param {string} zone        - Timezone
 * @returns {{ isLate: boolean, lateMinutes: number }}
 */
function calculateLateness(shift, checkInTime, zone = "Asia/Jakarta") {
  try {
    const startTime = shift.startTime || "00:00";
    const tolerance = typeof shift.lateTolerance === "number" ? shift.lateTolerance : 0;

    // Parse "HH:MM"
    const [startHour, startMin] = startTime.split(":").map(Number);

    // Bangun deadline di timezone lokal: startTime + tolerance
    const deadlineMinutes = startHour * 60 + startMin + tolerance;
    const deadlineHour = Math.floor(deadlineMinutes / 60);
    const deadlineMin = deadlineMinutes % 60;

    // Ambil jam & menit check-in di timezone yang diminta
    const checkInHour = parseInt(
      checkInTime.toLocaleString("en-US", { timeZone: zone, hour: "numeric", hour12: false })
    );
    const checkInMin = parseInt(
      checkInTime.toLocaleString("en-US", { timeZone: zone, minute: "numeric" })
    );

    const checkInTotal = checkInHour * 60 + checkInMin;
    const deadlineTotal = deadlineHour * 60 + deadlineMin;

    if (checkInTotal > deadlineTotal) {
      return { isLate: true, lateMinutes: checkInTotal - deadlineTotal };
    }

    return { isLate: false, lateMinutes: 0 };
  } catch (err) {
    console.error("[ShiftSchedule] calculateLateness error:", err);
    return { isLate: false, lateMinutes: 0 };
  }
}

// =============================================================
// calculateEarlyArrival
// Hitung apakah check-in lebih awal dari jam shift mulai.
// Kedatangan lebih awal BUKAN lembur.
// =============================================================
/**
 * @param {object} shift       - { startTime: "07:00" }
 * @param {Date}   checkInTime - Waktu check-in
 * @param {string} zone        - Timezone, default "Asia/Jakarta"
 * @returns {{ isEarly: boolean, earlyMinutes: number }}
 */
function calculateEarlyArrival(shift, checkInTime, zone = "Asia/Jakarta") {
  try {
    const startTime = shift.startTime || "00:00";
    const [startHour, startMin] = startTime.split(":").map(Number);
    const shiftStartTotal = startHour * 60 + startMin;

    const checkInHour = parseInt(
      checkInTime.toLocaleString("en-US", { timeZone: zone, hour: "numeric", hour12: false })
    );
    const checkInMin = parseInt(
      checkInTime.toLocaleString("en-US", { timeZone: zone, minute: "numeric" })
    );

    const checkInTotal = checkInHour * 60 + checkInMin;

    if (checkInTotal < shiftStartTotal) {
      return { isEarly: true, earlyMinutes: shiftStartTotal - checkInTotal };
    }

    return { isEarly: false, earlyMinutes: 0 };
  } catch (err) {
    console.error("[ShiftSchedule] calculateEarlyArrival error:", err);
    return { isEarly: false, earlyMinutes: 0 };
  }
}

// =============================================================
// resolveShiftBoundaries
// Menghitung tanggal/waktu mulai dan selesai shift resmi dalam UTC Date
// Mendukung shift normal (08:00 - 17:00) dan shift lintas malam / overnight (22:00 - 06:00).
// =============================================================
/**
 * @param {object} shift       - { startTime: "08:00", endTime: "17:00" }
 * @param {Date}   targetDate  - Tanggal check-in
 * @param {string} zone        - Timezone, default "Asia/Jakarta"
 * @returns {{ startDateUtc: Date, endDateUtc: Date, isOvernight: boolean }}
 */
function resolveShiftBoundaries(shift, targetDate, zone = "Asia/Jakarta") {
  try {
    const localDateStr = targetDate.toLocaleDateString("en-CA", { timeZone: zone });
    const startTime = shift.startTime || "00:00";
    const endTime = shift.endTime || "23:59";
    const [startH, startM] = startTime.split(":").map(Number);
    const [endH, endM] = endTime.split(":").map(Number);
    const isOvernight = (endH * 60 + endM) <= (startH * 60 + startM);

    function zonedTimeToUtc(dateStr, timeStr, timeZone) {
      const [y, m, d] = dateStr.split("-").map(Number);
      const [h, min] = timeStr.split(":").map(Number);
      const utcGuess = new Date(Date.UTC(y, m - 1, d, h, min, 0));
      const invdate = new Date(utcGuess.toLocaleString("en-US", { timeZone: "UTC" }));
      const target = new Date(utcGuess.toLocaleString("en-US", { timeZone }));
      const diff = invdate.getTime() - target.getTime();
      return new Date(utcGuess.getTime() + diff);
    }

    const startDateUtc = zonedTimeToUtc(localDateStr, startTime, zone);
    let endDateUtc;
    if (isOvernight) {
      const [y, m, d] = localDateStr.split("-").map(Number);
      const nextDay = new Date(Date.UTC(y, m - 1, d + 1));
      const nextDayStr = nextDay.toISOString().slice(0, 10);
      endDateUtc = zonedTimeToUtc(nextDayStr, endTime, zone);
    } else {
      endDateUtc = zonedTimeToUtc(localDateStr, endTime, zone);
    }

    return { startDateUtc, endDateUtc, isOvernight };
  } catch (err) {
    console.error("[ShiftSchedule] resolveShiftBoundaries error:", err);
    return { startDateUtc: targetDate, endDateUtc: targetDate, isOvernight: false };
  }
}

module.exports = {
  resolveUserShift,
  calculateLateness,
  calculateEarlyArrival,
  resolveShiftBoundaries,
  ShiftScheduleError,
};
