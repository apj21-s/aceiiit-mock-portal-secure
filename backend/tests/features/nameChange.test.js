// Self-service display-name changes: validated, at most 3 in total and one per 72 h for
// students (enforced atomically on the server), unlimited for admins.
const request = require("supertest");

const AuditLog = require("../../models/AuditLog");
const User = require("../../models/User");
const { createApp } = require("../../app");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

const DAY = 24 * 60 * 60 * 1000;
let app;

beforeAll(async () => {
  await startDb();
  app = createApp();
});

afterEach(async () => {
  await clearDb();
});

afterAll(async () => {
  await stopDb();
});

async function student(overrides = {}) {
  const user = await createUser(overrides);
  const client = await loginClient(app, user.email);
  return { user, client };
}

// Moves the last change back in time so the 72 h cooldown has passed.
async function expireCooldown(userId) {
  await User.updateOne({ _id: userId }, { $set: { nameChangedAt: new Date(Date.now() - 3 * DAY - 1000) } });
}

describe("PATCH /api/account/name", () => {
  test("changes the name, counts it, keeps history, audits it and reports state on /me", async () => {
    const { user, client } = await student();
    expect(client.user.nameChangesLeft).toBe(3);
    expect(client.user.nextNameChangeAt).toBeNull();

    const res = await client.patch("/api/account/name", { name: "  Felu   Mitter " });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe("Felu Mitter");
    expect(res.body.nameChangesLeft).toBe(2);
    expect(new Date(res.body.nextNameChangeAt).getTime()).toBeGreaterThan(Date.now() + 3 * DAY - 60000);

    const saved = await User.findById(user._id).lean();
    expect(saved.name).toBe("Felu Mitter");
    expect(saved.nameChangeCount).toBe(1);
    expect(saved.nameHistory).toHaveLength(1);
    expect(saved.nameHistory[0]).toMatchObject({ from: "Student One", to: "Felu Mitter" });
    expect(await AuditLog.countDocuments({ action: "USER_NAME_CHANGED", entityId: String(user._id) })).toBe(1);

    const me = await client.get("/api/auth/me");
    expect(me.body.user.name).toBe("Felu Mitter");
    expect(me.body.user.nameChangesLeft).toBe(2);
    expect(me.body.user.nextNameChangeAt).toBe(res.body.nextNameChangeAt);
    expect(me.body.user.nameHistory).toBeUndefined();
  });

  test.each([
    ["", "empty"],
    ["A", "too short"],
    ["x".repeat(61), "too long"],
    ["Agent 007", "digits"],
    ["<b>Bold</b>", "HTML"],
    ["https://evil.example", "URL"],
    ["A.-'", "fewer than 2 letters"],
  ])("rejects %j (%s) with 400 and consumes nothing", async (name) => {
    const { user, client } = await student();
    const res = await client.patch("/api/account/name", { name });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    const saved = await User.findById(user._id).lean();
    expect(saved.name).toBe("Student One");
    expect(saved.nameChangeCount || 0).toBe(0);
  });

  test("accepts letters in any script with dots, apostrophes and hyphens", async () => {
    const { client } = await student();
    const res = await client.patch("/api/account/name", { name: "अनन्या O'Neil-Ré Jr." });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe("अनन्या O'Neil-Ré Jr.");
  });

  test("the same name (any case) is rejected without consuming a change", async () => {
    const { user, client } = await student();
    const res = await client.patch("/api/account/name", { name: "student  ONE" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NAME_UNCHANGED");
    expect((await User.findById(user._id).lean()).nameChangeCount || 0).toBe(0);
  });

  test("a second change within 3 days returns 429 NAME_CHANGE_COOLDOWN", async () => {
    const { client } = await student();
    const first = await client.patch("/api/account/name", { name: "Felu Mitter" });
    expect(first.status).toBe(200);
    const res = await client.patch("/api/account/name", { name: "Prodosh Mitter" });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("NAME_CHANGE_COOLDOWN");
    expect(res.body.nextNameChangeAt).toBe(first.body.nextNameChangeAt);
    expect(res.body.nameChangesLeft).toBe(2);
  });

  test("the 4th change returns 403 NAME_CHANGE_LIMIT", async () => {
    const { user, client } = await student();
    for (const name of ["Name Alpha", "Name Beta", "Name Gamma"]) {
      expect((await client.patch("/api/account/name", { name })).status).toBe(200);
      await expireCooldown(user._id);
    }
    const res = await client.patch("/api/account/name", { name: "Name Delta" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("NAME_CHANGE_LIMIT");
    const saved = await User.findById(user._id).lean();
    expect(saved.name).toBe("Name Gamma");
    expect(saved.nameChangeCount).toBe(3);
    expect((await client.get("/api/auth/me")).body.user.nameChangesLeft).toBe(0);
  });

  test("parallel requests: only one succeeds", async () => {
    const { user, client } = await student();
    const names = ["Para One", "Para Two", "Para Three", "Para Four", "Para Five"];
    const results = await Promise.all(names.map((name) => client.patch("/api/account/name", { name })));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 429)).toHaveLength(names.length - 1);
    const saved = await User.findById(user._id).lean();
    expect(saved.nameChangeCount).toBe(1);
    expect(saved.nameHistory).toHaveLength(1);
  });

  test("admins are not limited but are still validated", async () => {
    const { client } = await student({ email: "admin1@test.local", name: "Admin One", role: "admin" });
    for (const name of ["Admin Alpha", "Admin Beta", "Admin Gamma", "Admin Delta", "Admin Epsilon"]) {
      const res = await client.patch("/api/account/name", { name });
      expect(res.status).toBe(200);
      expect(res.body.nameChangesLeft).toBeNull();
      expect(res.body.nextNameChangeAt).toBeNull();
    }
    expect((await client.patch("/api/account/name", { name: "Admin 2" })).status).toBe(400);
  });

  test("keeps only the last 10 history entries", async () => {
    const { user, client } = await student({ email: "admin2@test.local", role: "admin" });
    const letters = "ABCDEFGHIJKL".split("");
    for (const l of letters) {
      expect((await client.patch("/api/account/name", { name: `Admin ${l}${l}` })).status).toBe(200);
    }
    const saved = await User.findById(user._id).lean();
    expect(saved.nameHistory).toHaveLength(10);
    expect(saved.nameHistory[9].to).toBe("Admin LL");
  });

  test("requires a session", async () => {
    const agent = request.agent(app);
    const csrf = (await agent.get("/api/auth/csrf")).body.csrfToken;
    const res = await agent.patch("/api/account/name").set("X-CSRF-Token", csrf).send({ name: "Someone Else" });
    expect(res.status).toBe(401);
  });

  test("the new name survives later sign-ins, /me and saves of a user document loaded before the change", async () => {
    const { user, client } = await student();
    const staleDoc = await User.findById(user._id); // e.g. a login or admin action already in progress
    expect((await client.patch("/api/account/name", { name: "Arco" })).status).toBe(200);

    staleDoc.lastSeenAt = new Date();
    staleDoc.isPaid = true;
    await staleDoc.save();
    expect((await User.findById(user._id).lean()).name).toBe("Arco");

    const again = await loginClient(app, user.email);
    expect(again.user.name).toBe("Arco");
    expect((await again.get("/api/auth/me")).body.user.name).toBe("Arco");
    expect((await User.findById(user._id).lean()).name).toBe("Arco");
  });
});
