const crypto = require("crypto");
const mongoose = require("mongoose");
const { z } = require("zod");

const Attempt = require("../models/Attempt");
const Bookmark = require("../models/Bookmark");
const Question = require("../models/Question");
const Test = require("../models/Test");
const { canAccessPaperContent, getEntitledSeasonIds, lockedQuestionIds } = require("../services/entitlementService");
const { heldResults } = require("../services/liveEventService");
const {
  PRACTICE_LIMIT_ERROR,
  createPracticePaper,
  freePracticeLimitReached,
  practiceTestView,
  shuffleInPlace,
} = require("../services/practicePaperService");

// Account-backed bookmarks. Every query is scoped to req.auth.userId (the session), never to
// an id from the request body. Question content is copied from the server's own records
// (the Question, or the student's own attempt snapshot); only the one-time import of old
// browser bookmarks accepts client content, sanitised, and never under a real question id
// unless that question is in one of the student's own attempts.

const { REASONS, MAX_SOURCES, MAX_COLLECTIONS } = Bookmark;
const MAX_BOOKMARKS = 3000;
// Storage for bookmark content the browser supplied (imports the server could not rebuild from
// its own questions), per account, measured as stored BSON size. Bookmarks saved from the
// portal's own questions never count and are never limited by it.
const MAX_IMPORTED_BYTES = 10 * 1024 * 1024;
const LEGACY_ID = /^legacy:/;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
// Leitner intervals in days, by box (box 0 = new, never reviewed).
const SRS_INTERVAL_DAYS = [0, 1, 3, 7, 14, 30];
const SRS_MAX_BOX = 5;
const MASTERED_STREAK = 3;
// "Again" is due at the start of tomorrow in the students' time zone (IST, UTC+5:30).
const IST_OFFSET_MS = 330 * 60 * 1000;

const objectId = z.string().regex(OBJECT_ID, "Invalid id");
const reason = z.enum(REASONS);
const collectionName = z.string().trim().min(1, "Collection name is empty").max(40, "Collection names are at most 40 characters");

const httpError = (status, message, code, extra) => Object.assign(new Error(message), { status, expose: true, code, extra });

const schemas = {
  list: { query: z.object({ includeArchived: z.enum(["0", "1", "true", "false"]).optional() }) },
  save: {
    body: z.object({
      questionId: objectId,
      attemptId: objectId,
      reasons: z.array(reason).max(REASONS.length).optional(),
      note: z.string().max(1000).optional(),
    }),
  },
  fromAttempt: { body: z.object({ attemptId: objectId, status: z.enum(["wrong", "skipped", "wrong+skipped"]) }).strict() },
  importItems: { body: z.object({ items: z.array(z.unknown()).max(1000, "Import at most 1000 bookmarks at a time") }).strict() },
  patch: {
    body: z
      .object({
        reasons: z.array(reason).max(REASONS.length).optional(),
        note: z.string().max(1000, "Notes are at most 1000 characters").optional(),
        collections: z.array(collectionName).max(MAX_COLLECTIONS, `At most ${MAX_COLLECTIONS} collections`).optional(),
        mastered: z.boolean().optional(),
        archived: z.boolean().optional(),
      })
      .strict()
      .refine((body) => Object.keys(body).length > 0, "Nothing to update"),
  },
  review: { body: z.object({ result: z.enum(["again", "good"]) }).strict() },
  bulk: {
    body: z
      .object({
        ids: z.array(objectId).min(1).max(500, "At most 500 bookmarks at a time"),
        op: z.enum(["addReason", "removeReason", "addCollection", "removeCollection", "master", "unmaster", "archive", "unarchive", "delete", "restore"]),
        value: z.string().max(40).optional(),
      })
      .strict(),
  },
  practice: {
    body: z
      .object({
        ids: z.array(objectId).min(1, "Pick at least one bookmark").max(MAX_BOOKMARKS),
        count: z.coerce.number().int().min(1).max(60).default(10),
        timerMinutes: z.coerce.number().int().min(0).max(180).default(0),
      })
      .strict(),
  },
};

// ---------------------------------------------------------------------------
// Views and helpers
// ---------------------------------------------------------------------------
const idOrNull = (value) => (value ? String(value) : null);

