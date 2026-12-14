/* eslint-disable */
const { Timestamp, FieldValue } = require("firebase-admin/firestore");
const { db } = require("../config/firebase");
const { sanitizeEmailKey, normalizeEmail, toPeriodMonth } = require("./authHelper");

/**
 * Helper to build deterministic doc IDs for Direct Firestore Reads:
 * - performance_monthly doc ID: "{YYYY-MM}_{safeEmail}"
 * - project_performance doc ID: "{projectId}_{safeEmail}"
 */
const getMonthlyDocId = (periodMonth, email) => {
  return `${periodMonth}_${sanitizeEmailKey(email)}`;
};

const getProjectPerfDocId = (projectId, email) => {
  return `${projectId}_${sanitizeEmailKey(email)}`;
};

/**
 * Atomic helper called INSIDE Task Approval Firestore transaction.
 * Writes immutable `point_ledger` entries and updates both:
 * 1) `companies/{companyId}/performance_monthly/{YYYY-MM}_{safeEmail}`
 * 2) `companies/{companyId}/project_performance/{projectId}_{safeEmail}`
 *
 * STRICT V3 RULE:
 * - Task is the ONLY source of Point.
 * - Point is recorded ONLY upon Approval, keyed by `approvedAt` periodMonth (company timezone).
 * - On-time vs Late is strictly determined by `isLateSubmission` (submittedAt vs currentDeadline).
 */
