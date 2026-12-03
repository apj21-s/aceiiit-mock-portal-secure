const mongoose = require("mongoose");

// A question a student saved for revision. The question's content is copied into `snapshot`,
// so a bookmark keeps working when the question is later edited or deleted. The same question
// saved from several attempts (mocks, practice papers) is one bookmark with several `sources`.

const REASONS = ["silly", "concept", "formula", "tricky", "revisit"];
const MAX_SOURCES = 50;
const MAX_COLLECTIONS = 20;
// Soft-deleted bookmarks stay restorable (Undo) for this long, then MongoDB removes them.
const DELETED_RETENTION_SECONDS = 30 * 24 * 60 * 60;

const snapshotSchema = new mongoose.Schema(
  {
    section: { type: String, default: "" },
    topic: { type: String, default: "" },
    prompt: { type: String, default: "" },
    passage: { type: String, default: "" },
    options: { type: [String], default: [] },
    correctOption: { type: Number, default: null },
    imageUrls: { type: [String], default: [] },
    imageWidths: { type: [Number], default: [] },
    explanation: { type: String, default: "" },
  },
  { _id: false }
);

const sourceSchema = new mongoose.Schema(
  {
    attemptId: { type: mongoose.Schema.Types.ObjectId, ref: "Attempt", default: null },
    testId: { type: mongoose.Schema.Types.ObjectId, ref: "Test", default: null },
    testTitle: { type: String, default: "" },
    questionNumber: { type: Number, default: null },
    selectedOption: { type: Number, default: null },
    status: { type: String, enum: ["correct", "wrong", "skipped"], default: "skipped" },
    timeSpent: { type: Number, default: 0 },
    marks: { type: Number, default: null },
    negativeMarks: { type: Number, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const srsSchema = new mongoose.Schema(
  {
    // Leitner box: 0 = new (never reviewed), 1..5 = increasingly long intervals.
    box: { type: Number, default: 0, min: 0, max: 5 },
    dueAt: { type: Date, default: null },
    lastReviewedAt: { type: Date, default: null },
    reviews: { type: Number, default: 0 },
    correctStreak: { type: Number, default: 0 },
    lapses: { type: Number, default: 0 },
  },
  { _id: false }
);

function uniqueValues(list) {
  return Array.isArray(list) && new Set(list).size === list.length;
}

const bookmarkSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    // The review question id (a Question ObjectId as text), or "legacy:<key>" for an imported
    // browser bookmark that could not be matched to one of the student's attempts.
    questionId: { type: String, required: true, trim: true, maxlength: 80 },
    seasonId: { type: mongoose.Schema.Types.ObjectId, ref: "Season", default: null },
    snapshot: { type: snapshotSchema, default: () => ({}) },
    sources: {
      type: [sourceSchema],
      default: [],
      validate: { validator: (list) => list.length <= MAX_SOURCES, message: "Too many sources" },
    },
    reasons: {
      type: [{ type: String, enum: REASONS }],
      default: [],
      validate: { validator: uniqueValues, message: "Reasons must be unique" },
    },
    note: { type: String, default: "", maxlength: 1000 },
    collections: {
      type: [{ type: String, trim: true, minlength: 1, maxlength: 40 }],
      default: [],
      validate: { validator: (list) => list.length <= MAX_COLLECTIONS && uniqueValues(list), message: "Collections must be unique (max 20)" },
    },
    srs: { type: srsSchema, default: () => ({}) },
    masteredAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

bookmarkSchema.index({ userId: 1, questionId: 1 }, { unique: true });
bookmarkSchema.index({ userId: 1, deletedAt: 1, updatedAt: -1 });
// TTL: only documents whose deletedAt is a date expire; null (live bookmarks) never does.
bookmarkSchema.index({ deletedAt: 1 }, { expireAfterSeconds: DELETED_RETENTION_SECONDS });

bookmarkSchema.set("toJSON", {
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

const Bookmark = mongoose.model("Bookmark", bookmarkSchema);

module.exports = Bookmark;
module.exports.REASONS = REASONS;
module.exports.MAX_SOURCES = MAX_SOURCES;
module.exports.MAX_COLLECTIONS = MAX_COLLECTIONS;
