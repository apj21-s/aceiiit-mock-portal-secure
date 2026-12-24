// Every Google Calendar and Google Drive feature, end to end through the real googleapis library
// against tests/helpers/fakeGoogle.js. Google verifies the project students sign in with, so that
// project may ask for calendar.events.owned and nothing wider; Drive has a project of its own.
process.env.CALENDAR_TOKEN_KEY = "calendar-key-for-tests-0123456789abcdef";
const { createApp } = require("../../app");
const DriveConnection = require("../../models/DriveConnection");
const GoogleCalendarEvent = require("../../models/GoogleCalendarEvent");
const drive = require("../../services/driveService");
const { fakeGoogle, SCOPE } = require("../helpers/fakeGoogle");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser, createTest } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

const SIGN_IN = "111111-signin.apps.googleusercontent.com";
const DRIVE = "222222-drive.apps.googleusercontent.com";
const ENV = {
  GOOGLE_CLIENT_ID: SIGN_IN,
  GOOGLE_CLIENT_SECRET: "sign-in-secret",
  GOOGLE_DRIVE_CLIENT_ID: DRIVE,
  GOOGLE_DRIVE_CLIENT_SECRET: "drive-secret",
  PORTAL_BASE_URL: "https://mock.example.test",
  GOOGLE_CALENDAR_REDIRECT_URI: "https://mock.example.test/api/calendar/google/callback",
};
const FOLDER = drive.FOLDER_MIME;
const PNG = "image/png";

let app;
let google;

beforeAll(async () => {
  await startDb();
  app = createApp();
});

beforeEach(() => {
  Object.assign(process.env, ENV);
  google = fakeGoogle({ clients: { [SIGN_IN]: "sign-in-secret", [DRIVE]: "drive-secret" } });
  google.start();
});

afterEach(async () => {
  google.stop();
  drive.clearDriveCache();
  await clearDb();
});

afterAll(async () => {
  Object.keys(ENV).forEach((key) => delete process.env[key]);
  await stopDb();
});

async function until(check) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  throw new Error("timed out");
}

async function connectCalendar(client, email) {
  const start = await client.get("/api/calendar/google/connect");
  const url = new URL(start.body.url);
  const back = await client.agent.get(`/api/calendar/google/callback?code=${google.allow(url, email)}&state=${url.searchParams.get("state")}`);
  expect(back.headers.location).toBe("/#calendar?connected=true");
  return url;
}

async function connectDrive(client, email) {
  const start = await client.post("/api/materials/drive/connect");
  const url = new URL(start.body.url);
  const back = await client.agent.get(`/api/materials/drive/callback?code=${google.allow(url, email)}&state=${url.searchParams.get("state")}`);
  expect(back.headers.location).toBe("/?drive=connected#admin");
  return url;
}

async function admin() {
  await createUser({ email: "admin@test.local", role: "admin", name: "Admin" });
  return loginClient(app, "admin@test.local");
}

async function student() {
  await createUser({ email: "student@test.local", name: "Student" });
  return loginClient(app, "student@test.local");
}

