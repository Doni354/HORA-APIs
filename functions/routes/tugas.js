/* eslint-disable */
const express = require("express");
const router = express.Router();
const { db } = require("../config/firebase");
const { verifyToken } = require("../middleware/token");
const { Timestamp, FieldValue } = require("firebase-admin/firestore");
// Sesuaikan path ini dengan struktur folder kamu
const { logCompanyActivity } = require("../helper/logCompanyActivity");
const {
  resolveCompanyContext,
  normalizeEmail,
  HttpError,
} = require("../helper/authHelper");
const taskV3Service = require("../helper/taskV3Service");

const handleV3Error = (res, err, fallbackMsg) => {
  if (err instanceof HttpError || err.status) {
    return res.status(err.status || 400).json({
      success: false,
      code: err.code || "REQUEST_ERROR",
      message: err.message,
    });
  }
  console.error(`[Task V3 Error] ${fallbackMsg}:`, err);
  return res.status(500).json({
    success: false,
    code: "INTERNAL_ERROR",
    message: fallbackMsg,
    error: err.message,
  });
};

// ---------------------------------------------------------
// HELPER INTERNAL: Prepare Attachment Object
// ---------------------------------------------------------
const prepareAttachment = async (idCompany, text, fileId, user) => {
  let fileData = null;

  if (fileId) {
    const fileDoc = await db
      .collection("companies")
      .doc(idCompany)
      .collection("files")
      .doc(fileId)
      .get();

    if (fileDoc.exists) {
      const rawFile = fileDoc.data();
      fileData = {
        fileId: fileId,
        fileName: rawFile.fileName,
        fileUrl: rawFile.downloadUrl,
        mimeType: rawFile.mimeType,
        size: rawFile.size,
      };
    }
  }

  if (!text && !fileData) return null;

  const attachmentId = db.collection("_").doc().id;

  return {
    id: attachmentId,
    type: fileData ? "file" : "text",
    text: text || "",
    ...(fileData && { file: fileData }),
    senderEmail: user.email,
    senderName: user.username || user.nama || "User",
    senderRole: user.role,
    createdAt: Timestamp.now(),
  };
};

// ---------------------------------------------------------
// GET /list - Get All Tasks (Modified for Multi-Assign)
// ---------------------------------------------------------
router.get("/list", verifyToken, async (req, res) => {
  try {
    const { idCompany, role, email } = req.user;
    const normalizedEmail = normalizeEmail(email);

    let query = db
      .collection("companies")
      .doc(idCompany)
      .collection("tasks")
      .orderBy("updatedAt", "desc");

    const snapshot = await query.get();

    if (snapshot.empty) {
      return res.status(200).json({ message: "Tidak ada tugas.", data: [] });
    }

    const now = new Date();

    // Phase 0 Hardening: Non-admin hanya melihat tugas yang assigned ke dirinya (atau yang dibuatnya sbg PIC)
    const filteredDocs = snapshot.docs.filter((doc) => {
      if (role === "admin") return true;
      const d = doc.data();
      const assignedArr = Array.isArray(d.assignedTo)
        ? d.assignedTo.map(normalizeEmail)
        : d.assignedTo
        ? [normalizeEmail(d.assignedTo)]
        : [];
      return (
        assignedArr.includes(normalizedEmail) ||
        normalizeEmail(d.picEmail || "") === normalizedEmail ||
        normalizeEmail(d.createdBy || "") === normalizedEmail
      );
    });

    const tasks = filteredDocs.map((doc) => {
      const data = doc.data();

      // LOGIKA OVERDUE (Untuk V3 gunakan isLateSubmission berbasis waktu submission; untuk legacy tetap kompatibel)
      let isOverdue = false;
      let daysOverdue = 0;

      if (data.schemaVersion === 3) {
        const deadlineTs = data.currentDeadline || data.deadline;
        if (data.status === "approved" || data.status === "submitted") {
          isOverdue = Boolean(data.isLateSubmission);
        } else if (deadlineTs && data.status !== "cancelled") {
          const deadlineDate = deadlineTs.toDate();
          if (now > deadlineDate) {
            isOverdue = true;
            daysOverdue = Math.ceil((now - deadlineDate) / (1000 * 60 * 60 * 24));
          }
        }
      } else {
        let compareTime = now;
        if (data.deadline) {
          const deadlineDate = data.deadline.toDate();

          if (data.status === "Selesai") {
            compareTime = data.finishedAt
              ? data.finishedAt.toDate()
              : data.updatedAt
              ? data.updatedAt.toDate()
              : now;
          }

          if (compareTime > deadlineDate) {
            isOverdue = true;
            const diffTime = Math.abs(compareTime - deadlineDate);
            daysOverdue = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
          }
        }
      }

      const deadlineTs = data.currentDeadline || data.deadline;

      return {
        id: doc.id,
        ...data,
        isOverdue: isOverdue,
        overdueInfo: isOverdue
          ? daysOverdue > 0
            ? `Terlambat ${daysOverdue} hari`
            : "Terlambat pengumpulan"
          : null,
        createdAt: data.createdAt?.toDate().toISOString(),
        updatedAt: data.updatedAt?.toDate().toISOString(),
        finishedAt:
          data.approvedAt?.toDate().toISOString() ||
          data.finishedAt?.toDate().toISOString() ||
          null,
        deadline: deadlineTs?.toDate().toISOString() || null,
      };
    });

    return res.status(200).json({
      message: "Data tugas berhasil diambil.",
      data: tasks,
    });
  } catch (error) {
    console.error("Error Get List Task:", error);
    return res
      .status(500)
      .json({ message: "Server Error", error: error.message });
  }
});

