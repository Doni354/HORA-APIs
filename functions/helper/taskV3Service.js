/* eslint-disable */
const { Timestamp } = require("firebase-admin/firestore");
const { db } = require("../config/firebase");
const {
  HttpError,
  sanitizeEmailKey,
  normalizeEmail,
  assertProjectPic,
} = require("./authHelper");
const { resolveActiveCompanyMembers } = require("./projectService");
const { applyTaskApprovalToPerformance } = require("./performanceService");
const { logCompanyActivity } = require("./logCompanyActivity");
const { sendNotifications } = require("./notificationService");

const VALID_PRIORITIES = ["low", "medium", "high", "urgent"];

/**
 * Resolve uploaded file metadata from `companies/{companyId}/files/{fileId}` in batch
 */
const resolveCompanyFiles = async (companyId, fileIds = []) => {
  const uniqueIds = [
    ...new Set((Array.isArray(fileIds) ? fileIds : []).filter(Boolean).map(String)),
  ];
  if (uniqueIds.length === 0) return [];

  const refs = uniqueIds.map((id) =>
    db.collection("companies").doc(companyId).collection("files").doc(id)
  );
  let snaps = [];
  try {
    snaps = await db.getAll(...refs);
  } catch (err) {
    snaps = await Promise.all(refs.map((r) => r.get()));
  }

  const files = [];
  const missingIds = [];

  for (let i = 0; i < uniqueIds.length; i++) {
    const snap = snaps[i];
    if (!snap || !snap.exists) {
      missingIds.push(uniqueIds[i]);
      continue;
    }
    const raw = snap.data();
    files.push({
      fileId: uniqueIds[i],
      fileName: raw.fileName || "file",
      fileUrl: raw.downloadUrl || raw.fileUrl || "",
      mimeType: raw.mimeType || "application/octet-stream",
      size: raw.size || null,
    });
  }

  if (missingIds.length > 0) {
    throw new HttpError(
      404,
      `File tidak ditemukan di database perusahaan: ${missingIds.join(", ")}`,
      "FILE_NOT_FOUND"
    );
  }

  return files;
};

/**
 * Format Task V3 response with ISO timestamps
 */
const formatTaskV3Response = (id, data) => ({
  id,
  ...data,
  startDate: data.startDate?.toDate ? data.startDate.toDate().toISOString() : null,
  initialDeadline: data.initialDeadline?.toDate
    ? data.initialDeadline.toDate().toISOString()
    : null,
  currentDeadline: data.currentDeadline?.toDate
    ? data.currentDeadline.toDate().toISOString()
    : null,
  firstSubmittedAt: data.firstSubmittedAt?.toDate
    ? data.firstSubmittedAt.toDate().toISOString()
    : null,
  lastSubmittedAt: data.lastSubmittedAt?.toDate
    ? data.lastSubmittedAt.toDate().toISOString()
    : null,
  approvedAt: data.approvedAt?.toDate ? data.approvedAt.toDate().toISOString() : null,
  cancelledAt: data.cancelledAt?.toDate ? data.cancelledAt.toDate().toISOString() : null,
  createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
  updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : null,
});

const buildProjectBalanceSummary = (proj) => {
  const maxPoint = Number(proj.maxPoint || 0);
  const allocatedPoint = Number(proj.allocatedPoint || 0);
  const awardedPoint = Number(proj.awardedPoint || 0);
  const maxBudget = Number(proj.maxBudget || 0);
  const allocatedBudget = Number(proj.allocatedBudget || 0);
  return {
    maxPoint,
    allocatedPoint,
    awardedPoint,
    remainingPoint: Math.max(0, maxPoint - allocatedPoint - awardedPoint),
    maxBudget,
    allocatedBudget,
    remainingBudget: Math.max(0, maxBudget - allocatedBudget),
  };
};

/**
 * 1. CREATE TASK V3 (PIC Project ONLY)
 */
