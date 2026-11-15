/* eslint-disable */
const express = require("express")
const { Timestamp } = require("firebase-admin/firestore")
const { db } = require("../config/firebase")
const { verifyToken } = require("../middleware/token")
const {
  resolveUserShift,
  calculateLateness,
  calculateEarlyArrival,
  resolveShiftBoundaries,
  ShiftScheduleError,
} = require("../helper/shiftScheduleService")
const { logCompanyActivity } = require("../helper/logCompanyActivity")

const router = express.Router()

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
// GET /absensi/HomeA - View Absensi Data (Per Company)
// Membutuhkan Bearer token - gunakan Firebase SDK atau API ini dengan auth
// ---------------------------------------------------------
router.get("/HomeA", verifyToken, async (req, res) => {
  try {
    const idPerusahaan = req.query.IDPerusahaan || req.query.idperusahaan
    const tglstart = req.query.tglstart
    const tglend = req.query.tglend

    if (!idPerusahaan) {
      return res.status(400).json({ message: "IDPerusahaan wajib diisi" })
    }

    if (!tglstart || !tglend) {
      return res.status(400).json({ message: "tglstart dan tglend wajib diisi (format UTC)" })
    }

    const startDate = new Date(tglstart)
    const endDate = new Date(tglend)

    // PERUBAHAN: Query ke Sub-Collection companies/{id}/absensi
    const snapshot = await db
      .collection("companies")
      .doc(idPerusahaan)
      .collection("absensi")
      .where("tanggal", ">=", startDate)
      .where("tanggal", "<=", endDate)
      .get()

    if (snapshot.empty) {
      return res.status(200).json([])
    }

    const absensiData = snapshot.docs.map((doc) => {
      const data = doc.data()
      return {
        id: doc.id,
        IDKaryawan: data.idKaryawan,
        NamaKaryawan: data.namaKaryawan,
        tanggal: data.tanggal,
        waktuCheckIn: data.waktuCheckIn,
        waktuCheckOut: data.waktuCheckOut || null,
        AlamatLongtitude: data.alamatLongtitude,
        AlamatLatitude: data.alamatLatitude,
        AlamatLoc: data.alamatLoc,
        telat: data.telat || null,
        Foto: data.fotoCheckIn || null,
        IDPerusahaan: data.idPerusahaan, // Tetap disimpan di doc utk referensi
        NamaPerusahaan: data.namaPerusahaan,
        FotoCheckOut: data.fotoCheckOut || null,
        LatitudeCheckOut: data.latitudeCheckOut || null,
        LongtitudeCheckOut: data.longtitudeCheckOut || null,
        durasi: data.durasi || null,
        AlamatLocCheckOut: data.alamatLocCheckOut || null,
        shift: data.shift
      }
    })

    return res.status(200).json(absensiData)
  } catch (e) {
    console.error("Get Absensi error:", e)
    return res.status(500).json({
      message: "Gagal mengambil data absensi",
      error: e.message,
    })
  }
})

// ---------------------------------------------------------
// GET /absensi/indie - Individual View Absensi
// ---------------------------------------------------------
router.get("/indie", verifyToken, async (req, res) => {
  try {
    const idkaryawan = req.query.idkaryawan
    // PERUBAHAN: Wajib ada idPerusahaan karena skrg sub-collection
    const idPerusahaan = req.query.idPerusahaan || req.query.idperusahaan 
    const tglstart = req.query.tglstart
    const tglend = req.query.tglend

    if (!idkaryawan) {
      return res.status(400).json({ message: "idkaryawan wajib diisi" })
    }
    if (!idPerusahaan) {
      return res.status(400).json({ message: "idPerusahaan wajib diisi untuk mencari data" })
    }

    if (!tglstart || !tglend) {
      return res.status(400).json({ message: "tglstart dan tglend wajib diisi (format YYYY-MM-DD)" })
    }

    const startDate = new Date(tglstart)
    const endDate = new Date(tglend)

    // PERUBAHAN: Query ke Sub-Collection
    const snapshot = await db
      .collection("companies")
      .doc(idPerusahaan)
      .collection("absensi")
      .where("idKaryawan", "==", idkaryawan)
      .where("tanggal", ">=", startDate)
      .where("tanggal", "<=", endDate)
      .get()

    if (snapshot.empty) {
      return res.status(200).json([])
    }

    const absensiData = snapshot.docs.map((doc) => {
      const data = doc.data()
      return {
        idKaryawan: data.idKaryawan,
        namaKaryawan: data.namaKaryawan,
        tanggal: data.tanggal,
        waktuCheckIn: data.waktuCheckIn,
        waktuCheckOut: data.waktuCheckOut || null,
        alamatLongtitude: data.alamatLongtitude,
        alamatLatitude: data.alamatLatitude,
        alamatLoc: data.alamatLoc,
        telat: data.telat || null,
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
        alamatPulang: data.alamatLocCheckOut || null
      }
    })

    return res.status(200).json(absensiData)
  } catch (e) {
    console.error("Get Individual Absensi error:", e)
    return res.status(500).json({
      message: "Gagal mengambil data absensi individu",
      error: e.message,
    })
  }
})

