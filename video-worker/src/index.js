// Plays the private class recordings from R2, and copies them there from Google Drive.
//
// The portal decides who may watch: every piece of a video is asked for first (POST .../admit),
// and nothing is sent without a yes. The video bytes themselves are piped by the runtime and never
// pass through this code, which is what keeps it inside the free plan's 10 ms of CPU per request.

const MB = 1024 * 1024;
const PIECE = 8 * MB; // the most a short answer holds
const LATER_PIECE = 24 * MB; // from the fifth piece of one long answer on: each piece costs CPU
const SMALL_PIECES = 4; // 1, 2, 4 and 8 MB: someone skipping around soon leaves, and pays for little
const MAX_ASKS = 48; // the free plan allows 50 outside requests per visit; one more is the refund
const MIN_READ = 1 * MB;
const MAX_PART = 64 * MB;
const MAX_STORED = 9.5e9; // bytes; R2 is free up to 10 GB and bills for the most stored each day
const PORTAL_TIMEOUT_MS = 10 * 1000;
const MAX_JSON_BYTES = 64 * 1024;
const DRIVE_BASE = "https://www.googleapis.com";

const VIDEO_PATH = /^\/v\/([A-Za-z0-9_-]{10,120})\/([A-Za-z0-9_-]{1,64})$/;
const KEY = /^([A-Za-z0-9_-]{10,120})\/[A-Za-z0-9_-]{1,64}$/;
const PLAY_ID = /^[A-Za-z0-9_-]{8,128}$/;
const TICKET = /(?:^|;\s*)aceiiit_play=([A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{16,128})\s*(?:;|$)/;
const RANGE = /^bytes=(\d{1,15})-(\d{0,15})$/;
const PRINTABLE = /^[\x21-\x7e]{1,4096}$/; // upload ids, etags and Google tokens
const VIDEO_TYPE = /^video\/[\w.+-]{1,60}$/;

// These carry on by themselves after a short answer, so they only ever get one piece. Apple's
// player (also inside Chrome and Firefox on iPhone) rejects an answer shorter than it asked for.
const TAKES_SHORT_ANSWERS = /\b(?:Chrome|Chromium|Firefox)\//;

const SAFE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-site",
  "Referrer-Policy": "no-referrer",
};

class Refusal extends Error {
  constructor(status, code, message, headers) {
    super(message);
    Object.assign(this, { status, code, headers });
  }
  response() {
    return Response.json({ error: this.message, code: this.code }, { status: this.status, headers: { ...SAFE_HEADERS, "Cache-Control": "no-store", ...this.headers } });
  }
}

const notFound = () => new Refusal(404, "NOT_FOUND", "Not found.");
const notPlaying = () => new Refusal(403, "PLAY_REQUIRED", "Open this recording from Class recordings.");
const portalDown = () => new Refusal(503, "PORTAL_UNAVAILABLE", "The portal isn't answering. Try again in a minute.");
const storageDown = () => new Refusal(503, "STORAGE_UNAVAILABLE", "The recording can't be read right now. Try again in a minute.");

/** Only fixed words, statuses and R2 error numbers are logged: never a header, token or address. */
function log(event, detail = "") {
  console.warn(JSON.stringify({ event, detail }));
}

function r2Code(err) {
  const m = /\((\d{5,6})\)\s*$/.exec(String(err && err.message));
  return m ? Number(m[1]) : 0;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const video = VIDEO_PATH.exec(url.pathname);
      const copy = Object.hasOwn(COPY, url.pathname) ? COPY[url.pathname] : null;
      if (!video && !copy) throw notFound();
      if (!env.VIDEO_WORKER_SECRET || env.VIDEO_WORKER_SECRET.length < 32 || !env.PORTAL_URL) {
        throw new Refusal(503, "NOT_CONFIGURED", "The video service isn't set up yet.");
      }
      const methods = video ? ["GET", "HEAD"] : [copy.method];
      if (!methods.includes(request.method)) throw new Refusal(405, "METHOD", "Method not allowed.", { Allow: methods.join(", ") });
      if (video) return await play(request, env, ctx, { fileId: video[1], version: video[2], playId: url.searchParams.get("play") || "" });
      await requireSecret(request, env);
      return await copy.run(copy.method === "POST" ? await readJson(request) : {}, env);
    } catch (err) {
      if (err instanceof Refusal) return err.response();
      log("unexpected", r2Code(err) || String(err && err.name));
      return new Refusal(500, "INTERNAL", "Something went wrong.").response();
    }
  },
};