function toView(doc) {
  const snapshot = doc.snapshot || {};
  const srs = doc.srs || {};
  return {
    id: String(doc._id),
    questionId: doc.questionId,
    seasonId: idOrNull(doc.seasonId),
    snapshot: {
      section: snapshot.section || "",
      topic: snapshot.topic || "",
      prompt: snapshot.prompt || "",
      passage: snapshot.passage || "",
      options: Array.isArray(snapshot.options) ? snapshot.options : [],
      correctOption: Number.isFinite(snapshot.correctOption) ? snapshot.correctOption : null,
      imageUrls: Array.isArray(snapshot.imageUrls) ? snapshot.imageUrls : [],
      imageWidths: Array.isArray(snapshot.imageWidths) ? snapshot.imageWidths : [],
      explanation: snapshot.explanation || "",
    },
    sources: (doc.sources || []).map((s) => ({
      attemptId: idOrNull(s.attemptId),
      testId: idOrNull(s.testId),
      testTitle: s.testTitle || "",
      questionNumber: s.questionNumber == null ? null : s.questionNumber,
      selectedOption: s.selectedOption == null ? null : s.selectedOption,
      status: s.status || "skipped",
      timeSpent: Number(s.timeSpent || 0),
      marks: s.marks == null ? null : s.marks,
      negativeMarks: s.negativeMarks == null ? null : s.negativeMarks,
      at: s.at || null,
    })),
    reasons: doc.reasons || [],
    note: doc.note || "",
    collections: doc.collections || [],
    srs: {
      box: Number(srs.box || 0),
      dueAt: srs.dueAt || null,
      lastReviewedAt: srs.lastReviewedAt || null,
      reviews: Number(srs.reviews || 0),
      correctStreak: Number(srs.correctStreak || 0),
      lapses: Number(srs.lapses || 0),
    },
    masteredAt: doc.masteredAt || null,
    archivedAt: doc.archivedAt || null,
    deletedAt: doc.deletedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

const finiteOrNull = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

/** Snapshot from the live question, else from the attempt's own copy of it. */
function serverSnapshot(question, reviewItem) {
  const from = question || reviewItem || {};
  return {
    section: from.section === "REAP" ? "REAP" : from.section === "SUPR" ? "SUPR" : "",
    topic: String(from.topic || ""),
    prompt: String(from.prompt || ""),
    passage: String(from.passage || ""),
    options: Array.isArray(from.options) ? from.options.map(String) : [],
    correctOption: finiteOrNull(from.correctOption),
    imageUrls: Array.isArray(from.imageUrls) ? from.imageUrls.map(String) : [],
    imageWidths: Array.isArray(from.imageWidths) ? from.imageWidths.map((w) => Number(w) || 0) : [],
    explanation: String(from.explanation || ""),
  };
}

function normalStatus(status) {
  return status === "correct" || status === "wrong" ? status : "skipped";
}

function buildSource(attempt, test, reviewItem, index) {
  return {
    attemptId: attempt._id,
    testId: attempt.testId || null,
    testTitle: test && test.title ? String(test.title).slice(0, 120) : "",
    questionNumber: index + 1,
    selectedOption: finiteOrNull(reviewItem.selectedOption),
    status: normalStatus(reviewItem.status),
    timeSpent: Math.max(0, Math.round(Number(reviewItem.timeSpent) || 0)),
    marks: finiteOrNull(reviewItem.marks),
    negativeMarks: finiteOrNull(reviewItem.negativeMarks),
    at: attempt.submittedAt || new Date(),
  };
}

function reviewIndex(attempt, questionId) {
  return (attempt.questionReview || []).findIndex((item) => item && String(item.questionId) === questionId);
}

/**
 * Whether this student may see the attempt's questions and answers right now: results not held
 * by a live event, and current access to the paper (same rules as the question review).
 * Memoised per test for one request.
 */
function accessChecker(req) {
  const cache = new Map();
  return async function canReview(test) {
    if (!test) return true;
    const key = String(test._id);
    if (!cache.has(key)) {
      cache.set(key, (async () => {
        if (req.auth.role !== "admin" && (await heldResults([test._id])).has(key)) return "held";
        return (await canAccessPaperContent(req.auth, test)) ? "ok" : "locked";
      })());
    }
    return cache.get(key);
  };
}

const TEST_FIELDS = "title isFree isPractice seasonId status questionIds event";

/** The student's own attempt, its test, and whether its review may be shown. 404/403/402 otherwise. */
async function ownAttemptContext(req, attemptId) {
  const attempt = await Attempt.findOne({ _id: attemptId, userId: req.auth.userId })
    .select("testId submittedAt questionReview")
    .lean();
  if (!attempt) throw httpError(404, "Result not found.", "ATTEMPT_NOT_FOUND");
  const test = await Test.findById(attempt.testId).select(TEST_FIELDS).lean();
  const access = await accessChecker(req)(test);
  if (access === "held") throw httpError(403, "Results for this live mock come out at the announced time.", "RESULTS_HELD");
  if (access === "locked") throw httpError(402, "Question review for this paid paper needs an active Pro Test Series.", "PAYMENT_REQUIRED");
  return { attempt, test };
}

async function activeCount(userId) {
  return Bookmark.countDocuments({ userId, deletedAt: null });
}

async function ensureRoom(userId, adding) {
  if (adding <= 0) return;
  if ((await activeCount(userId)) + adding > MAX_BOOKMARKS) {
    throw httpError(409, `You can keep up to ${MAX_BOOKMARKS} bookmarks. Remove or master some first.`, "BOOKMARK_LIMIT");
  }
}

/**
 * Upserts server-built bookmarks: one per question, sources merged by attempt (never twice),
 * snapshot refreshed, a deleted bookmark restored. Runs as one ordered bulkWrite.
 */
async function upsertServerBookmarks(userId, entries, { reasons, note } = {}) {
  if (!entries.length) return [];
  const ops = [];
  entries.forEach(({ questionId, snapshot, source, seasonId }) => {
    const set = { snapshot, deletedAt: null };
    if (note !== undefined) set.note = note;
    const update = { $set: set, $setOnInsert: { userId, questionId, seasonId: seasonId || null } };
    if (reasons && reasons.length) update.$addToSet = { reasons: { $each: reasons } };
    ops.push({ updateOne: { filter: { userId, questionId }, update, upsert: true } });
    ops.push({
      updateOne: {
        filter: { userId, questionId, "sources.attemptId": { $ne: source.attemptId } },
        update: { $push: { sources: { $each: [source], $slice: -MAX_SOURCES } } },
      },
    });
  });
  await withDuplicateRetry(() => Bookmark.bulkWrite(ops, { ordered: true }));
  return Bookmark.find({ userId, questionId: { $in: entries.map((e) => e.questionId) } }).lean();
}

/** Two concurrent first saves of one question race on the unique index: the retry merges. */
async function withDuplicateRetry(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err && (err.code === 11000 || (err.writeErrors && err.writeErrors.some((e) => e.code === 11000)))) return fn();
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------
async function listBookmarks(req, res, next) {
  try {
    const includeArchived = ["1", "true"].includes(req.query.includeArchived);
    const filter = { userId: req.auth.userId, deletedAt: null };
    if (!includeArchived) filter.archivedAt = null;
    const docs = await Bookmark.find(filter).sort({ updatedAt: -1 }).limit(MAX_BOOKMARKS).lean();
    res.set("Cache-Control", "no-store");
    res.json({ bookmarks: docs.map(toView), serverNow: new Date().toISOString(), limit: MAX_BOOKMARKS });
  } catch (err) {
    next(err);
  }
}

async function saveBookmark(req, res, next) {
  try {
    const { questionId, attemptId, reasons, note } = req.body;
    const { attempt, test } = await ownAttemptContext(req, attemptId);
    const index = reviewIndex(attempt, questionId);
    if (index === -1) return res.status(404).json({ error: "This question is not in that result.", code: "QUESTION_NOT_IN_ATTEMPT" });
    const existing = await Bookmark.findOne({ userId: req.auth.userId, questionId }).select("deletedAt").lean();
    await ensureRoom(req.auth.userId, !existing || existing.deletedAt ? 1 : 0);
    const question = await Question.findOne({ _id: questionId, deletedAt: null }).lean();
    const reviewItem = attempt.questionReview[index];
    const [doc] = await upsertServerBookmarks(
      req.auth.userId,
      [{ questionId, snapshot: serverSnapshot(question, reviewItem), source: buildSource(attempt, test, reviewItem, index), seasonId: test && test.seasonId }],
      { reasons, note }
    );
    return res.status(existing && !existing.deletedAt ? 200 : 201).json({ bookmark: toView(doc) });
  } catch (err) {
    return next(err);
  }
}

async function saveFromAttempt(req, res, next) {
  try {
    const { attemptId, status } = req.body;
    const wanted = status === "wrong+skipped" ? ["wrong", "skipped"] : [status];
    const { attempt, test } = await ownAttemptContext(req, attemptId);
    const picked = [];
    const seen = new Set();
    (attempt.questionReview || []).forEach((item, index) => {
      const questionId = item && item.questionId ? String(item.questionId) : "";
      if (!OBJECT_ID.test(questionId) || seen.has(questionId) || !wanted.includes(normalStatus(item.status))) return;
      seen.add(questionId);
      picked.push({ item, index, questionId });
    });
    if (!picked.length) return res.json({ bookmarks: [], added: 0 });
    const ids = picked.map((p) => p.questionId);
    const [existing, questions] = await Promise.all([
      Bookmark.find({ userId: req.auth.userId, questionId: { $in: ids }, deletedAt: null }).select("questionId").lean(),
      Question.find({ _id: { $in: ids }, deletedAt: null }).lean(),
    ]);
    await ensureRoom(req.auth.userId, ids.length - existing.length);
    const byId = new Map(questions.map((q) => [String(q._id), q]));
    const docs = await upsertServerBookmarks(
      req.auth.userId,
      picked.map(({ item, index, questionId }) => ({
        questionId,
        snapshot: serverSnapshot(byId.get(questionId), item),
        source: buildSource(attempt, test, item, index),
        seasonId: test && test.seasonId,
      }))
    );
    return res.status(201).json({ bookmarks: docs.map(toView), added: ids.length - existing.length });
  } catch (err) {
    return next(err);
  }
}

// ---- Import of old browser bookmarks ---------------------------------------------------------
const plain = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");

function safeImageUrl(value) {
  const url = plain(value, 1000).trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) || /^\/(?!\/)[^\s"'<>]*$/.test(url) ? url : "";
}

/** Strings only, every length and array capped, anything else dropped. */
function sanitizeClientItem(raw) {
  const item = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const correct = finiteOrNull(item.correctOption);
  const questionNumber = finiteOrNull(item.questionNumber);
  const section = plain(item.section, 10).toUpperCase();
  return {
    questionId: plain(item.questionId, 100) || plain(item.id, 100),
    attemptId: plain(item.attemptId, 100),
    testTitle: plain(item.testTitle, 120),
    questionNumber: questionNumber !== null && Number.isInteger(questionNumber) && questionNumber >= 1 && questionNumber <= 1000 ? questionNumber : null,
    createdAt: typeof item.createdAt === "string" && !Number.isNaN(Date.parse(item.createdAt)) ? new Date(item.createdAt) : null,
    snapshot: {
      section: section === "SUPR" || section === "REAP" ? section : "",
      topic: plain(item.topic, 80),
      prompt: plain(item.prompt, 20000),
      passage: plain(item.passage, 50000),
      // Portal questions have at most 8 options (Studio validation).
      options: (Array.isArray(item.options) ? item.options : []).slice(0, 8).map((o) => plain(o, 4000)),
      correctOption: correct !== null && Number.isInteger(correct) && correct >= 0 && correct < 26 ? correct : null,
      imageUrls: (Array.isArray(item.imageUrls) ? item.imageUrls : []).slice(0, 10).map(safeImageUrl).filter(Boolean),
      imageWidths: (Array.isArray(item.imageWidths) ? item.imageWidths : []).slice(0, 10).map((w) => Math.min(100, Math.max(0, Number(w) || 0))),
      explanation: plain(item.explanation, 20000),
    },
  };
}

/** A stable key for a bookmark that can't be tied to one of the student's attempts. */
function legacyQuestionId(item) {
  if (/^[A-Za-z0-9_-]{1,64}$/.test(item.questionId)) return `legacy:${item.questionId}`;
  const s = item.snapshot;
  const hash = crypto.createHash("sha256").update(JSON.stringify([s.section, s.prompt, s.passage, s.options])).digest("hex");
  return `legacy:${hash.slice(0, 32)}`;
}

/** Stored bytes of the account's imported (browser-supplied) bookmarks, deleted ones included. */
async function importedBytes(userId) {
  const [row] = await Bookmark.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(String(userId)), questionId: { $regex: LEGACY_ID } } },
    { $group: { _id: null, bytes: { $sum: { $bsonSize: "$$ROOT" } } } },
  ]);
  return row ? row.bytes : 0;
}

