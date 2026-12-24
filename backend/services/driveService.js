const crypto = require("crypto");
const { Readable } = require("stream");
const { google } = require("googleapis");

const AppConfig = require("../models/AppConfig");
const DriveConnection = require("../models/DriveConnection");
const { driveClient } = require("../config/env");
const { encryptSecret, decryptSecret } = require("../utils/crypto");
const { logger, errorSummary } = require("../utils/logger");

// Study materials live in the admin's Google Drive, under one root folder; Drive is the source
// of truth, so files added in Drive itself show up here. This service is the only code that
// talks to Drive:
// - OAuth (full Drive scope: drive.file would only see files the portal uploaded itself), through
//   a Google project of its own: the one students sign in with must never ask for Drive;
// - listings and metadata, cached briefly in memory and cleared on every portal write;
// - the ancestry guard: an id is usable only if it lies under the root folder, so the portal
//   can never expose anything else in that Drive;
// - the course guard: one folder (and everything in it) is for course students only. Reads take
//   a `viewer`; without one the course folder is closed, so a forgotten caller can't leak it;
// - streaming file bytes, and opening resumable upload sessions the admin's browser uploads to.
// Tests swap the Drive calls with setDriveImplementation().

const SCOPES = ["https://www.googleapis.com/auth/drive", "openid", "email"];
const FOLDER_MIME = "application/vnd.google-apps.folder";
const DEFAULT_ROOT_NAME = "AceIIIT Study Materials";
const LIST_TTL_MS = 60 * 1000;
const META_TTL_MS = 5 * 60 * 1000;
const MAX_DEPTH = 32;
// A player asks for "from here to the end". Answering with a few MB at a time keeps a paused
// or abandoned video from holding a Drive download (and a server connection) open.
const VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;
const ITEM_FIELDS = "id,name,mimeType,size,modifiedTime,parents,folderColorRgb,hasThumbnail,trashed,webViewLink,videoMediaMetadata(durationMillis),permissions(type)";
const ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

class DriveError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

function portalBaseUrl() {
  return String(process.env.PORTAL_BASE_URL || "http://localhost:4000").replace(/\/+$/, "");
}

function redirectUri() {
  const uri = String(process.env.GOOGLE_DRIVE_REDIRECT_URI || `${portalBaseUrl()}/api/materials/drive/callback`);
  if (process.env.NODE_ENV === "production" && !uri.startsWith("https://")) {
    throw new Error("The Google Drive redirect URI must use https in production.");
  }
  return uri;
}

function oauthClient() {
  const client = driveClient();
  if (!client) throw new DriveError(503, "DRIVE_NOT_CONFIGURED", "Google Drive isn't set up on the server (GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET).");
  return new google.auth.OAuth2(client.id, client.secret, redirectUri());
}

// One client per connected account. It keeps its access token (about an hour) and renews it by
// itself; a new client per call asked Google for a token before every piece of a video.
let signedInClient = null;
function signedIn(refreshToken) {
  if (!signedInClient || signedInClient.refreshToken !== refreshToken) {
    const auth = oauthClient();
    auth.setCredentials({ refresh_token: refreshToken });
    signedInClient = { refreshToken, auth };
  }
  return signedInClient.auth;
}

/** The real Google calls. Every method takes the decrypted refresh token first. */
const realImplementation = {
  authUrl(state) {
    return oauthClient().generateAuthUrl({ access_type: "offline", prompt: "consent", include_granted_scopes: true, scope: SCOPES, state });
  },
  async exchangeCode(code) {
    const client = oauthClient();
    const { tokens } = await client.getToken(code);
    let email = "";
    if (tokens.id_token) {
      try {
        const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: driveClient().id });
        email = (ticket.getPayload() || {}).email || "";
      } catch (_err) {
        email = "";
      }
    }
    return { refreshToken: tokens.refresh_token || "", email };
  },
  async revoke(refreshToken) {
    signedInClient = null;
    await oauthClient().revokeToken(refreshToken);
  },
  files(refreshToken) {
    const auth = signedIn(refreshToken);
    return google.drive({ version: "v3", auth }).files;
  },
  /** Opens a resumable upload; the browser then PUTs the bytes straight to the returned URL. */
  async createUploadSession(refreshToken, { name, parentId, mimeType, size, origin }) {
    const auth = signedIn(refreshToken);
    const { token } = await auth.getAccessToken();
    const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=" + encodeURIComponent(ITEM_FIELDS), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mimeType || "application/octet-stream",
        ...(size ? { "X-Upload-Content-Length": String(size) } : {}),
        // The session URL only accepts the browser's PUT from this origin (CORS).
        Origin: origin,
      },
      body: JSON.stringify({ name, parents: [parentId], ...(mimeType ? { mimeType } : {}) }),
    });
    if (!res.ok) throw Object.assign(new Error(`Drive upload session failed (${res.status})`), { status: res.status });
    return res.headers.get("location");
  },
  /** A short-lived token, for the Worker that copies class videos (services/videoCopyService.js). */
  async accessToken(refreshToken) {
    return (await signedIn(refreshToken).getAccessToken()).token;
  },
  async thumbnail(refreshToken, link) {
    const auth = signedIn(refreshToken);
    const { token } = await auth.getAccessToken();
    return fetch(link, { headers: { Authorization: `Bearer ${token}` } });
  },
};