const createTaskV3 = async ({ req, companyId, payload }) => {
  const {
    projectId,
    title,
    description = "",
    priority = "medium",
    assignedTo,
    pointPerAssignee,
    budget = 0,
    startDate = null,
    deadline,
  } = payload || {};

  if (!projectId) throw new HttpError(400, "projectId wajib diisi.", "MISSING_PROJECT_ID");
  if (!title || !String(title).trim()) {
    throw new HttpError(400, "title tugas wajib diisi.", "MISSING_TITLE");
  }
  if (!VALID_PRIORITIES.includes(priority)) {
    throw new HttpError(
      400,
      `priority tidak valid. Pilihan: ${VALID_PRIORITIES.join(", ")}.`,
      "INVALID_PRIORITY"
    );
  }
  if (!Array.isArray(assignedTo) || assignedTo.length === 0) {
    throw new HttpError(400, "assignedTo minimal berisi 1 email pekerja aktif.", "MISSING_ASSIGNEES");
  }
  const numPoint = Number(pointPerAssignee);
  if (pointPerAssignee === undefined || pointPerAssignee === null || isNaN(numPoint) || numPoint < 0) {
    throw new HttpError(400, "pointPerAssignee wajib berupa angka >= 0.", "INVALID_POINT");
  }
  const numBudget = Number(budget);
  if (isNaN(numBudget) || numBudget < 0) {
    throw new HttpError(400, "budget wajib berupa angka >= 0.", "INVALID_BUDGET");
  }
  if (!deadline) {
    throw new HttpError(400, "deadline wajib diisi (ISO 8601).", "MISSING_DEADLINE");
  }
  const deadlineDate = new Date(deadline);
  if (isNaN(deadlineDate.getTime())) {
    throw new HttpError(400, "Format deadline tidak valid (gunakan ISO 8601).", "INVALID_DEADLINE");
  }
  let startTs = null;
  if (startDate) {
    const startObj = new Date(startDate);
    if (isNaN(startObj.getTime())) {
      throw new HttpError(400, "Format startDate tidak valid (gunakan ISO 8601).", "INVALID_START_DATE");
    }
    startTs = Timestamp.fromDate(startObj);
  }

  // Resolve active assignees in batch
  const validAssignees = await resolveActiveCompanyMembers(companyId, assignedTo);
  const totalAllocatedPoint = numPoint * validAssignees.length; // Point penuh per pekerja!
  const deadlineTs = Timestamp.fromDate(deadlineDate);
  const now = Timestamp.now();
  const actorEmail = normalizeEmail(req.user.email);

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc();

  const { taskData, projectBalance } = await db.runTransaction(async (transaction) => {
    const { projectRef, projectData } = await assertProjectPic(
      req,
      companyId,
      projectId,
      transaction
    );

    if (projectData.status !== "ongoing") {
      throw new HttpError(
        409,
        `Tidak dapat membuat Task karena Project berstatus '${projectData.status}'.`,
        "PROJECT_NOT_ONGOING"
      );
    }

    const curAllocPoint = Number(projectData.allocatedPoint || 0);
    const curAwardPoint = Number(projectData.awardedPoint || 0);
    const maxPoint = Number(projectData.maxPoint || 0);

    // HARD BLOCK POINT CEILING
    if (curAllocPoint + curAwardPoint + totalAllocatedPoint > maxPoint) {
      const remaining = Math.max(0, maxPoint - curAllocPoint - curAwardPoint);
      throw new HttpError(
        400,
        `Alokasi Point (${totalAllocatedPoint}) melebihi sisa plafon Maximum Point Project (tersisa: ${remaining}).`,
        "POINT_CEILING_EXCEEDED"
      );
    }

    const curAllocBudget = Number(projectData.allocatedBudget || 0);
    const maxBudget = Number(projectData.maxBudget || 0);

    // HARD BLOCK BUDGET CEILING
    if (curAllocBudget + numBudget > maxBudget) {
      const remaining = Math.max(0, maxBudget - curAllocBudget);
      throw new HttpError(
        400,
        `Alokasi anggaran (${numBudget}) melebihi sisa plafon Maximum Budget Project (tersisa: ${remaining}).`,
        "BUDGET_CEILING_EXCEEDED"
      );
    }

    // Build per-assignee map
    const assignments = {};
    for (const emp of validAssignees) {
      assignments[sanitizeEmailKey(emp.email)] = {
        email: emp.email,
        name: emp.name,
        photoURL: emp.photoURL,
        initialPoint: numPoint,
        adjustmentPoint: 0,
        finalPoint: null,
        adjustmentReason: null,
        adjustedBy: null,
        adjustedAt: null,
      };
    }

    const newTask = {
      schemaVersion: 3,
      companyId,
      projectId,
      projectName: projectData.name || "",
      picEmail: actorEmail,

      title: String(title).trim(),
      description: String(description || "").trim(),
      priority,
      status: "in_progress",

      pointPerAssignee: numPoint,
      totalAllocatedPoint,
      totalFinalPoint: null,
      budget: numBudget,

      assignedTo: validAssignees.map((e) => e.email),
      assignedToName: validAssignees.map((e) => e.name),
      assignedToPhoto: validAssignees.map((e) => e.photoURL),
      assignments,

      startDate: startTs,
      initialDeadline: deadlineTs,
      currentDeadline: deadlineTs,
      deadlineExtensionCount: 0,

      firstSubmittedAt: null,
      lastSubmittedAt: null,
      lastSubmittedBy: null,
      lastSubmissionId: null,
      revisionCount: 0,
      lastRevisionNotes: null,
      lastRevisionAt: null,
      lastRevisionBy: null,

      approvedAt: null,
      approvedBy: null,
      approvalNotes: null,
      isLateSubmission: null,

      cancelledAt: null,
      cancelledBy: null,
      cancellationReason: null,

      createdBy: actorEmail,
      createdAt: now,
      updatedAt: now,
    };

    const nextStats = projectData.taskStats || { total: 0, active: 0, completed: 0, cancelled: 0 };
    const nextProject = {
      ...projectData,
      allocatedPoint: curAllocPoint + totalAllocatedPoint,
      allocatedBudget: curAllocBudget + numBudget,
      taskStats: {
        ...nextStats,
        total: Number(nextStats.total || 0) + 1,
        active: Number(nextStats.active || 0) + 1,
      },
      updatedAt: now,
    };

    transaction.set(taskRef, newTask);
    transaction.update(projectRef, {
      allocatedPoint: nextProject.allocatedPoint,
      allocatedBudget: nextProject.allocatedBudget,
      taskStats: nextProject.taskStats,
      updatedAt: now,
    });

    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: "TASK_CREATED",
      actorEmail,
      actorName: req.user.nama || "PIC",
      pointPerAssignee: numPoint,
      totalAllocatedPoint,
      budget: numBudget,
      assignedTo: newTask.assignedTo,
      deadline: deadlineTs,
      createdAt: now,
    });

    return {
      taskData: newTask,
      projectBalance: buildProjectBalanceSummary(nextProject),
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName: req.user.nama || "PIC",
    target: taskRef.id,
    action: "CREATE_TASK_V3",
    description: `Membuat task "${taskData.title}" pada project "${taskData.projectName}" (${taskData.pointPerAssignee} Point x ${taskData.assignedTo.length} pekerja = ${taskData.totalAllocatedPoint} Point).`,
  });

  await sendNotifications({
    recipientEmails: taskData.assignedTo.filter((e) => e !== actorEmail),
    title: `Tugas Baru: ${taskData.title}`,
    body: `Anda ditugaskan pada project "${taskData.projectName}" (${taskData.pointPerAssignee} Point).`,
    type: "task_assigned",
    data: { companyId, projectId, taskId: taskRef.id, route: `/tasks/${taskRef.id}` },
  });

  return {
    task: formatTaskV3Response(taskRef.id, taskData),
    projectBalance,
  };
};