/**
 * Refuses (409, nothing written) an import whose new browser-supplied content would take the
 * account past MAX_IMPORTED_BYTES. Deleted imported bookmarks still count until MongoDB
 * removes them (30 days), so delete-and-reimport can't grow storage.
 */
async function ensureImportStorage(userId, entries) {
  if (!entries.length) return;
  const { calculateObjectSize } = mongoose.mongo.BSON;
  const adding = entries.reduce((sum, e) => sum + calculateObjectSize({ questionId: e.questionId, snapshot: e.snapshot, sources: [e.source] }), 0);
  if ((await importedBytes(userId)) + adding > MAX_IMPORTED_BYTES) {
    throw httpError(
      409,
      `Imported bookmarks can use up to ${MAX_IMPORTED_BYTES / (1024 * 1024)} MB per account, and this import would go over it. Nothing was imported.`,
      "BOOKMARK_STORAGE_LIMIT"
    );
  }
}

async function importBookmarks(req, res, next) {
  try {
    const userId = req.auth.userId;
    const items = req.body.items.map(sanitizeClientItem);
    const realIds = Array.from(new Set(items.map((i) => i.questionId).filter((id) => OBJECT_ID.test(id))));
    const attemptIds = Array.from(new Set(items.map((i) => i.attemptId).filter((id) => OBJECT_ID.test(id))));
    const attempts = realIds.length
      ? await Attempt.find({
        userId,
        $or: [
          { _id: { $in: attemptIds } },
          { "questionReview.questionId": { $in: realIds.concat(realIds.map((id) => new mongoose.Types.ObjectId(id))) } },
        ],
      })
        .select("testId submittedAt questionReview")
        .sort({ submittedAt: -1 })
        .limit(300)
        .lean()
      : [];
    const attemptById = new Map(attempts.map((a) => [String(a._id), a]));
    const [tests, questions] = await Promise.all([
      Test.find({ _id: { $in: Array.from(new Set(attempts.map((a) => String(a.testId)))) } }).select(TEST_FIELDS).lean(),
      Question.find({ _id: { $in: realIds }, deletedAt: null }).lean(),
    ]);
    const testById = new Map(tests.map((t) => [String(t._id), t]));
    const questionById = new Map(questions.map((q) => [String(q._id), q]));
    const canReview = accessChecker(req);

    const byQuestion = new Map();
    let skipped = 0;
    for (const item of items) {
      let attempt = null;
      let index = -1;
      if (OBJECT_ID.test(item.questionId)) {
        const named = attemptById.get(item.attemptId);
        if (named && (index = reviewIndex(named, item.questionId)) !== -1) attempt = named;
        if (!attempt) {
          attempt = attempts.find((a) => (index = reviewIndex(a, item.questionId)) !== -1) || null;
        }
      }
      let entry;
      if (attempt) {
        const test = testById.get(String(attempt.testId)) || null;
        const reviewItem = attempt.questionReview[index];
        const allowed = (await canReview(test)) === "ok";
        entry = {
          questionId: item.questionId,
          verified: true,
          // Content the student can't currently open is not re-served from the server; their own
          // saved copy is kept instead.
          snapshot: allowed ? serverSnapshot(questionById.get(item.questionId), reviewItem) : item.snapshot,
          clientContent: !allowed,
          source: buildSource(attempt, test, reviewItem, index),
          seasonId: test && test.seasonId,
        };
      } else {
        if (!item.snapshot.prompt && !item.snapshot.options.length && !item.snapshot.passage) {
          skipped += 1;
          continue;
        }
        entry = {
          questionId: legacyQuestionId(item),
          verified: false,
          clientContent: true,
          snapshot: item.snapshot,
          source: {
            attemptId: null,
            testId: null,
            testTitle: item.testTitle,
            questionNumber: item.questionNumber,
            selectedOption: null,
            status: "skipped",
            timeSpent: 0,
            marks: null,
            negativeMarks: null,
            at: item.createdAt || new Date(),
          },
          seasonId: null,
        };
      }
      if (!byQuestion.has(entry.questionId)) byQuestion.set(entry.questionId, entry);
      else skipped += 1;
    }

    const entries = Array.from(byQuestion.values());
    const existing = entries.length
      ? await Bookmark.find({ userId, questionId: { $in: entries.map((e) => e.questionId) } }).select("questionId").lean()
      : [];
    const known = new Set(existing.map((e) => e.questionId));
    const fresh = entries.filter((e) => !known.has(e.questionId));
    // Imports never exceed the limit: whatever fits is kept, in the order given.
    const room = Math.max(0, MAX_BOOKMARKS - (await activeCount(userId)));
    const accepted = entries.filter((e) => known.has(e.questionId)).concat(fresh.slice(0, room));
    const overLimit = fresh.length - Math.min(fresh.length, room);
    await ensureImportStorage(userId, fresh.slice(0, room).filter((e) => e.clientContent));

    // Insert-if-absent: an import never overwrites, and never brings back a bookmark the student
    // deleted since. Verified items also merge their attempt into the sources.
    const ops = [];
    accepted.forEach((e) => {
      const onInsert = { userId, questionId: e.questionId, seasonId: e.seasonId || null, snapshot: e.snapshot, deletedAt: null };
      if (!e.verified) onInsert.sources = [e.source];
      ops.push({ updateOne: { filter: { userId, questionId: e.questionId }, update: { $setOnInsert: onInsert }, upsert: true } });
      if (e.verified) {
        ops.push({
          updateOne: {
            filter: { userId, questionId: e.questionId, deletedAt: null, "sources.attemptId": { $ne: e.source.attemptId } },
            update: { $push: { sources: { $each: [e.source], $slice: -MAX_SOURCES } } },
          },
        });
      }
    });
    if (ops.length) await withDuplicateRetry(() => Bookmark.bulkWrite(ops, { ordered: true }));
    const docs = accepted.length
      ? await Bookmark.find({ userId, questionId: { $in: accepted.map((e) => e.questionId) }, deletedAt: null }).lean()
      : [];
    return res.json({
      imported: fresh.length - overLimit,
      merged: accepted.length - (fresh.length - overLimit),
      skipped,
      overLimit,
      bookmarks: docs.map(toView),
    });
  } catch (err) {
    return next(err);
  }
}

