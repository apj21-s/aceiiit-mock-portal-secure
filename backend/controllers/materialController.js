const crypto = require("crypto");
const { z } = require("zod");

const drive = require("../services/driveService");
const { hasCourseAccess } = require("../services/courseAccessService");
const { startPlay, checkPlay, pace, PLAY_TTL_MS } = require("../services/recordingPlayService");
const videoCopies = require("../services/videoCopyService");
const { videoSettings } = require("../config/env");
const { stampForStudent } = require("../services/pdfStampService");
const { logger, errorSummary } = require("../utils/logger");
const { logAuditEvent } = require("../services/auditLogService");

// Study materials (Resources → Study material), free for every signed-in student. The files
// live in the admin's Google Drive under one root folder (services/driveService.js); this
// controller is the portal's window onto it: students browse, search, open and download;
// admins also connect Drive, make folders (any depth), upload, rename, move and delete.
// One folder can be course-only (Resources → Class recordings): every read passes the viewer,
// and driveService refuses course content unless courseAccessService says yes.

const STATE_COOKIE = "google_drive_oauth_state";
const PLAY_COOKIE = "aceiiit_play"; // read by the video Worker only
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/, "Invalid id");

function sendError(res, err, next) {
  if (err && err.expose && err.status && err.code) return res.status(err.status).json({ error: err.message, code: err.code });
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0] ? err.issues[0].message : "Invalid input", code: "VALIDATION_ERROR" });
  return next(err);
}

/** Who is reading. The course check runs only if the item turns out to be course content. */
// These carry on by themselves after a short answer, so they only ever get one chunk. Apple's
// player (also inside Chrome and Firefox on iPhone) rejects an answer shorter than it asked for.
const TAKES_SHORT_ANSWERS = /\b(?:Chrome|Chromium|Firefox)\//;

function viewerOf(req) {
  let answer = null;
  return {
    exactRanges: !TAKES_SHORT_ANSWERS.test(req.get("user-agent") || ""),
    admin: req.auth.role === "admin",
    hasCourseAccess: () => (answer = answer || hasCourseAccess(req.auth)),
    /**
     * Before each chunk. `more`: a later chunk of an answer that's already being sent. Not there
     * once videos play from R2: then no student gets a recording's bytes from this server.
     */
    onRecording: videoSettings() ? null : async ({ id, bytes, size, durationMs, signal, more }) => {
      // Browsers say what a request is for; a recording opened in a tab or fetched by a script
      // or a download extension doesn't say "video". Older browsers send nothing.
      const dest = req.get("sec-fetch-dest");
      if (dest && dest !== "video") throw new drive.DriveError(403, "PLAY_REQUIRED", "Open this recording from Class recordings.");
      if (more && !(await hasCourseAccess(req.auth))) throw new drive.DriveError(403, "COURSE_ONLY", "Class recordings are for Class + Notes students.");
      await checkPlay(req.auth, id, String(req.query.play || ""));
      return pace(req.auth, bytes, { size, durationMs, signal, patient: more });
    },
  };
}

function cookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" };
}

