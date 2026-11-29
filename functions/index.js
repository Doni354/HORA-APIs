/* eslint-disable */
const admin = require("firebase-admin");
admin.initializeApp();
const { onRequest } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2/options");
const express = require("express");
const cors = require("cors");
const loginRoutes = require("./routes/login");
const absensiRoutes = require("./routes/absensi");
const profileRoutes = require("./routes/profile");
const companyRoutes = require("./routes/company");
const berkasRoutes = require("./routes/berkas");
const izinRoutes = require("./routes/izin");
const kontakRoutes = require("./routes/kontak");
const arsipRoutes = require("./routes/arsip");
const inboxRoutes = require("./routes/inbox");
const tugasRoutes = require("./routes/tugas");
const projectRoutes = require("./routes/project");
const reimburseRoutes = require("./routes/reimburse");
const subscriptionRoutes = require("./routes/subscription");
const FCM = require("./FCM/fcm");
const { scheduledAccountCleanup, cleanupOrphanUploads, scheduledAttendanceAutoCheckout } = require("./scheduler/scheduler");

const { notifRTDN } = require("./scheduler/rtdn");
// ---------------------------------------------------------
// FCM
// ---------------------------------------------------------
// Export function
exports.notifFCM = FCM.notifFCM;

// ---------------------------------------------------------
// SCHEDULER: Auto-delete expired accounts (daily 02:00 WIB)
// ---------------------------------------------------------
exports.scheduledAccountCleanup = scheduledAccountCleanup;

// ---------------------------------------------------------
// SCHEDULER: Cleanup orphan R2 uploads (hourly)
// ---------------------------------------------------------
exports.cleanupOrphanUploads = cleanupOrphanUploads;

// ---------------------------------------------------------
// SCHEDULER: Attendance & Overtime Auto-Checkout (hourly)
// ---------------------------------------------------------
exports.scheduledAttendanceAutoCheckout = scheduledAttendanceAutoCheckout;


// ---------------------------------------------------------
// PUB/SUB: Google Play RTDN (Real-time Developer Notifications)
// ---------------------------------------------------------
exports.notifRTDN = notifRTDN;

// ---------------------------------------------------------
// Cloud Functions Global Config
// ---------------------------------------------------------
setGlobalOptions({
  region: "asia-southeast2",
  memory: "256MiB",
  consumeRawBody: true,
  timeoutSeconds: 60,
});

// ---------------------------------------------------------
// Express App
// ---------------------------------------------------------
const app = express();
app.use(cors({ origin: true }));
app.use(express.json());
app.options("*", cors());

app.use("/api/login", loginRoutes);
app.use("/api/absensi", absensiRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/user-storage", (req, res, next) => {
  req.url = "/user-storage" + (req.url === "/" ? "" : req.url);
  profileRoutes(req, res, next);
});
app.use("/api/company", companyRoutes);
app.use("/api/berkas", berkasRoutes);
app.use("/api/izin", izinRoutes);
app.use("/api/kontak", kontakRoutes);
app.use("/api/arsip", arsipRoutes);
app.use("/api/inbox", inboxRoutes);
app.use("/api/tugas", tugasRoutes);
app.use("/api/projects", projectRoutes);
app.use("/api/reimburse", reimburseRoutes);
app.use("/api/subscription", subscriptionRoutes);
// ---------------------------------------------------------
// TEST
// ---------------------------------------------------------
app.get("/test", (req, res) => {
  console.log(
    "[v0] Test endpoint called - method:",
    req.method,
    "origin:",
    req.headers.origin
  );
  res
    .status(200)
    .header("Access-Control-Allow-Origin", "*")
    .header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
    .header("Access-Control-Allow-Headers", "Content-Type, Authorization")
    .send("Function is working!");
});

// ---------------------------------------------------------
// EXPORT SINGLE FUNCTION (Gen2)
// ---------------------------------------------------------
exports.api = onRequest(app);
