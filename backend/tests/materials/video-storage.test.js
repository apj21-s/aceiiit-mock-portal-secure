// Class videos on Cloudflare R2: copying them there from Google Drive, and what the streaming
// Worker may send to whom. Google, the AceIIIT site and the Worker are fakes here. After every
// test the logs and all copying requests are searched for secrets that don't belong there.
process.env.CALENDAR_TOKEN_KEY = process.env.CALENDAR_TOKEN_KEY || "test-calendar-token-key-0123456789abcdef";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
const pino = require("pino");
const request = require("supertest");
const { PDFDocument } = require("pdf-lib");
const { createApp } = require("../../app");
const { validateEnv, videoSettings } = require("../../config/env");
const AppConfig = require("../../models/AppConfig");
const ContentGuardEvent = require("../../models/ContentGuardEvent");
const User = require("../../models/User");
const VideoCopy = require("../../models/VideoCopy");
const drive = require("../../services/driveService");
const play = require("../../services/recordingPlayService");
const copies = require("../../services/videoCopyService");
const { clearSiteCustomerCache } = require("../../services/siteCustomerService");
const { resetCourseAccessState } = require("../../services/courseAccessService");
const { logger } = require("../../utils/logger");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");
const { fakeDrive, REFRESH, DRIVE_TOKEN } = require("../helpers/fakeDrive");
const { fakeVideoWorker, WORKER_URL, WORKER_SECRET } = require("../helpers/fakeVideoWorker");

const FOLDER = drive.FOLDER_MIME;
const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const PIECE = 8 * MB;
const realFetch = global.fetch;
const SETTINGS = { VIDEO_WORKER_URL: WORKER_URL, VIDEO_WORKER_SECRET: WORKER_SECRET, VIDEO_COOKIE_DOMAIN: ".test.invalid" };
const configure = (settings) => {
  ["VIDEO_WORKER_URL", "VIDEO_WORKER_SECRET", "VIDEO_COOKIE_DOMAIN", "VIDEO_STORAGE_GB"].forEach((name) => delete process.env[name]);
  Object.assign(process.env, settings);
};
let app;
let fake;
let worker;
let logs;
let tickets; // every cookie value handed out: none may be logged

beforeAll(async () => {
  await startDb();
  logger.level = "info";
  jest.spyOn(logger[pino.symbols.streamSym], "write").mockImplementation((line) => logs.push(String(line)));
  copies.timing.retryMs = 1;
  configure(SETTINGS);
  app = createApp();
});

beforeEach(() => {
  logs = [];
  tickets = [];
  configure(SETTINGS);
  process.env.INTERNAL_API_SECRET = "test-internal-secret-0123456789-abcdefghij";
  process.env.ACEIIIT_SITE_URL = "https://site.test.invalid";
  fake = fakeDrive();
  drive.setDriveImplementation(fake.impl);
  worker = fakeVideoWorker();
  clearSiteCustomerCache();
  resetCourseAccessState();
  play.resetPacing();
  global.fetch = jest.fn(async (url, init) => {
    const answer = await worker.handle(url, init);
    if (answer) return answer;
    const buyer = /^(buyer|friend)@/.test(new URL(String(url)).searchParams.get("email"));
    return new Response(JSON.stringify({ found: buyer, orders: [], entitlements: buyer ? [{ resourceCode: "CLASS_NOTES", status: "ACTIVE" }] : [] }), { status: 200 });
  });
});

afterEach(async () => {
  worker.answer = null;
  await copies.sync();
  global.fetch = realFetch;
  delete process.env.ACEIIIT_SITE_URL;
  drive.setDriveImplementation(null);
  const written = logs.join("");
  for (const secret of [WORKER_SECRET, DRIVE_TOKEN, REFRESH, ...tickets, ...tickets.map((t) => t.split(".")[1])]) expect(written.includes(secret)).toBe(false);
  // The Google token goes to the copying route only, the secret only into its header.
  const sent = worker.calls.filter((call) => JSON.stringify(call.body || "").includes(DRIVE_TOKEN) || JSON.stringify([call.path, call.body]).includes(WORKER_SECRET));
  expect(sent.every((call) => call.path === "/copy/part")).toBe(true);
  await clearDb();
});

afterAll(async () => {
  copies.videoCopier.stop();
  configure({});
  delete process.env.INTERNAL_API_SECRET;
  await stopDb();
});

/** A "Class recordings" folder (course-only) with Week 1 inside; videos are added by each test. */
async function library() {
  await createUser({ email: "admin@test.local", role: "admin", name: "Admin" });
  const admin = await loginClient(app, "admin@test.local");
  const start = await admin.post("/api/materials/drive/connect", {});
  await admin.agent.get(`/api/materials/drive/callback?code=good-code&state=${new URL(start.body.url).searchParams.get("state")}`);
  const root = [...fake.items.values()].find((i) => i.name === drive.DEFAULT_ROOT_NAME);
  const open = fake.add({ name: "Physics", mimeType: FOLDER, parents: [root.id] });
  const course = fake.add({ name: "Class recordings", mimeType: FOLDER, parents: [root.id] });
  const week = fake.add({ name: "Week 1", mimeType: FOLDER, parents: [course.id] });
  expect((await admin.post("/api/materials/course-folder", { folderId: course.id })).status).toBe(200);
  await copies.sync();
  return { admin, root, open, course, week };
}

const addVideo = (lib, props = {}) => fake.add({ name: "Class 1.mp4", mimeType: "video/mp4", parents: [lib.week.id], size: String(150 * MB), md5Checksum: "md5one", videoMediaMetadata: { durationMillis: "5400000" }, ...props });
const row = (video, version = video.md5Checksum) => VideoCopy.findById(`${video.id}/${version}`).lean();
const states = async () => Object.fromEntries((await VideoCopy.find().lean()).map((r) => [r.name, r.state]));

