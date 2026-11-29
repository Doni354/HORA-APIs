/* eslint-disable */
const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/token");
const { assertCompanyAdmin, HttpError } = require("../helper/authHelper");
const projectService = require("../helper/projectService");

const handleRouteError = (res, err, fallbackMsg) => {
  if (err instanceof HttpError || err.status) {
    return res.status(err.status || 400).json({
      success: false,
      code: err.code || "REQUEST_ERROR",
      message: err.message,
    });
  }
  console.error(`[Projects Route Error] ${fallbackMsg}:`, err);
  return res.status(500).json({
    success: false,
    code: "INTERNAL_ERROR",
    message: fallbackMsg,
    error: err.message,
  });
};

// ---------------------------------------------------------
// POST /api/projects - Create Project (Admin Only)
// ---------------------------------------------------------
router.post("/", verifyToken, async (req, res) => {
  try {
    const companyId = assertCompanyAdmin(req);
    const project = await projectService.createProject({
      companyId,
      actor: req.user,
      payload: req.body,
    });

    return res.status(201).json({
      success: true,
      message: "Project berhasil dibuat.",
      data: project,
    });
  } catch (err) {
    return handleRouteError(res, err, "Gagal membuat project.");
  }
});

// ---------------------------------------------------------
// PATCH /api/projects/:projectId - Update Config & Plafon (Admin Only)
// ---------------------------------------------------------
router.patch("/:projectId", verifyToken, async (req, res) => {
  try {
    const companyId = assertCompanyAdmin(req);
    const { projectId } = req.params;
    const project = await projectService.updateProject({
      companyId,
      projectId,
      actor: req.user,
      payload: req.body,
    });

    return res.status(200).json({
      success: true,
      message: "Project berhasil diperbarui.",
      data: project,
    });
  } catch (err) {
    return handleRouteError(res, err, "Gagal memperbarui project.");
  }
});

// ---------------------------------------------------------
// PUT /api/projects/:projectId/pics - Update PIC List (Admin Only)
// ---------------------------------------------------------
router.put("/:projectId/pics", verifyToken, async (req, res) => {
  try {
    const companyId = assertCompanyAdmin(req);
    const { projectId } = req.params;
    const { picEmails } = req.body || {};

    const project = await projectService.updateProjectPics({
      companyId,
      projectId,
      actor: req.user,
      picEmails,
    });

    return res.status(200).json({
      success: true,
      message: "Daftar PIC project berhasil diperbarui.",
      data: project,
    });
  } catch (err) {
    return handleRouteError(res, err, "Gagal memperbarui PIC project.");
  }
});

// ---------------------------------------------------------
// POST /api/projects/:projectId/status - Change Status / Cascade Cancel (Admin Only)
// ---------------------------------------------------------
router.post("/:projectId/status", verifyToken, async (req, res) => {
  try {
    const companyId = assertCompanyAdmin(req);
    const { projectId } = req.params;
    const { status, reason } = req.body || {};

    const result = await projectService.updateProjectStatus({
      companyId,
      projectId,
      actor: req.user,
      status,
      reason,
    });

    return res.status(200).json({
      success: true,
      message: `Status project berhasil diubah menjadi ${status}.`,
      data: result.project,
      ...(result.cascadeSummary && { cascadeSummary: result.cascadeSummary }),
    });
  } catch (err) {
    return handleRouteError(res, err, "Gagal mengubah status project.");
  }
});

module.exports = router;