// ---------------------------------------------------------------------------
// Playing
// ---------------------------------------------------------------------------
async function play(request, env, ctx, { fileId, version, playId }) {
  // Browsers say what a request is for; a tab, script or download extension doesn't say "video".
  const dest = request.headers.get("Sec-Fetch-Dest");
  if (dest && dest !== "video") throw notPlaying();
  const ticket = (TICKET.exec(request.headers.get("Cookie") || "") || [])[1];
  if (!ticket || !PLAY_ID.test(playId)) throw notPlaying();

  const asked = RANGE.exec(request.headers.get("Range") || "");
  if (!asked || (asked[2] && Number(asked[2]) < Number(asked[1]))) throw new Refusal(416, "RECORDING_RANGE", "Open this recording from Class recordings.");
  const key = `${fileId}/${version}`;
  const { size, type } = await about(env, key);
  const start = Number(asked[1]);
  if (start >= size) throw new Refusal(416, "RECORDING_RANGE", "That's past the end of the recording.", { "Content-Range": `bytes */${size}` });
  const short = !asked[2] || TAKES_SHORT_ANSWERS.test(request.headers.get("User-Agent") || "");
  const end = Math.min(asked[2] ? Number(asked[2]) : size - 1, short ? start + PIECE - 1 : size - 1, size - 1);
  const total = end - start + 1;

  const head = (length) => ({
    status: 206,
    headers: {
      ...SAFE_HEADERS,
      "Content-Type": type,
      "Content-Length": String(length),
      "Content-Range": `bytes ${start}-${start + length - 1}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Disposition": "inline",
    },
  });
  if (request.method === "HEAD") return new Response(null, head(total)); // no video bytes, so nothing to ask

  const answer = Promise.withResolvers();
  const job = { env, key, size, start, total, short, signal: request.signal, ask: (bytes, from, more) => admit(env, { fileId, version, play: playId, ticket, start: from, bytes, more }) };
  // waitUntil: this has to finish after the browser has left too, to give back what wasn't sent.
  ctx.waitUntil(send(job, (body, length) => answer.resolve(new Response(body, head(length)))).catch(answer.reject));
  return answer.promise;
}

// A key names one version of one file, so its size never changes.
const known = new Map();

async function about(env, key) {
  let info = known.get(key);
  if (!info) {
    const head = await env.BUCKET.head(key).catch((err) => {
      log("r2_head", r2Code(err));
      throw storageDown();
    });
    if (!head) throw notFound();
    const type = (head.httpMetadata && head.httpMetadata.contentType) || "";
    info = { size: head.size, type: VIDEO_TYPE.test(type) ? type : "video/mp4" };
    if (known.size >= 500) known.clear();
    known.set(key, info);
  }
  return info;
}

/** Bytes to ask for next. An answer too long for MAX_ASKS pieces (over 1.1 GB) gets still bigger ones. */
function pieceSize(asks, left) {
  if (asks < SMALL_PIECES) return Math.min(left, MIN_READ * 2 ** asks);
  return Math.min(left, Math.max(LATER_PIECE, Math.ceil(left / (MAX_ASKS - asks))));
}

/**
 * Sends `total` bytes, asking the portal before each piece. `begin(stream, length)` starts the
 * answer, once the first piece is allowed. A refusal before that is thrown; after that it breaks
 * the answer off. A `short` answer is one piece, as long as the portal allows: little after a jump,
 * more for someone who keeps watching. The browser asks for the rest by itself.
 *
 * How far a piece got is only known per read, but each read costs CPU and counts towards the 10
 * million that R2 gives for free each month. So a piece takes at most two: 1 MB and the rest, and
 * later on two halves. The portal's PIECES_PER_DAY relies on this.
 */
async function send({ env, key, size, start, total, short, signal, ask }, begin) {
  let stream;
  let sent = 0;
  for (let asks = 0; sent < total; asks++) {
    let piece = short ? total : pieceSize(asks, total - sent);
    const pieceStart = sent;
    let pieceEnd = sent + piece;
    const firstRead = asks < SMALL_PIECES ? MIN_READ : Math.ceil(piece / 2);
    const nextRead = () => {
      const length = sent === pieceStart ? Math.min(piece, firstRead) : pieceEnd - sent;
      const object = env.BUCKET.get(key, { range: { offset: start + sent, length } });
      object.catch(() => {}); // looked at below, or dropped
      return { length, object };
    };
    let receipt;
    let unsent = 0;
    let read = nextRead(); // started early to save time; thrown away if the answer is no
    try {
      const yes = await ask(piece, start + sent, asks > 0);
      receipt = yes.receipt;
      unsent = yes.bytes;
      if (short) total = piece = yes.bytes;
      if (yes.bytes !== piece) throw portalDown(); // a long answer's pieces are allowed whole or not at all
      pieceEnd = sent + piece;
      stream = stream || new FixedLengthStream(total);
      await pause(yes.waitMs, signal);
      while (sent < pieceEnd) {
        read = read || nextRead();
        const object = await read.object;
        signal.throwIfAborted();
        if (!object || object.size !== size) {
          known.delete(key);
          throw object ? storageDown() : notFound();
        }
        const { length } = read;
        read = null;
        if (sent === 0) begin(stream.readable, total);
        unsent -= length; // whatever is on its way when the browser leaves counts as sent
        await object.body.pipeTo(stream.writable, { preventClose: true, signal });
        sent += length;
      }
    } catch (err) {
      if (read) read.object.then((object) => object && object.body.cancel()).catch(() => {});
      if (stream) stream.writable.abort(err).catch(() => {});
      if (!signal.aborted && !(err instanceof Refusal)) log("send", r2Code(err) || String(err && err.name));
      if (receipt !== undefined && unsent > 0) await refund(env, receipt, unsent);
      throw err instanceof Refusal ? err : storageDown();
    }
  }
  await stream.writable.close();
}

function pause(ms, signal) {
  signal.throwIfAborted();
  if (!(ms > 0)) return undefined;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

function askPortal(env, path, body) {
  return fetch(`${env.PORTAL_URL}/api/internal/video/${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { Authorization: `Bearer ${env.VIDEO_WORKER_SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PORTAL_TIMEOUT_MS),
  });
}

/** Returns {receipt, bytes, waitMs} if the portal says yes to `bytes`. Anything else, or no answer, throws. */
async function admit(env, question) {
  let status = 0;
  let reply;
  try {
    const res = await askPortal(env, "admit", question);
    status = res.status;
    reply = await res.json();
  } catch {
    reply = null; // no answer, or not JSON
  }
  if (status === 200 && reply && reply.ok === true && isCount(reply.bytes, Math.min(question.bytes, MIN_READ), question.bytes)) {
    return { receipt: reply.receipt, bytes: reply.bytes, waitMs: Number(reply.waitMs) };
  }
  if ([401, 403, 409, 429].includes(status)) {
    const { error, code } = reply || {};
    throw new Refusal(status, typeof code === "string" ? code : "REFUSED", typeof error === "string" ? error : "This recording can't be played right now.");
  }
  log("portal_admit", status);
  throw portalDown();
}

async function refund(env, receipt, unsent) {
  try {
    const res = await askPortal(env, "refund", { receipt, unsent });
    if (!res.ok) log("portal_refund", res.status);
    if (res.body) await res.body.cancel();
  } catch {
    log("portal_refund", 0);
  }
}

// ---------------------------------------------------------------------------
// Copying (only the portal may ask)
// ---------------------------------------------------------------------------
const COPY = {
  "/copy/start": { method: "POST", run: copyStart },
  "/copy/part": { method: "POST", run: copyPart },
  "/copy/finish": { method: "POST", run: copyFinish },
  "/copy/abort": { method: "POST", run: copyAbort },
  "/copy/delete": { method: "POST", run: copyDelete },
  "/copy/usage": { method: "GET", run: copyUsage },
};

/** Hashed first, so that the comparison takes as long whatever is sent, of any length. */
async function requireSecret(request, env) {
  const digest = (text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [given, expected] = await Promise.all([digest(request.headers.get("Authorization") || ""), digest(`Bearer ${env.VIDEO_WORKER_SECRET}`)]);
  if (!crypto.subtle.timingSafeEqual(given, expected)) throw new Refusal(401, "UNAUTHORIZED", "Not allowed.");
}

async function readJson(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_JSON_BYTES) throw new Refusal(413, "TOO_LARGE", "That request is too large.");
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new Refusal(400, "BAD_REQUEST", "Send JSON.");
  return body;
}

function check(ok, name) {
  if (!ok) throw new Refusal(400, "BAD_REQUEST", `Bad or missing ${name}.`);
}

const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const isCount = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const reply = (body) => Response.json(body, { headers: { "Cache-Control": "no-store" } });
const done = () => new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });

/** The upload a request is about. R2 only checks that it exists when it's used. */
function uploadOf(env, { key, uploadId }) {
  check(matches(KEY, key), "key");
  check(matches(PRINTABLE, uploadId), "uploadId");
  return env.BUCKET.resumeMultipartUpload(key, uploadId);
}

const NO_SUCH_UPLOAD = 10024; // https://developers.cloudflare.com/r2/api/error-codes/

function storageRefused(err) {
  const code = r2Code(err);
  log("r2_copy", code);
  if (code === NO_SUCH_UPLOAD) return new Refusal(404, "NO_SUCH_UPLOAD", "That upload doesn't exist any more.");
  return new Refusal(502, "STORAGE_FAILED", "R2 didn't accept that.");
}

/** The portal looks at the space first, too. This holds even if its limit is set wrong. */
async function requireRoom(env, size) {
  const { bytes } = await stored(env);
  if (bytes + size > MAX_STORED) throw new Refusal(409, "STORAGE_FULL", "There is no room left for this video.");
}

async function copyStart({ key, contentType, size }, env) {
  check(matches(KEY, key), "key");
  check(typeof contentType === "string", "contentType");
  check(isCount(size, 1), "size");
  await requireRoom(env, size);
  const upload = await env.BUCKET.createMultipartUpload(key, { httpMetadata: { contentType: VIDEO_TYPE.test(contentType) ? contentType : "video/mp4" } });
  return reply({ uploadId: upload.uploadId });
}

async function copyPart(body, env) {
  const upload = uploadOf(env, body);
  const { key, partNumber, start, end, driveToken } = body;
  check(isCount(partNumber, 1, 10000), "partNumber");
  check(isCount(start, 0), "start");
  check(isCount(end, start, start + MAX_PART - 1), "end");
  check(matches(PRINTABLE, driveToken), "driveToken");
  await requireRoom(env, end + 1); // unfinished uploads take up space, too

  const fileId = KEY.exec(key)[1];
  const drive = await fetch(`${env.DRIVE_BASE || DRIVE_BASE}/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${driveToken}`, Range: `bytes=${start}-${end}`, "Accept-Encoding": "identity" },
  }).catch(() => null);
  if (!drive) throw new Refusal(502, "DRIVE_FAILED", "Google Drive didn't answer.");
  const range = drive.headers.get("Content-Range");
  const right = drive.status === 206 && Number(drive.headers.get("Content-Length")) === end - start + 1 && (!range || range.startsWith(`bytes ${start}-${end}/`));
  if (!right) {
    if (drive.body) await drive.body.cancel();
    if (drive.status !== 206) throw new Refusal(502, "DRIVE_FAILED", `Google Drive answered ${drive.status}.`);
    throw new Refusal(502, "DRIVE_LENGTH", "Google Drive sent a different length than asked for.");
  }
  try {
    const part = await upload.uploadPart(partNumber, drive.body); // a body with a known length goes straight through
    return reply({ partNumber: part.partNumber, etag: part.etag });
  } catch (err) {
    throw storageRefused(err);
  }
}

async function copyFinish(body, env) {
  const upload = uploadOf(env, body);
  const { key, parts, size } = body;
  check(Array.isArray(parts) && parts.length > 0 && parts.length <= 10000, "parts");
  check(parts.every((part, i) => part && isCount(part.partNumber, i ? parts[i - 1].partNumber + 1 : 1, 10000) && matches(PRINTABLE, part.etag)), "parts");
  check(isCount(size, 1), "size");
  await requireRoom(env, size).catch(async (err) => {
    await upload.abort();
    throw err;
  });
  let object;
  try {
    object = await upload.complete(parts.map(({ partNumber, etag }) => ({ partNumber, etag })));
  } catch (err) {
    throw storageRefused(err);
  }
  if (object.size !== size) {
    await env.BUCKET.delete(key);
    throw new Refusal(502, "SIZE_MISMATCH", "The copy has a different size than the original, so it was deleted.");
  }
  return reply({ size: object.size });
}

async function copyAbort(body, env) {
  try {
    await uploadOf(env, body).abort();
  } catch (err) {
    if (err instanceof Refusal) throw err;
    if (r2Code(err) !== NO_SUCH_UPLOAD) throw storageRefused(err); // already gone is fine
  }
  return done();
}

async function copyDelete({ key }, env) {
  check(matches(KEY, key), "key");
  await env.BUCKET.delete(key);
  known.delete(key);
  return done();
}

async function stored(env) {
  const objects = [];
  let bytes = 0;
  let cursor;
  do {
    const page = await env.BUCKET.list({ cursor });
    for (const { key, size } of page.objects) {
      objects.push({ key, size });
      bytes += size;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { bytes, objects };
}

async function copyUsage(_body, env) {
  return reply(await stored(env));
}