// ---- Editing -----------------------------------------------------------------------------------
const ownActive = (req) => ({ _id: req.params.id, userId: req.auth.userId, deletedAt: null });
const NOT_FOUND = { error: "Bookmark not found.", code: "BOOKMARK_NOT_FOUND" };

async function updateBookmark(req, res, next) {
  try {
    const input = req.body;
    const set = {};
    if (input.reasons !== undefined) set.reasons = Array.from(new Set(input.reasons));
    if (input.note !== undefined) set.note = input.note;
    if (input.collections !== undefined) set.collections = Array.from(new Set(input.collections.map((c) => c.trim())));
    if (input.mastered !== undefined) set.masteredAt = input.mastered ? new Date() : null;
    if (input.archived !== undefined) set.archivedAt = input.archived ? new Date() : null;
    const filter = ownActive(req);
    // Re-marking as mastered/archived keeps the original date.
    if (input.mastered === true) {
      const current = await Bookmark.findOne(filter).select("masteredAt").lean();
      if (current && current.masteredAt) delete set.masteredAt;
    }
    if (input.archived === true) {
      const current = await Bookmark.findOne(filter).select("archivedAt").lean();
      if (current && current.archivedAt) delete set.archivedAt;
    }
    const doc = await Bookmark.findOneAndUpdate(filter, { $set: set }, { new: true, runValidators: true }).lean();
    if (!doc) return res.status(404).json(NOT_FOUND);
    return res.json({ bookmark: toView(doc) });
  } catch (err) {
    return next(err);
  }
}