/**
 * 2. UPDATE TASK V3 (PIC Project ONLY — sebelum Approved/Cancelled)
 * Mendukung ubah title, description, priority, assignedTo (tambah/lepas), pointPerAssignee, budget.
 * Catatan: Perpanjangan deadline WAJIB menggunakan endpoint `/extend-deadline` agar histori tercatat!
 */
const updateTaskV3 = async ({ req, companyId, taskId, payload }) => {
  const { title, description, priority, assignedTo, pointPerAssignee, budget, startDate } =
    payload || {};

  if (payload && payload.deadline !== undefined) {
    throw new HttpError(
      400,
      "Gunakan endpoint POST /api/tugas/v3/:taskId/extend-deadline untuk memperpanjang deadline agar histori tercatat.",
      "USE_EXTEND_DEADLINE_ENDPOINT"
    );
  }

  let validAssignees = null;
  if (assignedTo !== undefined) {
    if (!Array.isArray(assignedTo) || assignedTo.length === 0) {
      throw new HttpError(400, "Minimal 1 assignee aktif harus tetap ada pada Task.", "MISSING_ASSIGNEES");
    }
    validAssignees = await resolveActiveCompanyMembers(companyId, assignedTo);
  }

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const now = Timestamp.now();
  const actorEmail = normalizeEmail(req.user.email);

  const { updatedTask, projectBalance, newlyAddedAssignees } = await db.runTransaction(
    async (transaction) => {
      const taskSnap = await transaction.get(taskRef);
      if (!taskSnap.exists) {
        throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
      }
      const curTask = taskSnap.data();
      if (curTask.schemaVersion !== 3 || !curTask.projectId) {
        throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3 berbasis Project.", "LEGACY_TASK_UNSUPPORTED");
      }

      const { projectRef, projectData } = await assertProjectPic(
        req,
        companyId,
        curTask.projectId,
        transaction
      );

      if (["approved", "cancelled"].includes(curTask.status)) {
        throw new HttpError(
          409,
          `Task berstatus '${curTask.status}' sudah final dan tidak dapat diedit.`,
          "TASK_LOCKED"
        );
      }

      const nextTitle = title !== undefined ? String(title).trim() : curTask.title;
      if (!nextTitle) throw new HttpError(400, "title tidak boleh kosong.", "INVALID_TITLE");

      const nextDesc =
        description !== undefined ? String(description || "").trim() : curTask.description;

      const nextPriority = priority !== undefined ? priority : curTask.priority;
      if (!VALID_PRIORITIES.includes(nextPriority)) {
        throw new HttpError(400, `priority tidak valid.`, "INVALID_PRIORITY");
      }

      const nextPointPerAssignee =
        pointPerAssignee !== undefined ? Number(pointPerAssignee) : Number(curTask.pointPerAssignee || 0);
      if (isNaN(nextPointPerAssignee) || nextPointPerAssignee < 0) {
        throw new HttpError(400, "pointPerAssignee wajib angka >= 0.", "INVALID_POINT");
      }

      const nextBudget = budget !== undefined ? Number(budget) : Number(curTask.budget || 0);
      if (isNaN(nextBudget) || nextBudget < 0) {
        throw new HttpError(400, "budget wajib angka >= 0.", "INVALID_BUDGET");
      }

      let nextStartDate = curTask.startDate || null;
      if (startDate !== undefined) {
        if (startDate === null || startDate === "") {
          nextStartDate = null;
        } else {
          const d = new Date(startDate);
          if (isNaN(d.getTime())) throw new HttpError(400, "Format startDate tidak valid.", "INVALID_START_DATE");
          nextStartDate = Timestamp.fromDate(d);
        }
      }

      const oldAssignedSet = new Set((curTask.assignedTo || []).map(normalizeEmail));
      let nextAssignedTo = curTask.assignedTo || [];
      let nextAssignedToName = curTask.assignedToName || [];
      let nextAssignedToPhoto = curTask.assignedToPhoto || [];
      const nextAssignments = {};
      let added = [];

      if (validAssignees) {
        nextAssignedTo = validAssignees.map((e) => e.email);
        nextAssignedToName = validAssignees.map((e) => e.name);
        nextAssignedToPhoto = validAssignees.map((e) => e.photoURL);
        added = nextAssignedTo.filter((e) => !oldAssignedSet.has(e));

        for (const emp of validAssignees) {
          nextAssignments[sanitizeEmailKey(emp.email)] = {
            email: emp.email,
            name: emp.name,
            photoURL: emp.photoURL,
            initialPoint: nextPointPerAssignee,
            adjustmentPoint: 0,
            finalPoint: null,
            adjustmentReason: null,
            adjustedBy: null,
            adjustedAt: null,
          };
        }
      } else {
        Object.keys(curTask.assignments || {}).forEach((k) => {
          nextAssignments[k] = {
            ...curTask.assignments[k],
            initialPoint: nextPointPerAssignee,
          };
        });
      }

      const oldTotalPoint = Number(curTask.totalAllocatedPoint || 0);
      const nextTotalPoint = nextPointPerAssignee * nextAssignedTo.length;
      const pointDelta = nextTotalPoint - oldTotalPoint;

      const oldBudget = Number(curTask.budget || 0);
      const budgetDelta = nextBudget - oldBudget;

      const curAllocPoint = Number(projectData.allocatedPoint || 0);
      const curAwardPoint = Number(projectData.awardedPoint || 0);
      const maxPoint = Number(projectData.maxPoint || 0);

      // HARD BLOCK POINT
      if (curAllocPoint + pointDelta + curAwardPoint > maxPoint) {
        const remaining = Math.max(0, maxPoint - curAllocPoint - curAwardPoint);
        throw new HttpError(
          400,
          `Perubahan alokasi Point (+${pointDelta}) melebihi sisa plafon Maximum Point Project (tersisa: ${remaining}).`,
          "POINT_CEILING_EXCEEDED"
        );
      }

      const curAllocBudget = Number(projectData.allocatedBudget || 0);
      const maxBudget = Number(projectData.maxBudget || 0);

      // HARD BLOCK BUDGET
      if (curAllocBudget + budgetDelta > maxBudget) {
        const remaining = Math.max(0, maxBudget - curAllocBudget);
        throw new HttpError(
          400,
          `Perubahan anggaran (+${budgetDelta}) melebihi sisa plafon Maximum Budget Project (tersisa: ${remaining}).`,
          "BUDGET_CEILING_EXCEEDED"
        );
      }

      const updateFields = {
        title: nextTitle,
        description: nextDesc,
        priority: nextPriority,
        pointPerAssignee: nextPointPerAssignee,
        totalAllocatedPoint: nextTotalPoint,
        budget: nextBudget,
        startDate: nextStartDate,
        assignedTo: nextAssignedTo,
        assignedToName: nextAssignedToName,
        assignedToPhoto: nextAssignedToPhoto,
        assignments: nextAssignments,
        updatedAt: now,
      };

      const nextProject = {
        ...projectData,
        allocatedPoint: Math.max(0, curAllocPoint + pointDelta),
        allocatedBudget: Math.max(0, curAllocBudget + budgetDelta),
        updatedAt: now,
      };

      transaction.update(taskRef, updateFields);
      transaction.update(projectRef, {
        allocatedPoint: nextProject.allocatedPoint,
        allocatedBudget: nextProject.allocatedBudget,
        updatedAt: now,
      });

      const eventRef = taskRef.collection("events").doc();
      transaction.set(eventRef, {
        type: validAssignees ? "ASSIGNEE_OR_TASK_UPDATED" : "TASK_UPDATED",
        actorEmail,
        actorName: req.user.nama || "PIC",
        pointDelta,
        budgetDelta,
        assignedTo: nextAssignedTo,
        createdAt: now,
      });

      return {
        updatedTask: { ...curTask, ...updateFields },
        projectBalance: buildProjectBalanceSummary(nextProject),
        newlyAddedAssignees: added,
      };
    }
  );

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName: req.user.nama || "PIC",
    target: taskId,
    action: "UPDATE_TASK_V3",
    description: `Memperbarui task "${updatedTask.title}" (Total alokasi Point: ${updatedTask.totalAllocatedPoint}).`,
  });

  if (newlyAddedAssignees.length > 0) {
    await sendNotifications({
      recipientEmails: newlyAddedAssignees.filter((e) => e !== actorEmail),
      title: `Tugas Baru: ${updatedTask.title}`,
      body: `Anda ditambahkan sebagai assignee pada project "${updatedTask.projectName}" (${updatedTask.pointPerAssignee} Point).`,
      type: "task_assigned",
      data: { companyId, projectId: updatedTask.projectId, taskId },
    });
  }

  return {
    task: formatTaskV3Response(taskId, updatedTask),
    projectBalance,
  };
};

