import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { MB, SECRET, TOKEN, call, drive, hashOf, logged, portal, portalDown, portalUp, seen, startServers, startWorker, stopAll, until } from "./local.js";

const PIECE = 8 * MB;
const FILE = "1abcDEF_ghi-jkl0123456789mnop";
const VERSION = "0123456789abcdef0123456789abcdef";
const KEY = `${FILE}/${VERSION}`;
const SIZE = 150 * MB + 12345;
const PLAY = "play_ID-0123456789abcdef";
const TICKET = "0123456789abcdef01234567.abcdefghijklmnopqrstuvwxyz-_0123";
const VIDEO = `/v/${KEY}?play=${PLAY}`;
const COOKIE = `theme=dark; aceiiit_play=${TICKET}; other=1`;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const AUTH = { Authorization: `Bearer ${SECRET}` };

const watch = (range, { agent = IPHONE, url = VIDEO, headers, ...more } = {}) =>
  call(url, { headers: { Cookie: COOKIE, "User-Agent": agent, "Sec-Fetch-Dest": "video", ...(range && { Range: range }), ...headers }, ...more });
const copy = (action, json, headers = AUTH) => call(`/copy/${action}`, { method: "POST", headers, json });
const usage = async () => (await call("/copy/usage", { headers: AUTH })).data;

/** Copies `size` bytes from the fake Drive in parts, like the portal does. */
async function copyFile(key, size, { partSize = 64 * MB, contentType = "video/mp4", finishSize = size } = {}) {
  drive.files.set(key.split("/")[0], size);
  const { data: { uploadId } } = await copy("start", { key, contentType, size });
  const parts = [];
  for (let start = 0; start < size; start += partSize) {
    const part = await copy("part", { key, uploadId, partNumber: parts.length + 1, start, end: Math.min(start + partSize, size) - 1, driveToken: TOKEN });
    assert.equal(part.status, 200, part.text);
    assert.deepEqual(Object.keys(part.data), ["partNumber", "etag"]);
    parts.push(part.data);
  }
  return copy("finish", { key, uploadId, parts, size: finishSize });
}

function noBytes(answer, status, code) {
  assert.equal(answer.status, status, answer.text);
  assert.equal(answer.data.code, code);
  assert.equal(typeof answer.data.error, "string");
  assert.equal(answer.headers["cache-control"], "no-store");
  assert.equal(answer.headers["content-type"], "application/json");
}

let bucket;
before(async () => {
  await startServers();
  bucket = await startWorker();
  await bucket.put("other_file_0123456789/v1", "<script>alert(1)</script>", { httpMetadata: { contentType: "text/html" } });
}, { timeout: 60000 });
after(stopAll);
beforeEach(() => {
  portal.reset();
  drive.requests = [];
  drive.answer = () => ({});
});

test("copies a video from Drive in 64 MB parts", async () => {
  const done = await copyFile(KEY, SIZE);
  assert.equal(done.status, 200, done.text);
  assert.deepEqual(done.data, { size: SIZE });
  assert.deepEqual(drive.requests.map(({ start, end }) => [start, end]), [[0, 64 * MB - 1], [64 * MB, 128 * MB - 1], [128 * MB, SIZE - 1]]);
  for (const request of drive.requests) {
    assert.equal(request.id, FILE);
    assert.equal(request.query, "?alt=media&supportsAllDrives=true");
    assert.equal(request.authorization, `Bearer ${TOKEN}`);
  }
  const { bytes, objects } = await usage();
  assert.equal(bytes, SIZE + 25);
  assert.deepEqual(objects.find((object) => object.key === KEY), { key: KEY, size: SIZE });
});