async function login(email) {
  await createUser({ email, name: "Student" });
  return loginClient(app, email);
}

/** Presses play; returns what the Worker would know: file, version, play id and cookie. */
async function pressPlay(client, video) {
  const res = await client.post(`/api/materials/files/${video.id}/play`);
  expect(res.status).toBe(200);
  const cookie = (res.headers["set-cookie"] || []).find((c) => c.startsWith("aceiiit_play=")) || "";
  const ticket = cookie.slice("aceiiit_play=".length).split(";")[0];
  if (ticket) tickets.push(ticket);
  expect(JSON.stringify(res.body)).not.toContain(ticket.split(".")[1]);
  return { res, cookie, piece: { fileId: video.id, version: video.md5Checksum, play: res.body.play, ticket, start: 0, bytes: PIECE, more: false } };
}

/** Watching on from the start: each call asks for what comes next. */
function watchingOn(piece) {
  let start = 0;
  return async () => {
    const answer = await admit({ ...piece, start });
    if (answer.ok) start += answer.bytes;
    return answer;
  };
}

const internal = (path, body, secret = WORKER_SECRET) => {
  const req = request(app).post(`/api/internal/video/${path}`);
  return (secret ? req.set("Authorization", `Bearer ${secret}`) : req).send(body);
};
const admit = async (piece) => {
  const res = await internal("admit", piece);
  return res.status === 200 ? res.body : [res.status, res.body.code];
};

/** A course student with one class ready to play. */
async function watching() {
  const lib = await library();
  const video = addVideo(lib);
  await copies.sync();
  const buyer = await login("buyer@test.local");
  return { lib, video, buyer, ...(await pressPlay(buyer, video)) };
}

describe("settings", () => {
  const env = (extra) => ({ NODE_ENV: "development", JWT_SECRET: "x".repeat(40), ...extra });
  const production = (extra) => ({
    ...env(), NODE_ENV: "production", MONGODB_URI: "mongodb://db.example/portal", GOOGLE_CLIENT_ID: "id", INTERNAL_API_SECRET: "x".repeat(40),
    PORTAL_BASE_URL: "https://mock.aceiiit.in", CALENDAR_TOKEN_KEY: "x".repeat(40), RESEND_API_KEY: "re_test",
    VIDEO_WORKER_URL: "https://class.aceiiit.in", VIDEO_WORKER_SECRET: WORKER_SECRET, VIDEO_COOKIE_DOMAIN: ".aceiiit.in", ...extra,
  });

  test("off when unset; the storage limit defaults to 9.5 GB", () => {
    expect(videoSettings(env())).toBeNull();
    expect(() => validateEnv(production())).not.toThrow();
    expect(videoSettings(production())).toEqual({ url: "https://class.aceiiit.in", secret: WORKER_SECRET, cookieDomain: ".aceiiit.in", maxBytes: 9.5e9 });
    expect(videoSettings(production({ VIDEO_STORAGE_GB: "2" })).maxBytes).toBe(2e9);
  });

  test.each([
    ["no secret", { VIDEO_WORKER_SECRET: "" }, /set together/],
    ["no address", { VIDEO_WORKER_URL: "" }, /set together/],
    ["a short secret", { VIDEO_WORKER_SECRET: "short-secret" }, /at least 32/],
    ["a trailing slash", { VIDEO_WORKER_URL: "https://class.aceiiit.in/" }, /VIDEO_WORKER_URL/],
    ["not an address", { VIDEO_WORKER_URL: "class.aceiiit.in" }, /VIDEO_WORKER_URL/],
    ["plain http", { VIDEO_WORKER_URL: "http://class.aceiiit.in" }, /https/],
    ["a cookie the Worker never gets", { VIDEO_COOKIE_DOMAIN: ".example.com" }, /VIDEO_COOKIE_DOMAIN/],
    ["a cookie for the portal only", { VIDEO_COOKIE_DOMAIN: "" }, /VIDEO_COOKIE_DOMAIN/],
    ["no real limit", { VIDEO_STORAGE_GB: "lots" }, /VIDEO_STORAGE_GB/],
  ])("%s stops the server from starting, without showing the secret", (_what, extra, message) => {
    let error;
    try { validateEnv(production(extra)); } catch (err) { error = err; }
    expect(error.message).toMatch(message);
    expect(error.message).not.toMatch(/short-secret|test-video-worker/);
  });
});