let impl = realImplementation;

function setDriveImplementation(next) {
  impl = next || realImplementation;
  courseFolderCache = null;
  clearDriveCache();
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------
let connectionCache = null;

async function getConnection() {
  if (connectionCache && connectionCache.expiresAt > Date.now()) return connectionCache.value;
  const doc = await DriveConnection.findOne({ key: "materials" }).lean();
  connectionCache = { value: doc, expiresAt: Date.now() + 30 * 1000 };
  return doc;
}

function tokenOf(connection) {
  if (!connection) throw new DriveError(409, "DRIVE_NOT_CONNECTED", "Google Drive isn't connected yet.");
  try {
    return decryptSecret(connection.refreshToken);
  } catch (_err) {
    throw new DriveError(503, "DRIVE_RECONNECT", "Google Drive needs to be connected again.");
  }
}

/** Maps Google errors to portal errors; a revoked or expired grant asks for a reconnect. */
async function call(fn) {
  const connection = await getConnection();
  const token = tokenOf(connection);
  try {
    return await fn(token, connection);
  } catch (err) {
    if (err instanceof DriveError || (err && err.expose && err.code)) throw err; // ours, or the viewer's refusal
    const status = Number(err && (err.status || err.code || (err.response && err.response.status))) || 0;
    const reason = String((err && err.message) || "");
    if (/invalid_grant|unauthorized_client|Token has been expired or revoked/i.test(reason) || status === 401) {
      await DriveConnection.updateOne({ key: "materials" }, { $set: { status: "needs_reconnect" } }).catch(() => {});
      connectionCache = null;
      throw new DriveError(503, "DRIVE_RECONNECT", "Google Drive needs to be connected again (access was revoked or expired).");
    }
    if (status === 404) throw new DriveError(404, "DRIVE_NOT_FOUND", "That file or folder isn't in the study materials.");
    if (status === 403 && /rate|quota/i.test(reason)) throw new DriveError(503, "DRIVE_BUSY", "Google Drive is busy. Try again in a moment.");
    logger.warn({ err: errorSummary(err), status }, "google drive call failed");
    throw new DriveError(502, "DRIVE_FAILED", "Google Drive didn't respond. Try again in a moment.");
  }
}

async function saveConnection({ refreshToken, email, rootFolderId, rootFolderName, userId }) {
  await DriveConnection.findOneAndUpdate(
    { key: "materials" },
    {
      $set: {
        refreshToken: encryptSecret(refreshToken),
        accountEmail: email || "",
        rootFolderId,
        rootFolderName: rootFolderName || "",
        connectedBy: userId || null,
        connectedAt: new Date(),
        status: "connected",
      },
    },
    { upsert: true, new: true }
  );
  connectionCache = null;
  clearDriveCache();
}

async function disconnect() {
  const connection = await DriveConnection.findOne({ key: "materials" }).lean();
  if (connection) {
    try {
      await impl.revoke(decryptSecret(connection.refreshToken));
    } catch (err) {
      logger.warn({ err: errorSummary(err) }, "drive token revoke failed (removed locally anyway)");
    }
  }
  await DriveConnection.deleteOne({ key: "materials" });
  connectionCache = null;
  clearDriveCache();
}

/** Finds the default root folder in My Drive, or creates it. */
async function ensureRootFolder(refreshToken) {
  const files = impl.files(refreshToken);
  const q = `name = '${DEFAULT_ROOT_NAME}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`;
  const found = await files.list({ q, fields: "files(id,name)", pageSize: 1, spaces: "drive" });
  const existing = found.data && found.data.files && found.data.files[0];
  if (existing) return existing;
  const created = await files.create({ requestBody: { name: DEFAULT_ROOT_NAME, mimeType: FOLDER_MIME }, fields: "id,name" });
  return created.data;
}

// ---------------------------------------------------------------------------
// Caches and the ancestry guard
// ---------------------------------------------------------------------------
const listCache = new Map();
const metaCache = new Map();

function clearDriveCache() {
  listCache.clear();
  metaCache.clear();
}

function assertId(id) {
  if (!ID_RE.test(String(id || ""))) throw new DriveError(400, "DRIVE_BAD_ID", "Invalid file or folder id.");
}

async function meta(files, id) {
  const hit = metaCache.get(id);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const res = await files.get({ fileId: id, fields: ITEM_FIELDS, supportsAllDrives: true });
  metaCache.set(id, { value: res.data, expiresAt: Date.now() + META_TTL_MS });
  return res.data;
}

/** The chain from the root down to `id` (inclusive), or a 404 if `id` isn't under the root. */
async function pathTo(files, connection, id) {
  assertId(id);
  const chain = [];
  let current = id;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const item = await meta(files, current);
    if (!item || item.trashed) break;
    chain.unshift(item);
    if (item.id === connection.rootFolderId) return chain;
    const parent = item.parents && item.parents[0];
    if (!parent) break;
    current = parent;
  }
  throw new DriveError(404, "DRIVE_NOT_FOUND", "That file or folder isn't in the study materials.");
}

