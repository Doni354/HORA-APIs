/* eslint-disable */
const { Timestamp } = require("firebase-admin/firestore");
const { db } = require("../config/firebase");
const { HttpError, normalizeEmail } = require("./authHelper");
const { logCompanyActivity } = require("./logCompanyActivity");
const { sendNotifications } = require("./notificationService");

const VALID_PROJECT_STATUSES = ["ongoing", "completed", "archived", "cancelled"];
const ACTIVE_TASK_STATUSES = ["in_progress", "submitted", "revision_requested"];

/**
 * Resolve & validate active company members in batch (avoids N+1 reads).
 * Supports both subcollection `companies/{id}/employees/{email}` and fallback `users/{email}`.
 */
const resolveActiveCompanyMembers = async (companyId, rawEmails) => {
  const uniqueEmails = [
    ...new Set(
      (Array.isArray(rawEmails) ? rawEmails : [rawEmails])
        .map(normalizeEmail)
        .filter(Boolean)
    ),
  ];

  if (uniqueEmails.length === 0) {
    throw new HttpError(400, "Minimal 1 email anggota aktif wajib diisi.", "EMPTY_MEMBERS");
  }

  const empRefs = uniqueEmails.map((email) =>
    db.collection("companies").doc(companyId).collection("employees").doc(email)
  );
  const userRefs = uniqueEmails.map((email) => db.collection("users").doc(email));

  let empSnaps = [];
  let userSnaps = [];
  try {
    [empSnaps, userSnaps] = await Promise.all([
      db.getAll(...empRefs),
      db.getAll(...userRefs),
    ]);
  } catch (err) {
    [empSnaps, userSnaps] = await Promise.all([
      Promise.all(empRefs.map((r) => r.get())),
      Promise.all(userRefs.map((r) => r.get())),
    ]);
  }

  const members = [];
  const invalidEmails = [];

  for (let i = 0; i < uniqueEmails.length; i++) {
    const email = uniqueEmails[i];
    const empSnap = empSnaps[i];
    const userSnap = userSnaps[i];

    const empData = empSnap && empSnap.exists ? empSnap.data() : null;
    const userData = userSnap && userSnap.exists ? userSnap.data() : null;

    const isActiveEmp = empData && empData.status === "active";
    const isActiveUserFallback =
      !empData &&
      userData &&
      userData.idCompany === companyId &&
      ["admin", "staff"].includes(userData.role) &&
      userData.status !== "fired" &&
      userData.status !== "resigned";

    if (!isActiveEmp && !isActiveUserFallback) {
      invalidEmails.push(email);
      continue;
    }

    members.push({
      email,
      name:
        (userData && (userData.username || userData.nama)) ||
        (empData && empData.username) ||
        email,
      photoURL: (userData && (userData.photoURL || userData.photoUrl)) || null,
      role: (empData && empData.role) || (userData && userData.role) || "staff",
    });
  }

  if (invalidEmails.length > 0) {
    throw new HttpError(
      400,
      `Anggota berikut tidak ditemukan atau tidak aktif di perusahaan ini: ${invalidEmails.join(", ")}`,
      "INVALID_COMPANY_MEMBER"
    );
  }

  return members;
};

/**
 * Parse optional date string into Firestore Timestamp | null
 */
const parseOptionalTimestamp = (val, fieldName) => {
  if (val === undefined || val === null || val === "") return null;
  const d = new Date(val);
  if (isNaN(d.getTime())) {
    throw new HttpError(
      400,
      `Format ${fieldName} tidak valid. Gunakan format ISO 8601.`,
      "INVALID_DATE"
    );
  }
  return Timestamp.fromDate(d);
};

/**
 * Format Project doc for HTTP response
 */
const formatProjectResponse = (id, data) => {
  const maxPoint = Number(data.maxPoint || 0);
  const allocatedPoint = Number(data.allocatedPoint || 0);
  const awardedPoint = Number(data.awardedPoint || 0);
  const maxBudget = Number(data.maxBudget || 0);
  const allocatedBudget = Number(data.allocatedBudget || 0);

  return {
    id,
    ...data,
    remainingPoint: Math.max(0, maxPoint - allocatedPoint - awardedPoint),
    remainingBudget: Math.max(0, maxBudget - allocatedBudget),
    startDate: data.startDate?.toDate ? data.startDate.toDate().toISOString() : null,
    endDate: data.endDate?.toDate ? data.endDate.toDate().toISOString() : null,
    createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
    updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : null,
    completedAt: data.completedAt?.toDate ? data.completedAt.toDate().toISOString() : null,
    archivedAt: data.archivedAt?.toDate ? data.archivedAt.toDate().toISOString() : null,
    cancelledAt: data.cancelledAt?.toDate ? data.cancelledAt.toDate().toISOString() : null,
  };
};

