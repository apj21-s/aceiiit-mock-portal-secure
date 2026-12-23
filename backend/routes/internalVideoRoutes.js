const express = require("express");
const { z } = require("zod");

const { videoSettings } = require("../config/env");
const { admitPiece, refundPiece } = require("../services/recordingPlayService");
const { secretsMatch } = require("../utils/crypto");

// The Worker that streams class videos from R2 (services/videoCopyService.js) asks here before
// every piece. Authenticated by its own secret, VIDEO_WORKER_SECRET. Not behind the limiter of
// internalRoutes: these requests are every student's, not one visitor's; recordingPlayService
// limits each student.
const router = express.Router();

router.use((req, res, next) => {
  const video = videoSettings();
  if (!video) return next("router"); // videos play from Drive: there is nothing here
  res.set("Cache-Control", "no-store");
  const [, provided] = /^Bearer (.+)$/.exec(req.get("authorization") || "") || [];
  if (!provided || !secretsMatch(provided, video.secret)) {
    return res.status(401).json({ error: "Unauthorized internal access", code: "UNAUTHORIZED" });
  }
  return next();
});

// play and ticket come from the browser as they are: a malformed one is refused like a wrong one.
const admitSchema = z.object({
  fileId: z.string().regex(/^[A-Za-z0-9_-]{10,120}$/),
  version: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  play: z.string().max(100).catch(""),
  ticket: z.string().max(200).catch(""),
  start: z.number().int().min(0),
  bytes: z.number().int().positive(),
  more: z.boolean().default(false),
});
const refundSchema = z.object({ receipt: z.string().min(1).max(100), unsent: z.number().int().min(0) });

function parse(schema, req, res) {
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) res.status(400).json({ error: "Invalid request", code: "INVALID_BODY" });
  return parsed.data;
}

router.post("/admit", async (req, res, next) => {
  const input = parse(admitSchema, req, res);
  if (!input) return undefined;
  try {
    return res.json({ ok: true, ...(await admitPiece(input)) });
  } catch (err) {
    return next(err);
  }
});

router.post("/refund", (req, res) => {
  const input = parse(refundSchema, req, res);
  if (!input) return undefined;
  refundPiece(input.receipt, input.unsent);
  return res.status(204).end();
});

module.exports = router;