function startOfTomorrowIst(now) {
  const local = now.getTime() + IST_OFFSET_MS;
  return new Date(Math.floor(local / DAY_MS) * DAY_MS + DAY_MS - IST_OFFSET_MS);
}

/** Leitner step: "again" back to box 1 due tomorrow; "good" up a box with a longer interval. */
function nextSrs(srs, result, now) {
  const current = {
    box: Math.min(SRS_MAX_BOX, Math.max(0, Number(srs && srs.box) || 0)),
    reviews: Number(srs && srs.reviews) || 0,
    correctStreak: Number(srs && srs.correctStreak) || 0,
    lapses: Number(srs && srs.lapses) || 0,
  };
  if (result === "again") {
    return { box: 1, dueAt: startOfTomorrowIst(now), lastReviewedAt: now, reviews: current.reviews + 1, correctStreak: 0, lapses: current.lapses + 1 };
  }
  const box = Math.min(SRS_MAX_BOX, current.box + 1);
  return { box, dueAt: new Date(now.getTime() + SRS_INTERVAL_DAYS[box] * DAY_MS), lastReviewedAt: now, reviews: current.reviews + 1, correctStreak: current.correctStreak + 1, lapses: current.lapses };
}

async function reviewBookmark(req, res, next) {
  try {
    // Compare-and-set on the review count, so two concurrent reviews can't both build on the
    // same state.
    for (let tries = 0; tries < 3; tries += 1) {
      const current = await Bookmark.findOne(ownActive(req)).select("srs").lean();
      if (!current) return res.status(404).json(NOT_FOUND);
      const reviews = Number(current.srs && current.srs.reviews) || 0;
      const srs = nextSrs(current.srs, req.body.result, new Date());
      const doc = await Bookmark.findOneAndUpdate(
        { ...ownActive(req), "srs.reviews": reviews === 0 ? { $in: [null, 0] } : reviews },
        { $set: { srs } },
        { new: true }
      ).lean();
      if (doc) return res.json({ bookmark: toView(doc), suggestMastered: srs.correctStreak >= MASTERED_STREAK && !doc.masteredAt });
    }
    return res.status(409).json({ error: "This bookmark was just reviewed elsewhere. Try again.", code: "REVIEW_CONFLICT" });
  } catch (err) {
    return next(err);
  }
}

