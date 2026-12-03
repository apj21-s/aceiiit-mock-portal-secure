// ADMIN_EMAILS_STRICT: off by default (admin stays sticky). When on with a usable ADMIN_EMAILS,
// an admin whose email is not listed is demoted at login and on /me, with sessions revoked and
// an audit entry. An empty or malformed list never demotes anyone.
const AuditLog = require("../../models/AuditLog");
const User = require("../../models/User");
const { adminEmailsStrictStatus } = require("../../config/env");
const { createApp } = require("../../app");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

const ORIGINAL = { ADMIN_EMAILS: process.env.ADMIN_EMAILS, ADMIN_EMAILS_STRICT: process.env.ADMIN_EMAILS_STRICT };

function setEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

let app;
beforeAll(async () => {
  await startDb();
  app = createApp();
});
afterEach(async () => {
  setEnv(ORIGINAL);
  await clearDb();
});
afterAll(stopDb);

describe("adminEmailsStrictStatus", () => {
  test.each([
    [{}, false],
    [{ ADMIN_EMAILS_STRICT: "false", ADMIN_EMAILS: "a@x.com" }, false],
    [{ ADMIN_EMAILS_STRICT: "yes", ADMIN_EMAILS: "a@x.com" }, false],
    [{ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: "" }, false],
    [{ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: " , ," }, false],
    [{ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: "a@x.com;b@x.com" }, false],
    [{ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: "a@x.com,not-an-email" }, false],
    [{ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: "a@x.com" }, true],
    [{ ADMIN_EMAILS_STRICT: " TRUE ", ADMIN_EMAILS: " A@X.com , b@y.org ," }, true],
  ])("%j -> active %s", (env, active) => {
    expect(adminEmailsStrictStatus(env).active).toBe(active);
  });

  test("flags an unrecognized switch value", () => {
    expect(adminEmailsStrictStatus({ ADMIN_EMAILS_STRICT: "yes" }).unrecognized).toBe(true);
    expect(adminEmailsStrictStatus({ ADMIN_EMAILS_STRICT: "false" }).unrecognized).toBe(false);
    expect(adminEmailsStrictStatus({}).unrecognized).toBe(false);
  });
});

describe("admin role sync", () => {
  const unlisted = { email: "former-admin@test.local", name: "Former", role: "admin" };

  test.each([undefined, "false", "", "1"])("flag %p: an unlisted admin stays admin (sticky, as before)", async (flag) => {
    setEnv({ ADMIN_EMAILS_STRICT: flag });
    const user = await createUser(unlisted);
    const client = await loginClient(app, unlisted.email);
    expect(client.user.role).toBe("admin");
    const me = await client.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe("admin");
    expect((await client.get("/api/admin/snapshot")).status).toBe(200);
    const fresh = await User.findById(user._id);
    expect(fresh.role).toBe("admin");
    expect(fresh.tokenVersion).toBe(user.tokenVersion);
    expect(await AuditLog.countDocuments({ action: "USER_ROLE_CHANGED" })).toBe(0);
  });

  test("flag on: a listed admin stays admin with no session change", async () => {
    setEnv({ ADMIN_EMAILS_STRICT: "true" });
    const user = await createUser({ email: "admin@test.local", name: "Admin", role: "admin" });
    const client = await loginClient(app, "admin@test.local");
    expect(client.user.role).toBe("admin");
    expect((await client.get("/api/auth/me")).body.user.role).toBe("admin");
    expect((await User.findById(user._id)).tokenVersion).toBe(user.tokenVersion);
    expect(await AuditLog.countDocuments({ action: "USER_ROLE_CHANGED" })).toBe(0);
  });

  test("flag on: the listed-admin match ignores case and spaces", async () => {
    setEnv({ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: "  Owner@Test.LOCAL , other@test.local" });
    await createUser({ email: "owner@test.local", name: "Owner", role: "admin" });
    const client = await loginClient(app, "OWNER@test.local");
    expect(client.user.role).toBe("admin");
    expect((await client.get("/api/auth/me")).body.user.role).toBe("admin");
    expect(await AuditLog.countDocuments({ action: "USER_ROLE_CHANGED" })).toBe(0);
  });

  test("flag on: an unlisted admin is demoted at login, other sessions revoked, audited", async () => {
    const user = await createUser(unlisted);
    const earlier = await loginClient(app, unlisted.email);
    expect((await earlier.get("/api/admin/snapshot")).status).toBe(200);

    setEnv({ ADMIN_EMAILS_STRICT: "true" });
    const client = await loginClient(app, unlisted.email);
    expect(client.user.role).toBe("student");

    const fresh = await User.findById(user._id);
    expect(fresh.role).toBe("student");
    expect(fresh.tokenVersion).toBe(user.tokenVersion + 1);
    expect((await earlier.get("/api/auth/me")).status).toBe(401);
    expect((await client.get("/api/auth/me")).body.user.role).toBe("student");
    expect((await client.get("/api/admin/snapshot")).status).toBe(403);

    const log = await AuditLog.findOne({ action: "USER_ROLE_CHANGED" }).lean();
    expect(log.entityId).toBe(String(user._id));
    expect(log.before.role).toBe("admin");
    expect(log.after.role).toBe("student");
    expect(log.metadata.reason).toMatch(/ADMIN_EMAILS_STRICT/);
  });

  test("flag on: an unlisted admin already signed in is demoted on /me", async () => {
    const user = await createUser(unlisted);
    const pageA = await loginClient(app, unlisted.email);
    const pageB = await loginClient(app, unlisted.email);

    setEnv({ ADMIN_EMAILS_STRICT: "true" });
    const me = await pageA.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe("student");
    expect((await User.findById(user._id)).tokenVersion).toBe(user.tokenVersion + 1);
    // The page that asked keeps a (student) session; every other session is revoked.
    expect((await pageA.get("/api/admin/snapshot")).status).toBe(403);
    expect((await pageB.get("/api/auth/me")).status).toBe(401);
    expect(await AuditLog.countDocuments({ action: "USER_ROLE_CHANGED" })).toBe(1);
  });

  test.each([
    ["empty", ""],
    ["blank entries", " , "],
    ["semicolon-separated", "admin@test.local;someone@test.local"],
    ["a malformed entry", "admin@test.local,not-an-email"],
  ])("flag on with an %s ADMIN_EMAILS: nobody is demoted", async (_label, list) => {
    setEnv({ ADMIN_EMAILS_STRICT: "true", ADMIN_EMAILS: list });
    const user = await createUser(unlisted);
    const client = await loginClient(app, unlisted.email);
    expect(client.user.role).toBe("admin");
    expect((await client.get("/api/auth/me")).body.user.role).toBe("admin");
    expect((await User.findById(user._id)).tokenVersion).toBe(user.tokenVersion);
    expect(await AuditLog.countDocuments({ action: "USER_ROLE_CHANGED" })).toBe(0);
  });

  test("flag on: students are untouched and listed students are still promoted", async () => {
    setEnv({ ADMIN_EMAILS_STRICT: "true" });
    await createUser();
    const student = await loginClient(app, "student1@test.local");
    expect(student.user.role).toBe("student");
    await createUser({ email: "admin@test.local", name: "New Admin", role: "student" });
    const promoted = await loginClient(app, "admin@test.local");
    expect(promoted.user.role).toBe("admin");
    const log = await AuditLog.findOne({ action: "USER_ROLE_CHANGED" }).lean();
    expect(log.metadata.reason).toBe("ADMIN_EMAILS configuration");
  });
});