function isFolder(item) {
  return item && item.mimeType === FOLDER_MIME;
}

// ---------------------------------------------------------------------------
// The course folder (Resources → Class recordings)
// ---------------------------------------------------------------------------
let courseFolderCache = null;

async function getCourseFolderId() {
  if (courseFolderCache && courseFolderCache.expiresAt > Date.now()) return courseFolderCache.value;
  const config = await AppConfig.findOne({ key: "global" }).select("course").lean();
  const value = (config && config.course && config.course.folderId) || "";
  courseFolderCache = { value, expiresAt: Date.now() + 30 * 1000 };
  return value;
}

/**
 * Who is reading: { admin, hasCourseAccess: async () => boolean, onRecording }. onRecording is
 * called before any byte of a class recording goes to a student (see openFile).
 */
const NO_COURSE_VIEWER = Object.freeze({ admin: false, hasCourseAccess: async () => false });

/** In the course folder students get MP4-style videos and PDFs (stamped), nothing else. */
function courseKind(contentType) {
  if (/^video\/(mp4|webm|ogg)$/.test(contentType)) return "video";
  return contentType === "application/pdf" ? "pdf" : "";
}

/** Admins see what would get around the portal: public Drive links, files students can't open. */
function courseItemView(item, view) {
  const exported = EXPORTS[item.mimeType];
  return {
    ...view,
    publicLink: (item.permissions || []).some((p) => p.type === "anyone" || p.type === "domain"),
    ...(isFolder(item) ? {} : { studentsCanOpen: Boolean(courseKind(exported ? exported.mime : item.mimeType || "")) }),
  };
}

function inCourse(chain, courseFolderId) {
  return Boolean(courseFolderId) && chain.some((item) => item.id === courseFolderId);
}

/** Throws unless this viewer may read the item at the end of `chain`; true if it's course content. */
async function guardCourse(chain, viewer) {
  if (!inCourse(chain, await getCourseFolderId())) return false;
  if (!viewer.admin && !(await viewer.hasCourseAccess())) {
    throw new DriveError(403, "COURSE_ONLY", "Class recordings are for Class + Notes students.");
  }
  return true;
}

/** Makes a folder under the root course-only, or (null) opens it to everyone again. */
async function setCourseFolder(folderId, actorUserId) {
  let folder = null;
  if (folderId) {
    folder = await call(async (token, connection) => {
      if (folderId === connection.rootFolderId) throw new DriveError(400, "DRIVE_ROOT", "Pick a folder inside Study material, not Study material itself.");
      const chain = await pathTo(impl.files(token), connection, folderId);
      const item = chain[chain.length - 1];
      if (!isFolder(item)) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "Only a folder can be made course-only.");
      return { id: item.id, name: item.name };
    });
  }
  await AppConfig.findOneAndUpdate(
    { key: "global" },
    { $set: { "course.folderId": folder ? folder.id : "", updatedBy: actorUserId || null }, $setOnInsert: { key: "global" } },
    { upsert: true }
  );
  courseFolderCache = null;
  clearDriveCache();
  return folder;
}