describe("copying", () => {
  test("every playable video under the course folder is copied once, in parts; nothing else", async () => {
    const lib = await library();
    const video = addVideo(lib);
    const top = addVideo(lib, { name: "Intro.mp4", parents: [lib.course.id], size: "5", md5Checksum: undefined });
    addVideo(lib, { name: "Old format.mov", mimeType: "video/quicktime" });
    addVideo(lib, { name: "Open.mp4", parents: [lib.open.id] });
    fake.add({ name: "Notes.pdf", mimeType: "application/pdf", parents: [lib.week.id], content: "%PDF" });
    await copies.sync();
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Intro.mp4": "ready" });
    expect(await row(video)).toMatchObject({ size: 150 * MB, durationMs: 5400000, partsDone: 3, uploadId: "", error: "", missingSince: null });
    const key = `${video.id}/md5one`;
    const parts = worker.calls.filter((c) => c.path === "/copy/part" && c.body.key === key).map((c) => c.body);
    expect(parts.map((p) => [p.partNumber, p.start, p.end, p.driveToken])).toEqual([
      [1, 0, 64 * MB - 1, DRIVE_TOKEN], [2, 64 * MB, 128 * MB - 1, DRIVE_TOKEN], [3, 128 * MB, 150 * MB - 1, DRIVE_TOKEN],
    ]);
    expect(worker.calls.find((c) => c.path === "/copy/start" && c.body.key === key).body).toEqual({ key, contentType: "video/mp4", size: 150 * MB });
    expect(worker.calls.find((c) => c.path === "/copy/finish" && c.body.key === key).body).toEqual({ key, uploadId: expect.any(String), size: 150 * MB, parts: [1, 2, 3].map((n) => ({ partNumber: n, etag: `etag-${n}` })) });
    // No md5 from Drive: a hash of its date and size.
    expect([...worker.objects.keys()].find((k) => k.startsWith(top.id))).toMatch(/\/[a-f0-9]{32}$/);
    await copies.sync();
    expect(worker.count("/copy/start")).toBe(2);
  });

  test("an upload, a new course folder and Refresh start it", async () => {
    const lib = await library();
    const video = addVideo(lib);
    await lib.admin.post("/api/materials/uploads/complete", { fileId: video.id });
    await copies.sync();
    expect((await row(video)).state).toBe("ready");
    addVideo(lib, { name: "Class 2.mp4", md5Checksum: "md5two" });
    await lib.admin.post("/api/materials/refresh", {});
    await copies.sync();
    const other = addVideo(lib, { name: "Other.mp4", parents: [lib.open.id], md5Checksum: "md5other" });
    await lib.admin.post("/api/materials/course-folder", { folderId: lib.open.id });
    await copies.sync();
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Class 2.mp4": "ready", "Other.mp4": "ready" });
    expect((await row(video)).missingSince).toBeTruthy();
    expect((await row(other)).missingSince).toBeNull();
  });

  test("a part that fails is tried again; one that keeps failing says why, and Retry copies it", async () => {
    const lib = await library();
    const good = addVideo(lib, { name: "Class 2.mp4", md5Checksum: "md5two" });
    const bad = addVideo(lib);
    let failures = 1;
    worker.answer = ({ path, body }) => {
      if (path !== "/copy/part" || body.key !== `${bad.id}/md5one` || body.partNumber !== 2 || failures <= 0) return null;
      failures -= 1;
      if (failures % 2) throw new Error(`network down ${body.driveToken}`);
      return new Response(JSON.stringify({ error: `Drive said no to ${body.driveToken}`, code: "DRIVE_FAILED" }), { status: 502 });
    };
    await copies.sync();
    expect((await row(bad)).state).toBe("ready");

    fake.items.get(bad.id).md5Checksum = "md5new";
    const key = `${bad.id}/md5new`;
    worker.answer = ({ path, body }) => (path === "/copy/part" && body.key === key
      ? new Response(JSON.stringify({ error: `Drive said no to ${body.driveToken}`, code: "DRIVE_FAILED" }), { status: 502 }) : null);
    await copies.sync();
    expect(await row(bad, "md5new")).toMatchObject({ state: "failed", uploadId: "", error: "Google Drive didn't send the file" });
    expect(worker.calls.filter((c) => c.path === "/copy/part" && c.body.key === key)).toHaveLength(3);
    expect(worker.uploads.size).toBe(0);
    expect(logs.join("")).toContain("class video copy failed");
    expect((await row(good)).state).toBe("ready");
    // The old version still plays, and Studio says what's wrong with the new one.
    expect((await copies.readyCopy(bad.id)).version).toBe("md5one");
    const listed = async () => (await lib.admin.get(`/api/materials?folder=${lib.week.id}`)).body.files.find((f) => f.id === bad.id).copy;
    expect(await listed()).toEqual({ state: "failed", error: "Google Drive didn't send the file" });
    worker.answer = null;
    await copies.sync();
    expect((await row(bad, "md5new")).state).toBe("failed"); // not again right away
    const buyer = await login("buyer@test.local");
    expect((await buyer.post(`/api/materials/files/${bad.id}/copy`)).status).toBe(403);
    expect((await lib.admin.post(`/api/materials/files/${bad.id}/copy`)).body).toEqual({ ok: true });
    await copies.sync();
    expect(await listed()).toEqual({ state: "ready" });
  });

  test("a restart in the middle: the unfinished upload is cancelled and the video copied again", async () => {
    const lib = await library();
    const video = addVideo(lib);
    copies.videoCopier.start();
    let reached;
    const atPartTwo = new Promise((resolve) => { reached = resolve; });
    worker.answer = ({ path, body, signal }) => (path === "/copy/part" && body.partNumber === 2
      ? new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("aborted"))); reached(); }) : null);
    copies.sync();
    await atPartTwo;
    expect((await copies.copyStatus([video.id])).copies.get(video.id)).toEqual({ state: "copying", percent: 33 });
    copies.videoCopier.stop();
    await copies.sync();
    expect(await row(video)).toMatchObject({ state: "copying", uploadId: "upload-1" });
    expect(worker.objects.size).toBe(0);
    worker.answer = null;
    copies.videoCopier.start();
    await copies.sync();
    expect(await row(video)).toMatchObject({ state: "ready", partsDone: 3, uploadId: "" });
    expect(worker.calls.filter((c) => c.path === "/copy/abort").map((c) => c.body)).toEqual([{ key: `${video.id}/md5one`, uploadId: "upload-1" }]);
    expect([...worker.objects]).toEqual([[`${video.id}/md5one`, 150 * MB]]);
    expect(worker.uploads.size).toBe(0);
  });

  test("an upload that can't be cancelled takes up unseen space: nothing else is copied until it is", async () => {
    const lib = await library();
    const video = addVideo(lib);
    const other = addVideo(lib, { name: "Class 2.mp4", md5Checksum: "md5two" });
    await VideoCopy.create({ _id: `${video.id}/md5one`, fileId: video.id, version: "md5one", size: 150 * MB, state: "copying", partsDone: 2, uploadId: "upload-left" });
    worker.answer = ({ path }) => (path === "/copy/abort" ? new Response("{}", { status: 502 }) : null);
    await copies.sync();
    expect([worker.count("/copy/abort"), worker.count("/copy/start"), await row(other)]).toEqual([3, 0, null]);
    expect(await row(video)).toMatchObject({ state: "waiting", partsDone: 0, uploadId: "upload-left" });
    worker.answer = null;
    await copies.sync();
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Class 2.mp4": "ready" });
  });

  test("a server that stopped after finishing the copy doesn't copy it twice", async () => {
    const lib = await library();
    const video = addVideo(lib);
    worker.objects.set(`${video.id}/md5one`, 150 * MB);
    await copies.sync();
    expect((await row(video)).state).toBe("ready");
    expect(worker.count("/copy/start")).toBe(0);
  });

  test("never two runs at once, here or on another server", async () => {
    const lib = await library();
    addVideo(lib);
    addVideo(lib, { name: "Class 2.mp4", md5Checksum: "md5two" });
    let open = 0;
    let most = 0;
    worker.answer = async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
    };
    // During a deploy the old server is still copying: hands off its upload.
    const copying = { by: "another-server", until: new Date(Date.now() + 60000) };
    await AppConfig.updateOne({ key: "global" }, { $set: { "course.copier": copying } });
    await copies.sync();
    expect([worker.calls.length, await VideoCopy.countDocuments()]).toEqual([0, 0]);
    // It crashed: its hold runs out.
    await AppConfig.updateOne({ key: "global" }, { $set: { "course.copier.until": new Date(Date.now() - 1) } });
    await Promise.all([copies.sync(), copies.sync(), copies.sync()]);
    expect([most, worker.count("/copy/start")]).toEqual([1, 2]);
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Class 2.mp4": "ready" });
  });

  test("a changed file is copied anew; the old copy plays until the new one is ready", async () => {
    const lib = await library();
    const video = addVideo(lib);
    await copies.sync();
    Object.assign(fake.items.get(video.id), { md5Checksum: "md5new", size: String(10 * MB) });
    const playable = [];
    worker.answer = async ({ path }) => { if (path === "/copy/part") playable.push((await copies.readyCopy(video.id)).version); };
    await copies.sync();
    expect(playable).toEqual(["md5one"]);
    expect((await copies.readyCopy(video.id)).version).toBe("md5new");
    expect([...worker.objects]).toEqual([[`${video.id}/md5new`, 10 * MB]]);
    expect(await VideoCopy.countDocuments()).toBe(1);
  });

  test("a deleted class stops playing at once; its copy goes after a day, or plays again if it's back", async () => {
    const lib = await library();
    const video = addVideo(lib);
    await copies.sync();
    await lib.admin.del(`/api/materials/items/${video.id}`);
    await copies.sync();
    expect([await copies.readyCopy(video.id), worker.objects.size]).toEqual([null, 1]);
    fake.items.get(video.id).trashed = false;
    await copies.sync();
    expect((await copies.readyCopy(video.id)).version).toBe("md5one");

    fake.items.get(video.id).trashed = true;
    await copies.sync();
    await VideoCopy.updateMany({}, { $set: { missingSince: new Date(Date.now() - DAY + 60000) } });
    await copies.sync();
    expect(worker.objects.size).toBe(1);
    await VideoCopy.updateMany({}, { $set: { missingSince: new Date(Date.now() - DAY - 60000) } });
    await copies.sync();
    expect([worker.objects.size, await VideoCopy.countDocuments()]).toEqual([0, 0]);
  });

  test.each([
    ["Drive is down", (files) => ({ ...files, list: async () => { throw Object.assign(new Error("backend error"), { code: 500 }); } })],
    ["Drive says the search was incomplete", (files) => ({ ...files, list: async () => ({ data: { files: [], incompleteSearch: true } }) })],
    ["an answer without a list", (files) => ({ ...files, list: async () => ({ data: {} }) })],
    ["the second page fails", (files) => ({ ...files, list: async ({ pageToken }) => { if (pageToken) throw new Error("socket hang up"); return { data: { files: [], nextPageToken: "2" } }; } })],
    ["the folder itself can't be read", (files) => ({ ...files, get: async () => { throw Object.assign(new Error("File not found"), { code: 404 }); } })],
  ])("a failed or partial listing removes nothing: %s", async (_what, broken) => {
    const lib = await library();
    const kept = addVideo(lib);
    const gone = addVideo(lib, { name: "Gone.mp4", md5Checksum: "md5gone" });
    await copies.sync();
    fake.items.get(gone.id).trashed = true;
    await VideoCopy.updateOne({ fileId: gone.id }, { $set: { missingSince: new Date(Date.now() - 3 * DAY) } });
    drive.setDriveImplementation({ ...fake.impl, files: (token) => broken(fake.impl.files(token)) });
    await copies.sync();
    expect(worker.count("/copy/delete")).toBe(0);
    expect([worker.objects.size, await VideoCopy.countDocuments()]).toEqual([2, 2]);
    expect((await row(kept)).missingSince).toBeNull();
    drive.setDriveImplementation(fake.impl);
    await copies.sync();
    expect([...worker.objects.keys()]).toEqual([`${kept.id}/md5one`]);
  });

  test("the storage limit counts what is really in the bucket, and is never passed", async () => {
    configure({ ...SETTINGS, VIDEO_STORAGE_GB: "0.4" });
    const lib = await library();
    worker.objects.set("someone-elses/file", 100e6);
    const first = addVideo(lib, { size: "200000000" });
    const second = addVideo(lib, { name: "Class 2.mp4", size: "100000001", md5Checksum: "md5two" });
    await copies.sync();
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Class 2.mp4": "full" });
    const third = addVideo(lib, { name: "Class 3.mp4", size: "100000000", md5Checksum: "md5three" });
    await copies.sync();
    expect((await row(third)).state).toBe("ready"); // exactly fits
    expect([...worker.objects.values()].reduce((a, b) => a + b, 0)).toBe(400e6);
    expect(worker.calls.some((c) => c.path === "/copy/start" && c.body.key.startsWith(second.id))).toBe(false);
    const page = (await lib.admin.get(`/api/materials?folder=${lib.week.id}`)).body;
    expect(page.storage).toEqual({ used: 300e6, limit: 400e6 });
    expect(page.files.map((f) => [f.name, f.copy])).toEqual([["Class 1.mp4", { state: "ready" }], ["Class 2.mp4", { state: "full" }], ["Class 3.mp4", { state: "ready" }]]);
    // Room again: it's copied without anyone asking.
    worker.objects.delete("someone-elses/file");
    worker.objects.delete(`${first.id}/md5one`);
    await copies.sync();
    expect((await row(second)).state).toBe("ready");
  });

  test("without room, a changed class gives up its old copy, but only if the new one then fits", async () => {
    configure({ ...SETTINGS, VIDEO_STORAGE_GB: "0.4" });
    const lib = await library();
    const video = addVideo(lib, { size: "300000000" });
    const second = addVideo(lib, { name: "Class 2.mp4", size: "50000000", md5Checksum: "md5two" });
    await copies.sync();
    const replaceWith = async (md5Checksum, size) => {
      Object.assign(fake.items.get(video.id), { md5Checksum, size });
      await copies.sync();
      return (await copies.readyCopy(video.id)).version;
    };
    expect(await replaceWith("md5huge", "350000001")).toBe("md5one"); // never fits: the old one keeps playing
    expect(worker.count("/copy/delete")).toBe(0);
    expect(await replaceWith("md5new", "350000000")).toBe("md5new"); // exactly fits
    expect([...worker.objects.keys()].sort()).toEqual([`${video.id}/md5new`, `${second.id}/md5two`].sort());
    expect(await states()).toEqual({ "Class 1.mp4": "ready", "Class 2.mp4": "ready" });
  });

  test("without room, copies of deleted classes go before their day is over: longest gone first, no more than needed", async () => {
    configure({ ...SETTINGS, VIDEO_STORAGE_GB: "0.4" });
    const lib = await library();
    const [older, newer, kept] = ["older", "newer", "kept"].map((name) => addVideo(lib, { name: `${name}.mp4`, size: "100000000", md5Checksum: `md5${name}` }));
    await copies.sync();
    for (const video of [newer, older]) fake.items.get(video.id).trashed = true;
    await copies.sync();
    await VideoCopy.updateOne({ fileId: older.id }, { $set: { missingSince: new Date(Date.now() - 60 * 60 * 1000) } });
    const left = () => [older, newer, kept].filter((video) => worker.objects.has(`${video.id}/${video.md5Checksum}`)).map((video) => video.name);

    addVideo(lib, { name: "fits.mp4", size: "100000000", md5Checksum: "md5fits" });
    await copies.sync();
    expect(left()).toEqual(["older.mp4", "newer.mp4", "kept.mp4"]); // there was room
    const next = addVideo(lib, { name: "next.mp4", size: "90000000", md5Checksum: "md5next" });
    await copies.sync();
    expect([left(), (await row(next)).state]).toEqual([["newer.mp4", "kept.mp4"], "ready"]);
    const big = addVideo(lib, { name: "big.mp4", size: "200000000", md5Checksum: "md5big" });
    await copies.sync();
    expect([left(), (await row(big)).state]).toEqual([["newer.mp4", "kept.mp4"], "full"]); // wouldn't be enough
  });

  test("the Worker's own limit holds when the portal's is set too high, and is shown as no space", async () => {
    configure({ ...SETTINGS, VIDEO_STORAGE_GB: "95" });
    const lib = await library();
    const video = addVideo(lib, { size: "200000000" });
    worker.answer = ({ path }) => (path === "/copy/start" ? new Response(JSON.stringify({ error: "x", code: "STORAGE_FULL" }), { status: 409 }) : null);
    await copies.sync();
    expect(await row(video)).toMatchObject({ state: "full", error: "", uploadId: "" });
    expect(worker.calls.filter((c) => c.path === "/copy/start").map((c) => c.body.size)).toEqual([200000000]); // asked once, with the size
    worker.answer = null;
    await copies.sync();
    expect((await row(video)).state).toBe("ready");
  });

  test("an unclear answer about the space used copies nothing", async () => {
    const lib = await library();
    const video = addVideo(lib);
    worker.answer = ({ path }) => (path === "/copy/usage" ? new Response("<html>error</html>", { status: 200 }) : null);
    await copies.sync();
    expect([(await row(video)).state, worker.count("/copy/start")]).toEqual(["failed", 0]);
  });
});

