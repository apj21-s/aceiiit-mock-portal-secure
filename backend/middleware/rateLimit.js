const rateLimit = require("express-rate-limit");

const { clientIp, knownDeviceId, normalizeLoginEmail } = require("../utils/loginDevice");

function authLimiter() {
  return rateLimit({
    windowMs: 10 * 60 * 1000,
    // Per-IP ceiling. Kept generous for shared campus IPs (200-250 students); per-account
    // brute force is handled by loginAccountLimiter + the DB lockout in authController.
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many authentication requests. Please try again later." },
  });
}

// Authenticated routes are limited per user, not per IP: hundreds of students commonly
// share one campus NAT address. Unauthenticated routes fall back to the client IP.
function userOrIpKey(req) {
  return req.auth && req.auth.userId ? `user:${req.auth.userId}` : `ip:${req.ip}`;
}

function submissionLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    keyGenerator: userOrIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many submission requests. Please wait a moment." },
  });
}

function readLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 500,
    keyGenerator: userOrIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests. Please slow down slightly." },
  });
}

// Question-wise review (answers + solutions). Normal reading is a "Load more" click every few
// seconds; a script pulling a whole paper fires many pages at once. Per user, like readLimiter.
// /result/:id is only limited when it asks for the review (?includeReview=1).
function reviewLimiter() {
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    max: Number(process.env.REVIEW_PAGES_PER_MINUTE || 30),
    keyGenerator: userOrIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "You're loading questions very fast. Please wait a minute.", code: "REVIEW_RATE_LIMITED" },
    handler: (req, res, _next, options) => {
      if (req.auth && req.auth.userId) {
        const { recordEvent } = require("../services/contentGuardService");
        recordEvent(req.auth.userId, "review_limited", { attemptId: req.params && req.params.id, detail: "burst" }).catch(() => {});
      }
      res.status(options.statusCode).json(options.message);
    },
  });
  return function reviewOnly(req, res, next) {
    const isReview = req.path.endsWith("/questions") || String((req.query && req.query.includeReview) || "") === "1";
    return isReview ? limiter(req, res, next) : next();
  };
}

// Bookmark saves/edits/reviews: frequent single clicks, plus bursts when an offline queue flushes.
function bookmarkWriteLimiter() {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 240,
    keyGenerator: userOrIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many bookmark changes. Please wait a moment." },
  });
}

function activationLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: (req) => {
      const email = req.body && req.body.email ? String(req.body.email).toLowerCase().trim() : "";
      return email ? `${req.ip}_${email}` : req.ip;
    },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many account activation requests for this email. Please wait a few minutes before trying again." },
  });
}

function passwordResetLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: (req) => {
      const email = req.body && req.body.email ? String(req.body.email).toLowerCase().trim() : "";
      return email ? `${req.ip}_${email}` : req.ip;
    },
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many password reset requests for this email. Please wait a few minutes before trying again." },
  });
}

const LOGIN_LOCKED_MESSAGE = "Too many login attempts for this account. Please wait 15 minutes or reset your password.";

function loginEmail(req) {
  return normalizeLoginEmail(req.body && req.body.email);
}

// One failure bucket per email + browser: a known device (it signed in to this email before)
// counts on its own, anything else per email + client IP. Somebody else failing against the
// same email from another address or browser can't use up the owner's attempts.
function loginBucketKey(req) {
  const email = loginEmail(req);
  if (!email) return `ip:${clientIp(req)}`;
  const device = knownDeviceId(req, email);
  return device ? `email:${email}|device:${device}` : `email:${email}|ip:${clientIp(req)}`;
}

// Counts only failed logins, for existing and non-existent accounts alike, so the 429
// response can't be used to tell whether an account exists.
function loginAccountLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    skipSuccessfulRequests: true,
    keyGenerator: loginBucketKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: LOGIN_LOCKED_MESSAGE },
  });
}

// Brute-force ceiling across every address for one email. A browser that has signed in to the
// email before is exempt (and still limited by its own bucket above), so the owner keeps
// access even while somebody hammers the email from many addresses.
const LOGIN_EMAIL_CEILING = 20;

function loginEmailCeilingLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: LOGIN_EMAIL_CEILING,
    skipSuccessfulRequests: true,
    skip: (req) => {
      const email = loginEmail(req);
      return !email || Boolean(knownDeviceId(req, email));
    },
    keyGenerator: (req) => `email:${loginEmail(req)}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: LOGIN_LOCKED_MESSAGE },
  });
}

module.exports = { reviewLimiter, authLimiter, loginAccountLimiter, loginEmailCeilingLimiter, LOGIN_EMAIL_CEILING, submissionLimiter, readLimiter, bookmarkWriteLimiter, activationLimiter, passwordResetLimiter };