/** A video's length; 0 while Google is still working it out. */
const durationOf = (item) => Number((item.videoMediaMetadata || {}).durationMillis) || 0;

function itemView(item, counts) {
  const folder = isFolder(item);
  return {
    id: item.id,
    name: item.name,
    kind: folder ? "folder" : "file",
    mimeType: item.mimeType,
    size: item.size ? Number(item.size) : null,
    modifiedTime: item.modifiedTime || null,
    color: folder ? item.folderColorRgb || "" : "",
    hasThumbnail: Boolean(item.hasThumbnail),
    googleType: !folder && /^application\/vnd\.google-apps\./.test(item.mimeType || "") ? item.mimeType.split(".").pop() : "",
    ...(folder ? { itemCount: counts ? counts.get(item.id) || 0 : null } : {}),
    ...(durationOf(item) ? { durationMs: durationOf(item) } : {}),
  };
}

/** With `complete`, throws instead of returning a list that may be missing something. */
async function listAll(files, params, { complete = false } = {}) {
  const out = [];
  let pageToken;
  do {
    const res = await files.list({ ...params, pageSize: 1000, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true });
    if (complete && (!Array.isArray(res.data.files) || res.data.incompleteSearch)) throw new Error("Drive returned part of a listing");
    (res.data.files || []).forEach((f) => out.push(f));
    pageToken = res.data.nextPageToken;
  } while (pageToken && (complete || out.length < 5000));
  return out;
}

/** Changes whenever the file's bytes do. */
function versionOf(item) {
  return item.md5Checksum || crypto.createHash("sha256").update(`${item.modifiedTime}:${item.size}`).digest("hex").slice(0, 32);
}

/**
 * Every video students can play in the course folder, at any depth, for copying to R2
 * (services/videoCopyService.js). A file missing from this list loses its copy, so it's the whole
 * list or an error.
 */
async function listCourseVideos() {
  const courseFolderId = await getCourseFolderId();
  if (!courseFolderId) return [];
  return call(async (token, connection) => {
    const files = impl.files(token);
    await pathTo(files, connection, courseFolderId);
    const videos = [];
    const folders = [courseFolderId];
    for (let read = 0; read < folders.length;) {
      const some = folders.slice(read, read + 40);
      read += some.length;
      const q = `(${some.map((id) => `'${id}' in parents`).join(" or ")}) and trashed = false`;
      const items = await listAll(files, { q, fields: "nextPageToken, incompleteSearch, files(id,name,mimeType,size,modifiedTime,md5Checksum,videoMediaMetadata(durationMillis))" }, { complete: true });
      items.forEach((item) => {
        if (isFolder(item)) {
          if (!folders.includes(item.id)) folders.push(item.id);
        } else if (courseKind(item.mimeType || "") === "video" && Number(item.size) > 0) {
          videos.push({ fileId: item.id, version: versionOf(item), name: item.name, size: Number(item.size), contentType: item.mimeType, durationMs: durationOf(item) });
        }
      });
    }
    return videos;
  });
}