describe("pressing play", () => {
  test("a ready class plays from the Worker, with a cookie only the Worker gets", async () => {
    const { res, cookie, piece, video, buyer } = await watching();
    expect(res.body).toEqual({ id: video.id, name: "Class 1.mp4", folderId: expect.any(String), durationMs: 5400000, play: expect.stringMatching(/^[\w-]{24}$/), url: `${WORKER_URL}/v/${video.id}/md5one?play=${res.body.play}` });
    expect(cookie).toMatch(/^aceiiit_play=[0-9a-f]{24}\.[\w-]{32}; Max-Age=21600; Domain=(\.)?test\.invalid; Path=\/v\/; Expires=[^;]+; HttpOnly; SameSite=Strict$/);
    expect(res.headers["cache-control"]).toBe("no-store");
    const user = await User.findOne({ email: "buyer@test.local" }).lean();
    expect(piece.ticket.split(".")[0]).toBe(String(user._id));
    expect(JSON.stringify(user)).not.toContain(piece.ticket.split(".")[1]);
    expect(user.courseAccess.play).toMatchObject({ id: piece.play, sid: user.activeSessions[0].sid, tv: 0, ticketHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify((await buyer.get("/api/auth/me")).body)).not.toMatch(/ticketHash|courseAccess/);
    expect((await buyer.get(`/api/materials/files/${video.id}/play?play=${piece.play}`)).body).toEqual({ ok: true });
  });

  test("production cookies are Secure", async () => {
    const { buyer, video } = await watching();
    process.env.NODE_ENV = "production";
    process.env.PORTAL_BASE_URL = "https://mock.test.invalid";
    const res = await buyer.post(`/api/materials/files/${video.id}/play`);
    process.env.NODE_ENV = "test";
    delete process.env.PORTAL_BASE_URL;
    expect(res.headers["set-cookie"].find((c) => c.startsWith("aceiiit_play="))).toMatch(/; Secure/);
  });

  test("before it's ready students are told to wait, and nothing falls back to Drive; admins may preview", async () => {
    const lib = await library();
    worker.answer = () => new Response("{}", { status: 500 });
    const video = addVideo(lib, { size: undefined, content: "video bytes" });
    await copies.sync();
    const buyer = await login("buyer@test.local");
    const early = await buyer.post(`/api/materials/files/${video.id}/play`);
    expect([early.status, early.body.code]).toEqual([409, "RECORDING_PREPARING"]);
    expect(early.headers["set-cookie"]).toBeUndefined();
    expect((await User.findOne({ email: "buyer@test.local" }).lean()).courseAccess.watched).toBeUndefined(); // no daily limit used
    const preview = await lib.admin.post(`/api/materials/files/${video.id}/play`);
    expect(preview.body).toMatchObject({ play: "", url: `/api/materials/files/${video.id}/content` });
    expect((await lib.admin.get(preview.body.url)).status).toBe(200);
  });

  test("students can't get a class video from the portal's own address; course PDFs still open there", async () => {
    const { lib, buyer, video, piece } = await watching();
    fake.items.get(video.id).content = "video bytes";
    for (const query of ["", `?play=${piece.play}`, "?download=1"]) {
      const res = await buyer.agent.get(`/api/materials/files/${video.id}/content${query}`).set("Range", "bytes=0-").set("Sec-Fetch-Dest", "video");
      expect([query, res.status, res.body.code]).toEqual([query, 403, "PLAY_REQUIRED"]);
    }
    const pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    const notes = fake.add({ name: "Notes.pdf", mimeType: "application/pdf", parents: [lib.week.id], content: Buffer.from(await pdf.save()) });
    expect((await buyer.get(`/api/materials/files/${notes.id}/content`)).headers["content-type"]).toBe("application/pdf");
    expect((await lib.admin.get(`/api/materials/files/${video.id}/content`)).status).toBe(200);
  });

  test("the page may load media from the Worker, and from nowhere else", async () => {
    expect((await request(app).get("/")).headers["content-security-policy"]).toContain(`media-src 'self' ${WORKER_URL};`);
  });
});

describe("the Worker asking before each piece", () => {
  test("yes for the student who pressed play, on the device they did it on", async () => {
    const { piece } = await watching();
    expect(await admit(piece)).toEqual({ ok: true, receipt: expect.stringMatching(/^[\w-]{24}$/), bytes: MB, waitMs: 0 });
  });

  test("a jump gets 1 MB, and watching on from there gets more each time", async () => {
    const { piece } = await watching();
    const next = watchingOn(piece);
    const sizes = [];
    for (let i = 0; i < 5; i += 1) sizes.push((await next()).bytes / MB);
    expect(sizes).toEqual([1, 2, 4, 8, 8]);
    expect((await admit({ ...piece, start: 30 * MB })).bytes).toBe(MB); // a jump
    expect((await admit({ ...piece, start: 31 * MB })).bytes).toBe(2 * MB);
    expect((await admit({ ...piece, start: 33 * MB, bytes: 1000 })).bytes).toBe(1000); // never more than asked for
    expect((await admit({ ...piece, start: 50 * MB, more: true })).bytes).toBe(PIECE); // inside a long answer
  });

  test("refused: a missing, malformed, wrong or someone else's ticket, and another file, version or play", async () => {
    const { lib, video, piece } = await watching();
    const friend = await login("friend@test.local");
    const theirs = (await pressPlay(friend, video)).piece;
    const [userId, secret] = piece.ticket.split(".");
    const [friendId, friendSecret] = theirs.ticket.split(".");
    const other = addVideo(lib, { name: "Class 2.mp4", md5Checksum: "md5two" });
    await copies.sync();
    const wrong = "A".repeat(32);
    const cases = {
      missing: [{ ticket: undefined }, 403, "PLAY_REQUIRED"],
      empty: [{ ticket: "" }, 403, "PLAY_REQUIRED"],
      malformed: [{ ticket: "x".repeat(5000) }, 403, "PLAY_REQUIRED"],
      wrong: [{ ticket: `${userId}.${wrong}` }, 403, "PLAY_REQUIRED"],
      "a user who doesn't exist": [{ ticket: `${"0".repeat(24)}.${secret}` }, 403, "PLAY_REQUIRED"],
      "a friend's name on my secret": [{ ticket: `${friendId}.${secret}`, play: theirs.play }, 403, "PLAY_REQUIRED"],
      "my name on a friend's secret": [{ ticket: `${userId}.${friendSecret}` }, 403, "PLAY_REQUIRED"],
      "a copied link with the friend's own cookie": [{ ticket: theirs.ticket }, 409, "PLAY_REPLACED"],
      "no play id": [{ play: "" }, 403, "PLAY_REQUIRED"],
      "a play id that isn't mine": [{ play: theirs.play }, 409, "PLAY_REPLACED"],
      "another recording": [{ fileId: other.id, version: "md5two" }, 409, "PLAY_REPLACED"],
      "another version": [{ version: "md5two" }, 403, "PLAY_EXPIRED"],
      "more than the file has": [{ bytes: 151 * MB }, 403, "PLAY_EXPIRED"],
    };
    for (const [what, [change, status, code]] of Object.entries(cases)) expect([what, await admit({ ...piece, ...change })]).toEqual([what, [status, code]]);
    for (const bad of [{ bytes: 0 }, { bytes: -5 }, { bytes: "8" }, { start: -1 }, { start: undefined }, { fileId: "../x" }, { version: "" }]) expect(await admit({ ...piece, ...bad })).toEqual([400, "INVALID_BODY"]);
    expect((await admit(piece)).ok).toBe(true); // none of that hurt the real one
  });

  test("refused: an old play id, on the same device and after another device took over", async () => {
    const { buyer, video, piece } = await watching();
    const second = (await pressPlay(buyer, video)).piece;
    expect(await admit(piece)).toEqual([409, "PLAY_REPLACED"]);
    expect(await admit({ ...second, play: piece.play })).toEqual([409, "PLAY_REPLACED"]);
    expect((await admit(second)).ok).toBe(true);
    const phone = await loginClient(app, "buyer@test.local");
    const third = (await pressPlay(phone, video)).piece;
    expect(await admit(second)).toEqual([409, "PLAY_REPLACED"]);
    expect((await admit(third)).ok).toBe(true);
  });

  test.each([
    ["access removed", { "courseAccess.manual": "blocked" }, [403, "COURSE_ONLY"]],
    ["paid access paused", { "courseAccess.manual": "granted", accessRevocation: { at: new Date(), reason: "leak" } }, [403, "COURSE_ONLY"]],
    ["disabled", { status: "disabled" }, [401, "SIGNED_OUT"]],
    ["deleted", { deletedAt: new Date() }, [401, "SIGNED_OUT"]],
    ["signed out everywhere", { tokenVersion: 1 }, [401, "SIGNED_OUT"]],
    ["this device signed out by a newer one", { activeSessions: [{ sid: "newer-device" }] }, [401, "SIGNED_OUT"]],
    ["play older than six hours", { "courseAccess.play.at": new Date(Date.now() - 6 * 60 * 60 * 1000 - 1000) }, [403, "PLAY_EXPIRED"]],
  ])("refused in the middle of watching: %s", async (_what, change, refusal) => {
    const { piece } = await watching();
    expect((await admit(piece)).ok).toBe(true);
    await User.updateOne({ email: "buyer@test.local" }, { $set: change });
    expect(await admit({ ...piece, more: true })).toEqual(refusal);
  });

  test("refused after signing out, and once the class was replaced or deleted", async () => {
    const { lib, buyer, video, piece } = await watching();
    fake.items.get(video.id).trashed = true;
    await copies.sync();
    expect(await admit(piece)).toEqual([403, "PLAY_EXPIRED"]);
    Object.assign(fake.items.get(video.id), { trashed: false, md5Checksum: "md5new" });
    await lib.admin.post("/api/materials/refresh", {});
    await copies.sync();
    expect(await admit(piece)).toEqual([403, "PLAY_EXPIRED"]);
    expect((await admit({ ...piece, version: "md5new" })).ok).toBe(true);
    await buyer.post("/api/auth/logout", {});
    expect(await admit({ ...piece, version: "md5new" })).toEqual([401, "SIGNED_OUT"]);
  });

  test("no secret, a wrong one or the site's secret gets nothing; the right one needs no browser token", async () => {
    const { piece } = await watching();
    for (const secret of ["", "wrong", WORKER_SECRET.slice(1), process.env.INTERNAL_API_SECRET]) {
      for (const [path, body] of [["admit", piece], ["refund", { receipt: "x", unsent: 1 }]]) {
        const res = await internal(path, body, secret);
        expect([path, res.status]).toEqual([path, 401]);
        expect(JSON.stringify(res.body)).not.toContain(WORKER_SECRET);
      }
    }
    // Every student's pieces come from the same few addresses: more than one visitor may ask for.
    const answers = [];
    for (let i = 0; i < 150; i += 1) answers.push((await admit({ ...piece, bytes: 1 })).ok);
    expect(answers.every(Boolean)).toBe(true);
  });

  test("students far ahead are told how long to wait, then refused and reported; admins aren't", async () => {
    const { lib, video, piece } = await watching();
    const next = watchingOn(piece);
    const waits = [];
    for (let i = 0; i < 10; i += 1) waits.push((await next()).waitMs); // 1 + 2 + 4 + 7 x 8 = 63 MB
    expect(waits).toEqual(Array(10).fill(0));
    expect(await next()).toEqual([429, "RECORDING_TOO_FAST"]);
    expect(await ContentGuardEvent.findOne({ type: "recording_limited" }).lean()).toMatchObject({ count: 1, detail: "faster than watching" });
    // Within an answer already being sent, the same piece is only a longer wait.
    const started = Date.now();
    const later = await admit({ ...piece, more: true });
    expect(later.waitMs).toBeGreaterThan(8000);
    expect(later.waitMs).toBeLessThan(12000);
    expect(Date.now() - started).toBeLessThan(2000); // told, not waited for
    const admin = await pressPlay(lib.admin, video);
    for (let i = 0; i < 12; i += 1) expect(await admit(admin.piece)).toMatchObject({ ok: true, waitMs: 0 });
    expect((await User.findOne({ email: "admin@test.local" }).lean()).courseAccess.watched).toBeUndefined();
    const elsewhere = await pressPlay(lib.admin, video);
    expect((await lib.admin.get(`/api/materials/files/${video.id}/play?play=${admin.piece.play}`)).body.code).toBe("PLAY_REPLACED");
    expect((await lib.admin.get(`/api/materials/files/${video.id}/play?play=${elsewhere.piece.play}`)).body).toEqual({ ok: true });
  });

  test("all students together get 50,000 pieces a day, so R2 stays within its free reads", async () => {
    const { lib, buyer, video, piece } = await watching();
    const set = (day, count) => AppConfig.updateOne({ key: "global" }, { $set: { "course.pieces": { day, count } } });
    const counted = async () => (await AppConfig.findOne({ key: "global" }).lean()).course.pieces;
    const today = new Date().toISOString().slice(0, 10);
    expect((await admit(piece)).ok).toBe(true);
    expect(await counted()).toEqual({ day: today, count: 1 });

    await set(today, 49997);
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => admit({ ...piece, start: i * 9 * MB })));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(3); // also when asked at once
    expect(answers.filter((answer) => !answer.ok)).toEqual(Array(5).fill([429, "RECORDING_BUSY_DAY"]));
    expect((await counted()).count).toBe(50000);
    const again = await buyer.post(`/api/materials/files/${video.id}/play`);
    expect([again.status, again.body.code, again.body.error]).toEqual([429, "RECORDING_BUSY_DAY", expect.stringContaining("5:30 AM")]);
    expect((await lib.admin.post(`/api/materials/files/${video.id}/play`)).body.code).toBe("RECORDING_BUSY_DAY");

    await set("2020-01-01", 50000); // a new day
    const fresh = await pressPlay(buyer, video);
    expect((await admit(fresh.piece)).ok).toBe(true);
    expect(await counted()).toEqual({ day: today, count: 1 });
    expect((await AppConfig.findOne({ key: "global" }).lean()).course.folderId).toBe(lib.course.id); // nothing else touched
  });

  test("a cancelled piece is given back once, and never more than was charged", async () => {
    const { piece } = await watching();
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now()); // the allowance refills with time, also on a slow machine
    const refund = async (receipt, unsent) => (await internal("refund", { receipt, unsent })).status;
    const next = watchingOn(piece);
    const fill = async () => {
      const receipts = [];
      for (;;) {
        const answer = await next();
        if (!answer.ok) return receipts;
        receipts.push(answer.receipt);
      }
    };
    try {
      const receipts = (await fill()).reverse(); // the last ones are whole pieces
      expect(receipts).toHaveLength(10);
      expect(await refund(receipts[0], PIECE)).toBe(204);
      expect(await fill()).toHaveLength(1);
      expect(await refund(receipts[0], PIECE)).toBe(204); // the same receipt again gives nothing
      expect(await refund("made-up-receipt", PIECE)).toBe(204);
      expect(await fill()).toHaveLength(0);
      expect(await refund(receipts[1], 100 * PIECE)).toBe(204); // too much gives only what it cost
      expect(await fill()).toHaveLength(1);
      for (const unsent of [-1, 1.5, "8"]) expect(await refund(receipts[2], unsent)).toBe(400);
      expect(await refund(receipts[2], 0)).toBe(204);
      expect(await fill()).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });

  test("skipping around doesn't use up the allowance", async () => {
    const { piece } = await watching();
    // On a fast connection everything allowed arrives before the next jump: nothing is given back.
    for (let i = 0; i < 40; i += 1) expect(await admit({ ...piece, start: ((i * 7) % 20) * MB })).toMatchObject({ ok: true, waitMs: 0 });
    expect(await ContentGuardEvent.countDocuments({ type: "recording_limited" })).toBe(0);
  });
});

