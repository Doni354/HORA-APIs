/* eslint-disable */
const express = require("express");
const request = require("supertest");

// =========================================================
// IN-MEMORY FIRESTORE MOCK (Supports nested collections, doc(), set, update, get, getAll, runTransaction, where)
// =========================================================
const store = new Map(); // path -> object
let autoIdCounter = 1;

const clone = (val) => {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return new Date(val.getTime());
  if (val && typeof val.toDate === "function" && typeof val.toMillis === "function") {
    return val; // preserve MockTimestamp
  }
  if (val && val.__isIncrement) return val;
  if (Array.isArray(val)) return val.map(clone);
  if (typeof val === "object") {
    const out = {};
    for (const k of Object.keys(val)) out[k] = clone(val[k]);
    return out;
  }
  return val;
};

const applyMerge = (target, patch) => {
  const base = target ? clone(target) : {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && v.__isIncrement) {
      base[k] = Number(base[k] || 0) + v.delta;
    } else if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date) &&
      typeof v.toDate !== "function"
    ) {
      base[k] = applyMerge(base[k] || {}, v);
    } else {
      base[k] = clone(v);
    }
  }
  return base;
};

const makeDocRef = (path) => {
  const parts = path.split("/");
  const id = parts[parts.length - 1];
  return {
    id,
    path,
    collection: (sub) => makeColRef(`${path}/${sub}`),
    get: async () => {
      const data = store.get(path);
      return {
        id,
        ref: makeDocRef(path),
        exists: data !== undefined,
        data: () => (data !== undefined ? clone(data) : undefined),
      };
    },
    set: async (data, opts) => {
      if (opts && opts.merge) {
        store.set(path, applyMerge(store.get(path), data));
      } else {
        store.set(path, applyMerge({}, data));
      }
    },
    update: async (patch) => {
      const cur = store.get(path);
      if (!cur) throw new Error(`Doc not found: ${path}`);
      store.set(path, applyMerge(cur, patch));
    },
    delete: async () => {
      store.delete(path);
    },
  };
};

const makeQuery = (colPath, filters = []) => ({
  where: (field, op, val) => makeQuery(colPath, [...filters, { field, op, val }]),
  orderBy: () => makeQuery(colPath, filters),
  limit: () => makeQuery(colPath, filters),
  get: async () => {
    const prefix = `${colPath}/`;
    const docs = [];
    for (const [p, data] of store.entries()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes("/")) continue; // direct children only
      let match = true;
      for (const f of filters) {
        const v = data[f.field];
        if (f.op === "==" && v !== f.val) match = false;
        if (f.op === "in" && (!Array.isArray(f.val) || !f.val.includes(v))) match = false;
      }
      if (match) {
        const ref = makeDocRef(p);
        docs.push({ id: ref.id, ref, exists: true, data: () => clone(data) });
      }
    }
    return { empty: docs.length === 0, size: docs.length, docs };
  },
});

const makeColRef = (colPath) => ({
  doc: (id) => makeDocRef(`${colPath}/${id || `auto_${autoIdCounter++}`}`),
  add: async (data) => {
    const id = `auto_${autoIdCounter++}`;
    const ref = makeDocRef(`${colPath}/${id}`);
    await ref.set(data);
    return ref;
  },
  ...makeQuery(colPath, []),
});

const mockDb = {
  collection: (name) => makeColRef(name),
  getAll: async (...refs) => Promise.all(refs.map((r) => r.get())),
  runTransaction: async (fn) => {
    // Snapshot store for rollback on error
    const backup = new Map();
    for (const [k, v] of store.entries()) backup.set(k, clone(v));
    const txOps = [];
    const tx = {
      get: (ref) => ref.get(),
      set: (ref, data, opts) => txOps.push({ type: "set", ref, data, opts }),
      update: (ref, patch) => txOps.push({ type: "update", ref, patch }),
      delete: (ref) => txOps.push({ type: "delete", ref }),
    };
    try {
      const res = await fn(tx);
      for (const op of txOps) {
        if (op.type === "set") await op.ref.set(op.data, op.opts);
        if (op.type === "update") await op.ref.update(op.patch);
        if (op.type === "delete") await op.ref.delete();
      }
      return res;
    } catch (err) {
      store.clear();
      for (const [k, v] of backup.entries()) store.set(k, v);
      throw err;
    }
  },
};

