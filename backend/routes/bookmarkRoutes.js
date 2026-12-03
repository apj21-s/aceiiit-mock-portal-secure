const express = require("express");

const bookmarks = require("../controllers/bookmarkController");
const { requireAuth } = require("../middleware/auth");
const { idempotent } = require("../middleware/idempotency");
const { readLimiter, submissionLimiter, bookmarkWriteLimiter } = require("../middleware/rateLimit");
const { objectIdParam, validate } = require("../middleware/validate");

const { schemas } = bookmarks;
const router = express.Router();
router.param("id", objectIdParam);

// Saving, editing and reviewing are frequent (and an offline queue flushes in bursts), so they
// get their own per-user budget; bulk saves, imports and practice papers use the tighter one.
router.get("/", requireAuth, readLimiter(), validate(schemas.list), bookmarks.listBookmarks);
router.post("/", requireAuth, bookmarkWriteLimiter(), validate(schemas.save), bookmarks.saveBookmark);
router.post("/from-attempt", requireAuth, submissionLimiter(), validate(schemas.fromAttempt), bookmarks.saveFromAttempt);
router.post("/import", requireAuth, submissionLimiter(), validate(schemas.importItems), bookmarks.importBookmarks);
router.post("/bulk", requireAuth, bookmarkWriteLimiter(), validate(schemas.bulk), bookmarks.bulkBookmarks);
// Optional Idempotency-Key: a retried request (lost response, offline queue) is replayed, not
// applied twice.
router.post("/practice", requireAuth, submissionLimiter(), idempotent("bookmark-practice", { required: false }), validate(schemas.practice), bookmarks.practiceBookmarks);
router.patch("/:id", requireAuth, bookmarkWriteLimiter(), validate(schemas.patch), bookmarks.updateBookmark);
router.post("/:id/review", requireAuth, bookmarkWriteLimiter(), idempotent("bookmark-review", { required: false }), validate(schemas.review), bookmarks.reviewBookmark);
router.post("/:id/restore", requireAuth, bookmarkWriteLimiter(), bookmarks.restoreBookmark);
router.delete("/:id", requireAuth, bookmarkWriteLimiter(), bookmarks.deleteBookmark);

module.exports = router;
