const crypto = require("crypto");
const { setTimeout: sleep } = require("timers/promises");

const AppConfig = require("../models/AppConfig");
const VideoCopy = require("../models/VideoCopy");
const { videoSettings } = require("../config/env");
const drive = require("./driveService");
const { logger, errorSummary } = require("../utils/logger");

// Class videos play from a private Cloudflare R2 bucket, through a Worker, so their bytes never
// pass through this server. This keeps the bucket matching the course folder in Google Drive:
// - it copies one video at a time, in parts. The Worker fetches each part from Drive itself;
// - a changed file gets a new copy, and the old one plays until that is ready;
// - a copy goes once its file has been out of the folder for a day;
// - nothing is copied past VIDEO_STORAGE_GB, because R2 bills above its free 10 GB. The Worker
//   refuses it past 9.5 GB as well.
// Without VIDEO_WORKER_URL none of this runs and videos play from Drive.

const PART_BYTES = 64 * 1024 * 1024;
const TRIES = 3;
const CALL_TIMEOUT_MS = 4 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000; // longer than one call, so it can't run out during one
const SYNC_MS = 5 * 60 * 1000;
const GONE_MS = 24 * 60 * 60 * 1000;
const FAILED_AGAIN_MS = 60 * 60 * 1000;

const me = crypto.randomUUID();
const timing = { retryMs: 2000 }; // tests shorten it
let stopping = new AbortController();
let timer = null;
let running = null;
let again = false;

/** The server is stopping, or another one took over: leave everything as it is for the next run. */
class Stopped extends Error {}

const REASONS = {
  DRIVE_FAILED: "Google Drive didn't send the file",
  DRIVE_LENGTH: "Google Drive sent only part of the file",
  STORAGE_FAILED: "the video storage didn't accept it",
  SIZE_MISMATCH: "the copy came out a different size",
  UNAUTHORIZED: "the video service refused the portal (check VIDEO_WORKER_SECRET)",
};

/** A failure in words for the admin. Never repeats what the Worker wrote, only looks at its code. */
class CopyError extends Error {
  constructor(status, code) {
    super(!status ? "the video service didn't answer" : Object.hasOwn(REASONS, code || "") ? REASONS[code] : `the video service answered ${status}`);
    this.status = status;
    this.full = code === "STORAGE_FULL";
  }
}

// ---------------------------------------------------------------------------
// One run at a time, also while a deploy has two servers up
// ---------------------------------------------------------------------------
async function holdLease() {
  if (stopping.signal.aborted) return false;
  const now = Date.now();
  const held = await AppConfig.updateOne(
    { key: "global", $or: [{ "course.copier.by": me }, { "course.copier.until": { $not: { $gt: new Date(now) } } }] },
    { $set: { "course.copier": { by: me, until: new Date(now + LEASE_MS) } } },
    { timestamps: false }
  );
  return held.matchedCount === 1;
}