// Mock Timestamp & FieldValue
class MockTimestamp {
  constructor(ms) {
    this._ms = ms;
  }
  toDate() {
    return new Date(this._ms);
  }
  toMillis() {
    return this._ms;
  }
  static now() {
    return new MockTimestamp(Date.now());
  }
  static fromDate(d) {
    return new MockTimestamp(d.getTime());
  }
  static fromMillis(ms) {
    return new MockTimestamp(ms);
  }
}

jest.mock("../config/firebase", () => ({ db: mockDb }));
jest.mock("firebase-admin/firestore", () => ({
  Timestamp: MockTimestamp,
  FieldValue: {
    increment: (delta) => ({ __isIncrement: true, delta }),
    arrayUnion: (...vals) => vals,
    arrayRemove: (...vals) => vals,
  },
}));
jest.mock("../helper/logCompanyActivity", () => ({
  logCompanyActivity: jest.fn().mockResolvedValue(true),
}));
jest.mock("../helper/notificationService", () => ({
  sendNotifications: jest.fn().mockResolvedValue(true),
}));

// Dynamic auth user mock controlled per request via `x-mock-user` header
jest.mock("../middleware/token", () => ({
  verifyToken: (req, res, next) => {
    const auth = req.headers.authorization || "";
    if (!auth.startsWith("Bearer ")) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const rawUser = req.headers["x-mock-user"];
    if (!rawUser) {
      return res.status(403).json({ message: "Token Invalid" });
    }
    req.user = JSON.parse(rawUser);
    return next();
  },
}));

const projectRouter = require("../routes/project");
const tugasRouter = require("../routes/tugas");
const { toPeriodMonth, signExportToken, verifyExportToken, sanitizeEmailKey } = require("../helper/authHelper");
const performanceService = require("../helper/performanceService");

const app = express();
app.use(express.json());
app.use("/api/projects", projectRouter);
app.use("/api/tugas", tugasRouter);

const COMPANY_ID = "comp_vorce";
const ADMIN_OWNER = { email: "admin@vorce.id", uid: "uid_admin", role: "admin", idCompany: COMPANY_ID, nama: "Admin Utama" };
const ADMIN_NON_PIC = { email: "admin2@vorce.id", uid: "uid_admin2", role: "admin", idCompany: COMPANY_ID, nama: "Admin Non PIC" };
const STAFF_PIC = { email: "pic@vorce.id", uid: "uid_pic", role: "staff", idCompany: COMPANY_ID, nama: "Staff PIC" };
const BUDI = { email: "budi@vorce.id", uid: "uid_budi", role: "staff", idCompany: COMPANY_ID, nama: "Budi Santoso" };
const SITI = { email: "siti@vorce.id", uid: "uid_siti", role: "staff", idCompany: COMPANY_ID, nama: "Siti Aminah" };
const OUTSIDER = { email: "other@other.id", uid: "uid_out", role: "admin", idCompany: "comp_lain", nama: "Outsider" };

const authHeaders = (user) => ({
  Authorization: "Bearer valid_token",
  "x-mock-user": JSON.stringify(user),
});

