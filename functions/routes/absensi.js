/* eslint-disable */
const express = require("express");
const { Timestamp } = require("firebase-admin/firestore");
const { db } = require("../config/firebase");
const { verifyToken } = require("../middleware/token");
const {
  resolveUserShift,
  calculateLateness,
  calculateEarlyArrival,
  calculateActivityPoint,
  resolveShiftBoundaries,
  getLocalDayBoundaries,
  ShiftScheduleError,
} = require("../helper/shiftScheduleService");
const { logCompanyActivity } = require("../helper/logCompanyActivity");
const { normalizeEmail } = require("../helper/authHelper");
const performanceService = require("../helper/performanceService");

const router = express.Router();

// ---------------------------------------------------------
// HELPER: Soft-compat Auth Middleware untuk POST /api/absensi
// Jika header Authorization dikirim -> validasi penuh via verifyToken.
// Jika belum dikirim oleh app versi lama -> izinkan sementara dengan warning log,
// kecuali env STRICT_CHECKIN_AUTH="true" diaktifkan setelah rollout FE selesai.
// ---------------------------------------------------------
const optionalCheckInAuth = (req, res, next) => {
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return verifyToken(req, res, next);
  }
  if (process.env.STRICT_CHECKIN_AUTH === "true") {
    return res.status(401).json({
      message: "Akses ditolak. Token tidak ditemukan.",
      code: "TOKEN_REQUIRED",
    });
  }
  console.warn(
    "[DEPRECATION WARNING] POST /api/absensi dipanggil tanpa Authorization Bearer token (soft-compat mode)."
  );
  return next();
};

// ---------------------------------------------------------
// HELPER: Ownership Check (Admin company atau pemilik record)
// ---------------------------------------------------------
const isAttendanceOwnerOrAdmin = (reqUser, recordData) => {
  if (!reqUser || !recordData) return false;
  if (reqUser.role === "admin") return true;
  const userEmail = normalizeEmail(reqUser.email);
  const userUid = reqUser.uid ? String(reqUser.uid) : "";
  const recEmail = normalizeEmail(recordData.employeeEmail || "");
  const recId = recordData.idKaryawan ? String(recordData.idKaryawan) : "";
  return (
    (recEmail && recEmail === userEmail) ||
    normalizeEmail(recId) === userEmail ||
    (userUid && recId === userUid)
  );
};

// ---------------------------------------------------------
// HELPER: Resolve canonical employeeEmail (email lowercase)
// ---------------------------------------------------------
const resolveCanonicalEmail = async (idKaryawan, reqUser) => {
  if (reqUser && reqUser.email) return normalizeEmail(reqUser.email);
  if (idKaryawan && String(idKaryawan).includes("@")) {
    return normalizeEmail(String(idKaryawan));
  }
  if (idKaryawan) {
    try {
      const snap = await db
        .collection("users")
        .where("uid", "==", String(idKaryawan))
        .limit(1)
        .get();
      if (!snap.empty) return normalizeEmail(snap.docs[0].id);
    } catch (err) {
      // non-fatal fallback
    }
  }
  return normalizeEmail(String(idKaryawan || ""));
};

// ---------------------------------------------------------
// HELPER: Get File URL by ID
// ---------------------------------------------------------
const getFileUrlById = async (idPerusahaan, idBerkas) => {
  if (!idPerusahaan || !idBerkas) return null;

  try {
    const fileDoc = await db
      .collection("companies")
      .doc(idPerusahaan)
      .collection("files")
      .doc(idBerkas)
      .get();

    if (!fileDoc.exists) return null;
    return fileDoc.data().downloadUrl;
  } catch (error) {
    console.error("Error fetching file:", error);
    return null;
  }
};

