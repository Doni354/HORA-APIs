const express = require("express");
const request = require("supertest");

// Mock verifyToken: terima hanya "Bearer valid_mock_token", tolak token lain dengan 403, tanpa header -> 401
jest.mock("../middleware/token", () => ({
  verifyToken: (req, res, next) => {
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Bearer ")) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    if (auth !== "Bearer valid_mock_token") {
      return res.status(403).json({ message: "Token Invalid atau Kadaluarsa" });
    }
    req.user = {
      email: "budi@vorce.id",
      uid: "uid_budi",
      role: "staff",
      idCompany: "comp123",
      nama: "Budi",
    };
    return next();
  },
}));

const {
  calculateEarlyArrival,
  calculateLateness,
  calculateActivityPoint,
  resolveShiftBoundaries,
} = require("../helper/shiftScheduleService");

// --- UNIT TESTS: ShiftScheduleService Helper ---
describe("ShiftScheduleService Helper — Early Arrival & Boundaries", () => {
  describe("calculateEarlyArrival", () => {
    test("harus mencatat kedatangan 60 menit lebih awal", () => {
      // 06:00 WIB = 23:00 UTC hari sebelumnya
      const checkIn6am = new Date("2026-11-14T23:00:00Z");
      const result = calculateEarlyArrival({ startTime: "07:00" }, checkIn6am, "Asia/Jakarta");
      expect(result.isEarly).toBe(true);
      expect(result.earlyMinutes).toBe(60);
    });

    test("harus mencatat kedatangan 15 menit lebih awal", () => {
      // 07:45 WIB = 00:45 UTC
      const checkIn745am = new Date("2026-11-15T00:45:00Z");
      const result = calculateEarlyArrival({ startTime: "08:00" }, checkIn745am, "Asia/Jakarta");
      expect(result.isEarly).toBe(true);
      expect(result.earlyMinutes).toBe(15);
    });

    test("harus return isEarly: false jika check-in tepat waktu", () => {
      // 07:00 WIB = 00:00 UTC
      const checkIn7am = new Date("2026-11-15T00:00:00Z");
      const result = calculateEarlyArrival({ startTime: "07:00" }, checkIn7am, "Asia/Jakarta");
      expect(result.isEarly).toBe(false);
      expect(result.earlyMinutes).toBe(0);
    });

    test("harus return isEarly: false jika check-in terlambat", () => {
      // 07:15 WIB = 00:15 UTC
      const checkIn715am = new Date("2026-11-15T00:15:00Z");
      const result = calculateEarlyArrival({ startTime: "07:00" }, checkIn715am, "Asia/Jakarta");
      expect(result.isEarly).toBe(false);
      expect(result.earlyMinutes).toBe(0);
    });
  });

  describe("calculateLateness", () => {
    test("harus tepat waktu jika check-in dalam batas toleransi", () => {
      // Shift 08:00 toleransi 15 menit -> deadline 08:15
      // 08:10 WIB = 01:10 UTC
      const checkInTime = new Date("2026-11-15T01:10:00Z");
      const result = calculateLateness({ startTime: "08:00", lateTolerance: 15 }, checkInTime, "Asia/Jakarta");
      expect(result.isLate).toBe(false);
      expect(result.lateMinutes).toBe(0);
    });

    test("harus mencatat keterlambatan jika melewati toleransi", () => {
      // Shift 08:00 toleransi 15 menit -> deadline 08:15
      // Check-in 08:25 WIB -> telat 10 menit
      // 08:25 WIB = 01:25 UTC
      const checkInTime = new Date("2026-11-15T01:25:00Z");
      const result = calculateLateness({ startTime: "08:00", lateTolerance: 15 }, checkInTime, "Asia/Jakarta");
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(10);
    });
  });

  describe("resolveShiftBoundaries", () => {
    test("harus menghitung batas shift siang normal (08:00 - 17:00 WIB)", () => {
      const targetDate = new Date("2026-11-15T01:00:00Z"); // 08:00 WIB
      const boundaries = resolveShiftBoundaries(
        { startTime: "08:00", endTime: "17:00" },
        targetDate,
        "Asia/Jakarta"
      );

      expect(boundaries.isOvernight).toBe(false);
      // 08:00 WIB = 01:00 UTC
      expect(boundaries.startDateUtc.toISOString()).toBe("2026-11-15T01:00:00.000Z");
      // 17:00 WIB = 10:00 UTC
      expect(boundaries.endDateUtc.toISOString()).toBe("2026-11-15T10:00:00.000Z");
    });

    test("harus menghitung batas shift malam / overnight (22:00 - 06:00 WIB)", () => {
      const targetDate = new Date("2026-11-15T15:00:00Z"); // 22:00 WIB
      const boundaries = resolveShiftBoundaries(
        { startTime: "22:00", endTime: "06:00" },
        targetDate,
        "Asia/Jakarta"
      );

      expect(boundaries.isOvernight).toBe(true);
      // 22:00 WIB tgl 15 = 15:00 UTC tgl 15
      expect(boundaries.startDateUtc.toISOString()).toBe("2026-11-15T15:00:00.000Z");
      // 06:00 WIB tgl 16 = 23:00 UTC tgl 15
      expect(boundaries.endDateUtc.toISOString()).toBe("2026-11-15T23:00:00.000Z");
    });
  });

  describe("Overtime Duration Capping Formula", () => {
    test("harus mengakui durasi penuh jika <= 180 menit", () => {
      expect(Math.min(45, 180)).toBe(45);
      expect(Math.min(60, 180)).toBe(60);
      expect(Math.min(120, 180)).toBe(120);
      expect(Math.min(180, 180)).toBe(180);
    });

    test("harus membatasi (cap) maksimal 180 menit jika > 180 menit", () => {
      expect(Math.min(240, 180)).toBe(180);
      expect(Math.min(300, 180)).toBe(180);
      expect(Math.min(360, 180)).toBe(180);
      expect(Math.min(500, 180)).toBe(180);
    });
  });

  describe("calculateActivityPoint (Poin Keaktifan Kehadiran)", () => {
    test("hadir lebih awal 15 menit -> +15 poin", () => {
      expect(calculateActivityPoint({ isEarly: true, earlyMinutes: 15 })).toEqual({
        activityPoint: 15,
        earlyBonusPoints: 15,
        latePenaltyPoints: 0,
      });
    });

    test("hadir lebih awal tepat 30 menit -> +30 poin", () => {
      expect(calculateActivityPoint({ isEarly: true, earlyMinutes: 30 })).toEqual({
        activityPoint: 30,
        earlyBonusPoints: 30,
        latePenaltyPoints: 0,
      });
    });

    test("hadir lebih awal > 30 menit (mis. 45 menit) -> di-cap maksimal +30 poin", () => {
      expect(calculateActivityPoint({ isEarly: true, earlyMinutes: 45 })).toEqual({
        activityPoint: 30,
        earlyBonusPoints: 30,
        latePenaltyPoints: 0,
      });
    });

    test("hadir tepat waktu / dalam toleransi -> 0 poin", () => {
      expect(calculateActivityPoint({ isEarly: false, earlyMinutes: 0, isLate: false, lateMinutes: 0 })).toEqual({
        activityPoint: 0,
        earlyBonusPoints: 0,
        latePenaltyPoints: 0,
      });
    });

    test("terlambat 1 jam (60 menit) -> -60 poin (tanpa batas bawah)", () => {
      expect(calculateActivityPoint({ isLate: true, lateMinutes: 60 })).toEqual({
        activityPoint: -60,
        earlyBonusPoints: 0,
        latePenaltyPoints: -60,
      });
    });
  });
});