/**
 * 3. SUBMIT / RESUBMIT EVIDENCE (Assignee ONLY — 1 orang mewakili grup assignee)
 */
const submitTaskV3 = async ({ req, companyId, taskId, payload }) => {
  const { notes = "", fileIds = [] } = payload || {};
  const trimmedNotes = String(notes || "").trim();

  if (!trimmedNotes && (!Array.isArray(fileIds) || fileIds.length === 0)) {
    throw new HttpError(
      400,
      "Wajib menyertakan catatan (notes) atau minimal 1 file bukti (fileIds).",
      "EMPTY_SUBMISSION"
    );
  }

  const files = await resolveCompanyFiles(companyId, fileIds);
  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const actorEmail = normalizeEmail(req.user.email);
  const actorName = req.user.nama || actorEmail;
  const now = Timestamp.now();

  const result = await db.runTransaction(async (transaction) => {
    const taskSnap = await transaction.get(taskRef);
    if (!taskSnap.exists) {
      throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
    }
    const curTask = taskSnap.data();
    if (curTask.schemaVersion !== 3 || !curTask.projectId) {
      throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3.", "LEGACY_TASK_UNSUPPORTED");
    }

    const assignedEmails = (curTask.assignedTo || []).map(normalizeEmail);
    if (!assignedEmails.includes(actorEmail)) {
      throw new HttpError(
        403,
        "Akses ditolak. Hanya pekerja yang terdaftar di assignedTo yang dapat mengirim hasil tugas.",
        "NOT_ASSIGNEE"
      );
    }

    if (!["in_progress", "revision_requested"].includes(curTask.status)) {
      throw new HttpError(
        409,
        `Task berstatus '${curTask.status}' tidak dapat disubmit saat ini.`,
        "INVALID_STATUS"
      );
    }

    const projectRef = companyRef.collection("projects").doc(curTask.projectId);
    const projectSnap = await transaction.get(projectRef);
    const picEmails = projectSnap.exists ? projectSnap.data().picEmails || [] : [];

    const isLateAtSubmission = curTask.currentDeadline
      ? now.toMillis() > curTask.currentDeadline.toMillis()
      : false;
    const cycleNumber = Number(curTask.revisionCount || 0) + 1;

    const subRef = taskRef.collection("submissions").doc();
    const submissionDoc = {
      cycleNumber,
      submittedBy: actorEmail,
      submittedByName: actorName,
      notes: trimmedNotes,
      files,
      submittedAt: now,
      isLateAtSubmission,
      reviewStatus: "pending",
      reviewedBy: null,
      reviewedAt: null,
      revisionNotes: null,
    };

    const taskUpdate = {
      status: "submitted",
      firstSubmittedAt: curTask.firstSubmittedAt || now,
      lastSubmittedAt: now,
      lastSubmittedBy: actorEmail,
      lastSubmissionId: subRef.id,
      isLateSubmission: isLateAtSubmission,
      updatedAt: now,
    };

    transaction.set(subRef, submissionDoc);
    transaction.update(taskRef, taskUpdate);

    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: cycleNumber > 1 ? "RESUBMITTED" : "SUBMITTED",
      cycleNumber,
      submissionId: subRef.id,
      actorEmail,
      actorName,
      isLateAtSubmission,
      fileCount: files.length,
      createdAt: now,
    });

    return {
      submissionId: subRef.id,
      submissionDoc,
      taskTitle: curTask.title,
      projectId: curTask.projectId,
      projectName: curTask.projectName,
      picEmails,
      isLateAtSubmission,
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName,
    target: taskId,
    action: "SUBMIT_TASK_V3",
    description: `${actorName} mengirim hasil tugas "${result.taskTitle}" (siklus #${result.submissionDoc.cycleNumber}).`,
  });

  await sendNotifications({
    recipientEmails: result.picEmails.filter((e) => normalizeEmail(e) !== actorEmail),
    title: `Submission Tugas: ${result.taskTitle}`,
    body: `${actorName} telah mengirimkan hasil tugas pada project "${result.projectName}" untuk direview.`,
    type: "task_submitted",
    data: { companyId, projectId: result.projectId, taskId, submissionId: result.submissionId },
  });

  return {
    submissionId: result.submissionId,
    status: "submitted",
    cycleNumber: result.submissionDoc.cycleNumber,
    submittedAt: now.toDate().toISOString(),
    isLateAtSubmission: result.isLateAtSubmission,
    files: result.submissionDoc.files,
  };
};