async function bulkBookmarks(req, res, next) {
  try {
    const { ids, op } = req.body;
    const userId = req.auth.userId;
    const uniqueIds = Array.from(new Set(ids));
    const base = { _id: { $in: uniqueIds }, userId };
    const now = new Date();
    let value = req.body.value;
    if (op === "addReason" || op === "removeReason") {
      if (!REASONS.includes(value)) return res.status(400).json({ error: `Reason must be one of ${REASONS.join(", ")}.`, code: "VALIDATION_FAILED" });
    }
    if (op === "addCollection" || op === "removeCollection") {
      const parsed = collectionName.safeParse(value);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message, code: "VALIDATION_FAILED" });
      value = parsed.data;
    }
    const plan = {
      addReason: [{ deletedAt: null }, { $addToSet: { reasons: value } }],
      removeReason: [{ deletedAt: null }, { $pull: { reasons: value } }],
      addCollection: [{ deletedAt: null, [`collections.${MAX_COLLECTIONS - 1}`]: { $exists: false } }, { $addToSet: { collections: value } }],
      removeCollection: [{ deletedAt: null }, { $pull: { collections: value } }],
      master: [{ deletedAt: null, masteredAt: null }, { $set: { masteredAt: now } }],
      unmaster: [{ deletedAt: null }, { $set: { masteredAt: null } }],
      archive: [{ deletedAt: null, archivedAt: null }, { $set: { archivedAt: now } }],
      unarchive: [{ deletedAt: null }, { $set: { archivedAt: null } }],
      delete: [{ deletedAt: null }, { $set: { deletedAt: now } }],
      restore: [{ deletedAt: { $ne: null } }, { $set: { deletedAt: null } }],
    }[op];
    if (op === "restore") {
      const restorable = await Bookmark.countDocuments({ ...base, deletedAt: { $ne: null } });
      await ensureRoom(userId, restorable);
    }
    const result = await Bookmark.updateMany({ ...base, ...plan[0] }, plan[1]);
    if (op === "delete") {
      const deleted = await Bookmark.find({ ...base, deletedAt: { $ne: null } }).select("_id").lean();
      return res.json({ ids: deleted.map((d) => String(d._id)), modified: result.modifiedCount });
    }
    const docs = await Bookmark.find({ ...base, deletedAt: null }).lean();
    return res.json({ bookmarks: docs.map(toView), modified: result.modifiedCount });
  } catch (err) {
    return next(err);
  }
}

