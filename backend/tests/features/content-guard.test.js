// Paid-content protection (docs/CONTENT_PROTECTION.md): device cap, review paging, daily
// review cap, options in the student's exam order, watermark code lookup, browser signals.
jest.mock("../../utils/mailService", () => ({
  ...jest.requireActual("../../utils/mailService"),
  sendAccessPausedEmail: jest.fn(async () => ({ provider: "test" })),
  sendAccessRestoredEmail: jest.fn(async () => ({ provider: "test" })),
}));
const mailService = require("../../utils/mailService");
const { createApp } = require("../../app");
const Question = require("../../models/Question");
const Test = require("../../models/Test");
const User = require("../../models/User");
const ContentGuardEvent = require("../../models/ContentGuardEvent");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { DEFAULT_PASSWORD, createUser, createQuestions, createTest } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

let app;
beforeAll(async () => {
  await startDb();
  app = createApp();
});
afterEach(async () => {
  delete process.env.MAX_ACTIVE_SESSIONS;
  delete process.env.REVIEW_DAILY_QUESTION_CAP;
  delete process.env.REVIEW_PAGE_MAX;
  await clearDb();
});
afterAll(stopDb);

async function startExam(client, test) {
  const start = await client.post("/api/attempt/start", { testId: String(test._id) });
  expect(start.status).toBe(201);
  return start.body;
}

async function submit(client, start, key) {
  const res = await client.agent
    .post("/api/attempt")
    .set("X-CSRF-Token", client.csrf)
    .set("X-Exam-Token", start.examToken)
    .set("Idempotency-Key", key)
    .send({ sessionId: start.session.id });
  expect(res.status).toBeLessThan(300);
  return res.body.attempt.id;
}

async function takeTest(client, test, key) {
  return submit(client, await startExam(client, test), key);
}

describe("device cap", () => {
  test("a third sign-in signs the oldest device out with SESSION_REPLACED", async () => {
    await createUser({ email: "share@test.local" });
    const first = await loginClient(app, "share@test.local");
    const second = await loginClient(app, "share@test.local");
    const third = await loginClient(app, "share@test.local");

    const kicked = await first.get("/api/auth/me");
    expect(kicked.status).toBe(401);
    expect(kicked.body.code).toBe("SESSION_REPLACED");
    expect((await second.get("/api/auth/me")).status).toBe(200);
    expect((await third.get("/api/auth/me")).status).toBe(200);

    const evictions = await ContentGuardEvent.find({ type: "session_evicted" }).lean();
    expect(evictions).toHaveLength(1);
    expect(await ContentGuardEvent.countDocuments({ type: "login" })).toBe(1); // one doc per day, count 3
  });

  test("logging out frees the device slot", async () => {
    await createUser({ email: "free@test.local" });
    const first = await loginClient(app, "free@test.local");
    const second = await loginClient(app, "free@test.local");
    await second.post("/api/auth/logout");
    await loginClient(app, "free@test.local");
    expect((await first.get("/api/auth/me")).status).toBe(200);
  });

  test("MAX_ACTIVE_SESSIONS=0 turns the cap off", async () => {
    process.env.MAX_ACTIVE_SESSIONS = "0";
    await createUser({ email: "nocap@test.local" });
    const clients = [];
    for (let i = 0; i < 4; i += 1) clients.push(await loginClient(app, "nocap@test.local"));
    for (const client of clients) expect((await client.get("/api/auth/me")).status).toBe(200);
  });

  test("changing the password keeps this device and signs the others out", async () => {
    await createUser({ email: "pw@test.local" });
    const other = await loginClient(app, "pw@test.local");
    const me = await loginClient(app, "pw@test.local");
    const res = await me.put("/api/auth/password", { currentPassword: DEFAULT_PASSWORD, newPassword: "N3w-Password-456!" });
    expect(res.status).toBe(200);
    expect((await me.get("/api/auth/me")).status).toBe(200);
    expect((await other.get("/api/auth/me")).status).toBe(401);
    const user = await User.findOne({ email: "pw@test.local" }).select("activeSessions").lean();
    expect(user.activeSessions).toHaveLength(1);
  });

  test("device lists and watermark codes never reach the browser", async () => {
    await createUser({ email: "json@test.local" });
    const client = await loginClient(app, "json@test.local");
    await client.get("/api/content-guard/context");
    const me = await client.get("/api/auth/me");
    expect(me.body.user.activeSessions).toBeUndefined();
    expect(me.body.user.watermarkCode).toBeUndefined();
  });
});

