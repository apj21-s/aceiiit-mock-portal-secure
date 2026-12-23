const crypto = require("crypto");
const mongoose = require("mongoose");

const User = require("../models/User");
const Entitlement = require("../models/Entitlement");
const PaymentRecord = require("../models/PaymentRecord");
const { logAuditEvent } = require("./auditLogService");
const AttemptSession = require("../models/AttemptSession");
const ContentGuardEvent = require("../models/ContentGuardEvent");
const { CLIENT_EVENT_TYPES } = require("../models/ContentGuardEvent");
const { optionPermutation } = require("./attemptSessionService");

// =============================================================================
// Paid-content protection for the question-wise review (and bookmarks).
//
// A website can't stop a screenshot or a phone camera. What this does instead:
//  1. Traceability: every review page carries the viewer's name, masked email and a short
//     watermark code (stored on the user, so an admin can look a leaked screenshot up).
//     Options are shown in the student's own exam order when the paper shuffles options,
//     so even a cropped screenshot matches one session.
//  2. Friction: printing / copy / right-click are blocked on review pages (browser side),
//     and the review API serves small pages with a per-minute burst limit and a daily cap.
//  3. Evidence: browser signals and server counters are stored per user per day
//     (ContentGuardEvent) and summarised for admins as a "watch list".
// Full write-up: docs/CONTENT_PROTECTION.md
// =============================================================================

const DEFAULTS = {
  REVIEW_PAGE_MAX: 12, // questions per review request (frontend asks for 12)
  REVIEW_DAILY_QUESTION_CAP: 1500, // questions served per user per IST day (0 = no cap)
  REVIEW_FLAG_QUESTIONS: 600, // daily volume that puts a user on the watch list
  DEVICE_FLAG_COUNT: 4, // distinct browsers signing in within 30 days that flags a user
};

function intEnv(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return DEFAULTS[name];
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULTS[name];
}

function guardConfig() {
  return {
    reviewPageMax: Math.max(1, Math.min(50, intEnv("REVIEW_PAGE_MAX"))),
    reviewDailyQuestionCap: intEnv("REVIEW_DAILY_QUESTION_CAP"),
    reviewFlagQuestions: intEnv("REVIEW_FLAG_QUESTIONS"),
    deviceFlagCount: Math.max(2, intEnv("DEVICE_FLAG_COUNT")),
    watermarkEnabled: process.env.REVIEW_WATERMARK !== "off",
  };
}