// ---------------------------------------------------------------------------
// Connection (admin)
// ---------------------------------------------------------------------------
async function driveStatus(_req, res, next) {
  try {
    return res.json({ drive: await drive.status() });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/** Returns Google's consent URL; the browser goes there and comes back to /drive/callback. */
async function connectDrive(_req, res, next) {
  try {
    const state = crypto.randomBytes(32).toString("hex");
    res.cookie(STATE_COOKIE, state, { ...cookieOptions(), maxAge: 10 * 60 * 1000 });
    return res.json({ url: drive.authUrl(state) });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function driveCallback(req, res) {
  const back = (result) => res.redirect(`/?drive=${encodeURIComponent(result)}#admin`);
  try {
    const { code, state, error } = req.query || {};
    const saved = req.cookies && req.cookies[STATE_COOKIE];
    res.clearCookie(STATE_COOKIE, cookieOptions());
    if (error) return back("denied");
    if (!state || !saved || String(state).length !== saved.length || !crypto.timingSafeEqual(Buffer.from(String(state)), Buffer.from(saved))) {
      logger.warn("drive oauth: invalid state");
      return res.status(400).send("Invalid OAuth state. Please try connecting again from Studio.");
    }
    if (!req.auth || req.auth.role !== "admin") return res.status(403).send("Only admins can connect Google Drive.");
    const { refreshToken, email } = await drive.exchangeCode(String(code || ""));
    if (!refreshToken) return back("no_refresh_token");
    const root = await drive.ensureRootFolder(refreshToken);
    await drive.saveConnection({ refreshToken, email, rootFolderId: root.id, rootFolderName: root.name, userId: req.auth.userId });
    await logAuditEvent({ actorUserId: req.auth.userId, action: "MATERIALS_DRIVE_CONNECTED", entityType: "DriveConnection", entityId: root.id, metadata: { accountEmail: email, rootFolderName: root.name } }).catch(() => {});
    return back("connected");
  } catch (err) {
    logger.warn({ err: errorSummary(err) }, "drive oauth callback failed");
    return back("failed");
  }
}

async function disconnectDrive(_req, res, next) {
  try {
    await drive.disconnect();
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function setRoot(req, res, next) {
  try {
    const { folder } = z.object({ folder: z.string().trim().min(1).max(500) }).strict().parse(req.body || {});
    return res.json({ root: await drive.setRootFolder(folder) });
  } catch (err) {
    return sendError(res, err, next);
  }
}

// ---------------------------------------------------------------------------
// Browsing (every signed-in user)
// ---------------------------------------------------------------------------
async function listMaterials(req, res, next) {
  try {
    const status = await drive.status();
    if (!status.connected) return res.json({ connected: false });
    const folder = req.query.folder ? idSchema.parse(String(req.query.folder)) : null;
    const listing = await drive.listFolder(folder, viewerOf(req));
    if (req.auth.role === "admin" && listing.folder.course && videoSettings()) await addCopyStatus(listing);
    return res.json({ connected: true, ...listing, maxBytes: drive.maxUploadBytes() });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/** Studio: whether each class video is on R2 yet, and how much space is left there. */
async function addCopyStatus(listing) {
  const videos = listing.files.filter((file) => file.studentsCanOpen && /^video\//.test(file.mimeType));
  const { copies, storage } = await videoCopies.copyStatus(videos.map((file) => file.id));
  videos.forEach((file) => { file.copy = copies.get(file.id); });
  listing.storage = storage;
}

async function searchMaterials(req, res, next) {
  try {
    const status = await drive.status();
    if (!status.connected) return res.json({ connected: false, items: [] });
    const q = z.string().max(80).parse(String(req.query.q || ""));
    return res.json({ connected: true, ...(await drive.search(q, { viewer: viewerOf(req), course: req.query.course === "1" })) });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/**
 * Resources → Class recordings: may this student open it, and where it starts. Without access
 * the answer is only { access: false }: no folder id, no names, no counts.
 */
async function courseStatus(req, res, next) {
  try {
    res.set("Cache-Control", "no-store");
    if (!(await hasCourseAccess(req.auth))) return res.json({ access: false });
    const [status, folderId] = await Promise.all([drive.status(), drive.getCourseFolderId()]);
    return res.json({ access: true, folderId: status.connected ? folderId : "" });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/** The student pressed play: the URL their player may stream from, until the next play. */
async function playRecording(req, res, next) {
  try {
    const id = idSchema.parse(req.params.id);
    const info = await drive.recordingInfo(id, viewerOf(req));
    const video = videoSettings();
    const copy = video && (await videoCopies.readyCopy(id));
    if (copy) {
      const { id: play, ticket } = await startPlay(req.auth, id, { ticketed: true });
      res.set("Cache-Control", "no-store");
      res.cookie(PLAY_COOKIE, ticket, { ...cookieOptions(), sameSite: "strict", path: "/v/", maxAge: PLAY_TTL_MS, ...(video.cookieDomain ? { domain: video.cookieDomain } : {}) });
      return res.json({ ...info, play, url: `${video.url}/v/${id}/${copy.version}?play=${play}` });
    }
    // Admins can look at it on Drive meanwhile; every student doing so would use up this server's bandwidth.
    if (video && req.auth.role !== "admin") {
      return res.status(409).json({ error: "This class is being prepared. It starts here by itself when it's ready, usually within a few minutes.", code: "RECORDING_PREPARING" });
    }
    const play = req.auth.role === "admin" ? "" : (await startPlay(req.auth, id)).id;
    res.set("Cache-Control", "no-store");
    return res.json({ ...info, play, url: `/api/materials/files/${id}/content${play ? `?play=${play}` : ""}` });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/** Why did the player stop? 200 if its play id is still the current one, else the reason. */
async function checkRecording(req, res, next) {
  try {
    res.set("Cache-Control", "no-store");
    const id = idSchema.parse(req.params.id);
    await drive.recordingInfo(id, viewerOf(req));
    // An admin has a play id only for a video on R2.
    if (req.auth.role !== "admin" || req.query.play) await checkPlay(req.auth, id, String(req.query.play || ""));
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function setCourseFolder(req, res, next) {
  try {
    const { folderId } = z.object({ folderId: idSchema.nullable() }).strict().parse(req.body || {});
    const folder = await drive.setCourseFolder(folderId, req.auth.userId);
    videoCopies.sync();
    return res.json({ folder });
  } catch (err) {
    return sendError(res, err, next);
  }
}

function contentDisposition(kind, name) {
  const ascii = String(name || "file").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name || "file")}`;
}

const STREAM_IDLE_MS = 2 * 60 * 1000;

/** Streams a file (Range-aware, so PDFs scroll); Google Docs/Sheets/Slides come as PDF. */
async function fileContent(req, res, next) {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  // A video player stops reading while it has enough buffered; the usual 15 s idle limit cut it off.
  res.setTimeout(STREAM_IDLE_MS);
  try {
    const id = idSchema.parse(req.params.id);
    const download = String(req.query.download || "") === "1";
    const range = typeof req.headers.range === "string" && /^bytes=\d*-\d*$/.test(req.headers.range) ? req.headers.range : null;
    const file = await drive.openFile(id, { range, download, viewer: viewerOf(req), signal: gone.signal });
    if (file.stamp) {
      const pdf = await stampForStudent(file.stream, req.auth);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", contentDisposition("inline", file.name));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(pdf);
    }
    res.status(file.status);
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", contentDisposition(file.inline ? "inline" : "attachment", file.name));
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Course files aren't kept by the browser, so removed access takes effect at once.
    res.setHeader("Cache-Control", file.course ? "private, no-store" : "private, max-age=300");
    res.setHeader("Accept-Ranges", "bytes");
    if (file.length) res.setHeader("Content-Length", String(file.length));
    if (file.contentRange) res.setHeader("Content-Range", file.contentRange);
    file.stream.on("error", (err) => {
      // A student who lost access mid-answer is expected, like any refused request.
      if (!gone.signal.aborted && !err.expose) logger.warn({ err: errorSummary(err) }, "drive stream failed");
      res.destroy(err);
    });
    // A seek cancels the old request; stop pulling that part of the file from Drive too.
    res.on("close", () => {
      if (res.writableFinished) return;
      for (const stream of [file.stream, file.source]) if (typeof stream.destroy === "function") stream.destroy();
    });
    return file.stream.pipe(res);
  } catch (err) {
    if (gone.signal.aborted) return undefined; // nobody is there to answer
    return sendError(res, err, next);
  }
}

async function fileThumbnail(req, res, next) {
  try {
    const id = idSchema.parse(req.params.id);
    const upstream = await drive.openThumbnail(id, viewerOf(req));
    const type = upstream.headers.get("content-type") || "image/jpeg";
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type.split(";")[0])) return res.status(404).json({ error: "No preview", code: "DRIVE_NO_THUMBNAIL" });
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    return sendError(res, err, next);
  }
}

// ---------------------------------------------------------------------------
// Managing (admin)
// ---------------------------------------------------------------------------
const folderSchema = z.object({ parentId: idSchema.optional().nullable(), name: z.string().min(1).max(200) }).strict();
const updateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  parentId: idSchema.optional(),
  color: z.union([z.literal(""), z.string().regex(/^#[0-9a-f]{6}$/i)]).optional(),
}).strict();
const uploadSchema = z.object({
  parentId: idSchema.optional().nullable(),
  name: z.string().min(1).max(200),
  mimeType: z.string().max(200).optional().default(""),
  size: z.number().int().min(0),
}).strict();

async function createFolder(req, res, next) {
  try {
    const input = folderSchema.parse(req.body || {});
    return res.status(201).json({ folder: await drive.createFolder(input.parentId || null, input.name) });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function updateItem(req, res, next) {
  try {
    const id = idSchema.parse(req.params.id);
    const input = updateSchema.parse(req.body || {});
    if (!Object.keys(input).length) return res.status(400).json({ error: "Nothing to change", code: "VALIDATION_ERROR" });
    const item = await drive.updateItem(id, input);
    videoCopies.sync();
    return res.json({ item });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function deleteItem(req, res, next) {
  try {
    await drive.trashItem(idSchema.parse(req.params.id));
    videoCopies.sync(); // it stops playing now; its copy goes after a day
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err, next);
  }
}

/** Opens a resumable upload in the target folder; the browser sends the bytes to Drive. */
async function startUpload(req, res, next) {
  try {
    const input = uploadSchema.parse(req.body || {});
    if (input.size > drive.maxUploadBytes()) {
      return res.status(413).json({ error: `Files can be up to ${Math.round(drive.maxUploadBytes() / (1024 * 1024))} MB.`, code: "FILE_TOO_LARGE" });
    }
    const origin = String(req.get("origin") || drive.portalBaseUrl());
    return res.json(await drive.startUpload({ parentId: input.parentId || null, name: input.name, mimeType: input.mimeType, size: input.size, origin }));
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function finishUpload(req, res, next) {
  try {
    const { fileId } = z.object({ fileId: idSchema }).strict().parse(req.body || {});
    const file = await drive.finishUpload(fileId);
    videoCopies.sync();
    return res.json({ file });
  } catch (err) {
    return sendError(res, err, next);
  }
}

async function refresh(_req, res) {
  drive.clearDriveCache();
  videoCopies.sync();
  return res.json({ ok: true });
}

/** Studio's Retry on a class video that couldn't be copied. */
async function retryCopy(req, res, next) {
  try {
    if (!videoSettings()) return next();
    await videoCopies.retryCopy(idSchema.parse(req.params.id));
    return res.json({ ok: true });
  } catch (err) {
    return sendError(res, err, next);
  }
}

module.exports = {
  driveStatus,
  connectDrive,
  driveCallback,
  disconnectDrive,
  setRoot,
  listMaterials,
  searchMaterials,
  courseStatus,
  setCourseFolder,
  playRecording,
  checkRecording,
  fileContent,
  fileThumbnail,
  createFolder,
  updateItem,
  deleteItem,
  startUpload,
  finishUpload,
  refresh,
  retryCopy,
};
