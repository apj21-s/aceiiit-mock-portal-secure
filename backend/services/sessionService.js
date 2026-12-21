const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const User = require("../models/User");

const SESSION_COOKIE = "aceiiit_session";
const DEFAULT_SESSION_TTL_HOURS = 24;
// /auth/me re-issues the cookie once a session is older than this (sliding renewal).
const RENEW_AFTER_SECONDS = 15 * 60;

function sessionTtlSeconds() {
  const hours = Number(process.env.SESSION_TTL_HOURS || DEFAULT_SESSION_TTL_HOURS);
  const safeHours = Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 7) : DEFAULT_SESSION_TTL_HOURS;
  return Math.round(safeHours * 60 * 60);
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
  };
}

/**
 * The JWT only identifies the user, the session generation (tv) and the signed-in device (sid);
 * role/paid state is read from the DB.
 */
function signSession(user, sid) {
  const payload = { userId: String(user._id || user.id), tv: Number(user.tokenVersion || 0) };
  if (sid) payload.sid = String(sid);
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: sessionTtlSeconds() });
}

function setSessionCookie(res, user, sid) {
  res.cookie(SESSION_COOKIE, signSession(user, sid), Object.assign(cookieOptions(), { maxAge: sessionTtlSeconds() * 1000 }));
}

// ---------------------------------------------------------------------------
// Device cap (anti account-sharing). Every sign-in gets a random sid that is stored on the user
// (User.activeSessions). Only the newest MAX_ACTIVE_SESSIONS sids stay valid; signing in on one
// more device signs the oldest one out (requireAuth answers 401 SESSION_REPLACED there).
// MAX_ACTIVE_SESSIONS=0 turns the cap off. Admins get ADMIN_MAX_ACTIVE_SESSIONS.
// ---------------------------------------------------------------------------
const DEFAULT_MAX_ACTIVE_SESSIONS = 2;
const DEFAULT_ADMIN_MAX_ACTIVE_SESSIONS = 10;

function readLimit(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, 50) : fallback;
}

/** 0 = no cap. */
function maxActiveSessions(role) {
  return role === "admin"
    ? readLimit("ADMIN_MAX_ACTIVE_SESSIONS", DEFAULT_ADMIN_MAX_ACTIVE_SESSIONS)
    : readLimit("MAX_ACTIVE_SESSIONS", DEFAULT_MAX_ACTIVE_SESSIONS);
}

function newSessionId() {
  return crypto.randomBytes(12).toString("base64url");
}

/** One-way hash so device lists never hold raw IPs or user agents. */
function fingerprintHash(value) {
  if (!value) return "";
  return crypto.createHmac("sha256", String(process.env.JWT_SECRET || "")).update(`device:${value}`).digest("hex").slice(0, 16);
}

/** "Chrome on Android" style label for the signed-in devices list. */
function deviceLabel(userAgent) {
  const ua = String(userAgent || "");
  const os = /Android/i.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "iOS"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "Mac"
          : /CrOS/i.test(ua)
            ? "ChromeOS"
            : /Linux/i.test(ua)
              ? "Linux"
              : "Unknown device";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser/.test(ua)
        ? "Samsung Internet"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Chrome\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "Browser";
  return `${browser} on ${os}`;
}

function clientIpOf(req) {
  if (!req) return "";
  const cf = req.get ? String(req.get("cf-connecting-ip") || "").trim() : "";
  return cf || req.ip || "";
}

function sessionEntry(sid, req) {
  const ua = req && req.get ? String(req.get("user-agent") || "") : "";
  return {
    sid,
    createdAt: new Date(),
    ipHash: fingerprintHash(clientIpOf(req)),
    uaHash: fingerprintHash(ua),
    label: deviceLabel(ua).slice(0, 80),
  };
}

/**
 * Registers a new signed-in device and sets its cookie. With `replaceAll` (password change) every
 * other device is dropped. Returns { sid, evicted } where evicted is the number of devices that
 * were signed out to stay within the cap.
 */
async function startUserSession(res, user, req, { replaceAll = false } = {}) {
  const sid = newSessionId();
  const entry = sessionEntry(sid, req);
  const cap = maxActiveSessions(user.role);
  let evicted = 0;
  if (replaceAll) {
    await User.updateOne({ _id: user._id }, { $set: { activeSessions: [entry] } });
  } else if (cap > 0) {
    const before = await User.findOneAndUpdate(
      { _id: user._id },
      { $push: { activeSessions: { $each: [entry], $slice: -cap } } },
      { new: false, projection: { activeSessions: 1 } }
    ).lean();
    const previous = before && Array.isArray(before.activeSessions) ? before.activeSessions.length : 0;
    evicted = Math.max(0, previous + 1 - cap);
  } else {
    // No cap: still remember the device (bounded) so admins can see it.
    await User.updateOne({ _id: user._id }, { $push: { activeSessions: { $each: [entry], $slice: -50 } } });
  }
  setSessionCookie(res, user, sid);
  // Evidence for the account-sharing watch list (lazy require: contentGuardService loads models
  // and services that load this file).
  const { recordEvent } = require("./contentGuardService");
  await recordEvent(user._id, "login", { ipHash: entry.ipHash, uaHash: entry.uaHash, detail: entry.label });
  if (evicted) await recordEvent(user._id, "session_evicted", { count: evicted, detail: entry.label });
  return { sid, evicted };
}

/** Signs this device out (logout). */
async function endUserSession(userId, sid) {
  if (!userId || !sid) return;
  await User.updateOne({ _id: userId }, { $pull: { activeSessions: { sid: String(sid) } } });
}

/**
 * True when the token's device is still signed in. Tokens issued before device tracking (no sid)
 * stay valid until they expire or /auth/me renews them with a sid.
 */
function sessionIsActive(user, sid) {
  if (!sid) return true;
  if (maxActiveSessions(user.role) === 0) return true;
  const list = Array.isArray(user.activeSessions) ? user.activeSessions : [];
  return list.some((s) => s && s.sid === String(sid));
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, cookieOptions());
}

function verifySessionToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

/** Invalidates every outstanding session for the user. Returns the new token version. */
async function revokeAllSessions(userId) {
  const updated = await User.findByIdAndUpdate(
    userId,
    { $inc: { tokenVersion: 1 }, $set: { activeSessions: [] } },
    { new: true }
  ).select("tokenVersion");
  return updated ? updated.tokenVersion : null;
}

function shouldRenew(issuedAtSeconds) {
  if (!issuedAtSeconds) return true;
  return Math.floor(Date.now() / 1000) - Number(issuedAtSeconds) >= RENEW_AFTER_SECONDS;
}

module.exports = {
  SESSION_COOKIE,
  sessionTtlSeconds,
  signSession,
  setSessionCookie,
  clearSessionCookie,
  verifySessionToken,
  revokeAllSessions,
  shouldRenew,
  maxActiveSessions,
  startUserSession,
  endUserSession,
  sessionIsActive,
  fingerprintHash,
  deviceLabel,
  clientIpOf,
};
