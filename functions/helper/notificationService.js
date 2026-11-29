/* eslint-disable */
const admin = require("firebase-admin");
const { Timestamp, FieldValue } = require("firebase-admin/firestore");
const { db } = require("../config/firebase");
const { normalizeEmail } = require("./authHelper");

/**
 * Send in-app notification + optional FCM push to one or more users.
 * Always fire-and-forget safe (errors are caught and logged, never fail core mutations).
 *
 * @param {Object} params
 * @param {string[]} params.recipientEmails - Target user emails
 * @param {string} params.title - Notification title
 * @param {string} params.body - Notification message body
 * @param {string} params.type - Event type (e.g. "task_assigned", "task_submitted", "task_revision", "task_approved", "task_deadline_extended", "task_cancelled", "project_pic_assigned", "auto_checkout")
 * @param {Object} [params.data={}] - Extra metadata payload (projectId, taskId, companyId, route, etc.)
 * @param {boolean} [params.sendPush=true] - Whether to also trigger FCM multicast push
 */
const sendNotifications = async ({
  recipientEmails = [],
  title,
  body,
  type,
  data = {},
  sendPush = true,
}) => {
  try {
    const uniqueEmails = [
      ...new Set(
        (Array.isArray(recipientEmails) ? recipientEmails : [recipientEmails])
          .map(normalizeEmail)
          .filter(Boolean)
      ),
    ];

    if (uniqueEmails.length === 0) return;

    const now = Timestamp.now();

    // 1. Write In-App Notifications (users/{email}/notifications)
    const inAppPromises = uniqueEmails.map((email) =>
      db
        .collection("users")
        .doc(email)
        .collection("notifications")
        .add({
          title,
          body,
          type,
          data,
          isRead: false,
          createdAt: now,
        })
        .catch((err) => {
          console.warn(`[Notification] Failed in-app write for ${email}:`, err.message);
        })
    );

    await Promise.allSettled(inAppPromises);

    if (!sendPush) return;

    // 2. Fetch FCM tokens via batch db.getAll
    const userRefs = uniqueEmails.map((email) => db.collection("users").doc(email));
    let userSnaps = [];
    try {
      userSnaps = await db.getAll(...userRefs);
    } catch (err) {
      userSnaps = await Promise.all(
        userRefs.map((ref) => ref.get().catch(() => ({ exists: false })))
      );
    }

    const tokens = [];
    const tokenOwnerMap = {};

    userSnaps.forEach((snap) => {
      if (!snap || !snap.exists) return;
      const uData = snap.data() || {};
      const userTokens = uData.fcmTokens;
      if (!userTokens) return;

      if (Array.isArray(userTokens)) {
        userTokens.forEach((t) => {
          if (t && typeof t === "string") {
            tokens.push(t);
            tokenOwnerMap[t] = snap.id;
          }
        });
      } else if (typeof userTokens === "string") {
        tokens.push(userTokens);
        tokenOwnerMap[userTokens] = snap.id;
      }
    });

    const uniqueTokens = [...new Set(tokens)];
    if (uniqueTokens.length === 0) return;

    // Stringify all values in FCM data payload (FCM requires string values)
    const fcmData = {
      title: String(title || ""),
      body: String(body || ""),
      type: String(type || "general"),
      click_action: "FLUTTER_NOTIFICATION_CLICK",
    };
    Object.keys(data || {}).forEach((k) => {
      if (data[k] !== undefined && data[k] !== null) {
        fcmData[k] = String(data[k]);
      }
    });

    const response = await admin.messaging().sendEachForMulticast({
      tokens: uniqueTokens,
      data: fcmData,
      android: { priority: "high" },
      apns: {
        payload: {
          aps: {
            contentAvailable: true,
            mutableContent: true,
            sound: "default",
          },
        },
      },
    });

    // 3. Cleanup dead tokens
    const cleanupPromises = [];
    (response.responses || []).forEach((resp, idx) => {
      if (!resp.success && resp.error) {
        const code = resp.error.code;
        if (
          code === "messaging/invalid-registration-token" ||
          code === "messaging/registration-token-not-registered"
        ) {
          const badToken = uniqueTokens[idx];
          const ownerEmail = tokenOwnerMap[badToken];
          if (ownerEmail) {
            cleanupPromises.push(
              db
                .collection("users")
                .doc(ownerEmail)
                .update({ fcmTokens: FieldValue.arrayRemove(badToken) })
                .catch(() => {})
            );
          }
        }
      }
    });

    if (cleanupPromises.length > 0) {
      await Promise.allSettled(cleanupPromises);
    }
  } catch (err) {
    console.error("[Notification] Non-fatal error:", err.message);
  }
};

module.exports = { sendNotifications };

