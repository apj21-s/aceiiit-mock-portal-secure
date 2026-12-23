const crypto = require("crypto");

const User = require("../models/User");
const { MemoryCache } = require("../utils/memoryCache");
const { recordEvent, istDay } = require("./contentGuardService");
const { sessionIsActive } = require("./sessionService");

// Class recordings: what stands between "may watch" (courseAccessService) and "has the file".
//
// A signed-in student's browser can request video bytes, so a script holding their cookie could
// too. Short of paid DRM that can't be made impossible; this makes it slow, limited and visible:
//  - a play id, given when the student presses play, is needed for every byte. Only the newest
//    one works, so an account plays one recording on one device at a time;
//  - a daily limit on different recordings (COURSE_VIDEOS_PER_DAY, 0 = none);
//  - bytes are paced to a few times watching speed, with room up front for starting and seeking.
// Hitting a limit is recorded for Studio → Content protection. Admins skip all of it.

const PLAY_TTL_MS = 6 * 60 * 60 * 1000;
const BURST_BYTES = 64 * 1024 * 1024;
const PACE_TIMES_REALTIME = 4;
const FALLBACK_BYTES_PER_MS = 1000; // ~1 MB/s while Drive hasn't worked out the duration yet
const MIN_BYTES_PER_MS = 800; // small files: room to skip around a class without being held back
const MAX_WAIT_MS = 8000; // under the request timeout; owing more than this means it isn't a player
const MAX_PATIENT_MS = 60 * 1000; // within an answer already being sent, the student is simply far ahead

class PlayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

function videosPerDay() {
  const raw = process.env.COURSE_VIDEOS_PER_DAY;
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isInteger(n) && n >= 0 ? n : 6;
}

/** Starts (or takes over) playback of one recording and returns its play id. */
async function startPlay(auth, fileId) {
  const user = await User.findById(auth.userId).select("courseAccess").lean();
  const today = istDay();
  const watched = user && user.courseAccess && user.courseAccess.watched;
  const files = watched && watched.day === today ? watched.files || [] : [];
  const limit = videosPerDay();
  if (limit && !files.includes(fileId) && files.length >= limit) {
    await recordEvent(auth.userId, "recording_limited", { detail: "daily limit" });
    throw new PlayError(429, "RECORDING_DAILY_LIMIT", `You can open ${limit} different recordings a day. The ones you opened today still play; new ones open again tomorrow.`);
  }
  const id = crypto.randomBytes(18).toString("base64url");
  await User.updateOne(
    { _id: auth.userId },
    {
      $set: {
        "courseAccess.play": { id, sid: auth.sid || "", fileId, at: new Date() },
        "courseAccess.watched": { day: today, files: files.includes(fileId) ? files : files.concat(fileId) },
      },
    }
  );
  await recordEvent(auth.userId, "recording_play");
  return id;
}

/**
 * Throws unless `playId` is this student's current play of this file on this device, still signed
 * in. (A long answer outlives the sign-in check its request passed.)
 */
async function checkPlay(auth, fileId, playId) {
  const user = await User.findById(auth.userId).select("role status deletedAt tokenVersion activeSessions.sid courseAccess.play").lean();
  if (!user || user.deletedAt || user.status === "disabled" || Number(user.tokenVersion || 0) !== Number(auth.tv || 0) || !sessionIsActive(user, auth.sid)) {
    throw new PlayError(401, "SIGNED_OUT", "You were signed out. Sign in again to keep watching.");
  }
  const play = user && user.courseAccess && user.courseAccess.play;
  if (!playId || !play || !play.id) throw new PlayError(403, "PLAY_REQUIRED", "Open this recording from Class recordings.");
  if (play.id !== playId || play.fileId !== fileId || (play.sid || "") !== (auth.sid || "")) {
    throw new PlayError(409, "PLAY_REPLACED", "This account is playing a recording somewhere else.");
  }
  if (Date.now() - new Date(play.at).getTime() > PLAY_TTL_MS) throw new PlayError(403, "PLAY_EXPIRED", "Press play again to continue.");
}

// Leaky bucket per student (this instance): `level` drains at the allowed speed.
const buckets = new MemoryCache(5000);

/**
 * Accounts for `bytes` about to be sent, waiting if the student is ahead of the allowed speed.
 * Returns refund(unsentBytes), for a seek that cancels the rest of a chunk.
 */
async function pace(auth, bytes, { size, durationMs, signal, patient }) {
  const speed = Math.max(MIN_BYTES_PER_MS, durationMs > 0 ? (size / durationMs) * PACE_TIMES_REALTIME : FALLBACK_BYTES_PER_MS);
  const now = Date.now();
  const bucket = buckets.get(auth.userId) || { level: 0, at: now };
  bucket.level = Math.max(0, bucket.level - (now - bucket.at) * speed);
  bucket.at = now;
  const wait = Math.max(0, (bucket.level + bytes - BURST_BYTES) / speed);
  if (wait > (patient ? MAX_PATIENT_MS : MAX_WAIT_MS)) {
    buckets.set(auth.userId, bucket, PLAY_TTL_MS);
    await recordEvent(auth.userId, "recording_limited", { detail: "faster than watching" });
    throw new PlayError(429, "RECORDING_TOO_FAST", "This recording is loading much faster than it plays. Wait a minute, then press play.");
  }
  bucket.level += bytes;
  buckets.set(auth.userId, bucket, PLAY_TTL_MS);
  if (wait > 0 && !(signal && signal.aborted)) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, wait);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return (unsent) => {
    bucket.level = Math.max(0, bucket.level - Math.max(0, unsent));
  };
}

function resetPacing() {
  buckets.store.clear();
}

module.exports = { startPlay, checkPlay, pace, resetPacing, BURST_BYTES };