/**
 * 4. REQUEST REVISION (PIC Project ONLY — WAJIB revisionNotes)
 */
const requestRevisionV3 = async ({ req, companyId, taskId, payload }) => {
  const { revisionNotes } = payload || {};
  const trimmedNotes = String(revisionNotes || "").trim();

  if (!trimmedNotes) {
    throw new HttpError(400, "revisionNotes wajib diisi saat meminta revisi.", "NOTES_REQUIRED");
  }

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const actorEmail = normalizeEmail(req.user.email);
  const actorName = req.user.nama || "PIC";
  const now = Timestamp.now();

  const result = await db.runTransaction(async (transaction) => {
    const taskSnap = await transaction.get(taskRef);
    if (!taskSnap.exists) {
      throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
    }
    const curTask = taskSnap.data();
    if (curTask.schemaVersion !== 3 || !curTask.projectId) {
      throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3.", "LEGACY_TASK_UNSUPPORTED");
    }

    await assertProjectPic(req, companyId, curTask.projectId, transaction);

    if (curTask.status !== "submitted") {
      throw new HttpError(
        409,
        `Revisi hanya dapat diminta saat Task berstatus 'submitted' (saat ini: '${curTask.status}').`,
        "INVALID_STATUS"
      );
    }

    const nextRevisionCount = Number(curTask.revisionCount || 0) + 1;

    // Update latest submission reviewStatus
    if (curTask.lastSubmissionId) {
      const subRef = taskRef.collection("submissions").doc(curTask.lastSubmissionId);
      transaction.update(subRef, {
        reviewStatus: "revision_requested",
        reviewedBy: actorEmail,
        reviewedAt: now,
        revisionNotes: trimmedNotes,
      });
    }

    transaction.update(taskRef, {
      status: "revision_requested",
      revisionCount: nextRevisionCount,
      lastRevisionNotes: trimmedNotes,
      lastRevisionAt: now,
      lastRevisionBy: actorEmail,
      updatedAt: now,
    });

    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: "REVISION_REQUESTED",
      revisionNumber: nextRevisionCount,
      submissionId: curTask.lastSubmissionId || null,
      actorEmail,
      actorName,
      notes: trimmedNotes,
      createdAt: now,
    });

    return {
      revisionCount: nextRevisionCount,
      taskTitle: curTask.title,
      projectId: curTask.projectId,
      assignedTo: curTask.assignedTo || [],
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName,
    target: taskId,
    action: "REQUEST_REVISION_TASK_V3",
    description: `PIC ${actorName} meminta revisi #${result.revisionCount} pada tugas "${result.taskTitle}". Catatan: ${trimmedNotes}`,
  });

  await sendNotifications({
    recipientEmails: result.assignedTo.filter((e) => normalizeEmail(e) !== actorEmail),
    title: `Revisi Diminta: ${result.taskTitle}`,
    body: `PIC meminta perbaikan: ${trimmedNotes.slice(0, 120)}`,
    type: "task_revision",
    data: { companyId, projectId: result.projectId, taskId },
  });

  return {
    taskId,
    status: "revision_requested",
    revisionCount: result.revisionCount,
    revisionNotes: trimmedNotes,
    requestedAt: now.toDate().toISOString(),
  };
};

/**
 * 5. EXTEND DEADLINE (PIC Project ONLY — Admin non-PIC DITOLAK 403!)
 */