// ---------------------------------------------------------
// GET /absensi/HomeA - View Absensi Data (Admin Per Company)
// ---------------------------------------------------------
router.get("/HomeA", verifyToken, async (req, res) => {
  try {
    const idPerusahaan =
      req.query.IDPerusahaan || req.query.idperusahaan || req.user.idCompany;
    const tglstart = req.query.tglstart;
    const tglend = req.query.tglend;

    if (!idPerusahaan) {
      return res.status(400).json({ message: "IDPerusahaan wajib diisi" });
    }

    // Phase 0 Hardening: Enforce Tenant & Admin Isolation
    if (req.user.idCompany !== idPerusahaan) {
      return res.status(403).json({
        message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
        code: "CROSS_COMPANY_FORBIDDEN",
      });
    }
    if (req.user.role !== "admin") {
      return res.status(403).json({
        message: "Akses ditolak. Hanya Admin yang dapat melihat rekap absensi seluruh karyawan.",
        code: "ADMIN_ONLY",
      });
    }

    if (!tglstart || !tglend) {
      return res.status(400).json({
        message: "tglstart dan tglend wajib diisi (format UTC)",
      });
    }

    const startDate = new Date(tglstart);
    const endDate = new Date(tglend);

    const snapshot = await db
      .collection("companies")
      .doc(idPerusahaan)
      .collection("absensi")
      .where("tanggal", ">=", startDate)
      .where("tanggal", "<=", endDate)
      .get();

    if (snapshot.empty) {
      return res.status(200).json([]);
    }

    const absensiData = snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        IDKaryawan: data.idKaryawan,
        employeeEmail: data.employeeEmail || data.idKaryawan,
        NamaKaryawan: data.namaKaryawan,
        tanggal: data.tanggal,
        waktuCheckIn: data.waktuCheckIn,
        waktuCheckOut: data.waktuCheckOut || null,
        AlamatLongtitude: data.alamatLongtitude,
        AlamatLatitude: data.alamatLatitude,
        AlamatLoc: data.alamatLoc,
        telat: data.telat || null,
        isEarly: Boolean(data.isEarly),
        earlyArrivalMinutes: data.earlyArrivalMinutes || 0,
        kedatanganAwal: data.kedatanganAwal || null,
        activityPoint: data.activityPoint ?? 0,
        Foto: data.fotoCheckIn || null,
        IDPerusahaan: data.idPerusahaan,
        NamaPerusahaan: data.namaPerusahaan,
        FotoCheckOut: data.fotoCheckOut || null,
        LatitudeCheckOut: data.latitudeCheckOut || null,
        LongtitudeCheckOut: data.longtitudeCheckOut || null,
        durasi: data.durasi || null,
        AlamatLocCheckOut: data.alamatLocCheckOut || null,
        shift: data.shift,
        status: data.status || null,
        checkoutMethod: data.checkoutMethod || null,
        scheduledShiftStart: data.scheduledShiftStart || null,
        scheduledShiftEnd: data.scheduledShiftEnd || null,
        systemClosedAt: data.systemClosedAt || null,
        hasOvertime: Boolean(data.hasOvertime),
        overtimeId: data.overtimeId || null,
        overtimeStatus: data.overtimeStatus || null,
        overtimeRecognizedMinutes: data.overtimeRecognizedMinutes ?? null,
      };
    });

    return res.status(200).json(absensiData);
  } catch (e) {
    console.error("Get Absensi error:", e);
    return res.status(500).json({
      message: "Gagal mengambil data absensi",
      error: e.message,
    });
  }
});

