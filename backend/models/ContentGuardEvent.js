const mongoose = require("mongoose");

// Paid-content protection signals (services/contentGuardService.js). One document per
// user + IST day + type + attempt, with a running count, so storage stays bounded however
// often a signal fires. Like exam integrity events these are evidence for an admin to look
// at, never an automatic ban: browser signals can be missing, spoofed or innocent.
const CONTENT_GUARD_EVENT_TYPES = [
  // Server-side
  "login", // a sign-in (ipHash/uaHash kept for the "many devices" signal)
  "session_evicted", // a sign-in pushed an older device out of the device cap
  "review_fetch", // question-wise review questions served (count = questions)
  "review_limited", // a review request was refused by the daily cap or burst limit
  // Browser-reported (review page, bookmarks)
  "print_attempt",
  "copy_attempt",
  "context_menu",
  "blocked_shortcut",
  "screenshot_key",
  "watermark_tamper",
  "bookmark_print",
];

const CLIENT_EVENT_TYPES = new Set([
  "print_attempt",
  "copy_attempt",
  "context_menu",
  "blocked_shortcut",
  "screenshot_key",
  "watermark_tamper",
  "bookmark_print",
]);

const contentGuardEventSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    day: { type: String, required: true }, // YYYY-MM-DD, Asia/Kolkata
    type: { type: String, enum: CONTENT_GUARD_EVENT_TYPES, required: true },
    attemptId: { type: mongoose.Schema.Types.ObjectId, ref: "Attempt", default: null },
    testId: { type: mongoose.Schema.Types.ObjectId, ref: "Test", default: null },
    count: { type: Number, default: 0 },
    detail: { type: String, default: "", maxlength: 120 },
    ipHashes: { type: [String], default: [] },
    uaHashes: { type: [String], default: [] },
    firstAt: { type: Date, default: Date.now },
    lastAt: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

contentGuardEventSchema.index({ userId: 1, day: 1, type: 1, attemptId: 1 }, { unique: true });
contentGuardEventSchema.index({ day: 1, type: 1 });
// Evidence is kept for 180 days (the privacy page promises this). The TTL index deletes it; the
// account purger also deletes anything older, in case the index is ever missing.
const SIGNAL_RETENTION_DAYS = 180;
contentGuardEventSchema.index({ lastAt: 1 }, { expireAfterSeconds: SIGNAL_RETENTION_DAYS * 24 * 60 * 60 });

module.exports = mongoose.model("ContentGuardEvent", contentGuardEventSchema);
module.exports.CONTENT_GUARD_EVENT_TYPES = CONTENT_GUARD_EVENT_TYPES;
module.exports.SIGNAL_RETENTION_DAYS = SIGNAL_RETENTION_DAYS;
module.exports.CLIENT_EVENT_TYPES = CLIENT_EVENT_TYPES;