// ---------------------------------------------------------
// POST /absensi - Check In Absensi (Sub-Collection)
// ---------------------------------------------------------
router.post("/", async (req, res) => {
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
      idBerkasFoto 
    } = req.body;

    // 1. Validasi Input
    if (!IDKaryawan) return res.status(400).json({ message: "IDKaryawan wajib diisi" });
    if (!NamaKaryawan) return res.status(400).json({ message: "NamaKaryawan wajib diisi" });
    if (!AlamatLongtitude) return res.status(400).json({ message: "AlamatLongtitude wajib diisi" });
    if (!AlamatLatitude) return res.status(400).json({ message: "AlamatLatitude wajib diisi" });
    if (!IDPerusahaan) return res.status(400).json({ message: "IDPerusahaan wajib diisi" });
    if (!NamaPerusahaan) return res.status(400).json({ message: "NamaPerusahaan wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi (Upload foto terlebih dahulu)" });

    // 2. Resolve Shift dari Schedule (dilakukan lebih awal agar reject cepat)
    const now = new Date();
    const { schedule, shift } = await resolveUserShift(
      IDPerusahaan, IDKaryawan, now, zone
    );

    // 3. Cek Double Check-in (Sub-Collection)
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const existingCheckIn = await db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .where("idKaryawan", "==", IDKaryawan)
      .where("tanggal", ">=", today)
      .where("tanggal", "<", tomorrow)
      .limit(1)
      .get();

    if (!existingCheckIn.empty) {
      return res.status(400).json({ message: "Sudah check in hari ini" });
    }

    // 4. Ambil URL Foto
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({ message: "File foto tidak ditemukan di database perusahaan." });
    }

    // 5. Hitung keterlambatan, kedatangan awal, dan batas waktu shift
    const { isLate, lateMinutes } = calculateLateness(shift, now, zone);
    const { isEarly, earlyMinutes } = calculateEarlyArrival(shift, now, zone);
    const { startDateUtc, endDateUtc } = resolveShiftBoundaries(shift, now, zone);
    const scheduledShiftStart = Timestamp.fromDate(startDateUtc);
    const scheduledShiftEnd = Timestamp.fromDate(endDateUtc);
    // Cutoff auto-checkout: 6 jam setelah shift berakhir (dalam UTC Timestamp)
    const autoCheckoutCutoff = Timestamp.fromMillis(scheduledShiftEnd.toMillis() + (6 * 60 * 60 * 1000));

    // 6. Save to Firestore (Sub-Collection companies/{id}/absensi)
    const absensiData = {
      idKaryawan: IDKaryawan,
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
      tanggal: Timestamp.now(),
      waktuCheckIn: Timestamp.now(),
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
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    };

    const docRef = await db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .add(absensiData);

    // 7. Log Aktivitas Company
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: IDKaryawan,
      actorName: NamaKaryawan,
      target: docRef.id,
      action: "ATTENDANCE_CHECKIN",
      description: `Karyawan ${NamaKaryawan} check-in absensi (Shift ${shift.name}). Kedatangan: ${isEarly ? `${earlyMinutes} menit lebih awal` : isLate ? `terlambat ${lateMinutes} menit` : "tepat waktu"}`,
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
    });

  } catch (err) {
    // Handle error dari ShiftScheduleService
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
    return res.status(500).json({ message: "Gagal menyimpan absensi", error: err.message });
  }
});

