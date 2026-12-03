// Bookmarks API: server-built snapshots, merge, ownership, import, SRS, bulk, practice, export/purge.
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

test("bookmarks end to end", async () => {
  const qs = await Question.insertMany(Array.from({ length: 4 }, (_, i) => ({ section: i < 2 ? "SUPR" : "REAP", topic: "t", prompt: `Q${i}`, options: ["a", "b"], correctOption: 0, explanation: "e" })));
  const test = await createTest({ isFree: true, questions: qs });
  const user = await createUser({ email: "student1@test.local" });
  await createUser({ email: "b@test.local", name: "B" });
  const review = qs.map((q, i) => ({ questionId: String(q._id), status: i % 2 ? "wrong" : "skipped", selectedOption: i % 2 ? 1 : null, timeSpent: 12, marks: 4, negativeMarks: -1, prompt: "OLD", section: q.section }));
  const a1 = await Attempt.create({ userId: user._id, testId: test._id, attemptNumber: 1, questionReview: review });
  const a2 = await Attempt.create({ userId: user._id, testId: test._id, attemptNumber: 2, questionReview: review });
  const c = await loginClient(app, "student1@test.local");
  const b = await loginClient(app, "b@test.local");
  const qid = String(qs[0]._id);

  let r = await c.post("/api/bookmarks", { questionId: qid, attemptId: String(a1._id), prompt: "HACK", reasons: ["silly"] });
  expect(r.status).toBe(201);
  expect(r.body.bookmark.snapshot.prompt).toBe("Q0");
  r = await c.post("/api/bookmarks", { questionId: qid, attemptId: String(a2._id) });
  expect(r.status).toBe(200);
  expect(r.body.bookmark.sources).toHaveLength(2);
  expect(r.body.bookmark.reasons).toEqual(["silly"]);
  const id = r.body.bookmark.id;
  expect((await b.post("/api/bookmarks", { questionId: qid, attemptId: String(a1._id) })).status).toBe(404);
  expect((await b.patch(`/api/bookmarks/${id}`, { note: "x" })).status).toBe(404);
  expect((await b.del(`/api/bookmarks/${id}`)).status).toBe(404);
  expect((await b.get("/api/bookmarks")).body.bookmarks).toHaveLength(0);

  r = await c.post("/api/bookmarks/from-attempt", { attemptId: String(a1._id), status: "wrong+skipped" });
  expect(r.status).toBe(201);
  expect(r.body.added).toBe(3);

  r = await c.patch(`/api/bookmarks/${id}`, { collections: [" a ", "a", "b"], mastered: true, note: "n" });
  expect(r.status).toBe(200);
  expect(r.body.bookmark.collections).toEqual(["a", "b"]);
  expect((await c.patch(`/api/bookmarks/${id}`, { bogus: 1 })).status).toBe(400);
  expect((await c.patch(`/api/bookmarks/${id}`, { reasons: ["nope"] })).status).toBe(400);

  r = await c.post(`/api/bookmarks/${id}/review`, { result: "good" });
  expect(r.body.bookmark.srs.box).toBe(1);
  await c.post(`/api/bookmarks/${id}/review`, { result: "good" });
  r = await c.post(`/api/bookmarks/${id}/review`, { result: "good" });
  expect(r.body.bookmark.srs).toMatchObject({ box: 3, correctStreak: 3 });
  r = await c.post(`/api/bookmarks/${id}/review`, { result: "again" });
  expect(r.body.bookmark.srs).toMatchObject({ box: 1, correctStreak: 0, lapses: 1 });

  const all = (await c.get("/api/bookmarks")).body.bookmarks;
  expect(all).toHaveLength(4);
  r = await c.post("/api/bookmarks/bulk", { ids: all.map((x) => x.id), op: "addReason", value: "tricky" });
  expect(r.status).toBe(200);
  expect(r.body.bookmarks.every((x) => x.reasons.includes("tricky"))).toBe(true);
  r = await c.post("/api/bookmarks/bulk", { ids: [id], op: "delete" });
  expect(r.body.ids).toEqual([id]);
  expect((await c.get("/api/bookmarks")).body.bookmarks).toHaveLength(3);
  expect((await c.post(`/api/bookmarks/${id}/restore`)).status).toBe(200);
  expect((await c.del(`/api/bookmarks/${id}`)).status).toBe(200);
  r = await c.post("/api/bookmarks", { questionId: qid, attemptId: String(a1._id) });
  expect(r.body.bookmark.deletedAt).toBeNull();

  const items = [
    { id: String(qs[3]._id), attemptId: String(a1._id), prompt: "x" },
    { id: "", prompt: "legacy no id", options: ["1", "2"], imageUrls: ["javascript:alert(1)", "https://ok/x.png"], correctOption: "1", createdAt: "2026-01-01T00:00:00Z" },
    { id: "local_q1", prompt: "legacy local", options: [], passage: { evil: 1 } },
    null, 42,
  ];
  r = await c.post("/api/bookmarks/import", { items });
  expect(r.status).toBe(200);
  const r2 = await c.post("/api/bookmarks/import", { items });
  expect(r2.body.imported).toBe(0);
  const legacy = r.body.bookmarks.find((x) => x.snapshot.prompt === "legacy no id");
  expect(legacy.questionId).toMatch(/^legacy:/);
  expect(legacy.snapshot.imageUrls).toEqual(["https://ok/x.png"]);
  expect(legacy.snapshot.correctOption).toBe(1);
  expect(await Bookmark.countDocuments({ userId: user._id })).toBe(6);

  const ids = (await c.get("/api/bookmarks")).body.bookmarks.map((x) => x.id);
  expect((await b.post("/api/bookmarks/practice", { ids, count: 5 })).body.code).toBe("BOOKMARKS_NONE");
  r = await c.post("/api/bookmarks/practice", { ids, count: 60 });
  expect(r.status).toBe(201);
  expect(r.body.test.questionCount).toBe(4);

  const exp = await c.get("/api/account/export");
  expect(exp.body.bookmarks).toHaveLength(6);
  const { purgeUserCascade } = require("../../services/accountPurgeService");
  await purgeUserCascade(user, null);
  expect(await Bookmark.countDocuments({ userId: user._id })).toBe(0);
  expect((await require("supertest")(app).get("/api/bookmarks")).status).toBe(401);
});