/** One folder's contents: folders first, then files, in natural name order. */
async function listFolder(folderId, viewer = NO_COURSE_VIEWER) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    const id = folderId || connection.rootFolderId;
    const chain = await pathTo(files, connection, id);
    const folder = chain[chain.length - 1];
    if (!isFolder(folder)) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "That isn't a folder.");
    const course = await guardCourse(chain, viewer);
    const courseFolderId = await getCourseFolderId();
    const cached = listCache.get(id);
    let items;
    let counts;
    let courseParentId;
    if (cached && cached.expiresAt > Date.now()) {
      ({ items, counts, courseParentId } = cached.value);
    } else {
      items = await listAll(files, { q: `'${id}' in parents and trashed = false`, fields: `nextPageToken, files(${ITEM_FIELDS})`, orderBy: "folder,name_natural" });
      items.forEach((item) => metaCache.set(item.id, { value: item, expiresAt: Date.now() + META_TTL_MS }));
      counts = new Map();
      const folderIds = items.filter(isFolder).map((f) => f.id);
      for (let i = 0; i < folderIds.length; i += 40) {
        const chunk = folderIds.slice(i, i + 40);
        const children = await listAll(files, { q: `(${chunk.map((c) => `'${c}' in parents`).join(" or ")}) and trashed = false`, fields: "nextPageToken, files(id,parents)" });
        children.forEach((child) => (child.parents || []).forEach((p) => {
          if (!chunk.includes(p)) return;
          counts.set(p, (counts.get(p) || 0) + 1);
          if (child.id === courseFolderId) courseParentId = p;
        }));
      }
      listCache.set(id, { value: { items, counts, courseParentId }, expiresAt: Date.now() + LIST_TTL_MS });
    }
    // Students reach the course folder from Class recordings, whose path starts at that folder;
    // Study material never shows it, not even in a folder's item count.
    const path = course && !viewer.admin ? chain.slice(chain.findIndex((f) => f.id === courseFolderId)) : chain;
    const folders = items.filter(isFolder).filter((f) => viewer.admin || f.id !== courseFolderId);
    return {
      folder: { id: folder.id, name: id === connection.rootFolderId ? "Study material" : folder.name, isRoot: id === connection.rootFolderId, course },
      breadcrumbs: path.filter(isFolder).map((f) => ({ id: f.id, name: f.id === connection.rootFolderId ? "Study material" : f.name })),
      folders: folders.map((f) => {
        const view = itemView(f, counts);
        if (!viewer.admin && f.id === courseParentId) view.itemCount -= 1;
        if (!viewer.admin || !(course || f.id === courseFolderId)) return view;
        return { ...courseItemView(f, view), courseOnly: f.id === courseFolderId };
      }),
      files: items.filter((f) => !isFolder(f)).map((f) => (viewer.admin && course ? courseItemView(f, itemView(f)) : itemView(f))),
    };
  });
}