test("without the settings nothing changes: Drive plays, no cookie, nothing is copied", async () => {
  configure({});
  const plain = createApp();
  const lib = await library();
  const video = addVideo(lib, { size: undefined, content: "video bytes" });
  await createUser({ email: "buyer@test.local", name: "Student" });
  const buyer = await loginClient(plain, "buyer@test.local");
  await lib.admin.post("/api/materials/refresh", {});
  copies.videoCopier.start();
  await copies.sync();
  const res = await buyer.post(`/api/materials/files/${video.id}/play`);
  expect(res.body.url).toBe(`/api/materials/files/${video.id}/content?play=${res.body.play}`);
  expect(res.headers["set-cookie"]).toBeUndefined();
  expect(Object.keys((await User.findOne({ email: "buyer@test.local" }).lean()).courseAccess.play).sort()).toEqual(["at", "fileId", "id", "sid"]);
  expect((await buyer.agent.get(res.body.url).set("Range", "bytes=0-").set("Sec-Fetch-Dest", "video")).status).toBe(206);
  expect((await buyer.get("/")).headers["content-security-policy"]).not.toMatch(/media-src/);
  const listing = (await lib.admin.get(`/api/materials?folder=${lib.week.id}`)).body;
  expect(JSON.stringify(listing)).not.toMatch(/"copy"|"storage"/);
  expect((await lib.admin.post(`/api/materials/files/${video.id}/copy`)).body).toEqual({ error: "Not found" });
  expect((await request(plain).post("/api/internal/video/admit").send({})).body).toEqual({ error: "Not found" });
  expect([worker.calls.length, await VideoCopy.countDocuments(), (await AppConfig.findOne().lean()).course]).toEqual([0, 0, { folderId: lib.course.id }]);
});