test("answers bytes=0-1 exactly, with the right headers, and asks the portal first", async () => {
  const answer = await watch("bytes=0-1");
  assert.equal(answer.status, 206);
  assert.equal(answer.bytes, 2);
  assert.equal(answer.hash, hashOf(0, 1));
  const { connection, date, ...headers } = answer.headers;
  assert.deepEqual(headers, {
    "content-type": "video/mp4",
    "content-length": "2",
    "content-range": `bytes 0-1/${SIZE}`,
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": "inline",
    "cross-origin-resource-policy": "same-site",
    "referrer-policy": "no-referrer",
  });
  assert.deepEqual(portal.asked, [{ fileId: FILE, version: VERSION, play: PLAY, ticket: TICKET, start: 0, bytes: 2, more: false }]);
  assert.deepEqual(portal.refunds, []);
});

test("Chrome, Firefox and every open-ended range get one 8 MB piece", async () => {
  for (const [range, agent, from] of [
    ["bytes=0-", CHROME, 0],
    [`bytes=1000-${SIZE - 1}`, CHROME, 1000],
    [`bytes=77-${40 * MB}`, FIREFOX, 77],
    [`bytes=${MB}-`, IPHONE, MB],
  ]) {
    portal.reset();
    const answer = await watch(range, { agent });
    assert.equal(answer.status, 206);
    assert.equal(answer.headers["content-range"], `bytes ${from}-${from + PIECE - 1}/${SIZE}`);
    assert.equal(answer.bytes, PIECE);
    assert.equal(answer.hash, hashOf(from, from + PIECE - 1));
    assert.deepEqual(portal.asked.map(({ bytes, more }) => [bytes, more]), [[PIECE, false]]);
  }
  const end = await watch(`bytes=${SIZE - 100}-${SIZE + 5000}`, { agent: CHROME });
  assert.equal(end.headers["content-range"], `bytes ${SIZE - 100}-${SIZE - 1}/${SIZE}`);
  assert.equal(end.hash, hashOf(SIZE - 100, SIZE - 1));
});

test("a short answer is as long as the portal allows, so a jump costs little", async () => {
  portal.admit = () => ({ bytes: MB });
  const answer = await watch("bytes=5000-", { agent: CHROME });
  assert.equal(answer.headers["content-length"], String(MB));
  assert.equal(answer.headers["content-range"], `bytes 5000-${5000 + MB - 1}/${SIZE}`);
  assert.equal(answer.hash, hashOf(5000, 5000 + MB - 1));
  assert.deepEqual(portal.asked.map(({ start, bytes }) => [start, bytes]), [[5000, PIECE]]);
  assert.deepEqual(portal.refunds, []);
});

test("an iPhone gets a 20 MB range whole and identical, asked for piece by piece", async () => {
  const answer = await watch(`bytes=12345-${12345 + 20 * MB - 1}`);
  assert.equal(answer.status, 206);
  assert.equal(answer.headers["content-length"], String(20 * MB));
  assert.equal(answer.bytes, 20 * MB);
  assert.equal(answer.hash, hashOf(12345, 12345 + 20 * MB - 1));
  assert.deepEqual(portal.asked.map(({ start, bytes, more }) => [(start - 12345) / MB, bytes / MB, more]), [[0, 1, false], [1, 2, true], [3, 4, true], [7, 8, true], [15, 5, true]]);
  assert.deepEqual(portal.refunds, []);
});

test("a very long answer uses bigger pieces later on", async () => {
  const answer = await watch(`bytes=0-${SIZE - 1}`);
  assert.equal(answer.bytes, SIZE);
  assert.equal(answer.hash, hashOf(0, SIZE - 1));
  const pieces = portal.asked.map(({ bytes }) => bytes);
  assert.deepEqual(pieces, [MB, 2 * MB, 4 * MB, PIECE, ...Array(5).fill(24 * MB), 15 * MB + 12345]);
  assert.deepEqual(portal.refunds, []);
});

test("a refusal at a later piece ends the answer early", async () => {
  portal.admit = (_question, n) => (n < 3 ? {} : { status: 409, json: { error: "Playing somewhere else.", code: "PLAY_REPLACED" } });
  const answer = await watch(`bytes=0-${20 * MB - 1}`);
  assert.equal(answer.status, 206);
  assert.equal(answer.broken, true);
  assert.ok(answer.bytes <= 2 * PIECE, `${answer.bytes} bytes`);
  assert.equal(portal.asked.length, 3);
  assert.deepEqual(portal.refunds, []);
});