/**
 * 1. CREATE PROJECT (Admin Only)
 */
const createProject = async ({ companyId, actor, payload }) => {
  const {
    name,
    description = "",
    startDate = null,
    endDate = null,
    maxPoint,
    maxBudget,
    picEmails,
    status = "ongoing",
  } = payload || {};

  if (!name || !String(name).trim()) {
    throw new HttpError(400, "Nama project wajib diisi.", "MISSING_NAME");
  }
  if (maxPoint === undefined || maxPoint === null || isNaN(Number(maxPoint)) || Number(maxPoint) < 0) {
    throw new HttpError(400, "maxPoint wajib berupa angka >= 0.", "INVALID_MAX_POINT");
  }
  if (maxBudget === undefined || maxBudget === null || isNaN(Number(maxBudget)) || Number(maxBudget) < 0) {
    throw new HttpError(400, "maxBudget wajib berupa angka >= 0.", "INVALID_MAX_BUDGET");
  }
  if (!Array.isArray(picEmails) || picEmails.length === 0) {
    throw new HttpError(400, "Minimal 1 PIC wajib ditunjuk (picEmails).", "MISSING_PIC");
  }
  if (!["ongoing"].includes(status)) {
    throw new HttpError(400, "Status awal project harus 'ongoing'.", "INVALID_STATUS");
  }

  const startTs = parseOptionalTimestamp(startDate, "startDate");
  const endTs = parseOptionalTimestamp(endDate, "endDate");
  if (startTs && endTs && endTs.toMillis() < startTs.toMillis()) {
    throw new HttpError(400, "endDate tidak boleh lebih awal dari startDate.", "INVALID_DATE_RANGE");
  }

  // Resolve & validate all PICs (Staff or Admin active in this company)
  const validPics = await resolveActiveCompanyMembers(companyId, picEmails);
  const now = Timestamp.now();
  const actorEmail = normalizeEmail(actor.email);

  const projectData = {
    companyId,
    name: String(name).trim(),
    description: String(description || "").trim(),
    status: "ongoing",
    startDate: startTs,
    endDate: endTs,

    picEmails: validPics.map((p) => p.email),
    pics: validPics.map((p) => ({
      email: p.email,
      name: p.name,
      photoURL: p.photoURL,
      assignedAt: now,
      assignedBy: actorEmail,
    })),

    maxPoint: Number(maxPoint),
    allocatedPoint: 0,
    awardedPoint: 0,

    maxBudget: Number(maxBudget),
    allocatedBudget: 0,

    taskStats: {
      total: 0,
      active: 0,
      completed: 0,
      cancelled: 0,
    },

    createdBy: actorEmail,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    archivedAt: null,
    cancelledAt: null,
    cancellationReason: null,
  };

  const docRef = await db
    .collection("companies")
    .doc(companyId)
    .collection("projects")
    .add(projectData);

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName: actor.nama || "Admin",
    target: docRef.id,
    action: "CREATE_PROJECT",
    description: `Membuat project "${projectData.name}" (Max Point: ${projectData.maxPoint}, Max Budget: ${projectData.maxBudget}, PIC: ${projectData.picEmails.join(", ")}).`,
  });

  // Notify PICs
  await sendNotifications({
    recipientEmails: projectData.picEmails.filter((e) => e !== actorEmail),
    title: "Anda Ditunjuk Sebagai PIC Project",
    body: `Anda ditunjuk sebagai PIC untuk project "${projectData.name}".`,
    type: "project_pic_assigned",
    data: { companyId, projectId: docRef.id, route: `/projects/${docRef.id}` },
  });

  return formatProjectResponse(docRef.id, projectData);
};

/**
 * 2. UPDATE PROJECT CONFIG & PLAFON (Admin Only)
 */