// ---------------------------------------------------------
// GET /absensi/indie - Individual View Absensi
// ---------------------------------------------------------
router.get("/indie", verifyToken, async (req, res) => {
  try {
    const idkaryawan = req.query.idkaryawan;
    const idPerusahaan =
      req.query.idPerusahaan || req.query.idperusahaan || req.user.idCompany;
    const tglstart = req.query.tglstart;
    const tglend = req.query.tglend;

    if (!idkaryawan) {
      return res.status(400).json({ message: "idkaryawan wajib diisi" });
    }
    if (!idPerusahaan) {
      return res.status(400).json({
        message: "idPerusahaan wajib diisi untuk mencari data",
      });
    }

    // Phase 0 Hardening: Tenant & Self-only isolation for non-admin
    if (req.user.idCompany !== idPerusahaan) {
      return res.status(403).json({
        message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
        code: "CROSS_COMPANY_FORBIDDEN",
      });
    }
    if (req.user.role !== "admin") {
      const reqEmail = normalizeEmail(req.user.email);
      const reqUid = String(req.user.uid || "");
      const targetStr = String(idkaryawan);
      if (normalizeEmail(targetStr) !== reqEmail && targetStr !== reqUid) {
        return res.status(403).json({
          message: "Akses ditolak. Anda hanya dapat melihat riwayat absensi milik sendiri.",
          code: "FORBIDDEN_RESOURCE",
        });
      }
    }

    if (!tglstart || !tglend) {
      return res.status(400).json({
        message: "tglstart dan tglend wajib diisi (format YYYY-MM-DD)",
      });
    }

    const startDate = new Date(tglstart);
    const endDate = new Date(tglend);

    const snapshot = await db
      .collection("companies")
      .doc(idPerusahaan)
      .collection("absensi")
      .where("idKaryawan", "==", idkaryawan)
      .where("tanggal", ">=", startDate)
      .where("tanggal", "<=", endDate)
      .get();

    if (snapshot.empty) {
      return res.status(200).json([]);
    }

    const absensiData = snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        idKaryawan: data.idKaryawan,
        employeeEmail: data.employeeEmail || data.idKaryawan,
        namaKaryawan: data.namaKaryawan,
        tanggal: data.tanggal,
        waktuCheckIn: data.waktuCheckIn,
        waktuCheckOut: data.waktuCheckOut || null,
        alamatLongtitude: data.alamatLongtitude,
        alamatLatitude: data.alamatLatitude,
        alamatLoc: data.alamatLoc,
        telat: data.telat || null,
        isEarly: Boolean(data.isEarly),
        earlyArrivalMinutes: data.earlyArrivalMinutes || 0,
        kedatanganAwal: data.kedatanganAwal || null,
        activityPoint: data.activityPoint ?? 0,
        id: doc.id,
        foto: null,
        fotoKaryawan: data.fotoCheckIn || null,
        idPerusahaan: data.idPerusahaan,
        namaperusahaan: data.namaPerusahaan,
        tanggalAbsensi: data.tanggal,
        fotoPulang: data.fotoCheckOut || null,
        latitudePulang: data.latitudeCheckOut || null,
        longtitudePulang: data.longtitudeCheckOut || null,
        durasi: data.durasi || null,
        alamatPulang: data.alamatLocCheckOut || null,
        shift: data.shift || null,
        status: data.status || null,
        checkoutMethod: data.checkoutMethod || null,
        scheduledShiftStart: data.scheduledShiftStart || null,
        scheduledShiftEnd: data.scheduledShiftEnd || null,
        systemClosedAt: data.systemClosedAt || null,
        hasOvertime: Boolean(data.hasOvertime),
        overtimeId: data.overtimeId || null,
        overtimeStatus: data.overtimeStatus || null,
        overtimeRecognizedMinutes: data.overtimeRecognizedMinutes ?? null,
      };
    });

    return res.status(200).json(absensiData);
  } catch (e) {
    console.error("Get Individual Absensi error:", e);
    return res.status(500).json({
      message: "Gagal mengambil data absensi individu",
      error: e.message,
    });
  }
});