function escapeQuery(text) {
  return String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * Name search across Drive, keeping only items under the root (with their folder path).
 * Students search one side at a time: course content (`course: true`, course students only) or
 * everything else. Admins search it all.
 */
async function search(text, { viewer = NO_COURSE_VIEWER, course = false } = {}) {
  const term = String(text || "").trim().slice(0, 80);
  if (term.length < 2) return { items: [] };
  return call(async (token, connection) => {
    const files = impl.files(token);
    const courseFolderId = await getCourseFolderId();
    if (course && !viewer.admin && !(await viewer.hasCourseAccess())) {
      throw new DriveError(403, "COURSE_ONLY", "Class recordings are for Class + Notes students.");
    }
    const res = await files.list({
      q: `name contains '${escapeQuery(term)}' and trashed = false`,
      fields: `files(${ITEM_FIELDS})`,
      pageSize: 60,
      orderBy: "folder,name_natural",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    const items = [];
    for (const item of res.data.files || []) {
      if (item.id === connection.rootFolderId) continue;
      try {
        let chain = await pathTo(files, connection, item.id);
        if (!viewer.admin) {
          if (item.id === courseFolderId || inCourse(chain, courseFolderId) !== course) continue;
          if (course) chain = chain.slice(chain.findIndex((f) => f.id === courseFolderId));
        }
        items.push({ ...itemView(item), path: chain.slice(0, -1).map((f) => (f.id === connection.rootFolderId ? "Study material" : f.name)) });
      } catch (_err) {
        // Not under the study-materials root: never shown.
      }
    }
    return { items };
  });
}

const INLINE_TYPES = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/plain|audio\/[\w.+-]+|video\/(mp4|webm|ogg))$/;
const EXPORTS = {
  "application/vnd.google-apps.document": { mime: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.spreadsheet": { mime: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.presentation": { mime: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.drawing": { mime: "application/pdf", ext: "pdf" },
};

/** An open-ended video range ("bytes=N-") cut to one chunk; anything else unchanged. */
function videoRange(range, contentType, size) {
  const open = /^bytes=(\d+)-$/.exec(range || "");
  if (!open || !/^video\//.test(contentType) || !size) return range;
  const start = Number(open[1]);
  return start >= size ? range : `bytes=${start}-${Math.min(start + VIDEO_CHUNK_BYTES, size) - 1}`;
}

/**
 * One chunk of a class recording. Whole-file and long requests are cut to a chunk too, except for
 * players that need exactly the range they asked for (`exact`: iPhone, iPad and Mac Safari). Those
 * are checked and paced again after every VIDEO_CHUNK_BYTES while sending.
 */
function recordingRange(range, size, exact) {
  const m = /^bytes=(\d+)-(\d*)$/.exec(range || "");
  if (!m || !size || Number(m[1]) >= size) throw new DriveError(416, "RECORDING_RANGE", "Open this recording from Class recordings.");
  const start = Number(m[1]);
  const cap = exact && m[2] ? size : VIDEO_CHUNK_BYTES;
  const end = Math.min(m[2] ? Number(m[2]) : size - 1, start + cap - 1, size - 1);
  if (end < start) throw new DriveError(416, "RECORDING_RANGE", "Open this recording from Class recordings.");
  return { header: `bytes=${start}-${end}`, bytes: end - start + 1 };
}

/** What the player needs before it starts. Throws unless this is a video the student may watch. */
async function recordingInfo(id, viewer = NO_COURSE_VIEWER) {
  return call(async (token, connection) => {
    const chain = await pathTo(impl.files(token), connection, id);
    const item = chain[chain.length - 1];
    if (!(await guardCourse(chain, viewer)) || courseKind(item.mimeType) !== "video") {
      throw new DriveError(415, "NOT_A_RECORDING", "This video can't play here. Ask your instructor to upload it as MP4.");
    }
    const parent = chain[chain.length - 2];
    return { id: item.id, name: item.name, folderId: parent ? parent.id : "", durationMs: durationOf(item) };
  });
}

/**
 * The bytes of a file under the root, for streaming to a signed-in user. Only safe types are
 * shown inline (never HTML/SVG/scripts from someone's Drive on the portal's origin).
 *
 * Course content for a student is stricter: videos come one chunk at a time and only after
 * viewer.onRecording allows it, PDFs come back with stamp: true (the caller must stamp them
 * before sending), nothing is an attachment, and other types aren't sent at all.
 */
/**
 * `signal` aborts when the browser has gone, which is what every seek does to the request before
 * it. Drive takes a second to answer, so that's usually before there is a stream to close.
 */
/**
 * Passes a recording's bytes on. After every VIDEO_CHUNK_BYTES the student is checked and paced
 * again, so a long answer gives no more than the same bytes asked for a chunk at a time.
 * What a cancelled request didn't send is given back.
 */
async function* admitted(source, { bytes, first, refund, admit }) {
  let giveBack = refund;
  let paid = first;
  let left = bytes;
  try {
    for await (const data of source) {
      for (let at = 0; at < data.length;) {
        if (paid <= 0) {
          const next = Math.min(VIDEO_CHUNK_BYTES, left);
          if (next <= 0) return; // more than was asked for
          giveBack = await admit(next, true);
          paid = next;
        }
        const part = data.subarray(at, at + paid);
        at += part.length;
        paid -= part.length;
        left -= part.length;
        yield part;
      }
    }
  } finally {
    giveBack(paid);
  }
}

async function openFile(id, { range, download, viewer = NO_COURSE_VIEWER, signal } = {}) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    const chain = await pathTo(files, connection, id);
    const item = chain[chain.length - 1];
    const course = await guardCourse(chain, viewer);
    if (isFolder(item)) throw new DriveError(400, "DRIVE_IS_FOLDER", "That's a folder, not a file.");
    const exported = EXPORTS[item.mimeType];
    if (/^application\/vnd\.google-apps\./.test(item.mimeType) && !exported) {
      throw new DriveError(415, "DRIVE_CANT_EXPORT", "This kind of Google file can't be opened here. Open it in Google Drive.");
    }
    const contentType = exported ? exported.mime : item.mimeType || "application/octet-stream";
    const name = exported && !/\.pdf$/i.test(item.name) ? `${item.name}.pdf` : item.name;
    const size = Number(item.size) || 0;
    const kind = course && !viewer.admin ? courseKind(contentType) || "refused" : "";
    if (kind === "refused") throw new DriveError(415, "COURSE_TYPE", "This file can't be opened here. Ask your instructor to upload it as a PDF or MP4.");
    let asked = kind === "pdf" ? null : videoRange(range, contentType, size);
    let refund = null;
    let unsent = 0;
    let admit = null;
    if (kind === "video") {
      if (!viewer.onRecording) throw new DriveError(403, "PLAY_REQUIRED", "Open this recording from Class recordings.");
      const chunk = recordingRange(range, size, viewer.exactRanges);
      asked = chunk.header;
      const durationMs = durationOf(item);
      admit = (bytes, more) => viewer.onRecording({ id, bytes, size, durationMs, signal, more });
      unsent = Math.min(chunk.bytes, VIDEO_CHUNK_BYTES);
      refund = await admit(unsent, false);
    }
    const gone = () => Boolean(signal && signal.aborted);
    let res;
    try {
      if (gone()) throw new DriveError(499, "CLIENT_GONE", "The browser closed the request.");
      res = exported
        ? await files.export({ fileId: id, mimeType: exported.mime }, { responseType: "stream", signal })
        : await files.get({ fileId: id, alt: "media", supportsAllDrives: true }, { responseType: "stream", headers: asked ? { Range: asked } : {}, signal });
      if (gone()) {
        res.data.on("error", () => {});
        res.data.destroy();
        throw new DriveError(499, "CLIENT_GONE", "The browser closed the request.");
      }
    } catch (err) {
      if (refund) refund(unsent); // nothing was sent, so nothing counts
      throw gone() ? new DriveError(499, "CLIENT_GONE", "The browser closed the request.") : err;
    }
    // gaxios 7 gives a fetch Headers object, where headers["content-range"] is always undefined:
    // seeks were answered 206 with the whole file's length and no Content-Range, which stops
    // the browser's video player.
    const rawHeaders = res.headers || {};
    const header = (key) => (typeof rawHeaders.get === "function" ? rawHeaders.get(key) : rawHeaders[key]) || null;
    return {
      stream: admit ? Readable.from(admitted(res.data, { bytes: Number(header("content-length")) || unsent, first: unsent, refund, admit })) : res.data,
      source: res.data,
      status: res.status === 206 ? 206 : 200,
      contentType,
      name,
      course,
      stamp: kind === "pdf",
      inline: Boolean(kind) || (!download && INLINE_TYPES.test(contentType)),
      length: header("content-length") || (exported ? null : item.size) || null,
      contentRange: header("content-range"),
    };
  });
}

async function openThumbnail(id, viewer = NO_COURSE_VIEWER) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    await guardCourse(await pathTo(files, connection, id), viewer);
    const res = await files.get({ fileId: id, fields: "thumbnailLink", supportsAllDrives: true });
    const link = res.data && res.data.thumbnailLink;
    if (!link) throw new DriveError(404, "DRIVE_NO_THUMBNAIL", "No preview for this file.");
    const upstream = await impl.thumbnail(token, link);
    if (!upstream.ok) throw new DriveError(404, "DRIVE_NO_THUMBNAIL", "No preview for this file.");
    return upstream;
  });
}