// ---------------------------------------------------------
// PUT /absensi/pulang - Check Out Absensi (Opsi 1: Selesaikan Shift)
// ---------------------------------------------------------
router.put("/pulang", async (req, res) => {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    const id = req.query.id; // ID Dokumen Absensi
    
    const {
      LatitudePulang,
      LongtitudePulang,
      AlamatPulang,
      NamaKaryawan, 
      zone = "Asia/Jakarta",
      idBerkasFoto,
      IDPerusahaan // <--- Wajib kirim ID Perusahaan di Body
    } = req.body;

    // Validasi
    if (!id) return res.status(400).json({ message: "Query id wajib diisi" });
    if (!LatitudePulang) return res.status(400).json({ message: "LatitudePulang wajib diisi" });
    if (!LongtitudePulang) return res.status(400).json({ message: "LongtitudePulang wajib diisi" });
    if (!AlamatPulang) return res.status(400).json({ message: "AlamatPulang wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });
    if (!IDPerusahaan) return res.status(400).json({ message: "IDPerusahaan wajib diisi di body untuk verifikasi lokasi data" });

    // 1. Get existing absensi record (Sub-Collection Path)
    const docRef = db
      .collection("companies")
      .doc(IDPerusahaan)
      .collection("absensi")
      .doc(id);
      
    const docSnap = await docRef.get();

    if (!docSnap.exists) {
      return res.status(404).json({ message: "Absensi record not found di perusahaan ini" });
    }

    const absensiData = docSnap.data();

    if (absensiData.status !== "checked-in") {
      return res.status(409).json({ message: "Absensi sudah diselesaikan sebelumnya" });
    }

    // 2. Ambil URL Foto Pulang
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({ message: "File foto pulang tidak ditemukan di database perusahaan." });
    }

    // 3. Calculate duration
    const checkInTime = absensiData.waktuCheckIn.toDate();
    const checkOutTime = new Date();
    const durationMs = checkOutTime - checkInTime;
    const durationHours = (durationMs / (1000 * 60 * 60)).toFixed(2);

    const now = Timestamp.now();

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
      updatedAt: now,
    });

    // 5. Log Aktivitas
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: absensiData.idKaryawan,
      actorName: absensiData.namaKaryawan || NamaKaryawan || "Karyawan",
      target: id,
      action: "ATTENDANCE_CHECKOUT",
      description: `Karyawan ${absensiData.namaKaryawan || NamaKaryawan} menyelesaikan shift reguler. Durasi: ${durationHours} jam`,
    });

    return res.status(200).send("updated");

  } catch (err) {
    console.error("Check out error:", err);
    return res.status(500).json({ message: "Gagal mengupdate absensi", error: err.message });
  }
});

