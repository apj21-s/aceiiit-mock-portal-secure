const { verifyPassword } = require("../utils/password");
const { z } = require("zod");

const Attempt = require("../models/Attempt");
const Bookmark = require("../models/Bookmark");
const Entitlement = require("../models/Entitlement");
const IntegrityEvent = require("../models/IntegrityEvent");
const PaymentRecord = require("../models/PaymentRecord");
const MentorConversation = require("../models/MentorConversation");
const MentorMessage = require("../models/MentorMessage");
const MentorUsage = require("../models/MentorUsage");
const Reminder = require("../models/Reminder");
const User = require("../models/User");
const { logAuditEvent } = require("../services/auditLogService");
const { clearSessionCookie } = require("../services/sessionService");
const { removeGoogleCalendarData } = require("../services/accountPurgeService");
const {
  NAME_CHANGE_LIMIT,
  NAME_CHANGE_COOLDOWN_MS,
  NAME_HISTORY_CAP,
  validateDisplayName,
  nameChangeState,
} = require("../utils/nameChange");

// Self-service data rights: download your data, and delete your account.

async function exportMyData(req, res, next) {
  try {
    const userId = req.auth.userId;
    // passwordHash is select:false; it is read only to report "password sign-in: yes/no".
    const user = await User.findById(userId).select("+passwordHash").lean();
    if (!user) return res.status(404).json({ error: "User not found" });
    const email = String(user.normalizedEmail || user.email || "").toLowerCase();
    const [attempts, reminders, entitlements, payments, integrityEvents, mentorConversations, mentorMessages, mentorUsage, bookmarks] = await Promise.all([
      Attempt.find({ userId })
        .select("testId attemptNumber score accuracy correctCount wrongCount skippedCount timeTakenSeconds submittedAt submittedReason isPractice integrity sectionWise topicWise")
        .sort({ submittedAt: -1 })
        .lean(),
      Reminder.find({ userId }).select("title testId plannedAt remindAt reminderMinutes subjectFocus notes deliveryState sentAt cancelledAt").lean(),
      Entitlement.find({ normalizedEmail: email }).select("seasonId tier status source grantedAt revokedAt expiresAt").lean(),
      PaymentRecord.find({ normalizedEmail: email }).select("seasonId status source verifiedAt revokedAt createdAt").lean(),
      IntegrityEvent.find({ userId }).select("sessionId testId type counted clientAt receivedAt durationMs").sort({ receivedAt: 1 }).limit(5000).lean(),
      MentorConversation.find({ userId }).select("title attemptId createdAt lastMessageAt").sort({ createdAt: 1 }).lean(),
      MentorMessage.find({ userId }).select("conversationId role content status createdAt").sort({ createdAt: 1 }).limit(20000).lean(),
      MentorUsage.find({ userId }).select("period used").sort({ period: 1 }).lean(),
      Bookmark.find({ userId, deletedAt: null })
        .select("questionId snapshot sources reasons note collections srs masteredAt archivedAt createdAt updatedAt -_id")
        .sort({ createdAt: 1 })
        .limit(5000)
        .lean(),
    ]);
    const messagesByConversation = mentorMessages.reduce((acc, m) => {
      (acc[String(m.conversationId)] = acc[String(m.conversationId)] || []).push({ role: m.role, content: m.content, status: m.status, createdAt: m.createdAt });
      return acc;
    }, {});
    const exportDoc = {
      exportedAt: new Date().toISOString(),
      profile: {
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        createdAt: user.createdAt,
        lastSeenAt: user.lastSeenAt,
        signInMethods: { password: Boolean(user.passwordHash), google: Boolean(user.googleSubject), apple: Boolean(user.appleSubject) },
      },
      attempts,
      reminders,
      bookmarks,
      entitlements,
      payments,
      examIntegrityEvents: integrityEvents,
      mentor: {
        conversations: mentorConversations.map((c) => ({
          title: c.title,
          attemptId: c.attemptId || null,
          createdAt: c.createdAt,
          lastMessageAt: c.lastMessageAt,
          messages: messagesByConversation[String(c._id)] || [],
        })),
        monthlyReplies: mentorUsage.map((u) => ({ period: u.period, replies: u.used })),
      },
    };
    res.set("Cache-Control", "no-store");
    res.set("Content-Disposition", `attachment; filename="aceiiit-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
    return res.json(exportDoc);
  } catch (err) {
    return next(err);
  }
}

const deleteSchema = z.object({
  password: z.string().max(200).optional(),
  confirm: z.literal("DELETE MY ACCOUNT"),
});

/**
 * Deletes the account: signs out every session and revokes Google Calendar access immediately,
 * and moves the account to trash. It is purged automatically 30 days later (or earlier by an
 * admin): attempts anonymized, personal data removed (accountPurgeService).
 * Password accounts must re-enter their password.
 */
async function deleteMyAccount(req, res, next) {
  try {
    const parsed = deleteSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Type "DELETE MY ACCOUNT" to confirm.', code: "CONFIRMATION_REQUIRED" });
    }
    const user = await User.findById(req.auth.userId).select("+passwordHash");
    if (!user || user.deletedAt) return res.status(404).json({ error: "User not found" });
    if (user.role === "admin") {
      return res.status(400).json({ error: "Admin accounts can't be self-deleted. Ask another admin to remove the account." });
    }
    if (user.passwordHash) {
      const ok = parsed.data.password ? await verifyPassword(parsed.data.password, user.passwordHash) : false;
      if (!ok) return res.status(401).json({ error: "Incorrect password.", code: "REAUTH_FAILED" });
    }
    user.deletedAt = new Date();
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();
    await Reminder.updateMany({ userId: user._id, cancelledAt: null }, { $set: { cancelledAt: new Date(), deliveryState: "cancelled" } });
    // Google Calendar access is revoked and its data removed now; the rest of the account is
    // purged automatically after the 30-day grace period (accountPurgeService).
    await removeGoogleCalendarData(user._id);
    await logAuditEvent({
      actorUserId: user._id,
      action: "ACCOUNT_DELETION_REQUESTED",
      entityType: "User",
      entityId: String(user._id),
      metadata: { selfService: true },
    });
    clearSessionCookie(res);
    return res.json({ ok: true, message: "Your account has been deleted and you have been signed out." });
  } catch (err) {
    return next(err);
  }
}

function nameBlockedResponse(res, user, now) {
  if (Number(user.nameChangeCount || 0) >= NAME_CHANGE_LIMIT) {
    return res.status(403).json({
      error: `You've used all ${NAME_CHANGE_LIMIT} name changes. Contact support to change it again.`,
      code: "NAME_CHANGE_LIMIT",
      nameChangesLeft: 0,
      nextNameChangeAt: null,
    });
  }
  const state = nameChangeState(user, now);
  return res.status(429).json({
    error: "You can change your name once every 3 days.",
    code: "NAME_CHANGE_COOLDOWN",
    nameChangesLeft: state.nameChangesLeft,
    nextNameChangeAt: state.nextNameChangeAt,
  });
}

