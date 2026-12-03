const express = require("express");

const { requireAuth } = require("../middleware/auth");
const { authLimiter, readLimiter } = require("../middleware/rateLimit");
const { exportMyData, deleteMyAccount, changeMyName } = require("../controllers/accountController");

const router = express.Router();

router.get("/export", requireAuth, readLimiter(), exportMyData);
router.delete("/", authLimiter(), requireAuth, deleteMyAccount);
// CSRF is enforced app-wide for every mutating /api request (middleware/csrf.js).
router.patch("/name", authLimiter(), requireAuth, changeMyName);

module.exports = router;