// ---------------------------------------------------------
// POST /absensi/transition-overtime - Opsi 2: Mulai Lembur (Atomic Transition 1x Face ID)
// Menutup absensi reguler dan membuka sesi lembur baru secara atomik.
// Syarat Mutlak: Lembur TIDAK BOLEH dimulai sebelum shift berakhir! (now >= scheduledShiftEnd)
// ---------------------------------------------------------
router.post("/transition-overtime", async (req, res) => {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized. Token tidak ditemukan." });
  }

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
    if (!Latitude) return res.status(400).json({ message: "Latitude wajib diisi" });
    if (!Longtitude) return res.status(400).json({ message: "Longtitude wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });

    // 1. Ambil URL Foto Transisi
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({ message: "File foto transisi tidak ditemukan di database perusahaan." });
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

      // Hitung Durasi Absensi Reguler
      const checkInDate = attData.waktuCheckIn.toDate();
      const durationMs = Math.max(0, now.toDate() - checkInDate);
      const durationHours = (durationMs / (1000 * 60 * 60)).toFixed(2);

      // Auto Checkout Cutoff Overtime: 6 jam dari sekarang (360 menit)
      const autoCheckoutCutoff = Timestamp.fromMillis(nowMs + (6 * 60 * 60 * 1000));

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
        updatedAt: now,
      });

      // B. Create Dokumen Overtime Baru
      transaction.set(overtimeRef, {
        companyId: IDPerusahaan,
        attendanceId: attendanceId,
        idKaryawan: attData.idKaryawan,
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
        zone: zone,
        createdAt: now,
        updatedAt: now,
      });

      return {
        attendanceId,
        overtimeId: overtimeRef.id,
        idKaryawan: attData.idKaryawan,
        namaKaryawan: attData.namaKaryawan,
        startAt: now.toDate().toISOString(),
      };
    });

    // 3. Log Aktivitas Company
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: result.idKaryawan,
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
    if (err.message === "ATTENDANCE_NOT_FOUND") {
      return res.status(404).json({ message: "Dokumen absensi tidak ditemukan di perusahaan ini." });
    }
    if (err.message === "INVALID_ATTENDANCE_STATUS") {
      return res.status(409).json({ message: "Absensi sudah diselesaikan sebelumnya." });
    }
    if (err.message === "OVERTIME_ALREADY_EXISTS") {
      return res.status(409).json({ message: "Sesi lembur sudah pernah dibuat untuk absensi ini." });
    }
    if (err.message === "SHIFT_NOT_FINISHED") {
      return res.status(400).json({
        code: "SHIFT_NOT_FINISHED",
        message: "Shift belum selesai. Lembur hanya dapat dimulai setelah jam shift berakhir.",
      });
    }

    console.error("Transition to overtime error:", err);
    return res.status(500).json({ message: "Gagal memproses transisi lembur", error: err.message });
  }
});

// ---------------------------------------------------------
// PUT /absensi/overtime/checkout - Selesaikan Sesi Lembur (Manual Face ID)
// ---------------------------------------------------------
router.put("/overtime/checkout", async (req, res) => {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized. Token tidak ditemukan." });
  }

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
    if (!LatitudePulang) return res.status(400).json({ message: "LatitudePulang wajib diisi" });
    if (!LongtitudePulang) return res.status(400).json({ message: "LongtitudePulang wajib diisi" });
    if (!idBerkasFoto) return res.status(400).json({ message: "idBerkasFoto wajib diisi" });

    // 1. Ambil URL Foto Check-out Lembur
    const photoURL = await getFileUrlById(IDPerusahaan, idBerkasFoto);
    if (!photoURL) {
      return res.status(404).json({ message: "File foto selesai lembur tidak ditemukan di database perusahaan." });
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
      if (otData.status !== "InProgress") {
        throw new Error("INVALID_OVERTIME_STATUS");
      }

      const now = Timestamp.now();
      const startMs = otData.startAt.toMillis();
      const nowMs = now.toMillis();
      const actualDurationMinutes = Math.max(0, Math.round((nowMs - startMs) / 60000));
      const recognizedDurationMinutes = Math.min(actualDurationMinutes, 180);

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
        idKaryawan: otData.idKaryawan,
        namaKaryawan: otData.namaKaryawan,
        startAt: otData.startAt.toDate().toISOString(),
        endAt: now.toDate().toISOString(),
        actualDurationMinutes,
        recognizedDurationMinutes,
      };
    });

    // 3. Log Aktivitas
    await logCompanyActivity(IDPerusahaan, {
      actorEmail: result.idKaryawan,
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
    if (err.message === "OVERTIME_NOT_FOUND") {
      return res.status(404).json({ message: "Dokumen lembur tidak ditemukan di perusahaan ini." });
    }
    if (err.message === "INVALID_OVERTIME_STATUS") {
      return res.status(409).json({ message: "Sesi lembur sudah selesai atau ditutup sebelumnya." });
    }

    console.error("Overtime checkout error:", err);
    return res.status(500).json({ message: "Gagal menyelesaikan lembur", error: err.message });
  }
});

module.exports = router;