describe("review paging and daily cap", () => {
  test("large limits are clamped to REVIEW_PAGE_MAX", async () => {
    process.env.REVIEW_PAGE_MAX = "2";
    await createUser({ email: "page@test.local" });
    const test = await createTest({ isFree: true, questions: await createQuestions() });
    const client = await loginClient(app, "page@test.local");
    const attemptId = await takeTest(client, test, "guard-page-0001");

    const res = await client.get(`/api/result/${attemptId}?includeReview=1&limit=50`);
    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(res.body.pagination.limit).toBe(2);
    expect(res.body.pagination.hasMore).toBe(true);

    const alt = await client.get(`/api/analysis/${attemptId}/questions?limit=50`);
    expect(alt.body.questions).toHaveLength(2);
  });

  test("the daily cap answers 429 REVIEW_DAILY_LIMIT and is logged", async () => {
    process.env.REVIEW_DAILY_QUESTION_CAP = "4";
    await createUser({ email: "cap@test.local" });
    const test = await createTest({ isFree: true, questions: await createQuestions() });
    const client = await loginClient(app, "cap@test.local");
    const attemptId = await takeTest(client, test, "guard-cap-0001");

    expect((await client.get(`/api/result/${attemptId}?includeReview=1`)).status).toBe(200); // 3 served
    const blocked = await client.get(`/api/analysis/${attemptId}/questions`);
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("REVIEW_DAILY_LIMIT");
    // Score and analysis stay available.
    expect((await client.get(`/api/result/${attemptId}`)).status).toBe(200);
    expect(await ContentGuardEvent.countDocuments({ type: "review_limited" })).toBe(1);
  });

  test("admins are not metered", async () => {
    process.env.REVIEW_DAILY_QUESTION_CAP = "1";
    await createUser({ email: "stud@test.local" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const test = await createTest({ isFree: true, questions: await createQuestions() });
    const student = await loginClient(app, "stud@test.local");
    const attemptId = await takeTest(student, test, "guard-admin-0001");
    const admin = await loginClient(app, "admin@test.local");
    for (let i = 0; i < 3; i += 1) {
      expect((await admin.get(`/api/analysis/${attemptId}/questions`)).status).toBe(200);
    }
  });
});

describe("options in the student's exam order", () => {
  async function distinctQuestions() {
    return Question.insertMany([
      { section: "SUPR", topic: "t", prompt: "Pick 7", options: ["five", "six", "seven", "eight"], correctOption: 2, explanation: "Seven is seven.", marks: 4, negativeMarks: -1 },
      { section: "SUPR", topic: "t", prompt: "Pick blue", options: ["red", "green", "blue", "pink"], correctOption: 2, explanation: "Option (C) is right.", marks: 4, negativeMarks: -1 },
      { section: "REAP", topic: "t", prompt: "Pick cat", options: ["cat", "dog", "cow", "hen"], correctOption: 0, explanation: "Cats meow.", marks: 4, negativeMarks: -1 },
      { section: "REAP", topic: "t", prompt: "Pick sun", options: ["moon", "sun", "star", "comet"], correctOption: 1, explanation: "The sun is a star.", marks: 4, negativeMarks: -1 },
    ]);
  }

  test("review matches the shuffled order the student saw; correct answer follows its text", async () => {
    await createUser({ email: "shuffle@test.local" });
    const questions = await distinctQuestions();
    const test = await createTest({ isFree: true, questions });
    await Test.updateOne({ _id: test._id }, { $set: { shuffleOptions: true } });
    const client = await loginClient(app, "shuffle@test.local");
    const start = await startExam(client, test);
    const paper = await client.agent.get(`/api/attempt/session/${start.session.id}/paper`).set("X-Exam-Token", start.examToken);
    expect(paper.status).toBe(200);
    const seen = new Map(paper.body.questions.map((q) => [String(q.id), q.options]));
    const attemptId = await submit(client, start, "guard-shuffle-0001");

    const res = await client.get(`/api/result/${attemptId}?includeReview=1`);
    expect(res.status).toBe(200);
    const byPrompt = new Map(res.body.questions.map((q) => [q.prompt, q]));
    const original = new Map(questions.map((q) => [q.prompt, q]));

    ["Pick 7", "Pick cat", "Pick sun"].forEach((prompt) => {
      const item = byPrompt.get(prompt);
      expect(item.options).toEqual(seen.get(String(item.questionId)));
      const src = original.get(prompt);
      expect(item.options[item.correctOption]).toBe(src.options[src.correctOption]);
    });
    // The explanation names an option letter, so that question keeps the original order.
    expect(byPrompt.get("Pick blue").options).toEqual(["red", "green", "blue", "pink"]);
    expect(byPrompt.get("Pick blue").correctOption).toBe(2);
  });

  test("papers without option shuffling keep the original order", async () => {
    await createUser({ email: "plain@test.local" });
    const questions = await distinctQuestions();
    const test = await createTest({ isFree: true, questions });
    const client = await loginClient(app, "plain@test.local");
    const attemptId = await takeTest(client, test, "guard-plain-0001");
    const res = await client.get(`/api/result/${attemptId}?includeReview=1`);
    const item = res.body.questions.find((q) => q.prompt === "Pick cat");
    expect(item.options).toEqual(["cat", "dog", "cow", "hen"]);
    expect(item.optionOrder).toBeUndefined();
  });
});

describe("watermark context, code lookup, signals, watch list", () => {
  test("context gives a stable code that admins can look up", async () => {
    await createUser({ email: "leaker@test.local", name: "Leaky Student" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const student = await loginClient(app, "leaker@test.local");
    const ctx = await student.get("/api/content-guard/context");
    expect(ctx.status).toBe(200);
    expect(ctx.body.code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(ctx.body.email).toBe("le***@test.local");
    expect(ctx.body.name).toBe("Leaky Student");
    expect((await student.get("/api/content-guard/context")).body.code).toBe(ctx.body.code);

    expect((await student.get(`/api/admin/content-guard/lookup?code=${ctx.body.code}`)).status).toBe(403);
    const admin = await loginClient(app, "admin@test.local");
    const typed = ctx.body.code.toLowerCase().replace("-", " ");
    const found = await admin.get(`/api/admin/content-guard/lookup?code=${encodeURIComponent(typed)}`);
    expect(found.status).toBe(200);
    expect(found.body.user.email).toBe("leaker@test.local");
    expect((await admin.get("/api/admin/content-guard/lookup?code=ZZZZ-ZZZZ")).status).toBe(404);
    expect((await admin.get("/api/admin/content-guard/lookup?code=abc")).status).toBe(400);
  });

  test("browser signals are stored per day and surface on the watch list", async () => {
    await createUser({ email: "printer@test.local" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const student = await loginClient(app, "printer@test.local");
    const events = [{ type: "print_attempt" }, { type: "print_attempt" }, { type: "watermark_tamper" }, { type: "not_a_type" }];
    expect((await student.post("/api/content-guard/events", { events })).status).toBe(400);
    const ok = await student.post("/api/content-guard/events", { events: events.slice(0, 3) });
    expect(ok.status).toBe(200);
    expect(ok.body.stored).toBe(3);
    const print = await ContentGuardEvent.findOne({ type: "print_attempt" }).lean();
    expect(print.count).toBe(2);

    const admin = await loginClient(app, "admin@test.local");
    const list = await admin.get("/api/admin/content-guard/watch-list?days=7");
    expect(list.status).toBe(200);
    const row = list.body.users.find((u) => u.email === "printer@test.local");
    expect(row).toBeTruthy();
    expect(row.score).toBeGreaterThanOrEqual(5);
    expect(row.reasons.join(" ")).toMatch(/print attempt/);
  });
});

describe("revoke and restore paid access", () => {
  const Season = require("../../models/Season");
  const Entitlement = require("../../models/Entitlement");
  const PaymentRecord = require("../../models/PaymentRecord");
  const AuditLog = require("../../models/AuditLog");
  const { grantEntitlementFor } = require("../helpers/fixtures");

  test("revoke locks paid review; restore brings back exactly what was revoked", async () => {
    const student = await createUser({ email: "paid@test.local" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const test = await createTest({ isFree: false, questions: await createQuestions() });
    const old = await Season.create({ name: "UGEE 2025", year: 2025, status: "archived" });
    await grantEntitlementFor(student, test.seasonId);
    await grantEntitlementFor(student, old._id);
    // Revoked earlier for an unrelated reason (e.g. a refund): restore must not bring it back.
    const refunded = await Season.create({ name: "UGEE 2024", year: 2024, status: "archived" });
    await grantEntitlementFor(student, refunded._id, "revoked");
    await PaymentRecord.create({ email: student.email, normalizedEmail: student.email, status: "verified", source: "admin", seasonId: test.seasonId });

    const client = await loginClient(app, "paid@test.local");
    const attemptId = await takeTest(client, test, "guard-revoke-0001");
    expect((await client.get(`/api/result/${attemptId}?includeReview=1`)).status).toBe(200);

    const admin = await loginClient(app, "admin@test.local");
    expect((await client.post(`/api/admin/content-guard/users/${student._id}/revoke-access`, { reason: "leak" })).status).toBe(403);
    expect((await admin.post(`/api/admin/content-guard/users/${student._id}/revoke-access`, { reason: "" })).status).toBe(400);
    const revoked = await admin.post(`/api/admin/content-guard/users/${student._id}/revoke-access`, { reason: "Telegram leak 21 Dec" });
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toEqual({ entitlements: 2, payments: 1 });
    expect(revoked.body.emailed).toBe(true);
    expect(mailService.sendAccessPausedEmail).toHaveBeenCalledWith("paid@test.local", expect.anything(), "Telegram leak 21 Dec");

    // Still signed in, score visible, review locked.
    expect((await client.get(`/api/result/${attemptId}`)).status).toBe(200);
    const locked = await client.get(`/api/result/${attemptId}?includeReview=1`);
    expect(locked.status).toBe(402);
    expect(locked.body.accessPaused).toBe(true);
    expect(locked.body.error).toMatch(/paused after a content review.*support@aceiiit\.in/);
    const me = await client.get("/api/auth/me");
    expect(me.body.user.accessPaused).toBe(true);
    expect(me.body.user.accessRevocation).toBeUndefined();
    const look = await admin.get(`/api/admin/content-guard/lookup?code=${(await client.get("/api/content-guard/context")).body.code}`);
    expect(look.body.user.accessRevoked.reason).toBe("Telegram leak 21 Dec");

    const restored = await admin.post(`/api/admin/content-guard/users/${student._id}/restore-access`);
    expect(restored.status).toBe(200);
    expect(restored.body.restored).toEqual({ entitlements: 2, payments: 1 });
    expect(restored.body.emailed).toBe(true);
    expect((await client.get("/api/auth/me")).body.user.accessPaused).toBe(false);
    expect(mailService.sendAccessRestoredEmail).toHaveBeenCalledWith("paid@test.local", expect.anything());
    expect((await client.get(`/api/result/${attemptId}?includeReview=1`)).status).toBe(200);
    expect(await Entitlement.countDocuments({ userId: student._id, status: "active" })).toBe(2);
    expect((await Entitlement.findOne({ seasonId: refunded._id }).lean()).status).toBe("revoked");
    expect((await PaymentRecord.findOne({}).lean()).status).toBe("verified");
    expect((await admin.post(`/api/admin/content-guard/users/${student._id}/restore-access`)).status).toBe(409);
    expect(await AuditLog.countDocuments({ entityId: String(student._id), action: { $in: ["USER_ACCESS_REVOKED", "USER_ACCESS_GRANTED"] } })).toBe(2);
  });

  test("a student with no active paid access can't be revoked (nothing to restore later)", async () => {
    const free = await createUser({ email: "free2@test.local" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const admin = await loginClient(app, "admin@test.local");
    const res = await admin.post(`/api/admin/content-guard/users/${free._id}/revoke-access`, { reason: "test" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOTHING_TO_REVOKE");
    expect((await User.findById(free._id).lean()).accessRevocation).toBeNull();
  });

  test("a failed email never undoes the revoke; the admin is told", async () => {
    mailService.sendAccessPausedEmail.mockRejectedValueOnce(new Error("provider down"));
    const student = await createUser({ email: "paid3@test.local" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const test = await createTest({ isFree: false, questions: await createQuestions() });
    await grantEntitlementFor(student, test.seasonId);
    const admin = await loginClient(app, "admin@test.local");
    const res = await admin.post(`/api/admin/content-guard/users/${student._id}/revoke-access`, { reason: "leak" });
    expect(res.status).toBe(200);
    expect(res.body.emailed).toBe(false);
    expect((await User.findById(student._id).lean()).accessRevocation.reason).toBe("leak");
  });

  test("admin accounts can't be revoked here", async () => {
    const other = await createUser({ email: "admin2@test.local", role: "admin" });
    await createUser({ email: "admin@test.local", role: "admin" });
    const admin = await loginClient(app, "admin@test.local");
    expect((await admin.post(`/api/admin/content-guard/users/${other._id}/revoke-access`, { reason: "test" })).status).toBe(409);
  });
});
