const express = require("express");
const rateLimit = require("express-rate-limit");

const { requireAuth } = require("../middleware/auth");
const { readLimiter } = require("../middleware/rateLimit");
const guard = require("../controllers/contentGuardController");

const router = express.Router();

// Signals arrive in small batches; a page can't legitimately send more than a few a minute.
const eventsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => (req.auth && req.auth.userId ? `user:${req.auth.userId}` : `ip:${req.ip}`),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests." },
});

router.get("/context", requireAuth, readLimiter(), guard.getContext);
router.post("/events", requireAuth, eventsLimiter, guard.postEvents);

module.exports = router;