// ---------------------------------------------------------
// POST /absensi - Check In Absensi (Sub-Collection)
// Soft-compat auth: validasi penuh jika Bearer token dikirim;
// warning log jika app lama belum kirim token.
// ---------------------------------------------------------
router.post("/", optionalCheckInAuth, async (req, res) => {
  try {
    const {
      IDKaryawan,
      NamaKaryawan,
      AlamatLongtitude,
      AlamatLatitude,
      AlamatLoc,
      IDPerusahaan,
      NamaPerusahaan,
      zone = "Asia/Jakarta",
      idBerkasFoto,
    } = req.body;

    // 1. Validasi Input
    if (!IDKaryawan) return res.status(400).json({ message: "IDKaryawan wajib diisi" });
    if (!NamaKaryawan) return res.status(400).json({ message: "NamaKaryawan wajib diisi" });
    if (AlamatLongtitude === undefined || AlamatLongtitude === null)
      return res.status(400).json({ message: "AlamatLongtitude wajib diisi" });
    if (AlamatLatitude === undefined || AlamatLatitude === null)
      return res.status(400).json({ message: "AlamatLatitude wajib diisi" });
    if (!IDPerusahaan) return res.status(400).json({ message: "IDPerusahaan wajib diisi" });
    if (!NamaPerusahaan) return res.status(400).json({ message: "NamaPerusahaan wajib diisi" });
    if (!idBerkasFoto)
      return res
        .status(400)
        .json({ message: "idBerkasFoto wajib diisi (Upload foto terlebih dahulu)" });

    // Jika token dikirim (req.user tersedia), validasi tenant & kepemilikan
    if (req.user) {
      if (req.user.idCompany !== IDPerusahaan) {
        return res.status(403).json({
          message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
          code: "CROSS_COMPANY_FORBIDDEN",
        });
      }
      if (
        req.user.role !== "admin" &&
        normalizeEmail(String(IDKaryawan)) !== normalizeEmail(req.user.email) &&
        String(IDKaryawan) !== String(req.user.uid)
      ) {
        return res.status(403).json({
          message: "Akses ditolak. Anda tidak dapat check-in atas nama karyawan lain.",
          code: "FORBIDDEN_IMPERSONATION",
        });
      }
    }

    // 2. Resolve Shift dari Schedule (dilakukan lebih awal agar reject cepat)
    const now = new Date();
    const { schedule, shift } = await resolveUserShift(
      IDPerusahaan,
      IDKaryawan,
      now,
      zone
    );

    // 3. Cek Double Check-in (Timezone-safe berdasarkan company zone!)
    const { dayStartUtc, dayEndUtc } = getLocalDayBoundaries(now, zone);

    const existingCheckIn = await db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .where("idKaryawan", "==", IDKaryawan)
      .where("tanggal", ">=", Timestamp.fromDate(dayStartUtc))
      .where("tanggal", "<", Timestamp.fromDate(dayEndUtc))
      .limit(1)
      .get();

    if (!existingCheckIn.empty) {
      return res.status(400).json({ message: "Sudah check in hari ini" });
    }

    // 4. Ambil URL Foto
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({
        message: "File foto tidak ditemukan di database perusahaan.",
      });
    }

    // 5. Hitung keterlambatan, kedatangan awal, poin keaktifan, batas waktu shift, & canonical email
    const { isLate, lateMinutes } = calculateLateness(shift, now, zone);
    const { isEarly, earlyMinutes } = calculateEarlyArrival(shift, now, zone);
    const { activityPoint, earlyBonusPoints, latePenaltyPoints } = calculateActivityPoint({
      isEarly,
      earlyMinutes,
      isLate,
      lateMinutes,
    });
    const { startDateUtc, endDateUtc } = resolveShiftBoundaries(shift, now, zone);
    const scheduledShiftStart = Timestamp.fromDate(startDateUtc);
    const scheduledShiftEnd = Timestamp.fromDate(endDateUtc);
    const autoCheckoutCutoff = Timestamp.fromMillis(
      scheduledShiftEnd.toMillis() + 6 * 60 * 60 * 1000
    );
    const employeeEmail = await resolveCanonicalEmail(IDKaryawan, req.user);
    const nowTs = Timestamp.now();

    // 6. Save to Firestore (Sub-Collection companies/{id}/absensi)
    const absensiData = {
      idKaryawan: IDKaryawan,
      employeeEmail,
      namaKaryawan: NamaKaryawan,
      alamatLongtitude: AlamatLongtitude,
      alamatLatitude: AlamatLatitude,
      alamatLoc: AlamatLoc || "",
      idPerusahaan: IDPerusahaan,
      namaPerusahaan: NamaPerusahaan,
      shift: shift.name,
      shiftId: schedule.shiftId,
      scheduleId: schedule.id,
      scheduledShiftStart,
      scheduledShiftEnd,
      autoCheckoutCutoff,
      isEarly,
      earlyArrivalMinutes: isEarly ? earlyMinutes : 0,
      kedatanganAwal: isEarly ? `${earlyMinutes} menit` : null,
      telat: isLate ? `${lateMinutes} menit` : null,
      activityPoint,
      tanggal: nowTs,
      waktuCheckIn: nowTs,
      waktuCheckOut: null,
      fotoCheckIn: photoURL,
      fotoCheckOut: null,
      latitudeCheckOut: null,
      longtitudeCheckOut: null,
      durasi: null,
      alamatLocCheckOut: null,
      hasOvertime: false,
      overtimeId: null,
      overtimeStatus: null,
      overtimeRecognizedMinutes: null,
      checkoutMethod: null,
      systemClosedAt: null,
      zone,
      status: "checked-in",
      createdAt: nowTs,
      updatedAt: nowTs,
    };

    const docRef = await db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .add(absensiData);

    // 7. Update Pre-Aggregated Attendance Statistics + Poin Keaktifan (terpisah dari Task Point)
    await performanceService.recordAttendanceCheckIn({
      companyId: IDPerusahaan,
      employeeEmail,
      employeeName: NamaKaryawan,
      timestamp: nowTs,
      isLate,
      lateMinutes,
      isEarly,
      earlyMinutes,
      activityPoint,
      earlyBonusPoints,
      latePenaltyPoints,
      zone,
    });

    // 8. Log Aktivitas Company
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: employeeEmail || IDKaryawan,
      actorName: NamaKaryawan,
      target: docRef.id,
      action: "ATTENDANCE_CHECKIN",
      description: `Karyawan ${NamaKaryawan} check-in absensi (Shift ${shift.name}). Kedatangan: ${
        isEarly
          ? `${earlyMinutes} menit lebih awal`
          : isLate
          ? `terlambat ${lateMinutes} menit`
          : "tepat waktu"
      } (Poin keaktifan: ${activityPoint >= 0 ? `+${activityPoint}` : activityPoint})`,
    });

    return res.status(200).json({
      message: `Absensi Berhasil (Shift ${shift.name})`,
      id: docRef.id,
      fotoURL: photoURL,
      shift: shift.name,
      scheduledShiftStart: startDateUtc.toISOString(),
      scheduledShiftEnd: endDateUtc.toISOString(),
      isEarly,
      earlyMinutes: isEarly ? earlyMinutes : 0,
      isLate,
      lateMinutes: isLate ? lateMinutes : 0,
      activityPoint,
    });
  } catch (err) {
    if (err instanceof ShiftScheduleError) {
      const statusMap = {
        NO_ACTIVE_SCHEDULE: 403,
        SHIFT_NOT_FOUND: 500,
        MULTIPLE_SHIFTS: 409,
      };
      return res.status(statusMap[err.code] || 400).json({
        message: err.message,
        code: err.code,
      });
    }
    console.error("Check in error:", err);
    return res
      .status(500)
      .json({ message: "Gagal menyimpan absensi", error: err.message });
  }
});