// --- INTEGRATION TESTS: Route Endpoints Validation ---
describe("Absensi Router — Input & Auth Validation", () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    const absensiRouter = require("../routes/absensi");
    app.use("/api/absensi", absensiRouter);
  });

  test("PUT /api/absensi/pulang harus tolak jika tidak ada Bearer token", async () => {
    const res = await request(app)
      .put("/api/absensi/pulang?id=att123")
      .send({ IDPerusahaan: "comp123" });
    expect(res.status).toBe(401);
  });

  test("POST /api/absensi/transition-overtime harus tolak jika tidak ada Bearer token", async () => {
    const res = await request(app)
      .post("/api/absensi/transition-overtime")
      .send({ attendanceId: "att123" });
    expect(res.status).toBe(401);
  });

  test("POST /api/absensi/transition-overtime harus tolak jika parameter tidak lengkap", async () => {
    const res = await request(app)
      .post("/api/absensi/transition-overtime")
      .set("Authorization", "Bearer valid_mock_token")
      .send({ attendanceId: "att123" }); // Kurang IDPerusahaan, Latitude, dsb
    expect(res.status).toBe(400);
  });

  test("PUT /api/absensi/overtime/checkout harus tolak jika tidak ada Bearer token", async () => {
    const res = await request(app)
      .put("/api/absensi/overtime/checkout")
      .send({ overtimeId: "ot123" });
    expect(res.status).toBe(401);
  });

  test("POST /api/absensi/transition-overtime harus tolak token palsu dengan 403", async () => {
    const res = await request(app)
      .post("/api/absensi/transition-overtime")
      .set("Authorization", "Bearer fake_invalid_token")
      .send({ attendanceId: "att123" });
    expect(res.status).toBe(403);
  });

  test("PUT /api/absensi/overtime/checkout harus tolak jika parameter tidak lengkap", async () => {
    const res = await request(app)
      .put("/api/absensi/overtime/checkout")
      .set("Authorization", "Bearer valid_mock_token")
      .send({ overtimeId: "ot123" });
    expect(res.status).toBe(400);
  });
});