function dropLease() {
  return AppConfig.updateOne({ key: "global", "course.copier.by": me }, { $unset: { "course.copier": 1 } }, { timestamps: false }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Talking to the Worker
// ---------------------------------------------------------------------------
async function worker(method, path, body) {
  if (!(await holdLease())) throw new Stopped(); // every call renews it
  const { url, secret } = videoSettings();
  let res;
  let data;
  try {
    res = await fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([stopping.signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
    });
    data = await res.json().catch(() => ({}));
  } catch (_err) {
    throw new CopyError(0);
  }
  if (!res.ok) throw new CopyError(res.status, data && data.code);
  return data || {};
}

/** Tries again when trying again can help: no answer, busy, or an error on the other side. */
async function retrying(fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Stopped || stopping.signal.aborted) throw new Stopped();
      if (attempt === TRIES || (err.status && err.status < 500 && err.status !== 429)) throw err;
      await sleep(attempt * timing.retryMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  }
}

async function bucketUsage() {
  const usage = await retrying(() => worker("GET", "/copy/usage"));
  // Without a real number there is no telling whether a copy would cost money.
  if (!Number.isFinite(usage.bytes) || usage.bytes < 0 || !Array.isArray(usage.objects)) throw new CopyError(502);
  return usage;
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------
const keyOf = (video) => `${video.fileId}/${video.version}`;
const partsOf = (size) => Math.ceil(size / PART_BYTES);

async function save(row, fields) {
  Object.assign(row, fields);
  await VideoCopy.updateOne({ _id: row._id }, { $set: fields });
}

/**
 * Cancels an upload that won't be finished. If that fails the run ends here, and the next one
 * starts with it: its parts take up space that the bucket's list doesn't show.
 */
async function dropUpload(row) {
  if (!row.uploadId) return;
  await retrying(() => worker("POST", "/copy/abort", { key: row._id, uploadId: row.uploadId })).catch((err) => {
    if (err.status !== 404) throw err;
  });
  await save(row, { uploadId: "" });
}

/** Whatever was being copied when the last run ended is cancelled and waits its turn again. */
async function dropUnfinished() {
  for (const row of await VideoCopy.find({ $or: [{ state: "copying" }, { uploadId: { $ne: "" } }] }).lean()) {
    if (row.state === "copying") await save(row, { state: "waiting", partsDone: 0 });
    await dropUpload(row);
  }
}

/** Says whether the copy is gone. */
async function remove(row) {
  try {
    await save(row, { state: "waiting" }); // not playable from here on, even if the rest fails
    await retrying(() => worker("POST", "/copy/delete", { key: row._id }));
    await VideoCopy.deleteOne({ _id: row._id });
    return true;
  } catch (err) {
    if (!(err instanceof CopyError)) throw err;
    logger.warn({ err: errorSummary(err), video: row.fileId }, "old video copy couldn't be removed");
    return false;
  }
}

/**
 * Frees `over` bytes for a video by removing copies that would go later anyway: of files deleted
 * from the folder, longest gone first, then this file's previous version. Removes only as many as
 * needed, and none at all if they wouldn't be enough. Says whether the video fits now.
 */
async function makeRoom(row, over, objects) {
  const sizes = new Map(objects.map((object) => [object.key, object.size]));
  const old = (await VideoCopy.find({ _id: { $ne: row._id }, $or: [{ missingSince: { $ne: null } }, { fileId: row.fileId }] }).lean())
    .filter((copy) => sizes.has(copy._id))
    .sort((a, b) => (a.fileId === row.fileId) - (b.fileId === row.fileId) || a.missingSince - b.missingSince);
  if (old.reduce((sum, copy) => sum + sizes.get(copy._id), 0) < over) return false;
  for (const copy of old) {
    if (over > 0 && (await remove(copy))) over -= sizes.get(copy._id);
  }
  return over <= 0;
}

/** Makes the rows match the folder's (complete) list; returns the rows of its current files. */
async function matchRows(videos) {
  const current = new Map(videos.map((video) => [video.fileId, video]));
  const rows = await VideoCopy.find().lean();
  const ready = new Set(rows.filter((row) => row.state === "ready").map((row) => row._id));
  for (const row of rows) {
    const video = current.get(row.fileId);
    if (!video) {
      if (!row.missingSince) await save(row, { missingSince: new Date() });
      else if (Date.now() - row.missingSince.getTime() > GONE_MS) await remove(row);
    } else if (row.version !== video.version && (row.state !== "ready" || ready.has(keyOf(video)))) {
      await remove(row);
    } else if (row.missingSince) {
      await save(row, { missingSince: null });
    }
  }
  for (const video of videos) {
    const { fileId, version, name, size, durationMs } = video;
    await VideoCopy.updateOne({ _id: keyOf(video) }, { $set: { name, durationMs }, $setOnInsert: { fileId, version, size } }, { upsert: true });
  }
  return VideoCopy.find({ _id: { $in: videos.map(keyOf) } }).sort({ createdAt: 1 }).lean();
}

function isDue(row) {
  if (row.state === "failed") return Date.now() - new Date(row.endedAt || 0).getTime() > FAILED_AGAIN_MS;
  return row.state === "waiting" || row.state === "full";
}

async function upload(row, contentType) {
  const key = row._id;
  const { uploadId } = await retrying(() => worker("POST", "/copy/start", { key, contentType, size: row.size }));
  if (!uploadId) throw new CopyError(502);
  await save(row, { state: "copying", uploadId: String(uploadId), partsDone: 0, error: "" });
  const parts = [];
  for (let start = 0; start < row.size; start += PART_BYTES) {
    const partNumber = parts.length + 1;
    const end = Math.min(start + PART_BYTES, row.size) - 1;
    const { etag } = await retrying(async () => worker("POST", "/copy/part", { key, uploadId, partNumber, start, end, driveToken: await drive.accessToken() }));
    if (!etag) throw new CopyError(502);
    parts.push({ partNumber, etag });
    await save(row, { partsDone: partNumber });
  }
  const { size } = await retrying(() => worker("POST", "/copy/finish", { key, uploadId, parts, size: row.size }));
  if (size !== row.size) throw new CopyError(502, "SIZE_MISMATCH");
}

async function copy(row, contentType) {
  try {
    const usage = await bucketUsage();
    const stored = usage.objects.find((object) => object.key === row._id);
    // Already there: the server stopped between finishing the copy and writing that down.
    if (!stored || stored.size !== row.size) {
      const over = usage.bytes - (stored ? stored.size : 0) + row.size - videoSettings().maxBytes;
      if (over > 0 && !(await makeRoom(row, over, usage.objects))) {
        await save(row, { state: "full", error: "", endedAt: new Date() });
        return;
      }
      await upload(row, contentType);
    }
    await save(row, { state: "ready", uploadId: "", error: "", endedAt: new Date() });
    logger.info({ video: row.fileId, bytes: row.size }, "class video copied");
  } catch (err) {
    if (err instanceof Stopped) throw err;
    const known = err instanceof CopyError || err.expose;
    logger.warn({ err: errorSummary(err), video: row.fileId }, "class video copy failed");
    if (err.full) await save(row, { state: "full", error: "", endedAt: new Date() });
    else await save(row, { state: "failed", error: known ? err.message.slice(0, 300) : "something went wrong on the portal", endedAt: new Date() });
    await dropUpload(row);
  }
}

async function run() {
  if (!videoSettings() || !(await holdLease())) return;
  try {
    await dropUnfinished();
    const tried = new Set();
    for (;;) {
      // Listed again after each video: copying one takes minutes, and the folder may have changed.
      const videos = await drive.listCourseVideos();
      const next = (await matchRows(videos)).find((row) => isDue(row) && !tried.has(row._id));
      if (!next) return;
      tried.add(next._id);
      await copy(next, videos.find((video) => keyOf(video) === next._id).contentType);
    }
  } catch (err) {
    if (!(err instanceof Stopped)) throw err;
  } finally {
    await dropLease();
  }
}

/** Starts a run, or has the current one followed by another. Resolves when done; never rejects. */
function sync() {
  if (!videoSettings()) return Promise.resolve();
  again = true;
  running = running || (async () => {
    while (again) {
      again = false;
      await run().catch((err) => logger.warn({ err: errorSummary(err) }, "class video sync failed"));
    }
    running = null;
  })();
  return running;
}

/** Studio's Retry. */
async function retryCopy(fileId) {
  await VideoCopy.updateMany({ fileId, state: "failed" }, { $set: { state: "waiting", error: "" } });
  sync();
}

// ---------------------------------------------------------------------------
// What the rest of the portal asks
// ---------------------------------------------------------------------------
/** The copy of a file that may play now (of this version, if one is given), or null. */
function readyCopy(fileId, version) {
  return VideoCopy.findOne({ fileId, state: "ready", missingSince: null, ...(version ? { version } : {}) }).sort({ createdAt: -1 }).lean();
}

/** For Studio: the state of each of these videos, and the space used. */
async function copyStatus(fileIds) {
  const rows = await VideoCopy.find().select("fileId state partsDone size error").lean();
  const stateOf = (fileId) => {
    const mine = rows.filter((row) => row.fileId === fileId);
    // A new version on its way says more than the old one that still plays.
    const row = mine.find((r) => r.state !== "ready") || mine[0];
    if (!row) return { state: "waiting" };
    return {
      state: row.state,
      ...(row.state === "copying" ? { percent: Math.floor((row.partsDone / partsOf(row.size)) * 100) } : {}),
      ...(row.state === "failed" ? { error: row.error } : {}),
    };
  };
  return {
    copies: new Map(fileIds.map((id) => [id, stateOf(id)])),
    storage: { used: rows.reduce((sum, row) => sum + (row.state === "ready" ? row.size : 0), 0), limit: videoSettings().maxBytes },
  };
}

const videoCopier = {
  start() {
    this.stop();
    stopping = new AbortController();
    if (!videoSettings()) return;
    timer = setInterval(sync, SYNC_MS);
    sync();
  },
  /** Also ends a call in progress; what it was copying is cancelled by the next run. */
  stop() {
    if (timer) clearInterval(timer);
    timer = null;
    stopping.abort();
  },
};

module.exports = { videoCopier, sync, retryCopy, readyCopy, copyStatus, timing };