// ---------------------------------------------------------
// POST /create - Create New Task (Modified for Multi-Assign)
// ---------------------------------------------------------
router.post("/create", verifyToken, async (req, res) => {
  try {
    if (!req.user || req.user.role !== "admin") {
      return res.status(403).json({
        message: "Akses ditolak. Hanya Admin yang dapat membuat tugas.",
      });
    }

    // PERUBAHAN 2: assignedTo diharapkan berupa Array of Emails ["a@mail.com", "b@mail.com"]
    // Jika frontend mengirim string single, kita ubah jadi array.
    let { assignedTo, description, deadline } = req.body;
    const { idCompany, email: adminEmail, nama: adminName } = req.user;

    if (!assignedTo || !description) {
      return res.status(400).json({
        message: "AssignedTo (List Email User) dan Description wajib diisi.",
      });
    }

    // Handle jika user mengirim string (single user) untuk backward compatibility
    if (!Array.isArray(assignedTo)) {
      assignedTo = [assignedTo];
    }

    // 1. Validasi Deadline
    let deadlineTimestamp = null;
    if (deadline) {
      const dateCheck = new Date(deadline);
      if (isNaN(dateCheck.getTime())) {
        return res
          .status(400)
          .json({ message: "Format deadline tidak valid. Gunakan ISO 8601." });
      }
      deadlineTimestamp = Timestamp.fromDate(dateCheck);
    }

    // 2. Validasi & Fetch Multiple Users
    const targetEmails = [];
    const targetNames = [];
    const targetPhotos = [];

    // Kita loop semua email yang dikirim
    for (const targetEmail of assignedTo) {
      const targetUserRef = db.collection("users").doc(targetEmail);
      const targetUserDoc = await targetUserRef.get();

      if (targetUserDoc.exists) {
        const userData = targetUserDoc.data();
        // Pastikan user ada di perusahaan yang sama
        if (userData.idCompany === idCompany) {
          targetEmails.push(targetEmail); // Masukkan ke Array Email
          targetNames.push(userData.username || userData.nama || targetEmail); // Masukkan ke Array Nama
          targetPhotos.push(userData.photoURL || null); // Masukkan ke Array Foto
        }
      }
    }

    if (targetEmails.length === 0) {
      return res.status(404).json({
        message: "Tidak ada user valid yang ditemukan dalam list assignedTo.",
      });
    }

    // 3. Buat Object Tugas dengan Array
    const newTask = {
      companyId: idCompany,
      assignedTo: targetEmails, // Array of Strings
      assignedToName: targetNames, // Array of Strings
      assignedToPhoto: targetPhotos, // Array of Strings/Null
      createdBy: adminEmail,
      description: description,
      status: "Proses",
      statusCode: 1,
      attachments: [],

      deadline: deadlineTimestamp,
      finishedAt: null,

      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    };

    const docRef = await db
      .collection("companies")
      .doc(idCompany)
      .collection("tasks")
      .add(newTask);

    // 4. LOG AKTIVITAS (Join nama user jika banyak)
    const targetNamesString = targetNames.join(", ");

    await logCompanyActivity(idCompany, {
      actorEmail: adminEmail,
      actorName: adminName || "Admin",
      target: docRef.id, // Target log sebaiknya ID Task atau representasi string
      action: "CREATE_TASK",
      description: `Membuat tugas untuk: ${targetNamesString}`,
    });

    return res.status(201).json({
      message: `Tugas berhasil dibuat untuk ${targetEmails.length} orang.`,
      taskId: docRef.id,
      data: {
        id: docRef.id,
        ...newTask,
        createdAt: new Date().toISOString(),
        deadline: deadline ? deadlineTimestamp.toDate().toISOString() : null,
      },
    });
  } catch (error) {
    console.error("Error Create Task:", error);
    return res
      .status(500)
      .json({ message: "Server Error", error: error.message });
  }
});