async function deleteBookmark(req, res, next) {
  try {
    const filter = { _id: req.params.id, userId: req.auth.userId };
    // Deleting twice keeps the first deletion time.
    await Bookmark.updateOne({ ...filter, deletedAt: null }, { $set: { deletedAt: new Date() } });
    const doc = await Bookmark.findOne(filter).select("deletedAt").lean();
    if (!doc) return res.status(404).json(NOT_FOUND);
    return res.json({ ok: true, id: String(doc._id), deletedAt: doc.deletedAt });
  } catch (err) {
    return next(err);
  }
}

async function restoreBookmark(req, res, next) {
  try {
    const filter = { _id: req.params.id, userId: req.auth.userId };
    const current = await Bookmark.findOne(filter).select("deletedAt").lean();
    if (!current) return res.status(404).json(NOT_FOUND);
    if (current.deletedAt) await ensureRoom(req.auth.userId, 1);
    const doc = await Bookmark.findOneAndUpdate(filter, { $set: { deletedAt: null } }, { new: true }).lean();
    return res.json({ bookmark: toView(doc) });
  } catch (err) {
    return next(err);
  }
}

/**
 * A private practice paper from the student's own bookmarks: only bookmarked questions that
 * still exist and that the student can still open, under the same free-paper limit as every
 * other practice paper.
 */