const updateProject = async ({ companyId, projectId, actor, payload }) => {
  const { name, description, startDate, endDate, maxPoint, maxBudget } = payload || {};
  const projectRef = db
    .collection("companies")
    .doc(companyId)
    .collection("projects")
    .doc(projectId);

  const updated = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(projectRef);
    if (!snap.exists) {
      throw new HttpError(404, "Project tidak ditemukan.", "PROJECT_NOT_FOUND");
    }

    const current = snap.data();
    if (["archived", "cancelled"].includes(current.status)) {
      throw new HttpError(
        409,
        `Project berstatus '${current.status}' tidak dapat diubah.`,
        "PROJECT_LOCKED"
      );
    }

    const updateFields = {};

    if (name !== undefined) {
      const trimmed = String(name).trim();
      if (!trimmed) throw new HttpError(400, "Nama project tidak boleh kosong.", "INVALID_NAME");
      updateFields.name = trimmed;
    }

    if (description !== undefined) {
      updateFields.description = String(description || "").trim();
    }

    const nextStart =
      startDate !== undefined
        ? parseOptionalTimestamp(startDate, "startDate")
        : current.startDate || null;
    const nextEnd =
      endDate !== undefined
        ? parseOptionalTimestamp(endDate, "endDate")
        : current.endDate || null;

    if (nextStart && nextEnd && nextEnd.toMillis() < nextStart.toMillis()) {
      throw new HttpError(400, "endDate tidak boleh lebih awal dari startDate.", "INVALID_DATE_RANGE");
    }
    if (startDate !== undefined) updateFields.startDate = nextStart;
    if (endDate !== undefined) updateFields.endDate = nextEnd;

    if (maxPoint !== undefined) {
      const numPoint = Number(maxPoint);
      if (isNaN(numPoint) || numPoint < 0) {
        throw new HttpError(400, "maxPoint harus berupa angka >= 0.", "INVALID_MAX_POINT");
      }
      const usedPoint = Number(current.allocatedPoint || 0) + Number(current.awardedPoint || 0);
      if (numPoint < usedPoint) {
        throw new HttpError(
          400,
          `maxPoint (${numPoint}) tidak boleh lebih kecil dari total Point yang sudah dialokasikan/diperoleh (${usedPoint}).`,
          "CEILING_BELOW_USED"
        );
      }
      updateFields.maxPoint = numPoint;
    }

    if (maxBudget !== undefined) {
      const numBudget = Number(maxBudget);
      if (isNaN(numBudget) || numBudget < 0) {
        throw new HttpError(400, "maxBudget harus berupa angka >= 0.", "INVALID_MAX_BUDGET");
      }
      const usedBudget = Number(current.allocatedBudget || 0);
      if (numBudget < usedBudget) {
        throw new HttpError(
          400,
          `maxBudget (${numBudget}) tidak boleh lebih kecil dari anggaran yang sudah dialokasikan ke Task (${usedBudget}).`,
          "BUDGET_BELOW_ALLOCATED"
        );
      }
      updateFields.maxBudget = numBudget;
    }

    if (Object.keys(updateFields).length === 0) {
      throw new HttpError(400, "Tidak ada field valid untuk diperbarui.", "NO_FIELDS_TO_UPDATE");
    }

    updateFields.updatedAt = Timestamp.now();
    transaction.update(projectRef, updateFields);

    return { ...current, ...updateFields };
  });

  await logCompanyActivity(companyId, {
    actorEmail: normalizeEmail(actor.email),
    actorName: actor.nama || "Admin",
    target: projectId,
    action: "UPDATE_PROJECT",
    description: `Memperbarui konfigurasi/plafon project "${updated.name}".`,
  });

  return formatProjectResponse(projectId, updated);
};

/**
 * 3. UPDATE PROJECT PIC LIST (Admin Only)
 */
