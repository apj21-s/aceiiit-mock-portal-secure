const mongoose = require("mongoose");

const appConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "global" },
    ugeeExamDate: { type: Date, default: null },
    featuredTestId: { type: mongoose.Schema.Types.ObjectId, ref: "Test", default: null },
    noticeTitle: { type: String, trim: true, maxlength: 120, default: "" },
    noticeBody: { type: String, trim: true, maxlength: 2000, default: "" },
    // ACEIIIT Mentor (admin Studio → Setup). Defaults live in services/mentorSettingsService.js.
    mentor: {
      enabled: { type: Boolean, default: true },
      freeMonthlyReplies: { type: Number, default: 10, min: 0, max: 1000 },
      enrolledMonthlyReplies: { type: Number, default: 100, min: 0, max: 10000 },
      // Site entitlement / portal payment resource codes that count as programme enrolment.
      programCodes: { type: [String], default: [] },
      programUrl: { type: String, trim: true, maxlength: 300, default: "" },
      dailyGlobalReplies: { type: Number, default: 1000, min: 0, max: 1000000 },
      maxInputChars: { type: Number, default: 2000, min: 200, max: 8000 },
      maxOutputTokens: { type: Number, default: 900, min: 200, max: 4000 },
    },
    // Custom practice (admin Studio → Practice bank). Free accounts may create
    // freeSessionLimit practice papers in total (0 = practice is for paid accounts only);
    // paid accounts are unlimited and also get the practice bank's paid-tier questions.
    practice: {
      freeSessionLimit: { type: Number, default: 1, min: 0, max: 1000 },
    },
    // The Drive folder only course students can open (Resources → Class recordings). Kept here,
    // not on DriveConnection, so disconnecting and reconnecting Drive can never unlock it.
    course: {
      folderId: { type: String, trim: true, maxlength: 128, default: "" },
      // The server now copying its videos to R2, so two never do (services/videoCopyService.js).
      copier: { by: String, until: Date },
      // Pieces of video allowed on this day, UTC (services/recordingPlayService.js).
      pieces: { day: String, count: Number },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

appConfigSchema.set("toJSON", {
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model("AppConfig", appConfigSchema);
