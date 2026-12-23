const crypto = require("crypto");

const AppConfig = require("../models/AppConfig");
const User = require("../models/User");
const { MemoryCache } = require("../utils/memoryCache");
const { recordEvent, istDay } = require("./contentGuardService");
const { sessionIsActive } = require("./sessionService");
const { hasCourseAccess } = require("./courseAccessService");
const { readyCopy } = require("./videoCopyService");
const { secretsMatch } = require("../utils/crypto");

// Class recordings: what stands between "may watch" (courseAccessService) and "has the file".
//
// A signed-in student's browser can request video bytes, so a script holding their cookie could
// too. Short of paid DRM that can't be made impossible; this makes it slow, limited and visible:
//  - a play id, given when the student presses play, is needed for every byte. Only the newest
//    one works, so an account plays one recording on one device at a time;
//  - a daily limit on different recordings (COURSE_VIDEOS_PER_DAY, 0 = none);
//  - bytes are paced to a few times watching speed, with room up front for starting and seeking.
// Hitting a limit is recorded for Studio → Content protection. Admins skip all of it.
//
// Videos copied to R2 are sent by a Worker, which doesn't know the portal's session. The play
// comes with a cookie only that Worker gets, and it asks here before every piece (admitPiece).

const PLAY_TTL_MS = 6 * 60 * 60 * 1000;
const BURST_BYTES = 64 * 1024 * 1024;
const PACE_TIMES_REALTIME = 4;
const FALLBACK_BYTES_PER_MS = 1000; // ~1 MB/s while Drive hasn't worked out the duration yet
const MIN_BYTES_PER_MS = 800; // small files: room to skip around a class without being held back
const MAX_WAIT_MS = 8000; // under the request timeout; owing more than this means it isn't a player
const MAX_PATIENT_MS = 60 * 1000; // within an answer already being sent, the student is simply far ahead
const RECEIPT_TTL_MS = 60 * 60 * 1000;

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

const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex");

/**
 * Starts (or takes over) playback of one recording and returns { id, ticket }: its play id and,
 * with `ticketed`, the cookie value for the video Worker. Only the ticket's hash is kept.
 */
async function startPlay(auth, fileId, { ticketed = false } = {}) {
  if (ticketed && (await AppConfig.exists(dayIsFull()))) throw busyDay();
  const id = crypto.randomBytes(18).toString("base64url");
  const play = { id, sid: auth.sid || "", fileId, at: new Date() };
  let ticket = "";
  if (ticketed) {
    const secret = crypto.randomBytes(24).toString("base64url");
    ticket = `${auth.userId}.${secret}`;
    Object.assign(play, { tv: Number(auth.tv || 0), ticketHash: hashOf(secret) });
  }
  if (auth.role === "admin") {
    await User.updateOne({ _id: auth.userId }, { $set: { "courseAccess.play": play } });
    return { id, ticket };
  }
  const today = istDay();
  const limit = videosPerDay();
  await User.updateOne({ _id: auth.userId, "courseAccess.watched.day": { $ne: today } }, { $set: { "courseAccess.watched": { day: today, files: [] } } });
  // Checked and counted in one step, so pressing play on several recordings at once can't pass it.
  const room = limit ? { $or: [{ "courseAccess.watched.files": fileId }, { [`courseAccess.watched.files.${limit - 1}`]: { $exists: false } }] } : {};
  const started = await User.updateOne({ _id: auth.userId, ...room }, { $set: { "courseAccess.play": play }, $addToSet: { "courseAccess.watched.files": fileId } });
  if (!started.matchedCount) {
    await recordEvent(auth.userId, "recording_limited", { detail: "daily limit" });
    throw new PlayError(429, "RECORDING_DAILY_LIMIT", `You can open ${limit} different recordings a day. The ones you opened today still play; new ones open again tomorrow.`);
  }
  await recordEvent(auth.userId, "recording_play");
  return { id, ticket };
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
 * Accounts for `bytes` about to be sent. Returns how long to wait first if the student is ahead of
 * the allowed speed, and refund(unsentBytes), for a seek that cancels the rest of a chunk.
 */
async function charge(auth, bytes, { size, durationMs, patient }) {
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
  return {
    wait,
    refund: (unsent) => {
      bucket.level = Math.max(0, bucket.level - Math.max(0, unsent));
    },
  };
}

/** charge(), with the waiting done here. Returns only refund. */
async function pace(auth, bytes, { signal, ...options }) {
  const { wait, refund } = await charge(auth, bytes, options);
  if (wait > 0 && !(signal && signal.aborted)) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, wait);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  return refund;
}

