const User = require("../models/User");
const { SESSION_COOKIE, verifySessionToken, sessionIsActive } = require("../services/sessionService");

const PRESENCE_TOUCH_INTERVAL_MS = 60 * 1000;

function touchUserPresence(userId) {
  if (!userId) return;
  const now = new Date();
  const threshold = new Date(Date.now() - PRESENCE_TOUCH_INTERVAL_MS);
  User.updateOne(
    {
      _id: userId,
      deletedAt: null,
      $or: [
        { lastSeenAt: { $exists: false } },
        { lastSeenAt: null },
        { lastSeenAt: { $lt: threshold } },
      ],
    },
    { $set: { lastSeenAt: now } }
  ).catch(function () {});
}

// Sessions are cookie-only. Bearer headers are deliberately ignored so the browser
// never needs to hold a readable token (no localStorage JWTs).
function extractToken(req) {
  const fromParser = req.cookies && req.cookies[SESSION_COOKIE];
  return fromParser ? String(fromParser) : null;
}

const SESSION_USER_FIELDS = "name email role isPaid status deletedAt tokenVersion activeSessions.sid accessRevocation.at";

/** Paid access was paused from Content protection: say so, instead of "buy Test Series". */
const ACCESS_PAUSED_MESSAGE =
  "Your paid access is paused after a content review. Your scores and free tests stay available. To appeal, reply to our email or write to support@aceiiit.in.";

function explainPausedAccess(res) {
  const json = res.json.bind(res);
  res.json = function (body) {
    if (res.statusCode === 402 && body && body.code === "PAYMENT_REQUIRED") {
      body = { ...body, error: ACCESS_PAUSED_MESSAGE, accessPaused: true };
    }
    return json(body);
  };
}

/**
 * Authenticates the session cookie against the *current* user record on every request.
 * Deleted/disabled users and revoked sessions (tokenVersion mismatch) are rejected
 * immediately; role and paid state always come from the database, never the JWT.
 */
async function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  let payload;
  try {
    payload = verifySessionToken(token);
  } catch (_err) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const user = payload && payload.userId
      ? await User.findById(payload.userId).select(SESSION_USER_FIELDS).lean()
      : null;
    if (
      !user ||
      user.deletedAt ||
      user.status === "disabled" ||
      Number(user.tokenVersion || 0) !== Number(payload.tv)
    ) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!sessionIsActive(user, payload.sid)) {
      // This device was signed out because the account signed in on more devices than allowed.
      return res.status(401).json({
        error: "You were signed out because this account signed in on another device.",
        code: "SESSION_REPLACED",
      });
    }
    req.auth = {
      userId: String(user._id),
      role: user.role,
      email: user.email,
      isPaid: Boolean(user.isPaid),
      name: user.name,
      tv: Number(user.tokenVersion || 0),
      sid: payload.sid ? String(payload.sid) : null,
      iat: payload.iat,
      accessPaused: Boolean(user.accessRevocation && user.accessRevocation.at),
    };
    if (req.auth.accessPaused) explainPausedAccess(res);
    touchUserPresence(user._id);
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireAdmin(req, res, next) {
  if (!req.auth || req.auth.role !== "admin") {
    return res.status(403).json({ error: "Forbidden" });
  }
  return next();
}

module.exports = { requireAuth, requireAdmin };
