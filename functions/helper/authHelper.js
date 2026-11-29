/* eslint-disable */
const { db } = require("../config/firebase");
const jwt = require("jsonwebtoken");

/**
 * Custom HTTP Error class for clean controller error mapping
 */
class HttpError extends Error {
  constructor(status, message, code = null) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Sanitize email string into a Firestore-safe document ID or map key.
 * Replaces "." with "_dot_" and "@" with "_at_" to avoid nested path issues.
 */
const sanitizeEmailKey = (email) => {
  if (!email || typeof email !== "string") return "";
  return email
    .trim()
    .toLowerCase()
    .replace(/@/g, "_at_")
    .replace(/\./g, "_dot_");
};

/**
 * Normalize email to canonical lowercase trimmed string
 */
const normalizeEmail = (email) => {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
};

/**
 * Format Date or Firestore Timestamp into "YYYY-MM" in company timezone (default Asia/Jakarta)
 */
const toPeriodMonth = (dateOrTimestamp, zone = "Asia/Jakarta") => {
  const dateObj =
    dateOrTimestamp && typeof dateOrTimestamp.toDate === "function"
      ? dateOrTimestamp.toDate()
      : dateOrTimestamp instanceof Date
      ? dateOrTimestamp
      : new Date(dateOrTimestamp || Date.now());

  const localDateStr = dateObj.toLocaleDateString("en-CA", { timeZone: zone }); // "YYYY-MM-DD"
  return localDateStr.slice(0, 7); // "YYYY-MM"
};

/**
 * Resolve & enforce company tenant isolation from req.user vs params/body/query
 */
const resolveCompanyContext = (req, explicitCompanyId = null) => {
  if (!req.user) {
    throw new HttpError(401, "Unauthorized. Token tidak ditemukan.", "UNAUTHORIZED");
  }

  const targetCompanyId =
    explicitCompanyId ||
    req.params?.companyId ||
    req.body?.IDPerusahaan ||
    req.body?.idPerusahaan ||
    req.body?.companyId ||
    req.query?.IDPerusahaan ||
    req.query?.idPerusahaan ||
    req.query?.idperusahaan ||
    req.user.idCompany;

  if (!targetCompanyId) {
    throw new HttpError(
      400,
      "ID Company tidak valid atau user tidak terikat dengan perusahaan.",
      "INVALID_COMPANY"
    );
  }

  if (req.user.idCompany !== targetCompanyId) {
    throw new HttpError(
      403,
      "Akses ditolak. Anda bukan anggota perusahaan ini.",
      "CROSS_COMPANY_FORBIDDEN"
    );
  }

  return targetCompanyId;
};

/**
 * Ensure requester is Company Admin
 */
const assertCompanyAdmin = (req, companyId = null) => {
  const resolvedCompanyId = resolveCompanyContext(req, companyId);
  if (req.user.role !== "admin") {
    throw new HttpError(
      403,
      "Akses ditolak. Hanya Admin perusahaan yang memiliki hak ini.",
      "ADMIN_ONLY"
    );
  }
  return resolvedCompanyId;
};

/**
 * Ensure requester is registered as a PIC on the target Project.
 * IMPORTANT V3 RULE: Admin who is NOT in project.picEmails is REJECTED (403 NOT_PROJECT_PIC).
 * Supports running inside a Firestore transaction when `transaction` is passed.
 */
const assertProjectPic = async (req, companyId, projectId, transaction = null) => {
  const resolvedCompanyId = resolveCompanyContext(req, companyId);
  if (!projectId) {
    throw new HttpError(400, "projectId wajib diisi.", "MISSING_PROJECT_ID");
  }

  const projectRef = db
    .collection("companies")
    .doc(resolvedCompanyId)
    .collection("projects")
    .doc(projectId);

  const projectSnap = transaction
    ? await transaction.get(projectRef)
    : await projectRef.get();

  if (!projectSnap.exists) {
    throw new HttpError(404, "Project tidak ditemukan.", "PROJECT_NOT_FOUND");
  }

  const projectData = projectSnap.data();
  const userEmail = normalizeEmail(req.user.email);
  const picEmails = Array.isArray(projectData.picEmails)
    ? projectData.picEmails.map(normalizeEmail)
    : [];

  if (!picEmails.includes(userEmail)) {
    throw new HttpError(
      403,
      "Akses ditolak. Hanya PIC Project yang berhak mengelola Task pada Project ini.",
      "NOT_PROJECT_PIC"
    );
  }

  return {
    companyId: resolvedCompanyId,
    projectRef,
    projectData,
  };
};

/**
 * Generate short-lived signed export download token (default 24h) for email links
 */
const signExportToken = (payload, expiresIn = "24h") => {
  const secret = process.env.JWT_SECRET || "vorce_fallback_export_secret";
  return jwt.sign({ ...payload, purpose: "arsip_export" }, secret, { expiresIn });
};

/**
 * Verify signed export download token
 */
const verifyExportToken = (token) => {
  const secret = process.env.JWT_SECRET || "vorce_fallback_export_secret";
  const decoded = jwt.verify(token, secret);
  if (decoded.purpose !== "arsip_export") {
    throw new Error("Invalid export token purpose");
  }
  return decoded;
};

module.exports = {
  HttpError,
  sanitizeEmailKey,
  normalizeEmail,
  toPeriodMonth,
  resolveCompanyContext,
  assertCompanyAdmin,
  assertProjectPic,
  signExportToken,
  verifyExportToken,
};

