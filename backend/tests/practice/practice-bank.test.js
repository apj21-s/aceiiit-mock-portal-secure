// The practice bank: custom practice draws only from questions with bank "practice", never
// from mock-test questions (free or paid). Free accounts get the bank's free tier and an
// admin-set number of papers; paid accounts get both tiers without a limit. Admins manage
// the bank through the normal question endpoints plus /admin/practice-bank.
const { createApp } = require("../../app");
const AppConfig = require("../../models/AppConfig");
const Entitlement = require("../../models/Entitlement");
const Question = require("../../models/Question");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser, createTest, grantEntitlementFor } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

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

const base = (section, topic, extra = {}) => ({
  section, topic, difficulty: "medium", prompt: `${section} ${topic}`, options: ["a", "b", "c", "d"], correctOption: 0, marks: 4, negativeMarks: -1, ...extra,
});
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const practice = (section, topic, practiceTier = "free") => base(section, topic, { bank: "practice", practiceTier });

async function adminClient() {
  await createUser({ email: "admin@test.local", role: "admin", name: "Admin" });
  return loginClient(app, "admin@test.local");
}

describe("practice draws from the practice bank only", () => {
  test("mock-test questions, free or paid, are never offered or used", async () => {
    const user = await createUser();
    const mocks = await Question.insertMany(times(10, () => base("SUPR", "algebra")));
    const free = await createTest({ isFree: true, questions: mocks.slice(0, 5) });
    await createTest({ isFree: false, questions: mocks.slice(5) });
    await grantEntitlementFor(user, free.seasonId);
    const client = await loginClient(app, "student1@test.local");

    const options = await client.get("/api/tests/practice/options");
    expect(options.status).toBe(200);
    expect(options.body.subjects).toEqual([]);
    const built = await client.post("/api/tests/practice", { subject: "all", count: 5 });
    expect(built.status).toBe(400);
    expect(built.body.code).toBe("PRACTICE_EMPTY");

    const bank = await Question.insertMany(times(5, () => practice("SUPR", "algebra")));
    const ok = await client.post("/api/tests/practice", { subject: "all", count: 5 });
    expect(ok.status).toBe(201);
    const paper = await require("../../models/Test").findById(ok.body.test.id).lean();
    const bankIds = new Set(bank.map((q) => String(q._id)));
    paper.questionIds.forEach((id) => expect(bankIds.has(String(id))).toBe(true));
  });
});

describe("free and paid plans", () => {
  async function seedTiers() {
    await Question.insertMany([...times(5, () => practice("SUPR", "algebra", "free")), ...times(10, () => practice("REAP", "logic", "paid"))]);
  }

  test("free accounts see only the free tier and are told paid questions exist", async () => {
    await seedTiers();
    await createUser();
    const client = await loginClient(app, "student1@test.local");
    const res = await client.get("/api/tests/practice/options");
    const values = res.body.subjects.map((s) => s.value);
    expect(values).toContain("topic:SUPR:algebra");
    expect(values).not.toContain("topic:REAP:logic");
    expect(res.body.access).toEqual({ plan: "free", unlimited: false, freeLimit: 1, used: 0, remaining: 1, paidLocked: true });
    const paidOnly = await client.post("/api/tests/practice", { subject: "REAP", count: 5 });
    expect(paidOnly.status).toBe(400);
  });

  test("paid accounts get both tiers without a limit", async () => {
    await seedTiers();
    const user = await createUser();
    const test = await createTest({ isFree: true });
    await grantEntitlementFor(user, test.seasonId);
    const client = await loginClient(app, "student1@test.local");
    const res = await client.get("/api/tests/practice/options");
    expect(res.body.access).toEqual({ plan: "paid", unlimited: true, paidLocked: false });
    expect(res.body.subjects.find((s) => s.value === "all").maxSize).toBe(15);
    for (let i = 0; i < 3; i += 1) {
      const made = await client.post("/api/tests/practice", { subject: "REAP", count: 10 });
      expect(made.status).toBe(201);
    }
  });

  test("the free-account paper limit is set by admins (0 = paid only)", async () => {
    await seedTiers();
    await createUser();
    await AppConfig.create({ key: "global", practice: { freeSessionLimit: 2 } });
    const client = await loginClient(app, "student1@test.local");
    expect((await client.post("/api/tests/practice", { subject: "SUPR", count: 5 })).status).toBe(201);
    expect((await client.post("/api/tests/practice", { subject: "SUPR", count: 5 })).status).toBe(201);
    const third = await client.post("/api/tests/practice", { subject: "SUPR", count: 5 });
    expect(third.status).toBe(402);
    expect(third.body.code).toBe("PRACTICE_LIMIT");
    const options = await client.get("/api/tests/practice/options");
    expect(options.body.access).toMatchObject({ freeLimit: 2, used: 2, remaining: 0 });

    await AppConfig.updateOne({ key: "global" }, { $set: { "practice.freeSessionLimit": 0 } });
    await createUser({ email: "student2@test.local", name: "Two" });
    const other = await loginClient(app, "student2@test.local");
    expect((await other.post("/api/tests/practice", { subject: "SUPR", count: 5 })).status).toBe(402);
  });

  test("a paper with paid-tier questions locks again when paid access ends", async () => {
    await seedTiers();
    const user = await createUser();
    const test = await createTest({ isFree: true });
    await grantEntitlementFor(user, test.seasonId);
    const client = await loginClient(app, "student1@test.local");
    const made = await client.post("/api/tests/practice", { subject: "REAP", count: 5 });
    expect(made.status).toBe(201);
    await Entitlement.updateMany({}, { $set: { status: "revoked" } });
    const start = await client.agent.post("/api/attempt/start").set("X-CSRF-Token", client.csrf).send({ testId: made.body.test.id });
    expect(start.status).toBe(402);
  });
});

