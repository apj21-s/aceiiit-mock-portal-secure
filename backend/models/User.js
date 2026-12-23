const mongoose = require("mongoose");
const { normalizeEmail } = require("../utils/normalize");
const { nameChangeState } = require("../utils/nameChange");

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    normalizedEmail: { type: String, lowercase: true, trim: true, index: true },
    role: { type: String, enum: ["admin", "student"], default: "student", index: true },
    isPaid: { type: Boolean, default: false, index: true },
    passwordHash: { type: String, select: false },
    isActivated: { type: Boolean, default: false, index: true },
    emailVerified: { type: Boolean, default: false },
    status: { type: String, enum: ["active", "pending", "disabled"], default: "pending", index: true },
    googleSubject: { type: String, default: null, index: true, sparse: true },
    appleSubject: { type: String, default: null, index: true, sparse: true },
    lastSeenAt: { type: Date, default: null, index: true },
    // Last time the "What's new" pop-up was closed; newer published notes show once.
    whatsNewSeenAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    // Incremented on any security event (password change, role change, revoke, delete) to
    // invalidate every outstanding session JWT for this user.
    tokenVersion: { type: Number, default: 0 },
    // Signed-in devices (services/sessionService.js). Each session JWT carries a `sid`; a sid
    // missing from this list is signed out. Capped at MAX_ACTIVE_SESSIONS (oldest dropped) so
    // one paid account can't be shared by a whole group. ipHash/uaHash are one-way hashes.
    activeSessions: {
      type: [
        {
          _id: false,
          sid: { type: String, required: true },
          createdAt: { type: Date, default: Date.now },
          ipHash: { type: String, default: "" },
          uaHash: { type: String, default: "" },
          label: { type: String, default: "", maxlength: 80 },
        },
      ],
      default: [],
    },
    // Short code printed in the review-page watermark (services/contentGuardService.js).
    // Admins paste a code read off a leaked screenshot to find the account.
    watermarkCode: { type: String, default: undefined, unique: true, sparse: true },
    // Class recordings (services/courseAccessService.js). manual: an admin's decision, which wins
    // over the purchase; siteActive: the AceIIIT site's last answer, used while it's unreachable.
    courseAccess: {
      manual: { type: String, enum: ["", "granted", "blocked"], default: "" },
      siteActive: { type: Boolean, default: false },
      // The one recording playing now, and today's different ones (services/recordingPlayService.js).
      // ticketHash: SHA-256 of the cookie the video Worker sends back for checking; tv: tokenVersion.
      play: { id: String, sid: String, fileId: String, at: Date, tv: Number, ticketHash: String },
      watched: { day: String, files: { type: [String], default: undefined } },
    },
    // Paid access revoked from Studio → Content protection. Holds exactly what was switched off
    // so "Restore access" can switch the same records back on (and nothing else).
    accessRevocation: {
      type: {
        _id: false,
        at: Date,
        by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        reason: { type: String, maxlength: 300 },
        entitlementIds: [mongoose.Schema.Types.ObjectId],
        paymentIds: [mongoose.Schema.Types.ObjectId],
      },
      default: null,
    },
    failedLoginCount: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    // Self-service display-name changes (limits in utils/nameChange.js). nameHistory is kept
    // for support/audit (last 10) and is not sent to the client.
    nameChangeCount: { type: Number, default: 0 },
    nameChangedAt: { type: Date, default: null },
    nameHistory: {
      type: [{ _id: false, from: String, to: String, at: Date }],
      default: [],
    },
    // Today's Question of the Day attempt (one per IST day).
    lastQotdAttempt: {
      date: { type: String, default: "" }, // "YYYY-MM-DD" in Asia/Kolkata
      questionId: { type: String, default: "" },
      answeredOpt: { type: String, default: "" },
      correct: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

userSchema.pre("save", function (next) {
  if (this.email) {
    this.normalizedEmail = normalizeEmail(this.email);
  }
  next();
});

// No TTL on deletedAt: auto-deleting users orphaned their attempts, entitlements and
// reminders. Trashed users are removed only by an explicit admin purge (which anonymizes
// and cascades). Drop the old TTL index with scripts/migrations/2026-10-drop-user-ttl.js.
userSchema.index({ deletedAt: 1, createdAt: -1 });
userSchema.index({ email: 1, status: 1 });

userSchema.set("toJSON", {
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    ret.hasPassword = !!ret.passwordHash;
    delete ret._id;
    delete ret.__v;
    delete ret.passwordHash;
    // Internal security state never leaves the server.
    delete ret.tokenVersion;
    delete ret.failedLoginCount;
    delete ret.lockedUntil;
    delete ret.googleSubject;
    delete ret.appleSubject;
    delete ret.nameHistory;
    delete ret.activeSessions;
    delete ret.watermarkCode;
    delete ret.courseAccess;
    // Only the fact that access is paused reaches the student; the reason and records stay here.
    ret.accessPaused = Boolean(ret.accessRevocation && ret.accessRevocation.at);
    delete ret.accessRevocation;
    Object.assign(ret, nameChangeState(ret));
    return ret;
  },
});

module.exports = mongoose.model("User", userSchema);
