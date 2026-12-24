// Resources → Class recordings: one Drive folder only course students can read. Every way to a
// file is checked here (listing, search, thumbnail, bytes, play), for each kind of account.
process.env.CALENDAR_TOKEN_KEY = process.env.CALENDAR_TOKEN_KEY || "test-calendar-token-key-0123456789abcdef";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
const { PDFDocument } = require("pdf-lib");
const { createApp } = require("../../app");
const ContentGuardEvent = require("../../models/ContentGuardEvent");
const User = require("../../models/User");
const drive = require("../../services/driveService");
const play = require("../../services/recordingPlayService");
const { clearSiteCustomerCache } = require("../../services/siteCustomerService");
const { resetCourseAccessState } = require("../../services/courseAccessService");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");
const { fakeDrive } = require("../helpers/fakeDrive");

const FOLDER = drive.FOLDER_MIME;
const MB = 1024 * 1024;
const realFetch = global.fetch;
const savedSecret = process.env.INTERNAL_API_SECRET;
let app;
let fake;
let site; // email -> entitlements; null = the site is down

beforeAll(async () => {
  await startDb();
  app = createApp();
});

beforeEach(() => {
  process.env.INTERNAL_API_SECRET = "test-internal-secret-0123456789-abcdefghij";
  process.env.ACEIIIT_SITE_URL = "https://site.test.invalid";
  fake = fakeDrive();
  drive.setDriveImplementation(fake.impl);
  clearSiteCustomerCache();
  resetCourseAccessState();
  play.resetPacing();
  site = {
    "buyer@test.local": [{ resourceCode: "CLASS_NOTES", status: "ACTIVE" }],
    "mocks@test.local": [{ resourceCode: "PAID_MOCK_SERIES", status: "ACTIVE" }],
    "refunded@test.local": [{ resourceCode: "CLASS_NOTES", status: "REVOKED" }],
  };
  global.fetch = jest.fn(async (url) => {
    if (!site) throw new Error("site down");
    const email = new URL(String(url)).searchParams.get("email");
    return new Response(JSON.stringify({ found: Boolean(site[email]), orders: [], entitlements: site[email] || [] }), { status: 200 });
  });
});

afterEach(async () => {
  global.fetch = realFetch;
  delete process.env.ACEIIIT_SITE_URL;
  delete process.env.COURSE_VIDEOS_PER_DAY;
  if (savedSecret === undefined) delete process.env.INTERNAL_API_SECRET;
  else process.env.INTERNAL_API_SECRET = savedSecret;
  drive.setDriveImplementation(null);
  await clearDb();
});

afterAll(stopDb);

async function pdfBytes() {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  return Buffer.from(await pdf.save());
}

async function login(email, name = "Student") {
  await createUser({ email, name });
  return loginClient(app, email);
}

/** Physics (open) and "Batch 2027 / Class recordings" (course-only) with a video, notes, a zip. */
async function library() {
  await createUser({ email: "admin@test.local", role: "admin", name: "Admin" });
  const admin = await loginClient(app, "admin@test.local");
  const start = await admin.post("/api/materials/drive/connect", {});
  await admin.agent.get(`/api/materials/drive/callback?code=good-code&state=${new URL(start.body.url).searchParams.get("state")}`);
  const root = [...fake.items.values()].find((i) => i.name === drive.DEFAULT_ROOT_NAME);
  const batch = fake.add({ name: "Batch 2027", mimeType: FOLDER, parents: [root.id] });
  const course = fake.add({ name: "Class recordings", mimeType: FOLDER, parents: [batch.id] });
  const week = fake.add({ name: "Week 1", mimeType: FOLDER, parents: [course.id] });
  const open = fake.add({ name: "Rotation formulas.pdf", mimeType: "application/pdf", parents: [batch.id], content: "open notes" });
  const video = fake.add({ name: "Class 1 Rotation.mp4", mimeType: "video/mp4", parents: [week.id], content: Buffer.alloc(20 * MB, 7), hasThumbnail: true, videoMediaMetadata: { durationMillis: "5400000" } });
  const notes = fake.add({ name: "Rotation notes.pdf", mimeType: "application/pdf", parents: [week.id], content: await pdfBytes() });
  const zip = fake.add({ name: "Rotation.zip", mimeType: "application/zip", parents: [week.id], content: "PK" });
  expect((await admin.post("/api/materials/course-folder", { folderId: course.id })).status).toBe(200);
  return { admin, root, batch, course, week, open, video, notes, zip };
}