const updateProjectPics = async ({ companyId, projectId, actor, picEmails }) => {
  if (!Array.isArray(picEmails) || picEmails.length === 0) {
    throw new HttpError(400, "Minimal 1 PIC wajib ditunjuk (picEmails).", "MISSING_PIC");
  }

  const validPics = await resolveActiveCompanyMembers(companyId, picEmails);
  const projectRef = db
    .collection("companies")
    .doc(companyId)
    .collection("projects")
    .doc(projectId);

  const actorEmail = normalizeEmail(actor.email);
  const now = Timestamp.now();

  const { updated, addedEmails } = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(projectRef);
    if (!snap.exists) {
      throw new HttpError(404, "Project tidak ditemukan.", "PROJECT_NOT_FOUND");
    }
    const current = snap.data();
    if (["archived", "cancelled"].includes(current.status)) {
      throw new HttpError(
        409,
        `PIC tidak dapat diubah untuk project berstatus '${current.status}'.`,
        "PROJECT_LOCKED"
      );
    }

    const oldPicSet = new Set((current.picEmails || []).map(normalizeEmail));
    const oldPicsByEmail = new Map(
      (current.pics || []).map((p) => [normalizeEmail(p.email), p])
    );

    const newPicEmails = validPics.map((p) => p.email);
    const newPics = validPics.map((p) => {
      const existing = oldPicsByEmail.get(p.email);
      return {
        email: p.email,
        name: p.name,
        photoURL: p.photoURL,
        assignedAt: existing ? existing.assignedAt : now,
        assignedBy: existing ? existing.assignedBy : actorEmail,
      };
    });

    const newlyAdded = newPicEmails.filter((e) => !oldPicSet.has(e));

    const updateFields = {
      picEmails: newPicEmails,
      pics: newPics,
      updatedAt: now,
    };

    transaction.update(projectRef, updateFields);
    return { updated: { ...current, ...updateFields }, addedEmails: newlyAdded };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName: actor.nama || "Admin",
    target: projectId,
    action: "UPDATE_PROJECT_PICS",
    description: `Memperbarui daftar PIC project "${updated.name}": ${updated.picEmails.join(", ")}.`,
  });

  if (addedEmails.length > 0) {
    await sendNotifications({
      recipientEmails: addedEmails.filter((e) => e !== actorEmail),
      title: "Anda Ditunjuk Sebagai PIC Project",
      body: `Anda ditunjuk sebagai PIC untuk project "${updated.name}".`,
      type: "project_pic_assigned",
      data: { companyId, projectId, route: `/projects/${projectId}` },
    });
  }

  return formatProjectResponse(projectId, updated);
};

/**
 * 4. CHANGE PROJECT STATUS (Admin Only)
 * - Status valid: "ongoing" | "completed" | "archived" | "cancelled"
 * - Jika "cancelled": otomatis CASCADE-CANCEL seluruh Task aktif (in_progress, submitted, revision_requested)
 *   dan melepaskan allocatedPoint & allocatedBudget-nya. Task yang sudah "approved" TETAP UTUH!
 */