// ---------------------------------------------------------------------------
// For the video Worker (routes/internalVideoRoutes.js)
// ---------------------------------------------------------------------------
/** Whose cookie this is: what a signed-in request would have in req.auth, as it was at play time. */
async function ticketHolder(ticket, playId) {
  const [, userId, secret] = /^([0-9a-f]{24})\.([\w-]{32})$/.exec(ticket) || [];
  const user = userId ? await User.findById(userId).select("role courseAccess.play").lean() : null;
  const play = user && user.courseAccess && user.courseAccess.play;
  if (!play || !play.ticketHash || !secretsMatch(hashOf(secret), play.ticketHash)) {
    if (play && play.id !== playId) throw new PlayError(409, "PLAY_REPLACED", "This account is playing a recording somewhere else.");
    throw new PlayError(403, "PLAY_REQUIRED", "Open this recording from Class recordings.");
  }
  return { userId, role: user.role, sid: play.sid, tv: play.tv };
}

const receipts = new MemoryCache(20000);

// After a jump a student gets 1 MB, then 2, 4 and 8 while they keep watching from there. On a fast
// connection a whole 8 MB arrives before the next jump, so a few quick jumps used up the allowance.
const JUMP_BYTES = 1024 * 1024;
const GROWS = 3;
const places = new MemoryCache(5000); // userId -> { play, next, step }

/** 0 after a jump, and one more for each answer that carries on where the last one ended. */
function stepAt(userId, play, start) {
  const last = places.get(userId);
  return last && last.play === play && last.next === start ? Math.min(last.step + 1, GROWS) : 0;
}

// Beyond 10 million reads a month R2 costs money. The Worker needs at most 2 reads for a piece and
// 2 more for a request, and Cloudflare's free plan stops at 100,000 requests a day. With this many
// pieces a day that is at most 9.3 million in 31 days. A 500 MB class is about 65 pieces.
const PIECES_PER_DAY = 50000;
const utcDay = () => new Date().toISOString().slice(0, 10); // Cloudflare's day, too
const dayIsFull = () => ({ key: "global", "course.pieces.day": utcDay(), "course.pieces.count": { $gte: PIECES_PER_DAY } });
const busyDay = () => new PlayError(429, "RECORDING_BUSY_DAY", "Class recordings reached their limit for today. They play again from 5:30 AM.");

/** Counts one piece, for all students together. False once the day is full. */
async function countPiece() {
  const day = utcDay();
  const { key, ...full } = dayIsFull();
  const count = { $cond: [{ $eq: ["$course.pieces.day", day] }, { $add: ["$course.pieces.count", 1] }, 1] };
  const counted = await AppConfig.updateOne({ key, $nor: [full] }, [{ $set: { "course.pieces": { day, count } } }], { timestamps: false });
  return counted.matchedCount === 1;
}

/**
 * May the Worker send this piece? Checks everything again, then charges it. Throws if not. A later
 * piece of a long answer (`more`) is allowed whole; the first may be cut (JUMP_BYTES).
 */
async function admitPiece({ fileId, version, play, ticket, start, bytes: asked, more }) {
  const auth = await ticketHolder(ticket, play);
  await checkPlay(auth, fileId, play);
  if (!(await hasCourseAccess(auth))) throw new PlayError(403, "COURSE_ONLY", "Class recordings are for Class + Notes students.");
  const copy = await readyCopy(fileId, version);
  if (!copy || start + asked > copy.size) throw new PlayError(403, "PLAY_EXPIRED", "Press play again to continue.");
  const step = stepAt(auth.userId, play, start);
  const bytes = more ? asked : Math.min(asked, JUMP_BYTES * 2 ** step);
  const { wait, refund } = auth.role === "admin"
    ? { wait: 0, refund: () => {} }
    : await charge(auth, bytes, { size: copy.size, durationMs: copy.durationMs, patient: more });
  if (!(await countPiece())) {
    refund(bytes);
    throw busyDay();
  }
  const receipt = crypto.randomBytes(18).toString("base64url");
  receipts.set(receipt, { bytes, refund }, RECEIPT_TTL_MS);
  places.set(auth.userId, { play, next: start + bytes, step }, PLAY_TTL_MS);
  return { receipt, bytes, waitMs: Math.ceil(wait) };
}

/** Gives back what the browser didn't take: once per receipt, and at most what it was charged. */
function refundPiece(receipt, unsent) {
  const paid = receipts.get(receipt);
  if (!paid) return;
  receipts.delete(receipt);
  paid.refund(Math.min(unsent, paid.bytes));
}

function resetPacing() {
  buckets.store.clear();
  receipts.clear();
  places.clear();
}

module.exports = { startPlay, checkPlay, pace, admitPiece, refundPiece, resetPacing, PLAY_TTL_MS, BURST_BYTES };