describe("Google Calendar", () => {
  test("a plan is added, changed and removed in the student's calendar", async () => {
    const mock = await createTest();
    const client = await student();
    const url = await connectCalendar(client, "student@gmail.test");
    expect(url.searchParams.get("client_id")).toBe(SIGN_IN);
    expect(url.searchParams.get("scope").split(" ")).toEqual(["openid", `${SCOPE}calendar.events.owned`]);
    expect((await client.get("/api/calendar/google/status")).body).toEqual({ status: "connected", autoAddEnabled: true });

    const plan = { title: "Mock 1", testId: String(mock._id), remindAt: "2099-03-01T04:30:00.000Z", reminderMinutes: 60, subjectFocus: ["Physics", "Maths"], notes: "Revise optics" };
    const made = await client.post("/api/reminders", plan);
    expect(made.status).toBe(201);
    await until(() => GoogleCalendarEvent.exists({ syncStatus: "synced" }));
    expect([...google.events.values()]).toEqual([{
      id: expect.any(String),
      summary: "Mock 1",
      description: `Subject Focus: Physics, Maths\n\nLink: https://mock.example.test/#instructions/${mock._id}\n\nNotes: Revise optics`,
      start: { dateTime: "2099-03-01T04:30:00.000Z" },
      end: { dateTime: "2099-03-01T07:30:00.000Z" },
      source: { title: "ACE IIIT Mock Portal", url: `https://mock.example.test/#instructions/${mock._id}` },
    }]);

    const id = made.body.reminder.id;
    expect((await client.put(`/api/reminders/${id}`, { ...plan, title: "Mock 1 moved", remindAt: "2099-03-02T04:30:00.000Z" })).status).toBe(200);
    await until(() => [...google.events.values()].some((e) => e.summary === "Mock 1 moved"));
    expect(google.events.size).toBe(1);
    expect([...google.events.values()][0].start).toEqual({ dateTime: "2099-03-02T04:30:00.000Z" });

    expect((await client.del(`/api/reminders/${id}`)).status).toBe(200);
    await until(() => google.events.size === 0);
    await until(async () => !(await GoogleCalendarEvent.exists({})));
  });

  test("auto-add off adds nothing; disconnect revokes the login at Google", async () => {
    const mock = await createTest();
    const client = await student();
    await connectCalendar(client, "student@gmail.test");
    expect((await client.put("/api/calendar/google/auto-add", { enabled: false })).body).toEqual({ success: true, autoAddEnabled: false });
    await client.post("/api/reminders", { title: "Mock 2", testId: String(mock._id), remindAt: "2099-03-01T04:30:00.000Z", reminderMinutes: 60 });
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    expect(google.events.size).toBe(0);
    expect((await client.post("/api/calendar/google/disconnect")).body).toEqual({ success: true, status: "disconnected" });
    expect(google.refreshTokens.size).toBe(0);
  });
});