test("the portal failing at a later piece ends the answer early too", async () => {
  portal.admit = (_question, n) => (n < 2 ? {} : { status: 500, json: { error: "x" } });
  const answer = await watch(`bytes=0-${20 * MB - 1}`);
  assert.equal(answer.broken, true);
  assert.ok(answer.bytes <= PIECE);
});

test("waits waitMs before the first piece and between pieces", async () => {
  portal.admit = () => ({ waitMs: 600 });
  const answer = await watch(`bytes=0-${12 * MB - 1}`);
  assert.equal(answer.hash, hashOf(0, 12 * MB - 1));
  assert.ok(answer.answeredMs >= 590, `answered after ${answer.answeredMs} ms`);
  assert.ok(answer.ms >= 1190, `finished after ${answer.ms} ms`);
});

test("a cancelled answer gives back what wasn't sent", async () => {
  const left = await watch(`bytes=0-${100 * MB}`, { leaveAfter: 20 * MB }); // in the first half of a 24 MB piece
  assert.ok(left.bytes >= 20 * MB);
  await until(() => portal.refunds.length);
  const paid = portal.asked.reduce((sum, { bytes }) => sum + bytes, 0);
  const [{ receipt, unsent }] = portal.refunds;
  assert.equal(portal.refunds.length, 1);
  assert.equal(receipt, `receipt-${portal.asked.length}`); // the piece it was in
  assert.ok(Number.isInteger(unsent) && unsent > 0 && unsent <= portal.asked.at(-1).bytes, `unsent ${unsent}`);
  assert.ok(paid - unsent <= left.bytes + 24 * MB, "doesn't charge for much more either");
  assert.ok(paid - unsent >= left.bytes, "never gives back bytes that were received");
});

test("leaving right after the start, as every seek does, gives back most of the piece", async () => {
  await watch("bytes=0-", { agent: CHROME, leaveAfter: 1 });
  await until(() => portal.refunds.length);
  assert.equal(portal.refunds[0].receipt, "receipt-1");
  assert.ok(portal.refunds[0].unsent >= 4 * MB && portal.refunds[0].unsent < PIECE, `unsent ${portal.refunds[0].unsent}`);
});

test("leaving while waiting, or while the portal is still thinking, gives the piece back", async () => {
  for (const reply of [{ waitMs: 5000 }, { delay: 1000 }]) {
    portal.reset();
    portal.admit = () => reply;
    await watch("bytes=0-", { agent: CHROME, leaveAfterMs: 400 });
    await until(() => portal.refunds.length, 2000); // so it stops waiting at once
    assert.deepEqual(portal.refunds, [{ receipt: "receipt-1", unsent: PIECE }]);
  }
});

test("passes the portal's refusals on, with the same status and code", async () => {
  for (const [status, code] of [[401, "SIGNED_OUT"], [403, "PLAY_EXPIRED"], [409, "PLAY_REPLACED"], [429, "RECORDING_TOO_FAST"]]) {
    portal.reset();
    portal.admit = () => ({ status, json: { error: `Because ${code}.`, code, extra: "not passed on" } });
    const answer = await watch("bytes=0-", { agent: CHROME });
    noBytes(answer, status, code);
    assert.deepEqual(answer.data, { error: `Because ${code}.`, code });
    assert.deepEqual(portal.refunds, []);
  }
});