// ---------------------------------------------------------
// PUT /absensi/pulang - Check Out Absensi (Opsi 1: Selesaikan Shift)
// ---------------------------------------------------------
router.put("/pulang", verifyToken, async (req, res) => {
  try {
    const id = req.query.id;
    const {
      LatitudePulang,
      LongtitudePulang,
      AlamatPulang,
      NamaKaryawan,
      zone = "Asia/Jakarta",
      idBerkasFoto,
      IDPerusahaan,
    } = req.body;

    // Validasi
    if (!id) return res.status(400).json({ message: "Query id wajib diisi" });
    if (LatitudePulang === undefined || LatitudePulang === null)
      return res.status(400).json({ message: "LatitudePulang wajib diisi" });
    if (LongtitudePulang === undefined || LongtitudePulang === null)
      return res.status(400).json({ message: "LongtitudePulang wajib diisi" });
    if (!AlamatPulang) return res.status(400).json({ message: "AlamatPulang wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });
    if (!IDPerusahaan)
      return res.status(400).json({
        message: "IDPerusahaan wajib diisi di body untuk verifikasi lokasi data",
      });

    // Phase 0 Hardening: Tenant Isolation
    if (req.user.idCompany !== IDPerusahaan) {
      return res.status(403).json({
        message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
        code: "CROSS_COMPANY_FORBIDDEN",
      });
    }

    // 1. Get existing absensi record
    const docRef = db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .doc(id);

    const docSnap = await docRef.get();
    if (!docSnap.exists) {
      return res.status(404).json({
        message: "Absensi record not found di perusahaan ini",
      });
    }

    const absensiData = docSnap.data();

    // Phase 0 Hardening: Ownership check
    if (!isAttendanceOwnerOrAdmin(req.user, absensiData)) {
      return res.status(403).json({
        message: "Akses ditolak. Anda tidak dapat melakukan check-out untuk absensi orang lain.",
        code: "FORBIDDEN_RESOURCE",
      });
    }

    if (absensiData.status !== "checked-in") {
      return res.status(409).json({
        message: "Absensi sudah diselesaikan sebelumnya",
      });
    }

    // 2. Ambil URL Foto Pulang
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({
        message: "File foto pulang tidak ditemukan di database perusahaan.",
      });
    }

    // 3. Calculate duration
    const now = Timestamp.now();
    const checkInTime = absensiData.waktuCheckIn.toDate();
    const durationMs = Math.max(0, now.toDate() - checkInTime);
    const durationHours = (durationMs / (1000 * 60 * 60)).toFixed(2);
    const durationMinutes = Math.round(durationMs / 60000);
    const employeeEmail =
      absensiData.employeeEmail ||
      (await resolveCanonicalEmail(absensiData.idKaryawan, req.user));

    // 4. Update absensi record
    await docRef.update({
      waktuCheckOut: now,
      fotoCheckOut: photoURL,
      latitudeCheckOut: LatitudePulang,
      longtitudeCheckOut: LongtitudePulang,
      alamatLocCheckOut: AlamatPulang,
      durasi: durationHours,
      status: "completed",
      checkoutMethod: "Manual",
      hasOvertime: false,
      employeeEmail,
      updatedAt: now,
    });

    // 5. Update Pre-Aggregated Attendance Stats
    await performanceService.recordAttendanceCheckOut({
      companyId: IDPerusahaan,
      employeeEmail,
      employeeName: absensiData.namaKaryawan || NamaKaryawan || req.user.nama,
      checkInTimestamp: absensiData.waktuCheckIn,
      durationMinutes,
      isForgotCheckout: false,
      zone: absensiData.zone || zone,
    });

    // 6. Log Aktivitas
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: employeeEmail,
      actorName: absensiData.namaKaryawan || NamaKaryawan || "Karyawan",
      target: id,
      action: "ATTENDANCE_CHECKOUT",
      description: `Karyawan ${absensiData.namaKaryawan || NamaKaryawan} menyelesaikan shift reguler. Durasi: ${durationHours} jam`,
    });

    return res.status(200).send("updated");
  } catch (err) {
    console.error("Check out error:", err);
    return res
      .status(500)
      .json({ message: "Gagal mengupdate absensi", error: err.message });
  }
});