/** YYYY-MM-DD in Asia/Kolkata. */
function istDay(date = new Date()) {
  return new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function istDaysAgo(days, now = new Date()) {
  return istDay(new Date(now.getTime() - days * 24 * 60 * 60 * 1000));
}

// ---------------------------------------------------------------------------
// Watermark code
// ---------------------------------------------------------------------------
// Crockford-style alphabet: no 0/O or 1/I/L, so a code read off a blurry screenshot is unambiguous.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function encodeCode(buffer) {
  let out = "";
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[buffer[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function derivedCode(userId, salt = "") {
  const digest = crypto
    .createHmac("sha256", String(process.env.JWT_SECRET || ""))
    .update(`watermark:${userId}:${salt}`)
    .digest();
  return encodeCode(digest);
}

/** Normalises what an admin types ("k7q2 m9xd", "K7Q2M9XD") to the stored "K7Q2-M9XD" form. */
function normalizeCode(value) {
  const raw = String(value || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
  if (raw.length !== 8) return "";
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** The user's watermark code, created on first use. Deterministic, retried on the rare clash. */
async function watermarkCodeFor(userId) {
  const user = await User.findById(userId).select("watermarkCode").lean();
  if (!user) return "";
  if (user.watermarkCode) return user.watermarkCode;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = derivedCode(userId, attempt ? String(attempt) : "");
    try {
      const updated = await User.findOneAndUpdate(
        { _id: userId, watermarkCode: { $in: [null, undefined] } },
        { $set: { watermarkCode: code } },
        { new: true, projection: { watermarkCode: 1 } }
      ).lean();
      if (updated && updated.watermarkCode) return updated.watermarkCode;
      const again = await User.findById(userId).select("watermarkCode").lean();
      if (again && again.watermarkCode) return again.watermarkCode;
    } catch (err) {
      if (!(err && err.code === 11000)) throw err; // clash with another user's code: try the next salt
    }
  }
  return "";
}

function maskEmail(email) {
  const value = String(email || "");
  const at = value.indexOf("@");
  if (at < 1) return "";
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  // Fixed "***" so the mask doesn't reveal the length of the address.
  return `${local.length <= 2 ? local[0] : local.slice(0, 2)}***@${domain}`;
}

/** What the browser needs to draw the watermark (GET /api/content-guard/context). */
async function guardContext(auth) {
  const config = guardConfig();
  return {
    watermark: config.watermarkEnabled,
    code: await watermarkCodeFor(auth.userId),
    name: String(auth.name || "").slice(0, 60),
    email: maskEmail(auth.email),
    // Admins preview pages as students see them but aren't blocked from printing their own tools.
    exempt: auth.role === "admin",
  };
}

// ---------------------------------------------------------------------------
// Review shaping: options in the student's own exam order
// ---------------------------------------------------------------------------
// An explanation that names options by letter/number ("option (B)", "(c) is correct") or an
// option that points at others ("all of the above", "both A and B") would read wrong after
// reordering, so such questions keep the original order.
// False positives only cost the fingerprint for that question (original order is kept).
const OPTION_WORD_REF = /\b(?:option|opt\.?|choice|answer|ans\.?)\s*(?:is|:|=|-)?\s*[([]?\s*[a-d1-4]\s*[)\]]?(?![a-z0-9])/i;
const PAREN_LETTER = /(?:^|[^\w$\\])\(\s*[a-dA-D]\s*\)/; // "(b) is correct", not "f(a)"
const LETTER_PAIR = /\b[A-D]\s*(?:and|&|or|,)\s*[A-D]\b/; // "A and B", "B, C"
const OPTION_POINTER = /\b(?:all|none|both|neither)\s+(?:of\s+)?(?:the\s+)?(?:above|these|options|of them|of these)\b/i;

function refersToOptions(text) {
  const value = String(text || "");
  return OPTION_WORD_REF.test(value) || PAREN_LETTER.test(value) || LETTER_PAIR.test(value);
}

function orderIsSafe(item) {
  if (!item || !Array.isArray(item.options) || item.options.length < 2) return false;
  if (refersToOptions(item.explanation) || refersToOptions(item.prompt)) return false;
  return !item.options.some((opt) => OPTION_POINTER.test(String(opt || "")) || refersToOptions(opt));
}

function reorderItem(item, perm) {
  // perm[displayedIndex] = originalIndex
  const displayedOf = (original) => {
    if (original === null || original === undefined || original === "") return original;
    const index = perm.indexOf(Number(original));
    return index >= 0 ? index : original;
  };
  return Object.assign({}, item, {
    options: perm.map((originalIndex) => item.options[originalIndex]),
    selectedOption: displayedOf(item.selectedOption),
    correctOption: displayedOf(item.correctOption),
    optionOrder: perm,
  });
}

/**
 * Review items as this student should see them. When the paper shuffled options during the
 * exam, options come back in the same order the student saw (a per-session fingerprint).
 */
async function shapeReviewItems(attempt, items) {
  const list = Array.isArray(items) ? items : [];
  if (!attempt || !attempt.sessionId || !list.length) return list;
  const session = await AttemptSession.findById(attempt.sessionId).select("shuffleOptions shuffleSeed").lean();
  if (!session || !session.shuffleOptions || !session.shuffleSeed) return list;
  return list.map((item) => {
    if (!orderIsSafe(item)) return item;
    const perm = optionPermutation(session, String(item.questionId), item.options.length);
    return perm.every((original, displayed) => original === displayed) ? item : reorderItem(item, perm);
  });
}

// ---------------------------------------------------------------------------
// Evidence store
// ---------------------------------------------------------------------------
function asObjectId(value) {
  return value && mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(String(value)) : null;
}

/** Adds `count` to the user's counter for (today, type, attempt). Never throws. */
async function recordEvent(userId, type, { attemptId = null, testId = null, count = 1, detail = "", ipHash = "", uaHash = "" } = {}) {
  const uid = asObjectId(userId);
  if (!uid) return;
  const now = new Date();
  const update = {
    $inc: { count: Math.max(0, Math.round(Number(count) || 0)) },
    $set: { lastAt: now },
    $setOnInsert: { firstAt: now, testId: asObjectId(testId) },
  };
  if (detail) update.$set.detail = String(detail).slice(0, 120);
  const add = {};
  if (ipHash) add.ipHashes = ipHash;
  if (uaHash) add.uaHashes = uaHash;
  if (Object.keys(add).length) update.$addToSet = add;
  try {
    await ContentGuardEvent.updateOne({ userId: uid, day: istDay(now), type, attemptId: asObjectId(attemptId) }, update, { upsert: true });
  } catch (err) {
    if (err && err.code === 11000) {
      // Two upserts raced on a new key; the second one becomes a plain update.
      await ContentGuardEvent.updateOne({ userId: uid, day: istDay(now), type, attemptId: asObjectId(attemptId) }, update).catch(() => {});
    }
  }
}

/** Questions served to the user today across all review requests. */
async function reviewQuestionsServedToday(userId) {
  const uid = asObjectId(userId);
  if (!uid) return 0;
  const rows = await ContentGuardEvent.aggregate([
    { $match: { userId: uid, day: istDay(), type: "review_fetch" } },
    { $group: { _id: null, total: { $sum: "$count" } } },
  ]);
  return rows.length ? rows[0].total : 0;
}

class ReviewLimitError extends Error {
  constructor(message, code) {
    super(message);
    this.status = 429;
    this.code = code;
  }
}

/**
 * Checks the daily cap before a review page is served, then counts the page. Admins are
 * not metered.
 */
async function meterReviewPage(auth, attempt, servedCount) {
  if (!auth || auth.role === "admin" || !servedCount) return;
  const { reviewDailyQuestionCap } = guardConfig();
  if (reviewDailyQuestionCap > 0) {
    const already = await reviewQuestionsServedToday(auth.userId);
    if (already + servedCount > reviewDailyQuestionCap) {
      await recordEvent(auth.userId, "review_limited", { attemptId: attempt._id, testId: attempt.testId, detail: "daily cap" });
      throw new ReviewLimitError(
        "You've reviewed a lot of questions today. Question review opens again tomorrow; your scores and analysis stay available.",
        "REVIEW_DAILY_LIMIT"
      );
    }
  }
  await recordEvent(auth.userId, "review_fetch", { attemptId: attempt._id, testId: attempt.testId, count: servedCount });
}

const MAX_CLIENT_EVENTS = 20;

/** Browser-reported signals from POST /api/content-guard/events. Unknown types are dropped. */
async function recordClientEvents(auth, events, { ipHash = "", uaHash = "" } = {}) {
  const list = (Array.isArray(events) ? events : []).slice(0, MAX_CLIENT_EVENTS);
  let stored = 0;
  for (const event of list) {
    if (!event || !CLIENT_EVENT_TYPES.has(event.type)) continue;
    await recordEvent(auth.userId, event.type, {
      attemptId: event.attemptId,
      detail: typeof event.detail === "string" ? event.detail : "",
      ipHash,
      uaHash,
    });
    stored += 1;
  }
  return stored;
}

// ---------------------------------------------------------------------------
// Admin views
// ---------------------------------------------------------------------------
const SIGNAL_WEIGHTS = {
  print_attempt: 3,
  bookmark_print: 1,
  screenshot_key: 3,
  watermark_tamper: 5,
  copy_attempt: 1,
  context_menu: 0.5,
  blocked_shortcut: 1,
  review_limited: 5,
  recording_limited: 5,
  session_evicted: 2,
};

/**
 * Users worth a look over the last `days` days: heavy review volume, many browsers signing in,
 * device-cap evictions, print/screenshot/tamper attempts. Highest score first.
 */
async function watchList({ days = 7, limit = 50 } = {}) {
  const config = guardConfig();
  const since = istDaysAgo(Math.max(1, Math.min(90, days)) - 1);
  const deviceSince = istDaysAgo(29);
  const [signalRows, deviceRows] = await Promise.all([
    ContentGuardEvent.aggregate([
      { $match: { day: { $gte: since }, type: { $ne: "login" } } },
      { $group: { _id: { userId: "$userId", type: "$type", day: "$day" }, count: { $sum: "$count" } } },
      {
        $group: {
          _id: { userId: "$_id.userId", type: "$_id.type" },
          total: { $sum: "$count" },
          peakDay: { $max: "$count" },
        },
      },
    ]),
    ContentGuardEvent.aggregate([
      { $match: { day: { $gte: deviceSince }, type: "login" } },
      { $unwind: "$uaHashes" },
      { $group: { _id: "$userId", browsers: { $addToSet: "$uaHashes" } } },
      { $project: { browsers: { $size: "$browsers" } } },
    ]),
  ]);

  const byUser = new Map();
  const entry = (userId) => {
    const key = String(userId);
    if (!byUser.has(key)) byUser.set(key, { userId: key, signals: {}, reviewPeakDay: 0, browsers30d: 0, score: 0, reasons: [] });
    return byUser.get(key);
  };
  signalRows.forEach((row) => {
    const e = entry(row._id.userId);
    e.signals[row._id.type] = row.total;
    if (row._id.type === "review_fetch") e.reviewPeakDay = row.peakDay;
  });
  deviceRows.forEach((row) => {
    entry(row._id).browsers30d = row.browsers;
  });

  const flagged = [];
  byUser.forEach((e) => {
    let score = 0;
    Object.entries(SIGNAL_WEIGHTS).forEach(([type, weight]) => {
      const n = e.signals[type] || 0;
      if (n) {
        score += weight * Math.min(n, 20);
        e.reasons.push(`${type.replace(/_/g, " ")} ×${n}`);
      }
    });
    if (config.reviewFlagQuestions > 0 && e.reviewPeakDay >= config.reviewFlagQuestions) {
      score += 10;
      e.reasons.push(`${e.reviewPeakDay} review questions in one day`);
    }
    if (e.browsers30d >= config.deviceFlagCount) {
      score += 4 * (e.browsers30d - config.deviceFlagCount + 1);
      e.reasons.push(`${e.browsers30d} browsers signed in (30 days)`);
    }
    e.score = Math.round(score * 10) / 10;
    if (e.score >= 5) flagged.push(e);
  });
  flagged.sort((a, b) => b.score - a.score);
  const top = flagged.slice(0, Math.max(1, Math.min(200, limit)));
  const users = await User.find({ _id: { $in: top.map((e) => e.userId) } })
    .select("name email isPaid status watermarkCode activeSessions accessRevocation")
    .lean();
  const userById = new Map(users.map((u) => [String(u._id), u]));
  return top.map((e) => {
    const u = userById.get(e.userId) || {};
    return Object.assign(e, {
      name: u.name || "",
      email: u.email || "",
      isPaid: Boolean(u.isPaid),
      status: u.status || "",
      watermarkCode: u.watermarkCode || "",
      activeDevices: Array.isArray(u.activeSessions) ? u.activeSessions.length : 0,
      accessRevoked: revocationView(u.accessRevocation),
    });
  });
}

/** Admin lookup: who does a watermark code (read off a leaked screenshot) belong to? */
async function lookupCode(code) {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  const user = await User.findOne({ watermarkCode: normalized })
    .select("name email role isPaid status createdAt lastSeenAt watermarkCode activeSessions accessRevocation")
    .lean();
  if (!user) return { code: normalized, user: null, recent: [] };
  const recent = await ContentGuardEvent.find({ userId: user._id, day: { $gte: istDaysAgo(29) } })
    .sort({ lastAt: -1 })
    .limit(100)
    .select("day type count attemptId testId detail lastAt")
    .lean();
  return {
    code: normalized,
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      role: user.role,
      isPaid: Boolean(user.isPaid),
      status: user.status,
      createdAt: user.createdAt,
      lastSeenAt: user.lastSeenAt,
      devices: (user.activeSessions || []).map((s) => ({ label: s.label, createdAt: s.createdAt })),
      accessRevoked: revocationView(user.accessRevocation),
    },
    recent: recent.map((r) => ({
      day: r.day,
      type: r.type,
      count: r.count,
      attemptId: r.attemptId ? String(r.attemptId) : null,
      testId: r.testId ? String(r.testId) : null,
      detail: r.detail || "",
      lastAt: r.lastAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Revoke / restore paid access (Studio → Content protection)
// ---------------------------------------------------------------------------
class AccessActionError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function revocationView(rev) {
  if (!rev || !rev.at) return null;
  return { at: rev.at, reason: rev.reason || "" };
}

/**
 * Revokes every active paid entitlement and verified payment for the student (all seasons), the
 * same reach as Payments → Revoke, and remembers which records it switched off. The student can
 * still sign in, see scores and free content; paid papers and question review answer 402.
 */
async function revokeAccess({ adminId, userId, reason }) {
  const user = await User.findById(userId).select("email normalizedEmail role deletedAt accessRevocation");
  if (!user || user.deletedAt) throw new AccessActionError(404, "User not found", "NOT_FOUND");
  if (user.role === "admin") throw new AccessActionError(409, "Admin accounts can't be revoked here.", "ADMIN");
  const email = user.normalizedEmail || String(user.email || "").toLowerCase();
  const [ents, pays] = await Promise.all([
    Entitlement.find({ normalizedEmail: email, status: "active" }).select("_id").lean(),
    PaymentRecord.find({ normalizedEmail: email, status: "verified" }).select("_id").lean(),
  ]);
  if (!ents.length && !pays.length) {
    // Nothing to switch off (e.g. already revoked from Payments): recording an empty revocation
    // would show "Access revoked" while Restore could bring nothing back.
    throw new AccessActionError(
      409,
      "This student has no active paid access to revoke. If it was removed from Payments, restore it there.",
      "NOTHING_TO_REVOKE"
    );
  }
  const now = new Date();
  const entitlementIds = ents.map((e) => e._id);
  const paymentIds = pays.map((p) => p._id);
  if (entitlementIds.length) await Entitlement.updateMany({ _id: { $in: entitlementIds } }, { $set: { status: "revoked", revokedAt: now } });
  if (paymentIds.length) await PaymentRecord.updateMany({ _id: { $in: paymentIds } }, { $set: { status: "revoked", revokedAt: now } });
  const previous = user.accessRevocation || {};
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        isPaid: false,
        accessRevocation: {
          at: now,
          by: adminId || null,
          reason: String(reason || "").slice(0, 300),
          // A second revoke (e.g. after a new purchase) adds to what the first one switched off.
          entitlementIds: (previous.entitlementIds || []).concat(entitlementIds),
          paymentIds: (previous.paymentIds || []).concat(paymentIds),
        },
      },
    }
  );
  await logAuditEvent({
    actorUserId: adminId || null,
    action: "USER_ACCESS_REVOKED",
    entityType: "User",
    entityId: String(user._id),
    metadata: { via: "content-protection", reason: String(reason || "").slice(0, 300), entitlements: entitlementIds.length, payments: paymentIds.length },
  });
  return { revoked: { entitlements: entitlementIds.length, payments: paymentIds.length }, accessRevocation: { at: now, reason: String(reason || "").slice(0, 300) } };
}

/** Switches back on exactly the records revokeAccess switched off. No emails are sent. */
async function restoreAccess({ adminId, userId }) {
  const user = await User.findById(userId).select("email normalizedEmail deletedAt accessRevocation");
  if (!user || user.deletedAt) throw new AccessActionError(404, "User not found", "NOT_FOUND");
  const rev = user.accessRevocation;
  if (!rev || !rev.at) throw new AccessActionError(409, "This account's access wasn't revoked from Content protection.", "NOT_REVOKED");
  const [ents, pays] = await Promise.all([
    rev.entitlementIds && rev.entitlementIds.length
      ? Entitlement.updateMany({ _id: { $in: rev.entitlementIds }, status: "revoked" }, { $set: { status: "active", revokedAt: null } })
      : { modifiedCount: 0 },
    rev.paymentIds && rev.paymentIds.length
      ? PaymentRecord.updateMany({ _id: { $in: rev.paymentIds }, status: "revoked" }, { $set: { status: "verified", revokedAt: null } })
      : { modifiedCount: 0 },
  ]);
  const { hasAnyActiveEntitlement } = require("./entitlementService");
  const paid = await hasAnyActiveEntitlement(user.email);
  await User.updateOne({ _id: user._id }, { $set: { isPaid: paid, accessRevocation: null } });
  await logAuditEvent({
    actorUserId: adminId || null,
    action: "USER_ACCESS_GRANTED",
    entityType: "User",
    entityId: String(user._id),
    metadata: { via: "content-protection restore", entitlements: ents.modifiedCount || 0, payments: pays.modifiedCount || 0 },
  });
  return { restored: { entitlements: ents.modifiedCount || 0, payments: pays.modifiedCount || 0 }, isPaid: paid };
}

module.exports = {
  revokeAccess,
  restoreAccess,
  AccessActionError,
  guardConfig,
  istDay,
  normalizeCode,
  derivedCode,
  watermarkCodeFor,
  maskEmail,
  guardContext,
  orderIsSafe,
  shapeReviewItems,
  recordEvent,
  meterReviewPage,
  reviewQuestionsServedToday,
  recordClientEvents,
  watchList,
  lookupCode,
  ReviewLimitError,
  MAX_CLIENT_EVENTS,
};