const content = (id, playId) => `/api/materials/files/${id}/content${playId ? `?play=${playId}` : ""}`;
const range = (client, url, value = "bytes=0-") => client.agent.get(url).set("Range", value).set("Sec-Fetch-Dest", "video");
const startPlay = async (client, id) => (await client.post(`/api/materials/files/${id}/play`)).body.play;

describe("who can open it", () => {
  test.each([
    ["a student who bought nothing", "free@test.local"],
    ["a mock-series buyer", "mocks@test.local"],
    ["a refunded course student", "refunded@test.local"],
  ])("%s is refused everywhere and learns nothing about what's inside", async (_who, email) => {
    const lib = await library();
    const student = await login(email);
    expect((await student.get("/api/materials/course")).body).toEqual({ access: false });
    for (const id of [lib.course.id, lib.week.id]) {
      const res = await student.get(`/api/materials?folder=${id}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("COURSE_ONLY");
    }
    for (const file of [lib.video, lib.notes, lib.zip]) {
      expect((await student.get(content(file.id))).status).toBe(403);
      expect((await range(student, content(file.id, "guess"))).status).toBe(403);
      expect((await student.get(`${content(file.id)}?download=1`)).status).toBe(403);
      expect((await student.get(`/api/materials/files/${file.id}/thumbnail`)).status).toBe(403);
      expect((await student.post(`/api/materials/files/${file.id}/play`)).status).toBe(403);
    }
    expect((await student.get("/api/materials/search?q=rotation&course=1")).status).toBe(403);
    const seen = (await student.get("/api/materials/search?q=rotation")).body.items.map((i) => i.name);
    expect(seen).toEqual(["Rotation formulas.pdf"]);
    expect((await student.get("/api/materials/search?q=class")).body.items).toEqual([]);
    // Not in Study material either, nor in its counts.
    expect((await student.get("/api/materials")).body.folders).toEqual([expect.objectContaining({ name: "Batch 2027", itemCount: 1 })]);
    expect((await student.get(`/api/materials?folder=${lib.batch.id}`)).body.folders).toEqual([]);
  });

  test("a course student browses it from its own top folder; Study material stays separate", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    expect((await buyer.get("/api/materials/course")).body).toEqual({ access: true, folderId: lib.course.id });
    const inside = (await buyer.get(`/api/materials?folder=${lib.week.id}`)).body;
    expect(inside.breadcrumbs.map((b) => b.name)).toEqual(["Class recordings", "Week 1"]);
    expect(inside.files).toHaveLength(3);
    expect(inside.files.filter((f) => f.durationMs).map((f) => [f.name, f.durationMs])).toEqual([["Class 1 Rotation.mp4", 5400000]]); // shown under its picture
    expect(JSON.stringify(inside)).not.toMatch(/publicLink|studentsCanOpen|permissions/);
    const found = (await buyer.get("/api/materials/search?q=rotation&course=1")).body.items;
    expect(found.map((i) => i.name).sort()).toEqual(["Class 1 Rotation.mp4", "Rotation notes.pdf", "Rotation.zip"]);
    expect(found[0].path).toEqual(["Class recordings", "Week 1"]);
    expect((await buyer.get("/api/materials/search?q=rotation")).body.items.map((i) => i.name)).toEqual(["Rotation formulas.pdf"]);
    expect((await buyer.get(`/api/materials?folder=${lib.batch.id}`)).body.folders).toEqual([]);
  });

  test("an admin can give, remove, or go back to the purchase", async () => {
    const lib = await library();
    const free = await login("free@test.local");
    const buyer = await login("buyer@test.local");
    const id = async (email) => (await User.findOne({ email }).lean())._id;
    const set = async (email, manual) => lib.admin.post(`/api/admin/users/${await id(email)}/course-access`, { manual });
    const can = async (c) => (await c.get("/api/materials/course")).body.access;
    expect((await set("free@test.local", "granted")).body).toEqual({ access: true, source: "manual" });
    expect(await can(free)).toBe(true);
    expect((await set("free@test.local", "")).body).toEqual({ access: false, source: null });
    expect(await can(free)).toBe(false);
    await set("buyer@test.local", "blocked");
    expect(await can(buyer)).toBe(false);
    await set("buyer@test.local", "");
    expect(await can(buyer)).toBe(true);
    expect((await set("free@test.local", "yes")).status).toBe(400);
    expect((await free.post(`/api/admin/users/${await id("free@test.local")}/course-access`, { manual: "granted" })).status).toBe(403);
    expect((await free.post("/api/materials/course-folder", { folderId: null })).status).toBe(403);
    expect(JSON.stringify((await free.get("/api/auth/me")).body)).not.toMatch(/courseAccess/);
  });

  test("pausing paid access closes it, even after a manual grant", async () => {
    await library();
    const buyer = await login("buyer@test.local");
    await User.updateOne({ email: "buyer@test.local" }, { $set: { "courseAccess.manual": "granted", accessRevocation: { at: new Date(), reason: "leak" } } });
    expect((await buyer.get("/api/materials/course")).body).toEqual({ access: false });
  });

  test("while the site is down, buyers keep access and nobody new gets in", async () => {
    await library();
    const buyer = await login("buyer@test.local");
    const free = await login("free@test.local");
    expect((await buyer.get("/api/materials/course")).body.access).toBe(true);
    site = null;
    clearSiteCustomerCache();
    expect((await buyer.get("/api/materials/course")).body.access).toBe(true);
    expect((await free.get("/api/materials/course")).body.access).toBe(false);
  });

  test("disconnecting and reconnecting Drive doesn't open the folder", async () => {
    const lib = await library();
    const free = await login("free@test.local");
    await lib.admin.post("/api/materials/drive/disconnect", {});
    const start = await lib.admin.post("/api/materials/drive/connect", {});
    await lib.admin.agent.get(`/api/materials/drive/callback?code=good-code&state=${new URL(start.body.url).searchParams.get("state")}`);
    expect((await free.get(`/api/materials?folder=${lib.course.id}`)).status).toBe(403);
  });
});

describe("watching", () => {
  test("bytes need a play id, come one chunk at a time, and are never a download", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const direct = await range(buyer, content(lib.video.id));
    expect([direct.status, direct.body.code]).toEqual([403, "PLAY_REQUIRED"]);
    const id = await startPlay(buyer, lib.video.id);
    expect(id).toMatch(/^[\w-]{24}$/);
    const first = await range(buyer, content(lib.video.id, id));
    expect(first.status).toBe(206);
    expect(first.headers["content-range"]).toBe(`bytes 0-${8 * MB - 1}/${20 * MB}`);
    expect(first.headers["cache-control"]).toBe("private, no-store");
    const greedy = await range(buyer, `${content(lib.video.id, id)}&download=1`, `bytes=0-${20 * MB - 1}`).set("User-Agent", "Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36");
    expect(greedy.headers["content-length"]).toBe(String(8 * MB));
    expect(greedy.headers["content-disposition"]).toMatch(/^inline/);
    const seek = await range(buyer, content(lib.video.id, id), `bytes=${19 * MB}-`);
    expect(seek.headers["content-range"]).toBe(`bytes ${19 * MB}-${20 * MB - 1}/${20 * MB}`);
    expect((await buyer.get(content(lib.video.id, id))).status).toBe(416); // the whole file
    const tab = await buyer.agent.get(content(lib.video.id, id)).set("Range", "bytes=0-").set("Sec-Fetch-Dest", "document");
    expect(tab.status).toBe(403);
  });

  test("a play id works only for that student, that recording and that device; the newest wins", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const other = fake.add({ name: "Class 2.mp4", mimeType: "video/mp4", parents: [lib.week.id], content: "second class" });
    const id = await startPlay(buyer, lib.video.id);
    expect((await range(buyer, content(other.id, id))).status).toBe(409);
    site["friend@test.local"] = site["buyer@test.local"];
    const friend = await login("friend@test.local");
    expect((await range(friend, content(lib.video.id, id))).status).toBe(403);
    const phone = await loginClient(app, "buyer@test.local");
    expect((await range(phone, content(lib.video.id, id))).status).toBe(409);
    const phonePlay = await startPlay(phone, lib.video.id);
    expect((await range(phone, content(lib.video.id, phonePlay))).status).toBe(206);
    const laptop = await buyer.get(`/api/materials/files/${lib.video.id}/play?play=${id}`);
    expect([laptop.status, laptop.body.code]).toEqual([409, "PLAY_REPLACED"]);
  });

  test("removing access stops a recording that's already playing", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const id = await startPlay(buyer, lib.video.id);
    await User.updateOne({ email: "buyer@test.local" }, { $set: { "courseAccess.manual": "blocked" } });
    expect((await range(buyer, content(lib.video.id, id))).status).toBe(403);
  });

  test("copying a class faster than it plays is refused and reported", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const id = await startPlay(buyer, lib.video.id);
    const codes = [];
    for (let i = 0; i < 9; i += 1) codes.push((await range(buyer, content(lib.video.id, id))).status);
    expect(codes).toEqual([206, 206, 206, 206, 206, 206, 206, 206, 429]);
    // A new play id doesn't reset it.
    expect((await range(buyer, content(lib.video.id, await startPlay(buyer, lib.video.id)))).status).toBe(429);
    const signal = await ContentGuardEvent.findOne({ type: "recording_limited" }).lean();
    expect(signal).toMatchObject({ count: 2, detail: "faster than watching" });
  }, 20000);

  test("iPhones get exactly the range they ask for, still checked every chunk", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const id = await startPlay(buyer, lib.video.id);
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
    const ask = (bytes) => range(buyer, content(lib.video.id, id), bytes).set("User-Agent", iphone);
    const probe = await ask("bytes=0-1");
    expect([probe.status, probe.headers["content-range"], probe.headers["content-length"]]).toEqual([206, `bytes 0-1/${20 * MB}`, "2"]);
    const all = await ask(`bytes=0-${20 * MB - 1}`);
    expect([all.status, all.headers["content-range"], all.headers["content-length"]]).toEqual([206, `bytes 0-${20 * MB - 1}/${20 * MB}`, String(20 * MB)]);
    expect(all.body.length).toBe(20 * MB);
    expect((await ask("bytes=0-")).headers["content-length"]).toBe(String(8 * MB)); // no exact length asked for

    // Losing access part-way ends the answer at the next check. (Network buffers can take the first
    // chunk before the change is saved, so that may be the check after the second one.)
    const server = app.listen(0);
    const cookie = buyer.agent.jar.getCookies({ domain: "127.0.0.1", path: "/", secure: true, script: false }).toValueString();
    for (const [what, change] of [
      ["access removed", { "courseAccess.manual": "blocked" }],
      ["signed out", { tokenVersion: 9 }],
      ["playing elsewhere", { "courseAccess.play.id": "someone-elses-play-id" }],
    ]) {
      const before = await User.findOne({ email: "buyer@test.local" }).lean();
      const res = await realFetch(`http://127.0.0.1:${server.address().port}${content(lib.video.id, id)}`, { headers: { cookie, range: `bytes=0-${20 * MB - 1}`, "user-agent": iphone } });
      await User.updateOne({ _id: before._id }, { $set: change });
      let got = 0;
      let cut = false;
      try {
        for await (const data of res.body) got += data.length;
      } catch (_err) {
        cut = true;
      }
      expect([what, res.status, cut, got > 0 && got <= 16 * MB]).toEqual([what, 206, true, true]);
      await User.replaceOne({ _id: before._id }, before);
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    expect((await ask("bytes=0-1")).status).toBe(206);
  }, 30000);

  test("skipping around doesn't use up the allowance or leave Drive downloads open", async () => {
    const lib = await library();
    // The real Drive takes about a second to answer; a skip cancels the request before that.
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let open = 0;
    let started = 0;
    drive.setDriveImplementation({
      ...fake.impl,
      files: (token) => {
        const real = fake.impl.files(token);
        return {
          ...real,
          get: async (args, opts) => {
            if (args.alt !== "media") return real.get(args, opts);
            started += 1;
            await pause(60);
            const res = await real.get(args, opts);
            open += 1;
            res.data.once("close", () => { open -= 1; });
            return res;
          },
        };
      },
    });
    // One listening server: supertest's own per-request servers stay open when a request is aborted.
    const server = app.listen(0);
    await createUser({ email: "buyer@test.local", name: "Student" });
    const buyer = await loginClient(server, "buyer@test.local");
    const id = await startPlay(buyer, lib.video.id);
    for (let i = 0; i < 12; i += 1) {
      const skipped = range(buyer, content(lib.video.id, id));
      skipped.end(() => {});
      const before = started;
      for (let n = 0; n < 100 && started === before; n += 1) await pause(5);
      skipped.abort();
    }
    await pause(300);
    expect([started, open]).toEqual([12, 0]);
    expect((await range(buyer, content(lib.video.id, id))).status).toBe(206);
    expect(await ContentGuardEvent.countDocuments({ type: "recording_limited" })).toBe(0);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }, 20000);

  test("a daily limit on different recordings; ones already opened keep playing", async () => {
    process.env.COURSE_VIDEOS_PER_DAY = "1";
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const other = fake.add({ name: "Class 2.mp4", mimeType: "video/mp4", parents: [lib.week.id], content: "second class" });
    expect(await startPlay(buyer, lib.video.id)).toBeTruthy();
    const second = await buyer.post(`/api/materials/files/${other.id}/play`);
    expect([second.status, second.body.code]).toEqual([429, "RECORDING_DAILY_LIMIT"]);
    expect(await startPlay(buyer, lib.video.id)).toBeTruthy();
    await User.updateOne({ email: "buyer@test.local" }, { $set: { "courseAccess.watched.day": "2020-01-01" } });
    expect(await startPlay(buyer, other.id)).toBeTruthy(); // a new day
    expect((await User.findOne({ email: "buyer@test.local" }).lean()).courseAccess.watched.files).toEqual([other.id]);
  });

  test("the daily limit holds when play is pressed on several recordings at once", async () => {
    process.env.COURSE_VIDEOS_PER_DAY = "2";
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const videos = [1, 2, 3, 4, 5, 6].map((n) => fake.add({ name: `Class ${n}.mp4`, mimeType: "video/mp4", parents: [lib.week.id], content: `class ${n}` }));
    await buyer.get("/api/materials/course");
    const answers = await Promise.all(videos.map((video) => buyer.post(`/api/materials/files/${video.id}/play`)));
    expect(answers.map((res) => res.status).sort()).toEqual([200, 200, 429, 429, 429, 429]);
    expect((await User.findOne({ email: "buyer@test.local" }).lean()).courseAccess.watched.files).toHaveLength(2);
  });
});

describe("notes and other files", () => {
  test("course PDFs carry the student's ID code; Study material PDFs are untouched", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local", "रिया Sharma");
    const res = await buyer.get(`${content(lib.notes.id)}?download=1`).buffer(true);
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toMatch(/^inline/);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const { watermarkCode } = await User.findOne({ email: "buyer@test.local" }).lean();
    const pdf = await PDFDocument.load(res.body, { updateMetadata: false });
    expect(pdf.getKeywords()).toBe(watermarkCode);
    expect(res.body.length).toBeGreaterThan(lib.notes.content.length);
    expect((await buyer.get(content(lib.open.id))).body.toString()).toBe("open notes");
  });

  test("a PDF that can't be stamped, and any other type, isn't sent", async () => {
    const lib = await library();
    const buyer = await login("buyer@test.local");
    const broken = fake.add({ name: "broken.pdf", mimeType: "application/pdf", parents: [lib.week.id], content: "SECRET not a pdf" });
    const res = await buyer.get(content(broken.id));
    expect([res.status, res.body.code]).toEqual([422, "NOTES_UNREADABLE"]);
    expect((await buyer.get(content(lib.zip.id))).status).toBe(415);
    expect((await lib.admin.get(content(lib.zip.id))).status).toBe(200);
  });
});

describe("Studio", () => {
  test("admins see the folder marked, public Drive links, and files students can't open", async () => {
    const lib = await library();
    fake.items.get(lib.video.id).permissions = [{ type: "user" }, { type: "anyone" }];
    await lib.admin.post("/api/materials/refresh", {});
    const batch = (await lib.admin.get(`/api/materials?folder=${lib.batch.id}`)).body;
    expect(batch.folders[0]).toMatchObject({ name: "Class recordings", courseOnly: true, publicLink: false });
    const files = (await lib.admin.get(`/api/materials?folder=${lib.week.id}`)).body.files;
    expect(files.find((f) => f.id === lib.video.id)).toMatchObject({ publicLink: true, studentsCanOpen: true });
    expect(files.find((f) => f.id === lib.zip.id)).toMatchObject({ publicLink: false, studentsCanOpen: false });
  });

  test("only a folder inside Study material can be course-only; it can be opened up again", async () => {
    const lib = await library();
    const free = await login("free@test.local");
    const set = (folderId) => lib.admin.post("/api/materials/course-folder", { folderId });
    expect((await set(lib.root.id)).status).toBe(400);
    expect((await set(lib.open.id)).status).toBe(400);
    expect((await set("myDriveRootId001")).status).toBe(404);
    expect((await free.get(`/api/materials?folder=${lib.course.id}`)).status).toBe(403);
    expect((await set(null)).body).toEqual({ folder: null });
    expect((await free.get(`/api/materials?folder=${lib.course.id}`)).status).toBe(200);
  });
});