test("no clear yes from the portal means no bytes", async () => {
  for (const reply of [
    { status: 500, json: { ok: true } },
    { status: 400, json: { ok: true } },
    { status: 204, raw: "" },
    { json: { ok: true, receipt: "receipt-1", waitMs: 0 } }, // yes, but to how much?
    { bytes: 0 },
    { bytes: PIECE + 1 },
    { status: 302, headers: { Location: "http://127.0.0.1:5401/api/internal/video/admit" } },
    { raw: "<html>" },
    { json: { ok: "true" } },
    { json: {} },
    { json: null, raw: "null" },
  ]) {
    portal.admit = () => reply;
    noBytes(await watch("bytes=0-1"), 503, "PORTAL_UNAVAILABLE");
  }
  portal.admit = () => ({ delay: 11000 });
  const slow = await watch("bytes=0-1");
  noBytes(slow, 503, "PORTAL_UNAVAILABLE");
  assert.ok(slow.ms >= 9900 && slow.ms < 11000, `gave up after ${slow.ms} ms`);
  await portalDown();
  try {
    noBytes(await watch("bytes=0-1"), 503, "PORTAL_UNAVAILABLE");
  } finally {
    await portalUp();
  }
});

test("refuses these by itself, without asking the portal", async () => {
  const range = (value) => watch(value);
  for (const bad of [undefined, "bytes=-500", "bytes=5-2", "bytes=0-1,4-5", "bytes=a-b", "bytes 0-1", "items=0-1", `bytes=${"9".repeat(16)}-`]) noBytes(await range(bad), 416, "RECORDING_RANGE");
  for (const past of [SIZE, SIZE + 1]) {
    const answer = await range(`bytes=${past}-`);
    noBytes(answer, 416, "RECORDING_RANGE");
    assert.equal(answer.headers["content-range"], `bytes */${SIZE}`);
  }
  for (const dest of ["document", "empty", "iframe"]) noBytes(await watch("bytes=0-1", { headers: { "Sec-Fetch-Dest": dest } }), 403, "PLAY_REQUIRED");
  for (const cookie of ["", "theme=dark", "aceiiit_play=", "aceiiit_play=short.x", "not_aceiiit_play=" + TICKET]) noBytes(await watch("bytes=0-1", { headers: { Cookie: cookie } }), 403, "PLAY_REQUIRED");
  for (const url of [`/v/${KEY}`, `/v/${KEY}?play=`, `/v/${KEY}?play=a%20b%22%7D`]) noBytes(await watch("bytes=0-1", { url }), 403, "PLAY_REQUIRED");
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    const answer = await watch("bytes=0-1", { method });
    noBytes(answer, 405, "METHOD");
    assert.equal(answer.headers.allow, "GET, HEAD");
  }
  for (const url of ["/", "/v/", `/v/${FILE}`, "/v/short/v1", `/v/${KEY}/x`, `/v/${FILE}/..%2Fx`, `/v/${"a".repeat(121)}/v1`, "/copy", "/copy/other", "/copy/constructor", `/v/${FILE}/missing-version?play=${PLAY}`]) noBytes(await watch("bytes=0-1", { url }), 404, "NOT_FOUND");
  assert.deepEqual(portal.asked, []);
});

test("browsers that don't send Sec-Fetch-Dest can play; no other site may read it", async () => {
  const answer = await call(VIDEO, { headers: { Cookie: `aceiiit_play=${TICKET}`, Range: "bytes=0-1", Origin: "https://example.com" } });
  assert.equal(answer.status, 206);
  assert.equal(answer.headers["access-control-allow-origin"], undefined);
});

test("HEAD gives the headers only", async () => {
  const answer = await watch("bytes=0-", { method: "HEAD", agent: CHROME });
  assert.equal(answer.status, 206);
  assert.equal(answer.headers["content-length"], String(PIECE));
  assert.equal(answer.headers["content-range"], `bytes 0-${PIECE - 1}/${SIZE}`);
  assert.equal(answer.bytes, 0);
  assert.deepEqual(portal.asked, []);
});

test("anything stored with another type is still sent as video/mp4", async () => {
  const answer = await watch("bytes=0-", { url: `/v/other_file_0123456789/v1?play=${PLAY}` });
  assert.equal(answer.status, 206);
  assert.equal(answer.bytes, 25);
  assert.equal(answer.headers["content-type"], "video/mp4");
});