// ---------------------------------------------------------------------------
// Admin writes (each clears the caches)
// ---------------------------------------------------------------------------
function cleanName(name) {
  // Drop control characters (code points below 32, and 127).
  const n = Array.from(String(name || "")).filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join("").trim().slice(0, 200);
  if (!n) throw new DriveError(400, "DRIVE_BAD_NAME", "Give it a name.");
  return n;
}

async function createFolder(parentId, name) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    const parent = parentId || connection.rootFolderId;
    const chain = await pathTo(files, connection, parent);
    if (!isFolder(chain[chain.length - 1])) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "Folders can only be made inside folders.");
    const res = await files.create({ requestBody: { name: cleanName(name), mimeType: FOLDER_MIME, parents: [parent] }, fields: ITEM_FIELDS, supportsAllDrives: true });
    clearDriveCache();
    return itemView(res.data, new Map());
  });
}

/** Rename, move (to another folder under the root) and/or recolour a folder. */
async function updateItem(id, { name, parentId, color } = {}) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    if (id === connection.rootFolderId) throw new DriveError(400, "DRIVE_ROOT", "The study-materials folder itself can't be changed here.");
    const chain = await pathTo(files, connection, id);
    const item = chain[chain.length - 1];
    const requestBody = {};
    const params = { fileId: id, fields: ITEM_FIELDS, supportsAllDrives: true };
    if (name !== undefined) requestBody.name = cleanName(name);
    if (color !== undefined) {
      if (!isFolder(item)) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "Only folders have colours.");
      if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new DriveError(400, "DRIVE_BAD_COLOR", "Use a colour like #4285f4.");
      requestBody.folderColorRgb = color || null;
    }
    if (parentId !== undefined) {
      const target = await pathTo(files, connection, parentId);
      if (!isFolder(target[target.length - 1])) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "Move it into a folder.");
      if (target.some((f) => f.id === id)) throw new DriveError(400, "DRIVE_MOVE_INTO_SELF", "A folder can't be moved inside itself.");
      params.addParents = parentId;
      params.removeParents = (item.parents || []).join(",");
    }
    const res = await files.update({ ...params, requestBody });
    clearDriveCache();
    return itemView(res.data, new Map());
  });
}