/**
 * PATCH /api/account/name { name }. Students get NAME_CHANGE_LIMIT changes in total, at most one
 * per 72 h; admins are not limited. The limit is enforced by one conditional updateOne, so two
 * parallel requests cannot both pass the check.
 */
async function changeMyName(req, res, next) {
  try {
    const parsed = validateDisplayName(req.body && req.body.name);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error, code: "INVALID_NAME" });
    const name = parsed.name;

    const user = await User.findById(req.auth.userId).select("name role nameChangeCount nameChangedAt deletedAt").lean();
    if (!user || user.deletedAt) return res.status(404).json({ error: "User not found" });
    const current = String(user.name || "").replace(/\s+/g, " ").trim();
    if (current.toLowerCase() === name.toLowerCase()) {
      return res.status(400).json({ error: "That's already your name.", code: "NAME_UNCHANGED" });
    }

    const now = new Date();
    const isAdmin = user.role === "admin";
    const filter = { _id: user._id, deletedAt: null };
    const update = {
      $set: { name },
      $push: { nameHistory: { $each: [{ from: user.name, to: name, at: now }], $slice: -NAME_HISTORY_CAP } },
    };
    if (!isAdmin) {
      filter.role = "student";
      filter.nameChangeCount = { $not: { $gte: NAME_CHANGE_LIMIT } };
      filter.$or = [{ nameChangedAt: null }, { nameChangedAt: { $lte: new Date(now.getTime() - NAME_CHANGE_COOLDOWN_MS) } }];
      update.$set.nameChangedAt = now;
      update.$inc = { nameChangeCount: 1 };
    }
    const result = await User.updateOne(filter, update);
    if (!result.modifiedCount) {
      const fresh = await User.findById(user._id).select("role nameChangeCount nameChangedAt").lean();
      if (!fresh) return res.status(404).json({ error: "User not found" });
      return nameBlockedResponse(res, fresh, now.getTime());
    }

    await logAuditEvent({
      actorUserId: user._id,
      action: "USER_NAME_CHANGED",
      entityType: "User",
      entityId: String(user._id),
      before: { name: user.name },
      after: { name },
      metadata: { selfService: true },
    });

    const state = isAdmin
      ? nameChangeState({ role: "admin" })
      : nameChangeState({ role: "student", nameChangeCount: Number(user.nameChangeCount || 0) + 1, nameChangedAt: now }, now.getTime());
    return res.json({ name, ...state });
  } catch (err) {
    return next(err);
  }
}

module.exports = { exportMyData, deleteMyAccount, changeMyName };