test("never stores more than 9.5 GB, whatever the portal asks for", async () => {
  const room = 9.5e9 - (await usage()).bytes;
  const key = "too_big_0123456789/v1";
  drive.files.set("too_big_0123456789", 20e9);
  const full = async (path, body) => noBytes(await copy(path, { key, ...body }), 409, "STORAGE_FULL");
  await full("start", { contentType: "video/mp4", size: room + 1 });
  const { status, data: { uploadId } } = await copy("start", { key, contentType: "video/mp4", size: room }); // just fits
  assert.equal(status, 200);
  await full("part", { uploadId, partNumber: 2, start: room - 10, end: room, driveToken: TOKEN });
  assert.deepEqual(drive.requests, []); // refused before anything is fetched
  const part = await copy("part", { key, uploadId, partNumber: 1, start: 0, end: 999, driveToken: TOKEN });
  await full("finish", { uploadId, parts: [part.data], size: room + 1 });
  assert.equal((await copy("finish", { key, uploadId, parts: [part.data], size: 1000 })).data.code, "NO_SUCH_UPLOAD"); // its parts are gone
  assert.equal((await usage()).bytes, 9.5e9 - room);
});

test("a deleted copy can't be played, and a piece already allowed is given back", async () => {
  const key = "deleted_file_01234567/v1";
  const url = `/v/${key}?play=${PLAY}`;
  const exists = async () => (await usage()).objects.some((object) => object.key === key);
  assert.equal((await copyFile(key, 1000, { contentType: "video/webm" })).status, 200);
  assert.equal((await watch("bytes=0-1", { url })).headers["content-type"], "video/webm");
  assert.equal(await exists(), true);
  portal.reset();
  await bucket.delete(key); // without the Worker knowing, so it asks the portal before it finds out
  noBytes(await watch("bytes=0-", { url }), 404, "NOT_FOUND");
  await until(() => portal.refunds.length);
  assert.deepEqual(portal.refunds, [{ receipt: "receipt-1", unsent: 1000 }]);

  assert.equal((await copyFile(key, 1000)).status, 200);
  for (let i = 0; i < 2; i++) { // the second time it's gone already: still fine
    const deleted = await copy("delete", { key });
    assert.deepEqual([deleted.status, deleted.text], [204, ""]);
    assert.equal(await exists(), false);
  }
  noBytes(await watch("bytes=0-1", { url }), 404, "NOT_FOUND");
});

test("a wrong answer from Drive never becomes a part", async () => {
  const key = "drive_trouble_0123456/v1";
  drive.files.set("drive_trouble_0123456", 6 * MB);
  const { data: { uploadId } } = await copy("start", { key, contentType: "video/mp4", size: SIZE });
  const part = () => copy("part", { key, uploadId, partNumber: 1, start: 0, end: 6 * MB - 1, driveToken: TOKEN });
  for (const [change, code] of [
    [{ length: 6 * MB - 1 }, "DRIVE_LENGTH"],
    [{ length: 6 * MB + 1 }, "DRIVE_LENGTH"],
    [{ range: `bytes 1-${6 * MB}/${7 * MB}` }, "DRIVE_LENGTH"],
    [{ status: 200 }, "DRIVE_FAILED"],
    [{ status: 401 }, "DRIVE_FAILED"],
    [{ status: 403 }, "DRIVE_FAILED"],
    [{ cutAt: 2 * MB }, "STORAGE_FAILED"],
  ]) {
    drive.answer = () => change;
    noBytes(await part(), 502, code);
  }
  drive.answer = () => ({});
  assert.equal((await part()).status, 200);
  assert.equal((await copy("abort", { key, uploadId })).status, 204);
  assert.equal((await copy("abort", { key, uploadId })).status, 204); // again: still fine
  noBytes(await part(), 404, "NO_SUCH_UPLOAD");
  noBytes(await copy("finish", { key, uploadId, parts: [{ partNumber: 1, etag: "x" }], size: 5 }), 404, "NO_SUCH_UPLOAD");
});

test("a copy with the wrong size is deleted", async () => {
  const key = "wrong_size_0123456789/v1";
  noBytes(await copyFile(key, 3000, { finishSize: 3001 }), 502, "SIZE_MISMATCH");
  assert.equal((await usage()).objects.some((object) => object.key === key), false);
});

