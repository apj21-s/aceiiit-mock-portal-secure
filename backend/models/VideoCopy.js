const mongoose = require("mongoose");

// One version of a class video on Cloudflare R2, or on its way there (services/videoCopyService.js).
// Google Drive stays the source of truth: rows and copies can always be made again from it.
const videoCopySchema = new mongoose.Schema(
  {
    _id: { type: String }, // its R2 key: <fileId>/<version>
    fileId: { type: String, required: true },
    version: { type: String, required: true }, // changes when the file's bytes do
    name: { type: String, default: "" },
    size: { type: Number, required: true },
    durationMs: { type: Number, default: 0 },
    state: { type: String, enum: ["waiting", "copying", "ready", "failed", "full"], default: "waiting" },
    partsDone: { type: Number, default: 0 },
    // An upload that is neither finished nor cancelled yet; a restart cancels it.
    uploadId: { type: String, default: "" },
    error: { type: String, default: "", maxlength: 300 },
    endedAt: { type: Date, default: null }, // when it became ready, failed or full
    missingSince: { type: Date, default: null }, // no longer in the course folder
  },
  { timestamps: true }
);

module.exports = mongoose.model("VideoCopy", videoCopySchema);
