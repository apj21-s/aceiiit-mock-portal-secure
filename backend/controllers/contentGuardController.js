const { z } = require("zod");

const {
  guardContext,
  recordClientEvents,
  watchList,
  lookupCode,
  revokeAccess,
  restoreAccess,
  AccessActionError,
  MAX_CLIENT_EVENTS,
} = require("../services/contentGuardService");
const { fingerprintHash, clientIpOf } = require("../services/sessionService");
const { CLIENT_EVENT_TYPES } = require("../models/ContentGuardEvent");

/** Watermark details for the signed-in student (name, masked email, code). */
async function getContext(req, res, next) {
  try {
    return res.json(await guardContext(req.auth));
  } catch (err) {
    return next(err);
  }
}

const eventsSchema = z.object({
  events: z
    .array(
      z.object({
        type: z.enum(Array.from(CLIENT_EVENT_TYPES)),
        attemptId: z.string().regex(/^[a-f0-9]{24}$/i).optional().nullable(),
        detail: z.string().max(120).optional(),
      })
    )
    .min(1)
    .max(MAX_CLIENT_EVENTS),
});

/** Browser-reported review-page signals (print, copy, screenshot key, watermark removed...). */
async function postEvents(req, res, next) {
  try {
    const parsed = eventsSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid events", code: "VALIDATION_FAILED" });
    const stored = await recordClientEvents(req.auth, parsed.data.events, {
      ipHash: fingerprintHash(clientIpOf(req)),
      uaHash: fingerprintHash(req.get("user-agent") || ""),
    });
    return res.json({ ok: true, stored });
  } catch (err) {
    return next(err);
  }
}

const watchListSchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Admin: accounts with the strongest leak / sharing signals. */
async function getWatchList(req, res, next) {
  try {
    const { days, limit } = watchListSchema.parse(req.query || {});
    return res.json({ days, users: await watchList({ days, limit }) });
  } catch (err) {
    if (err instanceof z.ZodError) return res.status(400).json({ error: "Invalid filter", code: "VALIDATION_FAILED" });
    return next(err);
  }
}

/** Admin: whose watermark code is this? */
async function getLookup(req, res, next) {
  try {
    const result = await lookupCode(req.query && req.query.code);
    if (!result) return res.status(400).json({ error: "Enter the 8-character code from the watermark, like K7Q2-M9XD.", code: "INVALID_CODE" });
    if (!result.user) return res.status(404).json({ error: "No account has this watermark code.", code: result.code });
    return res.json(result);
  } catch (err) {
    return next(err);
  }
}

const revokeSchema = z.object({ reason: z.string().trim().min(3, "Give a short reason (it goes in the audit log).").max(300) });

/** Admin: revoke a student's paid access (remembers what was switched off for Restore). */
async function postRevoke(req, res, next) {
  try {
    const parsed = revokeSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message, code: "VALIDATION_FAILED" });
    return res.json(await revokeAccess({ adminId: req.auth.userId, userId: req.params.id, reason: parsed.data.reason }));
  } catch (err) {
    if (err instanceof AccessActionError) return res.status(err.status).json({ error: err.message, code: err.code });
    return next(err);
  }
}

/** Admin: undo postRevoke exactly. */
async function postRestore(req, res, next) {
  try {
    return res.json(await restoreAccess({ adminId: req.auth.userId, userId: req.params.id }));
  } catch (err) {
    if (err instanceof AccessActionError) return res.status(err.status).json({ error: err.message, code: err.code });
    return next(err);
  }
}

module.exports = { getContext, postEvents, getWatchList, getLookup, postRevoke, postRestore };