const applyTaskApprovalToPerformance = (
  transaction,
  {
    companyId,
    projectId,
    projectName,
    taskId,
    taskTitle,
    assigneeResults, // [{ email, name, initialPoint, adjustmentPoint, finalPoint, adjustmentReason }]
    isLateSubmission,
    submittedAt,
    approvedAt,
    approvedBy,
    zone = "Asia/Jakarta",
  }
) => {
  const companyRef = db.collection("companies").doc(companyId);
  const periodMonth = toPeriodMonth(approvedAt, zone);
  const now = approvedAt || Timestamp.now();

  const ledgerEntries = [];

  for (const item of assigneeResults) {
    const email = normalizeEmail(item.email);
    const ledgerRef = companyRef.collection("point_ledger").doc();

    const ledgerDoc = {
      companyId,
      projectId,
      projectName: projectName || "",
      taskId,
      taskTitle: taskTitle || "",
      employeeEmail: email,
      employeeName: item.name || email,
      initialPoint: item.initialPoint,
      adjustmentPoint: item.adjustmentPoint,
      finalPoint: item.finalPoint,
      adjustmentReason: item.adjustmentReason || null,
      isLateSubmission: Boolean(isLateSubmission),
      submittedAt: submittedAt || null,
      approvedAt: now,
      approvedBy: normalizeEmail(approvedBy),
      periodMonth,
      createdAt: now,
    };

    // 1. Immutable Point Ledger entry
    transaction.set(ledgerRef, ledgerDoc);
    ledgerEntries.push({ id: ledgerRef.id, ...ledgerDoc });

    // 2. Pre-aggregated Monthly Performance Summary (Task Performance block ONLY)
    const monthlyDocId = getMonthlyDocId(periodMonth, email);
    const monthlyRef = companyRef.collection("performance_monthly").doc(monthlyDocId);

    const posAdj = item.adjustmentPoint > 0 ? item.adjustmentPoint : 0;
    const negAdj = item.adjustmentPoint < 0 ? item.adjustmentPoint : 0;

    transaction.set(
      monthlyRef,
      {
        companyId,
        periodMonth,
        employeeEmail: email,
        employeeName: item.name || email,
        taskPerformance: {
          totalPoint: FieldValue.increment(item.finalPoint),
          completedTaskCount: FieldValue.increment(1),
          onTimeTaskCount: FieldValue.increment(isLateSubmission ? 0 : 1),
          lateTaskCount: FieldValue.increment(isLateSubmission ? 1 : 0),
          positiveAdjustmentTotal: FieldValue.increment(posAdj),
          negativeAdjustmentTotal: FieldValue.increment(negAdj),
          projectBreakdown: {
            [projectId]: {
              projectName: projectName || "",
              point: FieldValue.increment(item.finalPoint),
              taskCount: FieldValue.increment(1),
            },
          },
        },
        updatedAt: now,
      },
      { merge: true }
    );

    // 3. Pre-aggregated Project Performance Summary
    const projectPerfId = getProjectPerfDocId(projectId, email);
    const projectPerfRef = companyRef
      .collection("project_performance")
      .doc(projectPerfId);

    transaction.set(
      projectPerfRef,
      {
        companyId,
        projectId,
        projectName: projectName || "",
        employeeEmail: email,
        employeeName: item.name || email,
        totalPoint: FieldValue.increment(item.finalPoint),
        completedTaskCount: FieldValue.increment(1),
        onTimeTaskCount: FieldValue.increment(isLateSubmission ? 0 : 1),
        lateTaskCount: FieldValue.increment(isLateSubmission ? 1 : 0),
        lastApprovedAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
  }

  return { periodMonth, ledgerEntries };
};

/**
 * Record Attendance Check-In into `performance_monthly.attendanceStats`.
 * Termasuk Poin Keaktifan Kehadiran (`activityPoints`, `earlyBonusPoints`, `latePenaltyPoints`).
 * STRICT V3 RULE: Terpisah di `attendanceStats` — NEVER modifies `taskPerformance.totalPoint`.
 */
const recordAttendanceCheckIn = async ({
  companyId,
  employeeEmail,
  employeeName,
  timestamp,
  isLate = false,
  lateMinutes = 0,
  isEarly = false,
  earlyMinutes = 0,
  activityPoint = 0,
  earlyBonusPoints = 0,
  latePenaltyPoints = 0,
  zone = "Asia/Jakarta",
}) => {
  try {
    const email = normalizeEmail(employeeEmail);
    if (!companyId || !email) return;

    const now = timestamp || Timestamp.now();
    const periodMonth = toPeriodMonth(now, zone);
    const monthlyRef = db
      .collection("companies")
      .doc(companyId)
      .collection("performance_monthly")
      .doc(getMonthlyDocId(periodMonth, email));

    await monthlyRef.set(
      {
        companyId,
        periodMonth,
        employeeEmail: email,
        employeeName: employeeName || email,
        attendanceStats: {
          totalPresent: FieldValue.increment(1),
          onTimeCount: FieldValue.increment(isLate ? 0 : 1),
          lateCount: FieldValue.increment(isLate ? 1 : 0),
          totalLateMinutes: FieldValue.increment(isLate ? Number(lateMinutes) || 0 : 0),
          earlyArrivalCount: FieldValue.increment(isEarly ? 1 : 0),
          totalEarlyMinutes: FieldValue.increment(isEarly ? Number(earlyMinutes) || 0 : 0),
          activityPoints: FieldValue.increment(Number(activityPoint) || 0),
          earlyBonusPoints: FieldValue.increment(Number(earlyBonusPoints) || 0),
          latePenaltyPoints: FieldValue.increment(Number(latePenaltyPoints) || 0),
        },
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );
  } catch (err) {
    console.error("[PerformanceService] recordAttendanceCheckIn error:", err.message);
  }
};

/**
 * Record Attendance Check-Out (Manual, Transition, or Automatic ForgotCheckout)
 * into `performance_monthly.attendanceStats`.
 */
const recordAttendanceCheckOut = async ({
  companyId,
  employeeEmail,
  employeeName,
  checkInTimestamp,
  durationMinutes = 0,
  isForgotCheckout = false,
  zone = "Asia/Jakarta",
}) => {
  try {
    const email = normalizeEmail(employeeEmail);
    if (!companyId || !email) return;

    const baseTs = checkInTimestamp || Timestamp.now();
    const periodMonth = toPeriodMonth(baseTs, zone);
    const monthlyRef = db
      .collection("companies")
      .doc(companyId)
      .collection("performance_monthly")
      .doc(getMonthlyDocId(periodMonth, email));

    await monthlyRef.set(
      {
        companyId,
        periodMonth,
        employeeEmail: email,
        employeeName: employeeName || email,
        attendanceStats: {
          completedCheckoutCount: FieldValue.increment(isForgotCheckout ? 0 : 1),
          forgotCheckoutCount: FieldValue.increment(isForgotCheckout ? 1 : 0),
          totalWorkMinutes: FieldValue.increment(Math.max(0, Math.round(Number(durationMinutes) || 0))),
        },
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );
  } catch (err) {
    console.error("[PerformanceService] recordAttendanceCheckOut error:", err.message);
  }
};

/**
 * Record Completed or ForgotCheckout Overtime Session into `performance_monthly.overtimeStats`.
 * STRICT V3 RULE: Statistics ONLY — NEVER adds or converts to Point.
 */
const recordOvertimeCompletion = async ({
  companyId,
  employeeEmail,
  employeeName,
  startTimestamp,
  actualDurationMinutes = 0,
  recognizedDurationMinutes = 0,
  isForgotCheckout = false,
  zone = "Asia/Jakarta",
}) => {
  try {
    const email = normalizeEmail(employeeEmail);
    if (!companyId || !email) return;

    const baseTs = startTimestamp || Timestamp.now();
    const periodMonth = toPeriodMonth(baseTs, zone);
    const monthlyRef = db
      .collection("companies")
      .doc(companyId)
      .collection("performance_monthly")
      .doc(getMonthlyDocId(periodMonth, email));

    await monthlyRef.set(
      {
        companyId,
        periodMonth,
        employeeEmail: email,
        employeeName: employeeName || email,
        overtimeStats: {
          totalSessions: FieldValue.increment(1),
          completedSessions: FieldValue.increment(isForgotCheckout ? 0 : 1),
          forgotCheckoutSessions: FieldValue.increment(isForgotCheckout ? 1 : 0),
          totalActualMinutes: FieldValue.increment(Math.max(0, Math.round(Number(actualDurationMinutes) || 0))),
          totalRecognizedMinutes: FieldValue.increment(Math.max(0, Math.round(Number(recognizedDurationMinutes) || 0))),
        },
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );
  } catch (err) {
    console.error("[PerformanceService] recordOvertimeCompletion error:", err.message);
  }
};

/**
 * Record Approved Leave status transitions into `performance_monthly.attendanceStats`.
 * Handles both approval (+1) and rollback if an approved leave is changed back (-1).
 */
const recordLeaveStatusChange = async ({
  companyId,
  employeeEmail,
  employeeName,
  startDate,
  endDate,
  oldStatus,
  newStatus,
  zone = "Asia/Jakarta",
}) => {
  try {
    const email = normalizeEmail(employeeEmail);
    if (!companyId || !email) return;

    let delta = 0;
    if (oldStatus !== "approved" && newStatus === "approved") delta = 1;
    else if (oldStatus === "approved" && newStatus !== "approved") delta = -1;
    else return;

    const startObj = startDate?.toDate ? startDate.toDate() : new Date(startDate);
    const endObj = endDate?.toDate ? endDate.toDate() : new Date(endDate);
    const diffDays = Math.max(
      1,
      Math.round((endObj.getTime() - startObj.getTime()) / (1000 * 60 * 60 * 24)) + 1
    );

    const periodMonth = toPeriodMonth(startObj, zone);
    const monthlyRef = db
      .collection("companies")
      .doc(companyId)
      .collection("performance_monthly")
      .doc(getMonthlyDocId(periodMonth, email));

    await monthlyRef.set(
      {
        companyId,
        periodMonth,
        employeeEmail: email,
        employeeName: employeeName || email,
        attendanceStats: {
          approvedLeaveCount: FieldValue.increment(delta),
          approvedLeaveDays: FieldValue.increment(delta * diffDays),
        },
        updatedAt: Timestamp.now(),
      },
      { merge: true }
    );
  } catch (err) {
    console.error("[PerformanceService] recordLeaveStatusChange error:", err.message);
  }
};

module.exports = {
  getMonthlyDocId,
  getProjectPerfDocId,
  applyTaskApprovalToPerformance,
  recordAttendanceCheckIn,
  recordAttendanceCheckOut,
  recordOvertimeCompletion,
  recordLeaveStatusChange,
};