describe("admin practice bank", () => {
  test("questions are created in the bank, listed separately and never attached to a test", async () => {
    const admin = await adminClient();
    await Question.insertMany(times(2, () => base("SUPR", "mock topic")));
    const created = await admin.post("/api/admin/questions", {
      section: "SUPR", topic: "vectors", prompt: "Practice Q", options: ["a", "b"], correctOption: 1, bank: "practice", practiceTier: "paid",
    });
    expect(created.status).toBe(201);
    expect(created.body.question).toMatchObject({ bank: "practice", practiceTier: "paid" });
    const id = created.body.question.id;

    const mockList = await admin.get("/api/admin/questions");
    expect(mockList.body.total).toBe(2);
    const bankList = await admin.get("/api/admin/questions?bank=practice&practiceTier=paid");
    expect(bankList.body.questions.map((x) => x.id)).toEqual([id]);

    const test = await createTest({ isFree: true, status: "draft" });
    const attach = await admin.post("/api/admin/attach", { testId: String(test._id), questionId: id });
    expect(attach.status).toBe(400);
    expect(attach.body.code).toBe("PRACTICE_BANK_QUESTION");
    const bulk = await admin.post("/api/admin/attach-bulk", { testId: String(test._id), questionIds: [id] });
    expect(bulk.body.count).toBe(0);

    const moved = await admin.put(`/api/admin/questions/${id}`, { practiceTier: "free" });
    expect(moved.body.question.practiceTier).toBe("free");
  });

  test("a mock question in a test can't be moved to the practice bank", async () => {
    const admin = await adminClient();
    const [mock] = await Question.insertMany([base("SUPR", "algebra")]);
    await createTest({ isFree: true, status: "draft", questions: [mock] });
    const res = await admin.put(`/api/admin/questions/${mock._id}`, { bank: "practice" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("QUESTION_IN_MOCK_TEST");
  });

  test("summary counts by tier and topic; settings update the free limit", async () => {
    const admin = await adminClient();
    await Question.insertMany([...times(3, () => practice("SUPR", "algebra", "free")), ...times(2, () => practice("REAP", "logic", "paid")), base("SUPR", "mock")]);
    const summary = await admin.get("/api/admin/practice-bank");
    expect(summary.status).toBe(200);
    expect(summary.body.totals).toEqual({ total: 5, free: 3, paid: 2 });
    expect(summary.body.bySection).toEqual({ SUPR: { free: 3, paid: 0 }, REAP: { free: 0, paid: 2 } });
    expect(summary.body.topics).toEqual([
      { section: "REAP", topic: "logic", free: 0, paid: 2 },
      { section: "SUPR", topic: "algebra", free: 3, paid: 0 },
    ]);
    expect(summary.body.settings).toEqual({ freeSessionLimit: 1 });

    const saved = await admin.put("/api/admin/practice-bank/settings", { freeSessionLimit: 3 });
    expect(saved.status).toBe(200);
    expect((await admin.get("/api/admin/practice-bank")).body.settings.freeSessionLimit).toBe(3);
    expect((await admin.put("/api/admin/practice-bank/settings", { freeSessionLimit: -1 })).status).toBe(400);
  });

  test("students can't reach the admin practice endpoints", async () => {
    await createUser();
    const client = await loginClient(app, "student1@test.local");
    expect((await client.get("/api/admin/practice-bank")).status).toBe(403);
    expect((await client.put("/api/admin/practice-bank/settings", { freeSessionLimit: 9 })).status).toBe(403);
  });

  test("a sheet imports into the practice bank with one tier and no test", async () => {
    const admin = await adminClient();
    const row = { section: "REAP", topic: "logic", prompt: "Imported", options: ["a", "b", "c", "d"], correctOption: 2 };
    const res = await admin.post("/api/admin/questions/import/commit", { bank: "practice", practiceTier: "paid", questions: [row] });
    expect(res.status).toBe(201);
    const saved = await Question.findById(res.body.questionIds[0]).lean();
    expect(saved).toMatchObject({ bank: "practice", practiceTier: "paid" });
    const test = await createTest({ isFree: true, status: "draft" });
    const withTest = await admin.post("/api/admin/questions/import/commit", { bank: "practice", testId: String(test._id), questions: [row] });
    expect(withTest.status).toBe(400);
  });
});