// ---------------------------------------------------------
// POST /absensi/transition-overtime - Opsi 2: Mulai Lembur (Atomic Transition 1x Face ID)
// Syarat Mutlak: Lembur TIDAK BOLEH dimulai sebelum shift berakhir! (now >= scheduledShiftEnd)
// ---------------------------------------------------------
router.post("/transition-overtime", verifyToken, async (req, res) => {
  try {
    const {
      attendanceId,
      IDPerusahaan,
      Latitude,
      Longtitude,
      Alamat,
      idBerkasFoto,
      zone = "Asia/Jakarta",
    } = req.body;

    if (!attendanceId) return res.status(400).json({ message: "attendanceId wajib diisi" });
    if (!IDPerusahaan) return res.status(400).json({ message: "IDPerusahaan wajib diisi" });
    if (Latitude === undefined || Latitude === null)
      return res.status(400).json({ message: "Latitude wajib diisi" });
    if (Longtitude === undefined || Longtitude === null)
      return res.status(400).json({ message: "Longtitude wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });

    // Phase 0 Hardening: Tenant Isolation
    if (req.user.idCompany !== IDPerusahaan) {
      return res.status(403).json({
        message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
        code: "CROSS_COMPANY_FORBIDDEN",
      });
    }

    // 1. Ambil URL Foto Transisi
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({
        message: "File foto transisi tidak ditemukan di database perusahaan.",
      });
    }

    // 2. Jalankan Firestore Transaction (Atomic)
    const companyRef = db.collection("companies").doc(IDPerusahaan);
    const attendanceRef = companyRef.collection("absensi").doc(attendanceId);
    const overtimeRef = companyRef.collection("overtimes").doc();

    const result = await db.runTransaction(async (transaction) => {
      const attSnap = await transaction.get(attendanceRef);
      if (!attSnap.exists) {
        throw new Error("ATTENDANCE_NOT_FOUND");
      }

      const attData = attSnap.data();

      // Phase 0 Hardening: Ownership check
      if (!isAttendanceOwnerOrAdmin(req.user, attData)) {
        throw new Error("FORBIDDEN_RESOURCE");
      }

      // Validasi Status Absensi
      if (attData.status !== "checked-in") {
        throw new Error("INVALID_ATTENDANCE_STATUS");
      }
      if (attData.hasOvertime === true) {
        throw new Error("OVERTIME_ALREADY_EXISTS");
      }

      const now = Timestamp.now();
      const nowMs = now.toMillis();

      // Validasi Ketat: Lembur TIDAK BOLEH dimulai sebelum jam shift selesai!
      if (attData.scheduledShiftEnd) {
        const scheduledEndMs = attData.scheduledShiftEnd.toMillis();
        if (nowMs < scheduledEndMs) {
          throw new Error("SHIFT_NOT_FINISHED");
        }
      }

      const checkInDate = attData.waktuCheckIn.toDate();
      const durationMs = Math.max(0, now.toDate() - checkInDate);
      const durationHours = (durationMs / (1000 * 60 * 60)).toFixed(2);
      const durationMinutes = Math.round(durationMs / 60000);
      const autoCheckoutCutoff = Timestamp.fromMillis(nowMs + 6 * 60 * 60 * 1000);
      const employeeEmail =
        attData.employeeEmail ||
        normalizeEmail(req.user.email || attData.idKaryawan);

      // A. Update Dokumen Absensi Reguler
      transaction.update(attendanceRef, {
        waktuCheckOut: now,
        fotoCheckOut: photoURL,
        latitudeCheckOut: Latitude,
        longtitudeCheckOut: Longtitude,
        alamatLocCheckOut: Alamat || "",
        durasi: durationHours,
        status: "completed",
        checkoutMethod: "TransitionToOvertime",
        hasOvertime: true,
        overtimeId: overtimeRef.id,
        overtimeStatus: "InProgress",
        employeeEmail,
        updatedAt: now,
      });

      // B. Create Dokumen Overtime Baru
      transaction.set(overtimeRef, {
        companyId: IDPerusahaan,
        attendanceId: attendanceId,
        idKaryawan: attData.idKaryawan,
        employeeEmail,
        namaKaryawan: attData.namaKaryawan,
        shiftName: attData.shift || "Regular Shift",
        scheduledShiftEnd: attData.scheduledShiftEnd || null,
        startAt: now,
        endAt: null,
        autoCheckoutCutoff: autoCheckoutCutoff,
        systemClosedAt: null,
        startMethod: "face_id",
        endMethod: null,
        status: "InProgress",
        actualDurationMinutes: 0,
        recognizedDurationMinutes: 0,
        maxDurationMinutes: 180,
        autoCheckoutAfterMinutes: 360,
        fotoStart: photoURL,
        fotoEnd: null,
        latitudeStart: Latitude,
        longtitudeStart: Longtitude,
        alamatLocStart: Alamat || "",
        latitudeEnd: null,
        longtitudeEnd: null,
        alamatLocEnd: null,
        zone: attData.zone || zone,
        createdAt: now,
        updatedAt: now,
      });

      return {
        attendanceId,
        overtimeId: overtimeRef.id,
        employeeEmail,
        namaKaryawan: attData.namaKaryawan,
        checkInTimestamp: attData.waktuCheckIn,
        durationMinutes,
        zone: attData.zone || zone,
        startAt: now.toDate().toISOString(),
      };
    });

    // 3. Update Pre-Aggregated Attendance Stats (regular shift completed)
    await performanceService.recordAttendanceCheckOut({
      companyId: IDPerusahaan,
      employeeEmail: result.employeeEmail,
      employeeName: result.namaKaryawan,
      checkInTimestamp: result.checkInTimestamp,
      durationMinutes: result.durationMinutes,
      isForgotCheckout: false,
      zone: result.zone,
    });

    // 4. Log Aktivitas Company
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: result.employeeEmail,
      actorName: result.namaKaryawan,
      target: result.overtimeId,
      action: "OVERTIME_START",
      description: `Karyawan ${result.namaKaryawan} memulai sesi lembur.`,
    });

    return res.status(201).json({
      success: true,
      message: "Shift reguler selesai dan sesi lembur berhasil dimulai.",
      data: {
        attendanceId: result.attendanceId,
        overtimeId: result.overtimeId,
        attendanceStatus: "completed",
        overtimeStatus: "InProgress",
        startAt: result.startAt,
        maxDurationMinutes: 180,
        autoCheckoutAfterMinutes: 360,
      },
    });
  } catch (err) {
    if (err.message === "FORBIDDEN_RESOURCE") {
      return res.status(403).json({
        code: "FORBIDDEN_RESOURCE",
        message: "Akses ditolak. Anda tidak berhak memulai lembur untuk absensi orang lain.",
      });
    }
    if (err.message === "ATTENDANCE_NOT_FOUND") {
      return res
        .status(404)
        .json({ message: "Dokumen absensi tidak ditemukan di perusahaan ini." });
    }
    if (err.message === "INVALID_ATTENDANCE_STATUS") {
      return res.status(409).json({ message: "Absensi sudah diselesaikan sebelumnya." });
    }
    if (err.message === "OVERTIME_ALREADY_EXISTS") {
      return res
        .status(409)
        .json({ message: "Sesi lembur sudah pernah dibuat untuk absensi ini." });
    }
    if (err.message === "SHIFT_NOT_FINISHED") {
      return res.status(400).json({
        code: "SHIFT_NOT_FINISHED",
        message: "Shift belum selesai. Lembur hanya dapat dimulai setelah jam shift berakhir.",
      });
    }

    console.error("Transition to overtime error:", err);
    return res
      .status(500)
      .json({ message: "Gagal memproses transisi lembur", error: err.message });
  }
});