const updateProjectStatus = async ({ companyId, projectId, actor, status, reason = "" }) => {
  if (!VALID_PROJECT_STATUSES.includes(status)) {
    throw new HttpError(
      400,
      `Status tidak valid. Pilihan: ${VALID_PROJECT_STATUSES.join(", ")}.`,
      "INVALID_STATUS"
    );
  }

  const companyRef = db.collection("companies").doc(companyId);
  const projectRef = companyRef.collection("projects").doc(projectId);
  const actorEmail = normalizeEmail(actor.email);
  const now = Timestamp.now();

  // Jika cancelled, fetch active tasks di luar transaksi (Firestore transaction tidak mendukung collection query secara universal di mock/emulator, sehingga kita ambil daftar ref lalu re-verify di dalam transaksi!)
  let candidateActiveTaskRefs = [];
  if (status === "cancelled") {
    const activeSnap = await companyRef
      .collection("tasks")
      .where("projectId", "==", projectId)
      .where("status", "in", ACTIVE_TASK_STATUSES)
      .get();
    candidateActiveTaskRefs = activeSnap.docs.map((d) => d.ref);
  }

  const result = await db.runTransaction(async (transaction) => {
    const projSnap = await transaction.get(projectRef);
    if (!projSnap.exists) {
      throw new HttpError(404, "Project tidak ditemukan.", "PROJECT_NOT_FOUND");
    }

    const current = projSnap.data();
    if (current.status === "cancelled") {
      throw new HttpError(
        409,
        "Project yang sudah dibatalkan tidak dapat diubah statusnya.",
        "PROJECT_ALREADY_CANCELLED"
      );
    }

    // Re-read semua task kandidat di dalam transaksi agar konsisten
    const activeTaskSnaps = [];
    for (const tRef of candidateActiveTaskRefs) {
      const tSnap = await transaction.get(tRef);
      if (tSnap.exists) {
        const tData = tSnap.data();
        if (ACTIVE_TASK_STATUSES.includes(tData.status)) {
          activeTaskSnaps.push({ ref: tRef, data: tData });
        }
      }
    }

    let releasedPoint = 0;
    let releasedBudget = 0;
    let cancelledTaskCount = 0;
    const affectedAssignees = new Set();

    if (status === "cancelled" && activeTaskSnaps.length > 0) {
      const cancelNote =
        String(reason || "").trim() || `Dibatalkan otomatis karena project "${current.name}" dibatalkan oleh Admin.`;

      for (const { ref: tRef, data: tData } of activeTaskSnaps) {
        releasedPoint += Number(tData.totalAllocatedPoint || 0);
        releasedBudget += Number(tData.budget || 0);
        cancelledTaskCount += 1;

        (tData.assignedTo || []).forEach((em) => affectedAssignees.add(normalizeEmail(em)));

        transaction.update(tRef, {
          status: "cancelled",
          cancelledAt: now,
          cancelledBy: actorEmail,
          cancellationReason: cancelNote,
          updatedAt: now,
        });

        const eventRef = tRef.collection("events").doc();
        transaction.set(eventRef, {
          type: "CANCELLED",
          actorEmail,
          actorName: actor.nama || "Admin",
          reason: cancelNote,
          cascadeFromProject: true,
          createdAt: now,
        });
      }
    }

    const currentStats = current.taskStats || {
      total: 0,
      active: 0,
      completed: 0,
      cancelled: 0,
    };

    const nextAllocatedPoint = Math.max(0, Number(current.allocatedPoint || 0) - releasedPoint);
    const nextAllocatedBudget = Math.max(0, Number(current.allocatedBudget || 0) - releasedBudget);

    const updateFields = {
      status,
      allocatedPoint: nextAllocatedPoint,
      allocatedBudget: nextAllocatedBudget,
      taskStats: {
        ...currentStats,
        active: Math.max(0, Number(currentStats.active || 0) - cancelledTaskCount),
        cancelled: Number(currentStats.cancelled || 0) + cancelledTaskCount,
      },
      updatedAt: now,
    };

    if (status === "completed") updateFields.completedAt = now;
    if (status === "archived") updateFields.archivedAt = now;
    if (status === "cancelled") {
      updateFields.cancelledAt = now;
      updateFields.cancellationReason = String(reason || "").trim() || null;
    }

    transaction.update(projectRef, updateFields);

    return {
      updated: { ...current, ...updateFields },
      cancelledTaskCount,
      releasedPoint,
      releasedBudget,
      affectedAssignees: [...affectedAssignees],
    };
  });

  await logCompanyActivity(companyId, {
    actorEmail,
    actorName: actor.nama || "Admin",
    target: projectId,
    action: `PROJECT_STATUS_${status.toUpperCase()}`,
    description:
      status === "cancelled"
        ? `Membatalkan project "${result.updated.name}" (${result.cancelledTaskCount} task aktif ikut dibatalkan; task yang sudah selesai tetap dipertahankan).`
        : `Mengubah status project "${result.updated.name}" menjadi ${status}.`,
  });

  if (status === "cancelled") {
    const notifyList = [
      ...(result.updated.picEmails || []),
      ...result.affectedAssignees,
    ].filter((e) => e !== actorEmail);

    await sendNotifications({
      recipientEmails: notifyList,
      title: "Project Dibatalkan",
      body: `Project "${result.updated.name}" telah dibatalkan oleh Admin. Seluruh task aktif di dalamnya otomatis dibatalkan.`,
      type: "project_cancelled",
      data: { companyId, projectId },
    });
  }

  return {
    project: formatProjectResponse(projectId, result.updated),
    cascadeSummary:
      status === "cancelled"
        ? {
            cancelledTaskCount: result.cancelledTaskCount,
            releasedPoint: result.releasedPoint,
            releasedBudget: result.releasedBudget,
          }
        : null,
  };
};

module.exports = {
  VALID_PROJECT_STATUSES,
  ACTIVE_TASK_STATUSES,
  resolveActiveCompanyMembers,
  formatProjectResponse,
  createProject,
  updateProject,
  updateProjectPics,
  updateProjectStatus,
};