const extendDeadlineV3 = async ({ req, companyId, taskId, payload }) => {
  const { newDeadline, reason } = payload || {};
  const trimmedReason = String(reason || "").trim();

  if (!newDeadline) {
    throw new HttpError(400, "newDeadline wajib diisi (ISO 8601).", "MISSING_DEADLINE");
  }
  if (!trimmedReason) {
    throw new HttpError(400, "Alasan perpanjangan deadline (reason) wajib diisi.", "REASON_REQUIRED");
  }

  const newDeadlineDate = new Date(newDeadline);
  if (isNaN(newDeadlineDate.getTime())) {
    throw new HttpError(400, "Format newDeadline tidak valid (gunakan ISO 8601).", "INVALID_DEADLINE");
  }
  const newDeadlineTs = Timestamp.fromDate(newDeadlineDate);

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const actorEmail = normalizeEmail(req.user.email);
  const actorName = req.user.nama || "PIC";
  const now = Timestamp.now();

  const result = await db.runTransaction(async (transaction) => {
    const taskSnap = await transaction.get(taskRef);
    if (!taskSnap.exists) {
      throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
    }
    const curTask = taskSnap.data();
    if (curTask.schemaVersion !== 3 || !curTask.projectId) {
      throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3.", "LEGACY_TASK_UNSUPPORTED");
    }

    // STRICT V3 RULE: HANYA PIC Project (Admin non-PIC ditolak 403 NOT_PROJECT_PIC)
    await assertProjectPic(req, companyId, curTask.projectId, transaction);

    if (["approved", "cancelled"].includes(curTask.status)) {
      throw new HttpError(
        409,
        `Deadline tidak dapat diperpanjang untuk Task berstatus '${curTask.status}'.`,
        "TASK_LOCKED"
      );
    }

    const oldDeadlineTs = curTask.currentDeadline;
    if (oldDeadlineTs && newDeadlineTs.toMillis() <= oldDeadlineTs.toMillis()) {
      throw new HttpError(
        400,
        "newDeadline harus lebih lambat dari currentDeadline saat ini.",
        "DEADLINE_NOT_EXTENDED"
      );
    }

    const nextExtCount = Number(curTask.deadlineExtensionCount || 0) + 1;

    transaction.update(taskRef, {
      currentDeadline: newDeadlineTs,
      deadlineExtensionCount: nextExtCount,
      updatedAt: now,
    });

    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: "DEADLINE_EXTENDED",
      actorEmail,
      actorName,
      oldDeadline: oldDeadlineTs || null,
      newDeadline: newDeadlineTs,
      reason: trimmedReason,
      createdAt: now,
    });

    return {
      initialDeadline: curTask.initialDeadline,
      oldDeadline: oldDeadlineTs,
      newDeadline: newDeadlineTs,
      deadlineExtensionCount: nextExtCount,
      taskTitle: curTask.title,
      projectId: curTask.projectId,
      assignedTo: curTask.assignedTo || [],
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName,
    target: taskId,
    action: "EXTEND_DEADLINE_TASK_V3",
    description: `PIC ${actorName} memperpanjang deadline tugas "${result.taskTitle}" ke ${newDeadlineDate.toISOString()}. Alasan: ${trimmedReason}`,
  });

  await sendNotifications({
    recipientEmails: result.assignedTo.filter((e) => normalizeEmail(e) !== actorEmail),
    title: `Deadline Diperpanjang: ${result.taskTitle}`,
    body: `Deadline tugas diperpanjang oleh PIC. Alasan: ${trimmedReason.slice(0, 100)}`,
    type: "task_deadline_extended",
    data: { companyId, projectId: result.projectId, taskId },
  });

  return {
    taskId,
    initialDeadline: result.initialDeadline?.toDate
      ? result.initialDeadline.toDate().toISOString()
      : null,
    oldDeadline: result.oldDeadline?.toDate ? result.oldDeadline.toDate().toISOString() : null,
    currentDeadline: newDeadlineDate.toISOString(),
    deadlineExtensionCount: result.deadlineExtensionCount,
    reason: trimmedReason,
  };
};

/**
 * 6. APPROVE TASK & INDIVIDUAL POINT ADJUSTMENT (PIC Project ONLY)
 * - Atomic Transaction:
 *   1) Validasi PIC + status === "submitted"
 *   2) Hitung finalPoint tiap assignee + cek reason wajib jika adjustment !== 0
 *   3) HARD BLOCK terhadap Maximum Point Project
 *   4) Update Project (allocatedPoint -= old, awardedPoint += final)
 *   5) Update Task status = "approved" (FINAL / immutable)
 *   6) Tulis immutable `point_ledger` + update `performance_monthly` & `project_performance`
 */