describe("Google Drive", () => {
  test("connect, browse, search, open, upload, organise, trash, change folder, disconnect", async () => {
    const boss = await admin();
    const client = await student();
    const url = await connectDrive(boss, "owner@gmail.test");
    expect(url.searchParams.get("client_id")).toBe(DRIVE);
    expect(url.searchParams.get("scope").split(" ")).toEqual([`${SCOPE}drive`, "openid", "email"]);
    expect(url.searchParams.get("redirect_uri")).toBe("https://mock.example.test/api/materials/drive/callback");
    const connected = (await boss.get("/api/materials/drive")).body.drive;
    expect(connected).toMatchObject({ connected: true, needsReconnect: false, accountEmail: "owner@gmail.test", root: { name: drive.DEFAULT_ROOT_NAME } });
    const root = connected.root.id;

    // Added straight in Google Drive, not through the portal.
    const { drive: owned } = google;
    const physics = owned.add({ name: "Physics", mimeType: FOLDER, parents: [root] });
    const pdf = owned.add({ name: "Optics.pdf", mimeType: "application/pdf", parents: [physics.id], content: "%PDF-optics", hasThumbnail: true });
    const doc = owned.add({ name: "Plan", mimeType: "application/vnd.google-apps.document", parents: [root] });
    await boss.post("/api/materials/refresh");
    const listing = (await client.get("/api/materials")).body;
    expect(listing.folders).toMatchObject([{ id: physics.id, name: "Physics", itemCount: 1 }]);
    expect(listing.files).toMatchObject([{ id: doc.id, name: "Plan", googleType: "document" }]);
    expect((await client.get(`/api/materials?folder=${physics.id}`)).body.files).toMatchObject([{ id: pdf.id, name: "Optics.pdf" }]);
    expect((await client.get("/api/materials/search?q=optics")).body.items).toMatchObject([{ id: pdf.id }]);
    expect((await client.get("/api/materials/search?q=taxes")).body.items).toEqual([]);

    const whole = await client.get(`/api/materials/files/${pdf.id}/content`).buffer(true);
    expect([whole.status, String(whole.body)]).toEqual([200, "%PDF-optics"]);
    const part = await client.get(`/api/materials/files/${pdf.id}/content`).set("Range", "bytes=1-3").buffer(true);
    expect([part.status, part.headers["content-range"], String(part.body)]).toEqual([206, "bytes 1-3/11", "PDF"]);
    expect(String((await client.get(`/api/materials/files/${doc.id}/content`).buffer(true)).body)).toBe("%PDF-exported");
    const thumb = await client.get(`/api/materials/files/${pdf.id}/thumbnail`);
    expect([thumb.status, thumb.headers["content-type"]]).toEqual([200, PNG]);
    expect((await client.get(`/api/materials/files/${owned.outside.id}/content`)).status).toBe(404);

    const made = await boss.post("/api/materials/folders", { parentId: root, name: "Maths" });
    expect(made.status).toBe(201);
    const maths = made.body.folder.id;
    expect((await boss.patch(`/api/materials/items/${maths}`, { name: "Mathematics", color: "#4285f4" })).body.item).toMatchObject({ name: "Mathematics", color: "#4285f4" });
    expect((await boss.patch(`/api/materials/items/${pdf.id}`, { parentId: maths })).status).toBe(200);
    expect(owned.items.get(pdf.id).parents).toEqual([maths]);
    const upload = await boss.post("/api/materials/uploads/session", { parentId: maths, name: "Sets.pdf", mimeType: "application/pdf", size: 9 });
    expect(upload.body.uploadUrl).toMatch(/^https:\/\/www\.googleapis\.com\/upload\/session\//);
    const sent = owned.add({ name: "Sets.pdf", mimeType: "application/pdf", parents: [maths], content: "%PDF-sets" });
    expect((await boss.post("/api/materials/uploads/complete", { fileId: sent.id })).body.file).toMatchObject({ name: "Sets.pdf", size: 9 });
    expect((await boss.del(`/api/materials/items/${sent.id}`)).body).toEqual({ ok: true });
    expect(owned.items.get(sent.id).trashed).toBe(true);
    expect((await boss.post("/api/materials/course-folder", { folderId: maths })).body.folder).toEqual({ id: maths, name: "Mathematics" });
    expect((await client.get(`/api/materials?folder=${maths}`)).status).toBe(403);
    expect((await boss.post("/api/materials/course-folder", { folderId: null })).status).toBe(200);

    // A folder that was made outside the portal, connected by its link.
    const older = owned.add({ name: "Old notes", mimeType: FOLDER, parents: ["myDriveRootId001"] });
    expect((await boss.post("/api/materials/drive/root", { folder: `https://drive.google.com/drive/folders/${older.id}` })).body.root).toEqual({ id: older.id, name: "Old notes" });
    expect((await client.get("/api/materials")).body.folder).toMatchObject({ id: older.id, isRoot: true });

    expect((await boss.post("/api/materials/drive/disconnect")).body).toEqual({ ok: true });
    expect(google.refreshTokens.size).toBe(0);
    expect((await client.get("/api/materials")).body).toEqual({ connected: false });
    expect(await DriveConnection.countDocuments()).toBe(0);
  });

  test("a Drive connected through the sign-in project asks for a reconnect, then has the same files", async () => {
    const boss = await admin();
    const client = await student();
    const root = google.drive.add({ name: drive.DEFAULT_ROOT_NAME, mimeType: FOLDER, parents: ["myDriveRootId001"] });
    google.drive.add({ name: "Optics.pdf", mimeType: "application/pdf", parents: [root.id], content: "%PDF-optics" });
    const refreshToken = google.login({ clientId: SIGN_IN, scopes: [`${SCOPE}drive`], email: "owner@gmail.test" });
    await drive.saveConnection({ refreshToken, email: "owner@gmail.test", rootFolderId: root.id, rootFolderName: root.name });

    const refused = await client.get("/api/materials");
    expect([refused.status, refused.body.code]).toEqual([503, "DRIVE_RECONNECT"]);
    expect((await boss.get("/api/materials/drive")).body.drive.needsReconnect).toBe(true);

    await boss.post("/api/materials/drive/disconnect");
    expect(google.refreshTokens.has(refreshToken)).toBe(false);
    await connectDrive(boss, "owner@gmail.test");
    const listing = (await client.get("/api/materials")).body;
    expect(listing.folder.id).toBe(root.id);
    expect(listing.files).toMatchObject([{ name: "Optics.pdf" }]);
  });

  test("without its own client, Drive can't be connected through the sign-in project", async () => {
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
    const res = await (await admin()).post("/api/materials/drive/connect");
    expect([res.status, res.body.code]).toEqual([503, "DRIVE_NOT_CONFIGURED"]);
    expect(res.body.url).toBeUndefined();
  });
});
