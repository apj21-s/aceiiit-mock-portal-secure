const mongoose = require("mongoose");

const questionSchema = new mongoose.Schema(
  {
    section: { type: String, enum: ["REAP", "SUPR"], required: true, index: true },
    topic: { type: String, required: true, trim: true, maxlength: 80 },
    difficulty: { type: String, enum: ["easy", "medium", "hard"], default: "medium", index: true },
    prompt: { type: String, required: true, trim: true },
    passage: { type: String, default: "" },
    imageUrls: { type: [String], default: [] },
    // Display width of each image in the exam, by index with imageUrls: a percentage of the
    // question column (20–100), or 0 for Auto (natural size, capped at 560px).
    imageWidths: { type: [Number], default: [] },
    options: { type: [String], default: [] },
    marks: { type: Number, default: 4 },
    negativeMarks: { type: Number, default: -1 },
    correctOption: { type: Number, required: true },
    explanation: { type: String, default: "" },
    // Which bank the question belongs to. "mock" questions go into mock/live tests; "practice"
    // questions are a separate bank used only by custom practice and never attached to a test.
    // Older documents have no field and count as "mock".
    bank: { type: String, enum: ["mock", "practice"], default: "mock", index: true },
    // Practice bank only: "free" questions are open to every student, "paid" ones need an
    // active entitlement (any season).
    practiceTier: { type: String, enum: ["free", "paid"], default: "free" },
    deletedAt: { type: Date, default: null },
    // Set when the question goes to the recycle bin: the tests it was in and its slot in each,
    // so Restore (or Undo) puts it back where it was. Cleared on restore.
    trashedFromTests: {
      type: [{ _id: false, testId: { type: mongoose.Schema.Types.ObjectId, ref: "Test" }, position: Number }],
      default: undefined,
    },
  },
  { timestamps: true }
);

// TTL: deleted questions are permanently removed 30 days after being moved to trash.
questionSchema.index({ deletedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });
questionSchema.index({ deletedAt: 1, createdAt: 1 });

questionSchema.set("toJSON", {
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model("Question", questionSchema);