// ---------------------------------------------------------
// POST /add-attachment (Tidak ada perubahan logika inti)
// ---------------------------------------------------------
router.post("/add-attachment", verifyToken, async (req, res) => {
  try {
    const { taskId, text, fileId } = req.body;
    const { idCompany, email, nama } = req.user;

    if (!taskId)
      return res.status(400).json({ message: "Task ID wajib diisi." });
    if (!text && !fileId)
      return res.status(400).json({ message: "Isi text atau fileId." });

    const taskRef = db
      .collection("companies")
      .doc(idCompany)
      .collection("tasks")
      .doc(taskId);

    const taskDoc = await taskRef.get();
    if (!taskDoc.exists) {
      return res.status(404).json({ message: "Tugas tidak ditemukan." });
    }

    const taskData = taskDoc.data();

    // Proteksi Task V3: wajib pakai endpoint /v3/:taskId/submit
    if (taskData.schemaVersion === 3) {
      return res.status(400).json({
        code: "USE_V3_ENDPOINT",
        message: "Task V3 menggunakan endpoint POST /api/tugas/v3/:taskId/submit untuk mengirim bukti pekerjaan.",
      });
    }

    // Phase 0 Hardening: hanya Admin atau assignee terdaftar yg boleh add attachment
    if (req.user.role !== "admin") {
      const assignedArr = Array.isArray(taskData.assignedTo)
        ? taskData.assignedTo.map(normalizeEmail)
        : taskData.assignedTo
        ? [normalizeEmail(taskData.assignedTo)]
        : [];
      if (!assignedArr.includes(normalizeEmail(email))) {
        return res.status(403).json({
          code: "NOT_ASSIGNEE",
          message: "Akses ditolak. Anda tidak ditugaskan pada tugas ini.",
        });
      }
    }

    const newAttachment = await prepareAttachment(
      idCompany,
      text,
      fileId,
      req.user
    );

    if (!newAttachment) {
      return res
        .status(400)
        .json({ message: "File tidak ditemukan atau input kosong." });
    }

    await taskRef.update({
      attachments: FieldValue.arrayUnion(newAttachment),
      updatedAt: Timestamp.now(),
    });

    await logCompanyActivity(idCompany, {
      actorEmail: email,
      actorName: nama || "User",
      target: taskId,
      action: "ADD_ATTACHMENT",
      description: `Menambahkan attachment pada tugas.`,
    });

    return res.status(200).json({
      message: "Attachment berhasil ditambahkan.",
      data: {
        ...newAttachment,
        createdAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Error Add Attachment:", error);
    return res
      .status(500)
      .json({ message: "Server Error", error: error.message });
  }
});

// ---------------------------------------------------------
// POST /update-status (Perlu update validasi akses)
// ---------------------------------------------------------
router.post("/update-status", verifyToken, async (req, res) => {
  try {
    const { taskId, status, text, fileId } = req.body;
    const { idCompany, email, role, nama } = req.user;

    const statusMap = {
      Proses: 1,
      Tunda: 2,
      Selesai: 3,
    };

    if (!taskId || !status || !statusMap[status]) {
      return res.status(400).json({
        message:
          "Task ID dan Status (Proses, Tunda, Selesai) valid wajib diisi.",
      });
    }

    const taskRef = db
      .collection("companies")
      .doc(idCompany)
      .collection("tasks")
      .doc(taskId);

    const taskDoc = await taskRef.get();
    if (!taskDoc.exists) {
      return res.status(404).json({ message: "Tugas tidak ditemukan." });
    }

    const taskData = taskDoc.data();

    // Proteksi Task V3: wajib gunakan endpoint lifecycle V3
    if (taskData.schemaVersion === 3) {
      return res.status(400).json({
        code: "USE_V3_ENDPOINT",
        message: "Task V3 tidak menggunakan /update-status legacy. Gunakan endpoint /api/tugas/v3/:taskId/(submit|request-revision|approve|cancel).",
      });
    }

    const currentStatus = taskData.status;

    // VALIDASI AKSES: Cek apakah user yang request ada di list assignedTo
    // Jika user BUKAN admin, dan emailnya TIDAK ADA di array assignedTo, tolak.
    if (role !== "admin") {
      // Handle kompatibilitas data lama (string) vs data baru (array)
      const assignedToArray = Array.isArray(taskData.assignedTo)
        ? taskData.assignedTo
        : [taskData.assignedTo];

      if (!assignedToArray.includes(email)) {
        return res
          .status(403)
          .json({ message: "Anda tidak ditugaskan untuk tugas ini." });
      }
    }

    // VALIDASI LOGIKA STATUS
    if (currentStatus === "Proses" && status === "Tunda") {
      // OK
    } else if (currentStatus === "Tunda" && status === "Proses") {
      if (role !== "admin") {
        return res
          .status(403)
          .json({
            message:
              "Hanya Admin yang dapat mengembalikan status ke Proses (Revisi).",
          });
      }
    } else if (currentStatus === "Tunda" && status === "Selesai") {
      if (role !== "admin") {
        return res
          .status(403)
          .json({ message: "Hanya Admin yang dapat menyelesaikan tugas." });
      }
    } else if (currentStatus === status) {
      // OK
    } else {
      if (role !== "admin" && status === "Selesai") {
        return res
          .status(403)
          .json({
            message:
              "Staff harus mengubah status ke Tunda (Review) terlebih dahulu.",
          });
      }
    }

    const updateData = {
      status: status,
      statusCode: statusMap[status],
      updatedAt: Timestamp.now(),
      finishedAt: status === "Selesai" ? Timestamp.now() : null,
    };

    let newAttachment = null;
    if (text || fileId) {
      newAttachment = await prepareAttachment(
        idCompany,
        text,
        fileId,
        req.user
      );
      if (newAttachment) {
        updateData.attachments = FieldValue.arrayUnion(newAttachment);
      }
    }

    await taskRef.update(updateData);

    await logCompanyActivity(idCompany, {
      actorEmail: email,
      actorName: nama || "User",
      target: taskId,
      action: "UPDATE_STATUS_TASK",
      description: `Mengubah status dari ${currentStatus} ke ${status}.`,
    });

    return res.status(200).json({
      message: `Status berhasil diubah ke ${status}.`,
      data: {
        taskId,
        status,
        statusCode: statusMap[status],
        finishedAt: updateData.finishedAt
          ? updateData.finishedAt.toDate().toISOString()
          : null,
        addedAttachment: newAttachment,
      },
    });
  } catch (error) {
    console.error("Error Update Status:", error);
    return res
      .status(500)
      .json({ message: "Server Error", error: error.message });
  }
});

// ---------------------------------------------------------
// DELETE /delete/:taskId - Delete Task (Admin Only)
// ---------------------------------------------------------
router.delete("/delete/:taskId", verifyToken, async (req, res) => {
  try {
    const { taskId } = req.params;
    const { idCompany, role, email, nama } = req.user;

    // 1. Validasi Role: Hanya Admin yang bisa menghapus
    if (role !== "admin") {
      return res.status(403).json({
        message: "Akses ditolak. Hanya Admin yang dapat menghapus tugas.",
      });
    }

    if (!taskId) {
      return res.status(400).json({ message: "Task ID wajib disertakan." });
    }

    // 2. Referensi Dokumen di Subcollection 'tasks'
    const taskRef = db
      .collection("companies")
      .doc(idCompany)
      .collection("tasks")
      .doc(taskId);

    const taskDoc = await taskRef.get();

    // 3. Cek Eksistensi
    if (!taskDoc.exists) {
      return res.status(404).json({ message: "Tugas tidak ditemukan." });
    }

    const taskData = taskDoc.data();

    // Proteksi Task V3: tidak boleh hard delete agar histori & plafon Project tetap konsisten
    if (taskData.schemaVersion === 3) {
      return res.status(400).json({
        code: "USE_V3_CANCEL",
        message: "Task V3 tidak dapat dihapus permanen. Gunakan POST /api/tugas/v3/:taskId/cancel oleh PIC Project.",
      });
    }

    // 4. Eksekusi Hapus
    await taskRef.delete();

    // 5. Log Aktivitas Penghapusan
    await logCompanyActivity(idCompany, {
      actorEmail: email,
      actorName: nama || "Admin",
      target: taskId,
      action: "DELETE_TASK",
      description: `Menghapus tugas dengan deskripsi: "${
        taskData.description || "Tanpa deskripsi"
      }"`,
    });

    return res.status(200).json({
      message: "Tugas berhasil dihapus secara permanen.",
    });
  } catch (error) {
    console.error("Error Delete Task:", error);
    return res.status(500).json({
      message: "Terjadi kesalahan pada server saat menghapus tugas.",
      error: error.message,
    });
  }
});

// =========================================================
// VORCE V3 — PROJECT-BASED TASK MANAGEMENT ENDPOINTS
// Seluruh operasi baca dilakukan FE via Direct Firestore Read.
// Seluruh mutasi di bawah divalidasi berbasis PIC Project / Assignee.
// =========================================================

// POST /api/tugas/v3 - Create Task V3 (PIC Project ONLY)
router.post("/v3", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.createTaskV3({
      req,
      companyId,
      payload: req.body,
    });
    return res.status(201).json({
      success: true,
      message: "Task V3 berhasil dibuat.",
      data: result.task,
      projectBalance: result.projectBalance,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal membuat Task V3.");
  }
});

// PATCH /api/tugas/v3/:taskId - Update Task V3 / Assignees / Point / Budget (PIC Project ONLY)
router.patch("/v3/:taskId", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.updateTaskV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(200).json({
      success: true,
      message: "Task V3 berhasil diperbarui.",
      data: result.task,
      projectBalance: result.projectBalance,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal memperbarui Task V3.");
  }
});

// POST /api/tugas/v3/:taskId/submit - Submit / Resubmit Evidence (Assignee ONLY, 1 org wakil grup)
router.post("/v3/:taskId/submit", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.submitTaskV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(201).json({
      success: true,
      message: "Hasil tugas berhasil dikirim untuk direview PIC.",
      data: result,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal mengirim hasil tugas.");
  }
});

// POST /api/tugas/v3/:taskId/request-revision - Request Revision (PIC Project ONLY, wajib notes)
router.post("/v3/:taskId/request-revision", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.requestRevisionV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(200).json({
      success: true,
      message: "Permintaan revisi berhasil dikirim ke pekerja.",
      data: result,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal meminta revisi tugas.");
  }
});

// POST /api/tugas/v3/:taskId/extend-deadline - Extend Deadline (PIC Project ONLY, Admin non-PIC ditolak)
router.post("/v3/:taskId/extend-deadline", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.extendDeadlineV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(200).json({
      success: true,
      message: "Deadline tugas berhasil diperpanjang.",
      data: result,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal memperpanjang deadline tugas.");
  }
});

// POST /api/tugas/v3/:taskId/approve - Approve & Individual Point Adjustment (PIC Project ONLY)
router.post("/v3/:taskId/approve", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.approveTaskV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(200).json({
      success: true,
      message: "Tugas berhasil disetujui dan Point telah dicatat ke Performance.",
      data: result,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal menyetujui tugas.");
  }
});

// POST /api/tugas/v3/:taskId/cancel - Cancel Task & Release Plafon (PIC Project ONLY)
router.post("/v3/:taskId/cancel", verifyToken, async (req, res) => {
  try {
    const companyId = resolveCompanyContext(req);
    const result = await taskV3Service.cancelTaskV3({
      req,
      companyId,
      taskId: req.params.taskId,
      payload: req.body,
    });
    return res.status(200).json({
      success: true,
      message: "Tugas berhasil dibatalkan dan alokasi plafon dikembalikan ke Project.",
      data: result,
    });
  } catch (err) {
    return handleV3Error(res, err, "Gagal membatalkan tugas.");
  }
});

module.exports = router;