test("copying needs the secret", async () => {
  const wrong = [{}, { Authorization: "" }, { Authorization: SECRET }, { Authorization: `Bearer ${SECRET}x` }, { Authorization: `Bearer ${SECRET.slice(0, -1)}` }, { Authorization: `Bearer ${"x".repeat(SECRET.length)}` }];
  for (const headers of wrong) {
    noBytes(await call("/copy/usage", { headers }), 401, "UNAUTHORIZED");
    for (const action of ["start", "part", "finish", "abort", "delete"]) noBytes(await copy(action, { key: KEY, uploadId: "x" }, headers), 401, "UNAUTHORIZED");
  }
  noBytes(await call("/copy/delete", { headers: AUTH }), 405, "METHOD");
  noBytes(await call("/copy/usage", { method: "POST", headers: AUTH }), 405, "METHOD");
  assert.equal((await watch("bytes=0-1")).status, 206); // still there
});

test("copy requests are checked strictly", async () => {
  const good = { key: KEY, uploadId: "upload", partNumber: 1, start: 0, end: 99, driveToken: TOKEN };
  const bad = [
    ["start", { key: KEY, size: 5 }],
    ...[0, -1, 1.5, "5", undefined].map((size) => ["start", { key: KEY, contentType: "video/mp4", size }]),
    ...["", "x", "../secret_0123456789/v1", `${FILE}/`, `${FILE}/a/b`, `${KEY}\n`, 5, null, ["a"]].flatMap((key) => [["start", { key, contentType: "video/mp4", size: 5 }], ["delete", { key }], ["abort", { key, uploadId: "x" }], ["part", { ...good, key }]]),
    ...[0, -1, 1.5, "1", 10001, null].map((partNumber) => ["part", { ...good, partNumber }]),
    ...[-1, 0.5, "0", undefined].map((start) => ["part", { ...good, start }]),
    ...[-1, "99", 64 * MB, undefined].map((end) => ["part", { ...good, end }]),
    ...["", "a b", "a\r\nX: y", undefined].flatMap((text) => [["part", { ...good, driveToken: text }], ["part", { ...good, uploadId: text }]]),
    ...[undefined, [], {}, [null], [{ partNumber: 1 }], [{ partNumber: 2, etag: "a" }, { partNumber: 1, etag: "b" }]].map((parts) => ["finish", { key: KEY, uploadId: "x", parts, size: 5 }]),
    ...[0, "5", undefined].map((size) => ["finish", { key: KEY, uploadId: "x", parts: [{ partNumber: 1, etag: "a" }], size }]),
    ["start", "not json"],
    ["start", "null"],
  ];
  for (const [action, json] of bad) noBytes(await copy(action, json), 400, "BAD_REQUEST");
  noBytes(await copy("start", { key: KEY, contentType: "x".repeat(70000) }), 413, "TOO_LARGE");
  assert.deepEqual(drive.requests, []); // an address in the request changes nothing either
  assert.equal((await copy("start", { key: "other_type_0123456789/v1", contentType: "text/html", size: 5 })).status, 200);
});

test("without its secret the Worker does nothing", async () => {
  for (const secret of ["", "too-short"]) {
    await startWorker(secret);
    noBytes(await watch("bytes=0-1"), 503, "NOT_CONFIGURED");
    noBytes(await call("/copy/usage", { headers: { Authorization: `Bearer ${secret}` } }), 503, "NOT_CONFIGURED");
  }
  assert.deepEqual(portal.asked, []);
});

test("no secret, token or ticket in any answer or log", () => {
  assert.deepEqual(portal.problems, []);
  assert.ok(seen.length > 100);
  assert.match(logged, /portal_admit/); // the logs are really being collected
  for (const secret of [SECRET, TOKEN, TICKET.split(".")[1]]) {
    assert.ok(!seen.some((answer) => answer.includes(secret)));
    assert.ok(!logged.includes(secret));
  }
});