// ---------------------------------------------------------
// PUT /absensi/overtime/checkout - Selesaikan Sesi Lembur (Manual Face ID)
// ---------------------------------------------------------
router.put("/overtime/checkout", verifyToken, async (req, res) => {
  try {
    const {
      overtimeId,
      IDPerusahaan,
      LatitudePulang,
      LongtitudePulang,
      AlamatPulang,
      idBerkasFoto,
      zone = "Asia/Jakarta",
    } = req.body;

    if (!overtimeId) return res.status(400).json({ message: "overtimeId wajib diisi" });
    if (!IDPerusahaan) return res.status(400).json({ message: "IDPerusahaan wajib diisi" });
    if (LatitudePulang === undefined || LatitudePulang === null)
      return res.status(400).json({ message: "LatitudePulang wajib diisi" });
    if (LongtitudePulang === undefined || LongtitudePulang === null)
      return res.status(400).json({ message: "LongtitudePulang wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });

    // Phase 0 Hardening: Tenant Isolation
    if (req.user.idCompany !== IDPerusahaan) {
      return res.status(403).json({
        message: "Akses ditolak. Anda bukan anggota perusahaan ini.",
        code: "CROSS_COMPANY_FORBIDDEN",
      });
    }

    // 1. Ambil URL Foto Check-out Lembur
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({
        message: "File foto selesai lembur tidak ditemukan di database perusahaan.",
      });
    }

    // 2. Jalankan Transaksi Selesai Lembur
    const companyRef = db.collection("companies").doc(IDPerusahaan);
    const overtimeRef = companyRef.collection("overtimes").doc(overtimeId);

    const result = await db.runTransaction(async (transaction) => {
      const otSnap = await transaction.get(overtimeRef);
      if (!otSnap.exists) {
        throw new Error("OVERTIME_NOT_FOUND");
      }

      const otData = otSnap.data();

      if (!isAttendanceOwnerOrAdmin(req.user, otData)) {
        throw new Error("FORBIDDEN_RESOURCE");
      }

      if (otData.status !== "InProgress") {
        throw new Error("INVALID_OVERTIME_STATUS");
      }

      const now = Timestamp.now();
      const startMs = otData.startAt.toMillis();
      const nowMs = now.toMillis();
      const actualDurationMinutes = Math.max(0, Math.round((nowMs - startMs) / 60000));
      const recognizedDurationMinutes = Math.min(actualDurationMinutes, 180);
      const employeeEmail =
        otData.employeeEmail ||
        normalizeEmail(req.user.email || otData.idKaryawan);

      // A. Update Dokumen Overtime
      transaction.update(overtimeRef, {
        endAt: now,
        endMethod: "face_id",
        fotoEnd: photoURL,
        latitudeEnd: LatitudePulang,
        longtitudeEnd: LongtitudePulang,
        alamatLocEnd: AlamatPulang || "",
        actualDurationMinutes,
        recognizedDurationMinutes,
        status: "Completed",
        employeeEmail,
        updatedAt: now,
      });

      // B. Sinkronisasi ke Parent Absensi
      if (otData.attendanceId) {
        const attRef = companyRef.collection("absensi").doc(otData.attendanceId);
        transaction.update(attRef, {
          overtimeStatus: "Completed",
          overtimeRecognizedMinutes: recognizedDurationMinutes,
          updatedAt: now,
        });
      }

      return {
        overtimeId,
        employeeEmail,
        namaKaryawan: otData.namaKaryawan,
        startTimestamp: otData.startAt,
        zone: otData.zone || zone,
        startAt: otData.startAt.toDate().toISOString(),
        endAt: now.toDate().toISOString(),
        actualDurationMinutes,
        recognizedDurationMinutes,
      };
    });

    // 3. Update Pre-Aggregated Overtime Statistics (Statistics ONLY, zero Point)
    await performanceService.recordOvertimeCompletion({
      companyId: IDPerusahaan,
      employeeEmail: result.employeeEmail,
      employeeName: result.namaKaryawan,
      startTimestamp: result.startTimestamp,
      actualDurationMinutes: result.actualDurationMinutes,
      recognizedDurationMinutes: result.recognizedDurationMinutes,
      isForgotCheckout: false,
      zone: result.zone,
    });

    // 4. Log Aktivitas
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: result.employeeEmail,
      actorName: result.namaKaryawan,
      target: result.overtimeId,
      action: "OVERTIME_CHECKOUT",
      description: `Karyawan ${result.namaKaryawan} menyelesaikan lembur. Durasi: ${result.actualDurationMinutes} menit (Diakui: ${result.recognizedDurationMinutes} menit).`,
    });

    return res.status(200).json({
      success: true,
      message: "Lembur berhasil diselesaikan.",
      data: {
        overtimeId: result.overtimeId,
        status: "Completed",
        startAt: result.startAt,
        endAt: result.endAt,
        actualDurationMinutes: result.actualDurationMinutes,
        recognizedDurationMinutes: result.recognizedDurationMinutes,
        endMethod: "face_id",
      },
    });
  } catch (err) {
    if (err.message === "FORBIDDEN_RESOURCE") {
      return res.status(403).json({
        code: "FORBIDDEN_RESOURCE",
        message: "Akses ditolak. Anda tidak berhak menyelesaikan lembur milik orang lain.",
      });
    }
    if (err.message === "OVERTIME_NOT_FOUND") {
      return res
        .status(404)
        .json({ message: "Dokumen lembur tidak ditemukan di perusahaan ini." });
    }
    if (err.message === "INVALID_OVERTIME_STATUS") {
      return res
        .status(409)
        .json({ message: "Sesi lembur sudah selesai atau ditutup sebelumnya." });
    }

    console.error("Overtime checkout error:", err);
    return res
      .status(500)
      .json({ message: "Gagal menyelesaikan lembur", error: err.message });
  }
});

module.exports = router;