/** Moves to Drive's trash (recoverable in Drive for 30 days). */
async function trashItem(id) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    if (id === connection.rootFolderId) throw new DriveError(400, "DRIVE_ROOT", "The study-materials folder itself can't be deleted here.");
    await pathTo(files, connection, id);
    await files.update({ fileId: id, requestBody: { trashed: true }, supportsAllDrives: true });
    clearDriveCache();
  });
}

async function startUpload({ parentId, name, mimeType, size, origin }) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    const parent = parentId || connection.rootFolderId;
    const chain = await pathTo(files, connection, parent);
    if (!isFolder(chain[chain.length - 1])) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "Upload into a folder.");
    const url = await impl.createUploadSession(token, { name: cleanName(name), parentId: parent, mimeType, size, origin });
    if (!url) throw new DriveError(502, "DRIVE_FAILED", "Google Drive didn't open the upload. Try again.");
    return { uploadUrl: url, parentId: parent };
  });
}

/** After the browser finished an upload: check it landed under the root and refresh listings. */
async function finishUpload(fileId) {
  return call(async (token, connection) => {
    const files = impl.files(token);
    metaCache.delete(fileId);
    const chain = await pathTo(files, connection, fileId);
    clearDriveCache();
    return itemView(chain[chain.length - 1]);
  });
}

/** Points the materials at another folder the connected account can open (by id or URL). */
async function setRootFolder(idOrUrl) {
  const match = /(?:folders\/|id=)([A-Za-z0-9_-]{8,128})/.exec(String(idOrUrl || "")) || /^([A-Za-z0-9_-]{8,128})$/.exec(String(idOrUrl || "").trim());
  if (!match) throw new DriveError(400, "DRIVE_BAD_ID", "Paste a Google Drive folder link.");
  return call(async (token) => {
    const files = impl.files(token);
    const res = await files.get({ fileId: match[1], fields: ITEM_FIELDS, supportsAllDrives: true });
    if (!isFolder(res.data) || res.data.trashed) throw new DriveError(400, "DRIVE_NOT_A_FOLDER", "That link isn't a folder.");
    await DriveConnection.updateOne({ key: "materials" }, { $set: { rootFolderId: res.data.id, rootFolderName: res.data.name } });
    connectionCache = null;
    clearDriveCache();
    return { id: res.data.id, name: res.data.name };
  });
}

async function status() {
  const connection = await getConnection();
  if (!connection) return { connected: false };
  return {
    connected: true,
    needsReconnect: connection.status === "needs_reconnect",
    accountEmail: connection.accountEmail,
    root: { id: connection.rootFolderId, name: connection.rootFolderName, url: `https://drive.google.com/drive/folders/${connection.rootFolderId}` },
    connectedAt: connection.connectedAt,
  };
}

function maxUploadBytes() {
  const n = Number(process.env.MATERIAL_MAX_BYTES || 100 * 1024 * 1024);
  return Number.isFinite(n) && n > 0 ? n : 100 * 1024 * 1024;
}

module.exports = {
  DriveError,
  FOLDER_MIME,
  DEFAULT_ROOT_NAME,
  authUrl: (state) => impl.authUrl(state),
  exchangeCode: (code) => impl.exchangeCode(code),
  ensureRootFolder: (token) => ensureRootFolder(token),
  saveConnection,
  disconnect,
  status,
  listFolder,
  listCourseVideos,
  accessToken: () => call((token) => impl.accessToken(token)),
  search,
  openFile,
  recordingInfo,
  openThumbnail,
  createFolder,
  updateItem,
  trashItem,
  startUpload,
  finishUpload,
  setRootFolder,
  getCourseFolderId,
  setCourseFolder,
  clearDriveCache,
  maxUploadBytes,
  setDriveImplementation,
  portalBaseUrl,
};