const seedBaseData = () => {
  store.clear();
  autoIdCounter = 1;

  const members = [ADMIN_OWNER, ADMIN_NON_PIC, STAFF_PIC, BUDI, SITI];
  for (const m of members) {
    store.set(`users/${m.email}`, {
      uid: m.uid,
      username: m.nama,
      alamatEmail: m.email,
      role: m.role,
      status: "active",
      idCompany: COMPANY_ID,
      photoURL: `https://cdn.vorce.id/${m.uid}.jpg`,
    });
    store.set(`companies/${COMPANY_ID}/employees/${m.email}`, {
      userEmail: m.email,
      role: m.role,
      status: "active",
    });
  }

  store.set(`companies/${COMPANY_ID}/files/file_evidence_1`, {
    fileName: "hasil_kerja.pdf",
    downloadUrl: "https://cdn.vorce.id/hasil_kerja.pdf",
    mimeType: "application/pdf",
    size: "1.2 MB",
  });
};

describe("Vorce V3 — Project, PIC, Task V3, Point Ledger & Performance", () => {
  beforeEach(() => {
    seedBaseData();
  });

  // =========================================================
  // 1. PROJECT MANAGEMENT & PIC AUTHORIZATION
  // =========================================================
  test("PRJ-01: Hanya Admin yang dapat membuat Project (Staff ditolak 403)", async () => {
    const res = await request(app)
      .post("/api/projects")
      .set(authHeaders(STAFF_PIC))
      .send({
        name: "Project Ilegal",
        maxPoint: 1000,
        maxBudget: 15000000,
        picEmails: [STAFF_PIC.email],
      });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ADMIN_ONLY");
  });

  test("PRJ-02: Admin dapat membuat Project (timeline opsional, status ongoing) & menunjuk Staff sebagai PIC", async () => {
    const res = await request(app)
      .post("/api/projects")
      .set(authHeaders(ADMIN_OWNER))
      .send({
        name: "Project Launch Q4",
        description: "Rilis fitur V3",
        maxPoint: 1000,
        maxBudget: 15000000,
        picEmails: [STAFF_PIC.email],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("ongoing");
    expect(res.body.data.startDate).toBeNull();
    expect(res.body.data.endDate).toBeNull();
    expect(res.body.data.picEmails).toEqual([STAFF_PIC.email]);
    expect(res.body.data.remainingPoint).toBe(1000);
    expect(res.body.data.remainingBudget).toBe(15000000);
  });

  // =========================================================
  // 2. TASK V3, PIC AUTH, MULTI-ASSIGNEE FULL POINT & HARD BLOCK
  // =========================================================
  test("TSK-01..06: End-to-End Lifecycle — Admin non-PIC ditolak, Staff PIC buat Task multi-assignee (Point penuh), 1-org submit, revisi wajib notes, extend deadline PIC-only, approve + individual adjustment + Hard Block + Point Ledger + Performance", async () => {
    // 1. Admin buat Project (maxPoint: 25, maxBudget: 5.000.000, PIC: STAFF_PIC saja)
    const projRes = await request(app)
      .post("/api/projects")
      .set(authHeaders(ADMIN_OWNER))
      .send({
        name: "Project Inti",
        maxPoint: 25,
        maxBudget: 5000000,
        picEmails: [STAFF_PIC.email],
      });
    const projectId = projRes.body.data.id;

    // 2. Admin NON-PIC mencoba buat Task -> HARUS DITOLAK 403 NOT_PROJECT_PIC!
    const adminNonPicCreate = await request(app)
      .post("/api/tugas/v3")
      .set(authHeaders(ADMIN_NON_PIC))
      .send({
        projectId,
        title: "Task dari Admin Non PIC",
        assignedTo: [BUDI.email],
        pointPerAssignee: 10,
        budget: 1000000,
        deadline: new Date(Date.now() + 86400000).toISOString(),
      });
    expect(adminNonPicCreate.status).toBe(403);
    expect(adminNonPicCreate.body.code).toBe("NOT_PROJECT_PIC");

    // 3. Hard Block: PIC mencoba alokasi melebihi maxPoint (15 x 2 = 30 > 25)
    const overPointCreate = await request(app)
      .post("/api/tugas/v3")
      .set(authHeaders(STAFF_PIC))
      .send({
        projectId,
        title: "Task Kebesaran",
        assignedTo: [BUDI.email, SITI.email],
        pointPerAssignee: 15,
        budget: 1000000,
        deadline: new Date(Date.now() + 86400000).toISOString(),
      });
    expect(overPointCreate.status).toBe(400);
    expect(overPointCreate.body.code).toBe("POINT_CEILING_EXCEEDED");

    // 4. Staff PIC buat Task A (bobot 10 x 2 orang = 20 Point, budget 2.000.000)
    const futureDeadline = new Date(Date.now() + 2 * 86400000).toISOString();
    const taskRes = await request(app)
      .post("/api/tugas/v3")
      .set(authHeaders(STAFF_PIC))
      .send({
        projectId,
        title: "Task A",
        description: "Kerjakan modul X",
        priority: "high",
        assignedTo: [BUDI.email, SITI.email],
        pointPerAssignee: 10,
        budget: 2000000,
        deadline: futureDeadline,
      });

    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.data.id;
    expect(taskRes.body.data.totalAllocatedPoint).toBe(20); // 10 x 2 (Point penuh, bukan 5-5!)
    expect(taskRes.body.projectBalance.allocatedPoint).toBe(20);
    expect(taskRes.body.projectBalance.awardedPoint).toBe(0);
    expect(taskRes.body.projectBalance.remainingPoint).toBe(5);

    // 5. Legacy endpoint /update-status harus menolak Task V3
    const legacyUpdateRes = await request(app)
      .post("/api/tugas/update-status")
      .set(authHeaders(BUDI))
      .send({ taskId, status: "Tunda" });
    expect(legacyUpdateRes.status).toBe(400);
    expect(legacyUpdateRes.body.code).toBe("USE_V3_ENDPOINT");

    // 6. Outsider / Non-assignee coba submit -> 403 NOT_ASSIGNEE
    const nonAssigneeSubmit = await request(app)
      .post(`/api/tugas/v3/${taskId}/submit`)
      .set(authHeaders(ADMIN_NON_PIC))
      .send({ notes: "Submit ilegal", fileIds: ["file_evidence_1"] });
    expect(nonAssigneeSubmit.status).toBe(403);
    expect(nonAssigneeSubmit.body.code).toBe("NOT_ASSIGNEE");

    // 7. Budi (1 orang wakil grup) melakukan submit sebelum deadline -> Tepat Waktu!
    const submitRes = await request(app)
      .post(`/api/tugas/v3/${taskId}/submit`)
      .set(authHeaders(BUDI))
      .send({ notes: "Sudah beres bareng Siti", fileIds: ["file_evidence_1"] });
    expect(submitRes.status).toBe(201);
    expect(submitRes.body.data.status).toBe("submitted");
    expect(submitRes.body.data.isLateAtSubmission).toBe(false);

    // 8. PIC minta revisi tanpa notes -> 400 NOTES_REQUIRED
    const revNoNotes = await request(app)
      .post(`/api/tugas/v3/${taskId}/request-revision`)
      .set(authHeaders(STAFF_PIC))
      .send({ revisionNotes: "" });
    expect(revNoNotes.status).toBe(400);
    expect(revNoNotes.body.code).toBe("NOTES_REQUIRED");

    // 9. PIC minta revisi dengan notes -> revision_requested
    const revOk = await request(app)
      .post(`/api/tugas/v3/${taskId}/request-revision`)
      .set(authHeaders(STAFF_PIC))
      .send({ revisionNotes: "Rapikan bagian header" });
    expect(revOk.status).toBe(200);
    expect(revOk.body.data.status).toBe("revision_requested");
    expect(revOk.body.data.revisionCount).toBe(1);

    // 10. Admin NON-PIC coba perpanjang deadline -> DITOLAK 403 NOT_PROJECT_PIC!
    const extendedDeadline = new Date(Date.now() + 5 * 86400000).toISOString();
    const adminExtend = await request(app)
      .post(`/api/tugas/v3/${taskId}/extend-deadline`)
      .set(authHeaders(ADMIN_NON_PIC))
      .send({ newDeadline: extendedDeadline, reason: "Tambah waktu" });
    expect(adminExtend.status).toBe(403);
    expect(adminExtend.body.code).toBe("NOT_PROJECT_PIC");

    // 11. Staff PIC memperpanjang deadline -> Sukses, initialDeadline tetap utuh!
    const picExtend = await request(app)
      .post(`/api/tugas/v3/${taskId}/extend-deadline`)
      .set(authHeaders(STAFF_PIC))
      .send({ newDeadline: extendedDeadline, reason: "Ada tambahan revisi minor" });
    expect(picExtend.status).toBe(200);
    expect(picExtend.body.data.deadlineExtensionCount).toBe(1);
    expect(picExtend.body.data.initialDeadline).toBe(futureDeadline);
    expect(picExtend.body.data.currentDeadline).toBe(extendedDeadline);

    // 12. Siti (anggota grup lainnya) mengirim ulang revisi -> submitted
    const resubmitRes = await request(app)
      .post(`/api/tugas/v3/${taskId}/submit`)
      .set(authHeaders(SITI))
      .send({ notes: "Revisi sudah beres", fileIds: ["file_evidence_1"] });
    expect(resubmitRes.status).toBe(201);
    expect(resubmitRes.body.data.cycleNumber).toBe(2);

    // 13. HARD BLOCK saat ACC: PIC coba kasih Budi +10 (total 30 > maxPoint 25) -> DITOLAK 400!
    const overApprove = await request(app)
      .post(`/api/tugas/v3/${taskId}/approve`)
      .set(authHeaders(STAFF_PIC))
      .send({
        adjustments: [{ email: BUDI.email, adjustmentPoint: 10, reason: "Bonus kebesaran" }],
      });
    expect(overApprove.status).toBe(400);
    expect(overApprove.body.code).toBe("POINT_CEILING_EXCEEDED");

    // 14. Adjustment tanpa alasan -> DITOLAK 400 ADJUSTMENT_REASON_REQUIRED
    const noReasonApprove = await request(app)
      .post(`/api/tugas/v3/${taskId}/approve`)
      .set(authHeaders(STAFF_PIC))
      .send({
        adjustments: [{ email: BUDI.email, adjustmentPoint: 2 }],
      });
    expect(noReasonApprove.status).toBe(400);
    expect(noReasonApprove.body.code).toBe("ADJUSTMENT_REASON_REQUIRED");

    // 15. Approval sukses: Budi +2 (12), Siti -1 (9) -> Total final = 21 <= 25
    const approveRes = await request(app)
      .post(`/api/tugas/v3/${taskId}/approve`)
      .set(authHeaders(STAFF_PIC))
      .send({
        adjustments: [
          { email: BUDI.email, adjustmentPoint: 2, reason: "Kontribusi ekstra" },
          { email: SITI.email, adjustmentPoint: -1, reason: "Kurang rapi sedikit" },
        ],
        approvalNotes: "Kerja bagus!",
      });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe("approved");
    expect(approveRes.body.data.totalFinalPoint).toBe(21);
    expect(approveRes.body.data.isLateSubmission).toBe(false);
    expect(approveRes.body.data.projectBalance.allocatedPoint).toBe(0);
    expect(approveRes.body.data.projectBalance.awardedPoint).toBe(21);
    expect(approveRes.body.data.projectBalance.remainingPoint).toBe(4);

    // 16. Verifikasi Point Ledger & Pre-Aggregated Performance (Budi = 12, Siti = 9)
    const periodMonth = approveRes.body.data.periodMonth;
    const budiMonthly = store.get(
      `companies/${COMPANY_ID}/performance_monthly/${periodMonth}_${sanitizeEmailKey(BUDI.email)}`
    );
    const sitiMonthly = store.get(
      `companies/${COMPANY_ID}/performance_monthly/${periodMonth}_${sanitizeEmailKey(SITI.email)}`
    );
    const budiProjPerf = store.get(
      `companies/${COMPANY_ID}/project_performance/${projectId}_${sanitizeEmailKey(BUDI.email)}`
    );

    expect(budiMonthly.taskPerformance.totalPoint).toBe(12);
    expect(budiMonthly.taskPerformance.completedTaskCount).toBe(1);
    expect(budiMonthly.taskPerformance.onTimeTaskCount).toBe(1);
    expect(sitiMonthly.taskPerformance.totalPoint).toBe(9);
    expect(budiProjPerf.totalPoint).toBe(12);

    // 17. Task yang sudah Approved bersifat FINAL (tidak bisa di-reopen / cancel / edit)
    const cancelApproved = await request(app)
      .post(`/api/tugas/v3/${taskId}/cancel`)
      .set(authHeaders(STAFF_PIC))
      .send({ reason: "Coba batalkan" });
    expect(cancelApproved.status).toBe(409);
    expect(cancelApproved.body.code).toBe("TASK_ALREADY_APPROVED");
  });

  // =========================================================
  // 3. PROJECT CASCADE CANCELLATION (Active Tasks Cancelled, Approved Tasks Intact)
  // =========================================================
  test("PRJ-03: Membatalkan Project otomatis cascade-cancel Task aktif & rilis plafon, namun Task Approved tetap utuh", async () => {
    const projRes = await request(app)
      .post("/api/projects")
      .set(authHeaders(ADMIN_OWNER))
      .send({
        name: "Project Cascade Test",
        maxPoint: 100,
        maxBudget: 10000000,
        picEmails: [STAFF_PIC.email],
      });
    const projectId = projRes.body.data.id;

    // Task 1: Diselesaikan (Approved -> 10 Point)
    const t1 = await request(app)
      .post("/api/tugas/v3")
      .set(authHeaders(STAFF_PIC))
      .send({
        projectId,
        title: "Task Selesai",
        assignedTo: [BUDI.email],
        pointPerAssignee: 10,
        budget: 1000000,
        deadline: new Date(Date.now() + 86400000).toISOString(),
      });
    await request(app)
      .post(`/api/tugas/v3/${t1.body.data.id}/submit`)
      .set(authHeaders(BUDI))
      .send({ notes: "Done" });
    await request(app)
      .post(`/api/tugas/v3/${t1.body.data.id}/approve`)
      .set(authHeaders(STAFF_PIC))
      .send({});

    // Task 2: Masih aktif (in_progress -> 30 Point, budget 3jt)
    const t2 = await request(app)
      .post("/api/tugas/v3")
      .set(authHeaders(STAFF_PIC))
      .send({
        projectId,
        title: "Task Aktif",
        assignedTo: [SITI.email],
        pointPerAssignee: 30,
        budget: 3000000,
        deadline: new Date(Date.now() + 86400000).toISOString(),
      });

    // Admin cancel Project
    const cancelProj = await request(app)
      .post(`/api/projects/${projectId}/status`)
      .set(authHeaders(ADMIN_OWNER))
      .send({ status: "cancelled", reason: "Proyek dihentikan klien" });

    expect(cancelProj.status).toBe(200);
    expect(cancelProj.body.cascadeSummary.cancelledTaskCount).toBe(1);
    expect(cancelProj.body.cascadeSummary.releasedPoint).toBe(30);
    expect(cancelProj.body.cascadeSummary.releasedBudget).toBe(3000000);
    expect(cancelProj.body.data.allocatedPoint).toBe(0);
    expect(cancelProj.body.data.awardedPoint).toBe(10); // Task 1 yg sudah ACC tetap utuh!

    // Verifikasi status dokumen task
    expect(store.get(`companies/${COMPANY_ID}/tasks/${t1.body.data.id}`).status).toBe("approved");
    expect(store.get(`companies/${COMPANY_ID}/tasks/${t2.body.data.id}`).status).toBe("cancelled");
  });

  // =========================================================
  // 4. PERFORMANCE SEPARATION, TIMEZONE WIB, & SIGNED EXPORT TOKEN
  // =========================================================
  test("PRF-02..03: Timezone WIB periodMonth, Attendance & Overtime stats TIDAK menambah Point", async () => {
    // 30 Nov 2026 18:00 UTC = 1 Des 2026 01:00 WIB -> harus masuk "2026-12"!
    expect(toPeriodMonth(new Date("2026-11-30T18:00:00Z"), "Asia/Jakarta")).toBe("2026-12");

    await performanceService.recordAttendanceCheckIn({
      companyId: COMPANY_ID,
      employeeEmail: BUDI.email,
      employeeName: BUDI.nama,
      timestamp: MockTimestamp.fromDate(new Date("2026-12-01T01:00:00Z")),
      isLate: true,
      lateMinutes: 60,
      isEarly: false,
      earlyMinutes: 0,
      activityPoint: -60,
      earlyBonusPoints: 0,
      latePenaltyPoints: -60,
    });

    await performanceService.recordAttendanceCheckIn({
      companyId: COMPANY_ID,
      employeeEmail: BUDI.email,
      employeeName: BUDI.nama,
      timestamp: MockTimestamp.fromDate(new Date("2026-12-02T00:15:00Z")),
      isLate: false,
      lateMinutes: 0,
      isEarly: true,
      earlyMinutes: 45,
      activityPoint: 30, // capped at +30
      earlyBonusPoints: 30,
      latePenaltyPoints: 0,
    });

    await performanceService.recordOvertimeCompletion({
      companyId: COMPANY_ID,
      employeeEmail: BUDI.email,
      employeeName: BUDI.nama,
      startTimestamp: MockTimestamp.fromDate(new Date("2026-12-01T10:00:00Z")),
      actualDurationMinutes: 240,
      recognizedDurationMinutes: 180,
      isForgotCheckout: false,
    });

    const summary = store.get(
      `companies/${COMPANY_ID}/performance_monthly/2026-12_${sanitizeEmailKey(BUDI.email)}`
    );
    expect(summary.attendanceStats.totalPresent).toBe(2);
    expect(summary.attendanceStats.lateCount).toBe(1);
    expect(summary.attendanceStats.totalLateMinutes).toBe(60);
    expect(summary.attendanceStats.earlyArrivalCount).toBe(1);
    expect(summary.attendanceStats.activityPoints).toBe(-30); // -60 + 30 = -30
    expect(summary.attendanceStats.earlyBonusPoints).toBe(30);
    expect(summary.attendanceStats.latePenaltyPoints).toBe(-60);
    expect(summary.overtimeStats.totalSessions).toBe(1);
    expect(summary.overtimeStats.totalActualMinutes).toBe(240);
    expect(summary.overtimeStats.totalRecognizedMinutes).toBe(180);
    // TIDAK ADA Point dari absensi atau lembur masuk ke taskPerformance!
    expect(summary.taskPerformance).toBeUndefined();
  });

  test("SEC-01: Cross-company access ditolak 403 & Signed Export Token 24h bekerja akurat", async () => {
    const crossRes = await request(app)
      .post("/api/projects")
      .set(authHeaders(OUTSIDER))
      .send({
        companyId: COMPANY_ID,
        name: "Hack Project",
        maxPoint: 100,
        maxBudget: 100,
        picEmails: [BUDI.email],
      });
    expect(crossRes.status).toBe(403);
    expect(crossRes.body.code).toBe("CROSS_COMPANY_FORBIDDEN");

    const tok = signExportToken({ idperusahaan: COMPANY_ID, type: "kehadiran" }, "24h");
    const decoded = verifyExportToken(tok);
    expect(decoded.idperusahaan).toBe(COMPANY_ID);
    expect(decoded.type).toBe("kehadiran");
    expect(() => verifyExportToken("token_palsu")).toThrow();
  });
});