async function practiceBookmarks(req, res, next) {
  try {
    const input = req.body;
    const isAdmin = req.auth.role === "admin";
    const entitledSeasonIds = await getEntitledSeasonIds(req.auth);
    if (await freePracticeLimitReached(req, isAdmin, entitledSeasonIds)) return res.status(402).json(PRACTICE_LIMIT_ERROR);
    const marks = await Bookmark.find({ _id: { $in: Array.from(new Set(input.ids)) }, userId: req.auth.userId, deletedAt: null })
      .select("questionId")
      .lean();
    const questionIds = Array.from(new Set(marks.map((b) => b.questionId).filter((id) => OBJECT_ID.test(id))));
    const [questions, locked] = await Promise.all([
      questionIds.length ? Question.find({ _id: { $in: questionIds }, deletedAt: null }).select("_id section topic").lean() : [],
      lockedQuestionIds(req.auth),
    ]);
    const usable = questions.filter((q) => !locked.has(String(q._id)));
    if (!usable.length) {
      return res.status(400).json({ error: "None of these bookmarks can be practised: their questions were removed or are no longer in your plan.", code: "BOOKMARKS_NONE" });
    }
    const selected = shuffleInPlace(usable.slice()).slice(0, Math.min(input.count, usable.length));
    const test = await createPracticePaper(req.auth.userId, selected, "My bookmarks", input.timerMinutes);
    return res.status(201).json({ test: practiceTestView(test) });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  schemas,
  nextSrs,
  sanitizeClientItem,
  listBookmarks,
  saveBookmark,
  saveFromAttempt,
  importBookmarks,
  updateBookmark,
  reviewBookmark,
  bulkBookmarks,
  deleteBookmark,
  restoreBookmark,
  practiceBookmarks,
  MAX_BOOKMARKS,
};