const approveTaskV3 = async ({ req, companyId, taskId, payload }) => {
  const { adjustments = [], approvalNotes = "", zone = "Asia/Jakarta" } = payload || {};

  if (!Array.isArray(adjustments)) {
    throw new HttpError(400, "adjustments harus berupa array.", "INVALID_ADJUSTMENTS");
  }

  const adjMap = new Map();
  for (const adj of adjustments) {
    const email = normalizeEmail(adj.email);
    if (!email) continue;
    const delta = Number(adj.adjustmentPoint || 0);
    if (isNaN(delta)) {
      throw new HttpError(400, `adjustmentPoint tidak valid untuk ${email}.`, "INVALID_ADJUSTMENT_POINT");
    }
    const reason = String(adj.reason || "").trim();
    if (delta !== 0 && !reason) {
      throw new HttpError(
        400,
        `Alasan (reason) wajib diisi untuk penyesuaian Point pada ${email}.`,
        "ADJUSTMENT_REASON_REQUIRED"
      );
    }
    adjMap.set(email, { delta, reason: reason || null });
  }

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const actorEmail = normalizeEmail(req.user.email);
  const actorName = req.user.nama || "PIC";
  const now = Timestamp.now();

  const result = await db.runTransaction(async (transaction) => {
    const taskSnap = await transaction.get(taskRef);
    if (!taskSnap.exists) {
      throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
    }
    const curTask = taskSnap.data();
    if (curTask.schemaVersion !== 3 || !curTask.projectId) {
      throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3.", "LEGACY_TASK_UNSUPPORTED");
    }

    const { projectRef, projectData } = await assertProjectPic(
      req,
      companyId,
      curTask.projectId,
      transaction
    );

    if (curTask.status === "approved") {
      throw new HttpError(409, "Tugas ini sudah disetujui sebelumnya.", "TASK_ALREADY_APPROVED");
    }
    if (curTask.status !== "submitted") {
      throw new HttpError(
        409,
        `Tugas hanya dapat disetujui saat berstatus 'submitted' (saat ini: '${curTask.status}').`,
        "INVALID_STATUS"
      );
    }

    const assignedEmails = (curTask.assignedTo || []).map(normalizeEmail);
    const updatedAssignments = { ...(curTask.assignments || {}) };
    const assigneeResults = [];
    let totalFinalPoint = 0;

    for (const email of assignedEmails) {
      const key = sanitizeEmailKey(email);
      const curAssign = updatedAssignments[key] || {
        email,
        name: email,
        photoURL: null,
        initialPoint: Number(curTask.pointPerAssignee || 0),
      };
      const initialPoint = Number(curAssign.initialPoint ?? curTask.pointPerAssignee ?? 0);
      const adj = adjMap.get(email) || { delta: 0, reason: null };
      const finalPoint = initialPoint + adj.delta;

      if (finalPoint < 0) {
        throw new HttpError(
          400,
          `Final Point untuk ${email} tidak boleh negatif (${initialPoint} + ${adj.delta} = ${finalPoint}).`,
          "NEGATIVE_FINAL_POINT"
        );
      }

      totalFinalPoint += finalPoint;

      updatedAssignments[key] = {
        ...curAssign,
        initialPoint,
        adjustmentPoint: adj.delta,
        finalPoint,
        adjustmentReason: adj.reason,
        adjustedBy: adj.delta !== 0 ? actorEmail : null,
        adjustedAt: adj.delta !== 0 ? now : null,
      };

      assigneeResults.push({
        email,
        name: curAssign.name || email,
        initialPoint,
        adjustmentPoint: adj.delta,
        finalPoint,
        adjustmentReason: adj.reason,
      });
    }

    // HARD BLOCK POINT CEILING AT APPROVAL
    const oldAllocated = Number(curTask.totalAllocatedPoint || 0);
    const curProjAllocated = Number(projectData.allocatedPoint || 0);
    const curProjAwarded = Number(projectData.awardedPoint || 0);
    const maxPoint = Number(projectData.maxPoint || 0);

    const nextProjAllocated = Math.max(0, curProjAllocated - oldAllocated);
    const nextProjAwarded = curProjAwarded + totalFinalPoint;

    if (nextProjAllocated + nextProjAwarded > maxPoint) {
      const remainingBeforeRelease = Math.max(0, maxPoint - nextProjAllocated - curProjAwarded);
      throw new HttpError(
        400,
        `Total final Point (${totalFinalPoint}) melewati Maximum Point Project (maksimal yang tersedia untuk task ini: ${remainingBeforeRelease}). Kurangi penyesuaian positif atau minta Admin menaikkan plafon Project.`,
        "POINT_CEILING_EXCEEDED"
      );
    }

    // Ketepatan waktu diukur murni dari waktu SUBMISSION vs currentDeadline (BUKAN approvedAt!)
    const isLateSubmission =
      curTask.lastSubmittedAt && curTask.currentDeadline
        ? curTask.lastSubmittedAt.toMillis() > curTask.currentDeadline.toMillis()
        : Boolean(curTask.isLateSubmission);

    const curStats = projectData.taskStats || { total: 0, active: 0, completed: 0, cancelled: 0 };
    const nextProject = {
      ...projectData,
      allocatedPoint: nextProjAllocated,
      awardedPoint: nextProjAwarded,
      taskStats: {
        ...curStats,
        active: Math.max(0, Number(curStats.active || 0) - 1),
        completed: Number(curStats.completed || 0) + 1,
      },
      updatedAt: now,
    };

    // A. Update Project Balance & Stats
    transaction.update(projectRef, {
      allocatedPoint: nextProject.allocatedPoint,
      awardedPoint: nextProject.awardedPoint,
      taskStats: nextProject.taskStats,
      updatedAt: now,
    });

    // B. Update Task to FINAL "approved"
    transaction.update(taskRef, {
      status: "approved",
      assignments: updatedAssignments,
      totalFinalPoint,
      approvedAt: now,
      approvedBy: actorEmail,
      approvalNotes: String(approvalNotes || "").trim() || null,
      isLateSubmission,
      updatedAt: now,
    });

    // C. Update latest submission reviewStatus
    if (curTask.lastSubmissionId) {
      const subRef = taskRef.collection("submissions").doc(curTask.lastSubmissionId);
      transaction.update(subRef, {
        reviewStatus: "approved",
        reviewedBy: actorEmail,
        reviewedAt: now,
      });
    }

    // D. Write APPROVED event
    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: "APPROVED",
      actorEmail,
      actorName,
      totalFinalPoint,
      isLateSubmission,
      approvalNotes: String(approvalNotes || "").trim() || null,
      assigneeResults,
      createdAt: now,
    });

    // E. Atomic Point Ledger + Pre-Aggregated Performance (Task Performance ONLY)
    const perfInfo = applyTaskApprovalToPerformance(transaction, {
      companyId,
      projectId: curTask.projectId,
      projectName: projectData.name || curTask.projectName || "",
      taskId,
      taskTitle: curTask.title,
      assigneeResults,
      isLateSubmission,
      submittedAt: curTask.lastSubmittedAt,
      approvedAt: now,
      approvedBy: actorEmail,
      zone,
    });

    return {
      taskTitle: curTask.title,
      projectId: curTask.projectId,
      projectName: projectData.name || curTask.projectName || "",
      totalFinalPoint,
      isLateSubmission,
      assigneeResults,
      periodMonth: perfInfo.periodMonth,
      projectBalance: buildProjectBalanceSummary(nextProject),
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName,
    target: taskId,
    action: "APPROVE_TASK_V3",
    description: `PIC ${actorName} menyetujui tugas "${result.taskTitle}" (Total Final Point: ${result.totalFinalPoint}, periode: ${result.periodMonth}).`,
  });

  // Personal notification for each assignee with their individual Final Point
  await Promise.allSettled(
    result.assigneeResults.map((item) =>
      sendNotifications({
        recipientEmails: [item.email],
        title: `Tugas Disetujui: ${result.taskTitle}`,
        body: `Anda memperoleh ${item.finalPoint} Point pada project "${result.projectName}"${
          item.adjustmentPoint !== 0
            ? ` (penyesuaian ${item.adjustmentPoint > 0 ? "+" : ""}${item.adjustmentPoint})`
            : ""
        }.`,
        type: "task_approved",
        data: {
          companyId,
          projectId: result.projectId,
          taskId,
          finalPoint: item.finalPoint,
          periodMonth: result.periodMonth,
        },
      })
    )
  );

  return {
    taskId,
    status: "approved",
    approvedAt: now.toDate().toISOString(),
    periodMonth: result.periodMonth,
    isLateSubmission: result.isLateSubmission,
    totalFinalPoint: result.totalFinalPoint,
    finalAssignments: result.assigneeResults,
    projectBalance: result.projectBalance,
  };
};

