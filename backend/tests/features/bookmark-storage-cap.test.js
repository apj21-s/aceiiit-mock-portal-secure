// Imported (browser-supplied) bookmark content has a per-account storage budget; bookmarks
// saved from the portal's own questions are never limited by it.
const { createApp } = require("../../app");
const Attempt = require("../../models/Attempt");
const Bookmark = require("../../models/Bookmark");
const Question = require("../../models/Question");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser, createTest } = require("../helpers/fixtures");
const { loginClient } = require("../helpers/session");

let app;
beforeAll(async () => { await startDb(); app = createApp(); });
afterEach(clearDb);
afterAll(stopDb);

const MB = 1024 * 1024;

// ~120 KB of stored content per item (the per-field caps are 20k/50k/20k and 8 x 4k).
function bigItem(n) {
  const fill = (ch, len) => `${n}:` + ch.repeat(len);
  return {
    id: `big-${n}`,
    section: "SUPR",
    topic: "t",
    prompt: fill("p", 20000),
    passage: fill("q", 50000),
    explanation: fill("e", 20000),
    options: Array.from({ length: 8 }, (_, i) => fill(String(i), 3990)),
  };
}

async function importRange(client, from, count) {
  return client.post("/api/bookmarks/import", { items: Array.from({ length: count }, (_, i) => bigItem(from + i)) });
}

async function storedImportBytes() {
  const docs = await Bookmark.find({ questionId: /^legacy:/ }).lean();
  return docs.reduce((sum, d) => sum + JSON.stringify(d).length, 0);
}

test("imports past the per-account budget are refused with a clear error and write nothing", async () => {
  await createUser({ email: "student1@test.local" });
  const c = await loginClient(app, "student1@test.local");

  let r = await importRange(c, 0, 30);
  expect(r.status).toBe(200);
  expect(r.body.imported).toBe(30);
  r = await importRange(c, 30, 30);
  expect(r.status).toBe(200);
  expect(r.body.imported).toBe(30);
  const before = await Bookmark.countDocuments({});
  expect(await storedImportBytes()).toBeGreaterThan(6 * MB);

  r = await importRange(c, 60, 30);
  expect(r.status).toBe(409);
  expect(r.body.code).toBe("BOOKMARK_STORAGE_LIMIT");
  expect(r.body.error).toMatch(/up to 10 MB per account/);
  expect(await Bookmark.countDocuments({})).toBe(before);
  expect(await storedImportBytes()).toBeLessThan(10 * MB);

  // Re-sending what is already stored adds nothing and still succeeds (a retried migration).
  r = await importRange(c, 0, 30);
  expect(r.status).toBe(200);
  expect(r.body.imported).toBe(0);
  expect(r.body.merged).toBe(30);

  // Small imports that fit still work.
  r = await c.post("/api/bookmarks/import", { items: [{ id: "small-1", prompt: "A short question", options: ["a", "b"] }] });
  expect(r.status).toBe(200);
  expect(r.body.imported).toBe(1);
});

test("deleted imported bookmarks still count, so delete-and-reimport can't grow storage", async () => {
  await createUser({ email: "student1@test.local" });
  const c = await loginClient(app, "student1@test.local");
  expect((await importRange(c, 0, 30)).status).toBe(200);
  expect((await importRange(c, 30, 30)).status).toBe(200);
  const ids = (await c.get("/api/bookmarks")).body.bookmarks.map((b) => b.id);
  expect((await c.post("/api/bookmarks/bulk", { ids, op: "delete" })).status).toBe(200);
  const r = await importRange(c, 100, 30);
  expect(r.status).toBe(409);
  expect(r.body.code).toBe("BOOKMARK_STORAGE_LIMIT");
});

test("the budget is per account", async () => {
  await createUser({ email: "student1@test.local" });
  await createUser({ email: "b@test.local", name: "B" });
  const a = await loginClient(app, "student1@test.local");
  const b = await loginClient(app, "b@test.local");
  expect((await importRange(a, 0, 30)).status).toBe(200);
  expect((await importRange(a, 30, 30)).status).toBe(200);
  expect((await importRange(a, 60, 30)).status).toBe(409);
  expect((await importRange(b, 0, 30)).status).toBe(200);
});

test("bookmarks from the portal's own questions are never blocked by the import budget", async () => {
  const qs = await Question.insertMany(Array.from({ length: 4 }, (_, i) => ({ section: "SUPR", topic: "t", prompt: `Q${i}`, options: ["a", "b"], correctOption: 0, explanation: "e" })));
  const test = await createTest({ isFree: true, questions: qs });
  const user = await createUser({ email: "student1@test.local" });
  const review = qs.map((q, i) => ({ questionId: String(q._id), status: i % 2 ? "wrong" : "skipped", selectedOption: i % 2 ? 1 : null, timeSpent: 12, marks: 4, negativeMarks: -1, section: q.section }));
  const attempt = await Attempt.create({ userId: user._id, testId: test._id, attemptNumber: 1, questionReview: review });
  const c = await loginClient(app, "student1@test.local");
  expect((await importRange(c, 0, 30)).status).toBe(200);
  expect((await importRange(c, 30, 30)).status).toBe(200);
  expect((await importRange(c, 60, 30)).status).toBe(409);

  let r = await c.post("/api/bookmarks", { questionId: String(qs[0]._id), attemptId: String(attempt._id) });
  expect(r.status).toBe(201);
  r = await c.post("/api/bookmarks/from-attempt", { attemptId: String(attempt._id), status: "wrong+skipped" });
  expect(r.status).toBe(201);
  expect(r.body.added).toBe(3);
  // An import of a question from the student's own attempt is rebuilt from the server, so it
  // is not browser content and fits even with the budget used up.
  await Bookmark.deleteMany({ questionId: String(qs[1]._id) });
  r = await c.post("/api/bookmarks/import", { items: [{ id: String(qs[1]._id), attemptId: String(attempt._id), prompt: "x".repeat(20000) }] });
  expect(r.status).toBe(200);
  expect(r.body.imported).toBe(1);
  expect(r.body.bookmarks[0].snapshot.prompt).toBe("Q1");
});

test("imported options are capped at 8, like portal questions", async () => {
  await createUser({ email: "student1@test.local" });
  const c = await loginClient(app, "student1@test.local");
  const r = await c.post("/api/bookmarks/import", { items: [{ id: "opts", prompt: "p", options: Array.from({ length: 12 }, (_, i) => `o${i}`) }] });
  expect(r.status).toBe(200);
  expect(r.body.bookmarks[0].snapshot.options).toEqual(["o0", "o1", "o2", "o3", "o4", "o5", "o6", "o7"]);
});