/**
 * 7. CANCEL TASK V3 (PIC Project ONLY — Non-destructive soft cancel, kembalikan plafon)
 */
const cancelTaskV3 = async ({ req, companyId, taskId, payload }) => {
  const { reason } = payload || {};
  const trimmedReason = String(reason || "").trim();

  if (!trimmedReason) {
    throw new HttpError(400, "Alasan pembatalan (reason) wajib diisi.", "REASON_REQUIRED");
  }

  const companyRef = db.collection("companies").doc(companyId);
  const taskRef = companyRef.collection("tasks").doc(taskId);
  const actorEmail = normalizeEmail(req.user.email);
  const actorName = req.user.nama || "PIC";
  const now = Timestamp.now();

  const result = await db.runTransaction(async (transaction) => {
    const taskSnap = await transaction.get(taskRef);
    if (!taskSnap.exists) {
      throw new HttpError(404, "Tugas tidak ditemukan.", "TASK_NOT_FOUND");
    }
    const curTask = taskSnap.data();
    if (curTask.schemaVersion !== 3 || !curTask.projectId) {
      throw new HttpError(400, "Endpoint ini hanya berlaku untuk Task V3.", "LEGACY_TASK_UNSUPPORTED");
    }

    const { projectRef, projectData } = await assertProjectPic(
      req,
      companyId,
      curTask.projectId,
      transaction
    );

    if (curTask.status === "approved") {
      throw new HttpError(
        409,
        "Tugas yang sudah disetujui bersifat final dan tidak dapat dibatalkan.",
        "TASK_ALREADY_APPROVED"
      );
    }
    if (curTask.status === "cancelled") {
      throw new HttpError(409, "Tugas sudah dibatalkan sebelumnya.", "TASK_ALREADY_CANCELLED");
    }

    const releasedPoint = Number(curTask.totalAllocatedPoint || 0);
    const releasedBudget = Number(curTask.budget || 0);
    const curStats = projectData.taskStats || { total: 0, active: 0, completed: 0, cancelled: 0 };

    const nextProject = {
      ...projectData,
      allocatedPoint: Math.max(0, Number(projectData.allocatedPoint || 0) - releasedPoint),
      allocatedBudget: Math.max(0, Number(projectData.allocatedBudget || 0) - releasedBudget),
      taskStats: {
        ...curStats,
        active: Math.max(0, Number(curStats.active || 0) - 1),
        cancelled: Number(curStats.cancelled || 0) + 1,
      },
      updatedAt: now,
    };

    transaction.update(projectRef, {
      allocatedPoint: nextProject.allocatedPoint,
      allocatedBudget: nextProject.allocatedBudget,
      taskStats: nextProject.taskStats,
      updatedAt: now,
    });

    transaction.update(taskRef, {
      status: "cancelled",
      cancelledAt: now,
      cancelledBy: actorEmail,
      cancellationReason: trimmedReason,
      updatedAt: now,
    });

    const eventRef = taskRef.collection("events").doc();
    transaction.set(eventRef, {
      type: "CANCELLED",
      actorEmail,
      actorName,
      reason: trimmedReason,
      releasedPoint,
      releasedBudget,
      createdAt: now,
    });

    return {
      taskTitle: curTask.title,
      projectId: curTask.projectId,
      assignedTo: curTask.assignedTo || [],
      releasedPoint,
      releasedBudget,
      projectBalance: buildProjectBalanceSummary(nextProject),
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName,
    target: taskId,
    action: "CANCEL_TASK_V3",
    description: `PIC ${actorName} membatalkan tugas "${result.taskTitle}" (Point dikembalikan: ${result.releasedPoint}, Budget dikembalikan: ${result.releasedBudget}).`,
  });

  await sendNotifications({
    recipientEmails: result.assignedTo.filter((e) => normalizeEmail(e) !== actorEmail),
    title: `Tugas Dibatalkan: ${result.taskTitle}`,
    body: `Tugas dibatalkan oleh PIC. Alasan: ${trimmedReason.slice(0, 120)}`,
    type: "task_cancelled",
    data: { companyId, projectId: result.projectId, taskId },
  });

  return {
    taskId,
    status: "cancelled",
    cancelledAt: now.toDate().toISOString(),
    releasedPoint: result.releasedPoint,
    releasedBudget: result.releasedBudget,
    projectBalance: result.projectBalance,
  };
};

module.exports = {
  VALID_PRIORITIES,
  createTaskV3,
  updateTaskV3,
  submitTaskV3,
  requestRevisionV3,
  extendDeadlineV3,
  approveTaskV3,
  cancelTaskV3,
};

