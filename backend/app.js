const path = require("path");

const compression = require("compression");
const cors = require("cors");
const express = require("express");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const crypto = require("crypto");
const pinoHttp = require("pino-http");

const { ensureCsrfCookie, requireCsrf } = require("./middleware/csrf");
const { requireDbReady } = require("./middleware/dbReady");
const { errorHandler, notFound } = require("./middleware/error");
const { requestTimeout } = require("./middleware/timeout");
const { logger, redactUrl } = require("./utils/logger");
const { getDbStatus } = require("./config/db");
const { videoSettings } = require("./config/env");

// Builds the Express application without listening or starting background jobs.
// server.js owns process lifecycle; tests import this module directly.
function createApp() {
  const app = express();

  // Post-exam interpretation reacts to "attempt finalized" events (decoupled from exam code).
  require("./services/aiInterpretationService").registerEventHandlers();

  app.set("trust proxy", 1);
  const video = videoSettings();

  app.use(
    helmet({
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
      // Google's sign-in button checks which site it is on from the Referer. Helmet's default
      // (no-referrer) hides it, and Google then refuses with "origin is not allowed". Other
      // sites still only ever see our origin, never a path.
      referrerPolicy: { policy: "strict-origin-when-cross-origin" },
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          "script-src": ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://accounts.google.com", "https://appleid.cdn-apple.com"],
          "style-src": ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com", "https://accounts.google.com"],
          "font-src": ["'self'", "https://fonts.gstatic.com", "https://cdn.jsdelivr.net", "data:"],
          "img-src": ["'self'", "data:", "https:", "blob:"],
          // www.googleapis.com: admins upload study materials straight from the browser into the
          // connected Google Drive (a resumable session the server opened).
          "connect-src": ["'self'", "https://accounts.google.com", "https://oauth2.googleapis.com", "https://appleid.apple.com", "https://www.googleapis.com"],
          "frame-src": ["'self'", "https://accounts.google.com", "https://appleid.apple.com"],
          // Class videos, once they play from R2 through the Worker.
          ...(video ? { "media-src": ["'self'", video.url] } : {}),
        },
      },
      // Avoid blocking KaTeX/font/images in some browsers.
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(compression());
  app.use(cookieParser());
  // A bulk question import can carry up to 500 questions with LaTeX, and a bookmark import a
  // student's saved questions; everything else stays small.
  const jsonSmall = express.json({ limit: "256kb" });
  const jsonImport = express.json({ limit: "4mb" });
  const LARGE_BODY_PATHS = new Set(["/api/admin/questions/import/commit", "/api/bookmarks/import"]);
  app.use((req, res, next) => (LARGE_BODY_PATHS.has(req.path) ? jsonImport : jsonSmall)(req, res, next));
  app.use(express.urlencoded({ extended: false }));
  // Request IDs: honour a well-formed incoming X-Request-Id (from a proxy), else generate one.
  app.use(pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = String(req.headers["x-request-id"] || "");
      const id = /^[A-Za-z0-9._-]{8,128}$/.test(incoming) ? incoming : crypto.randomUUID();
      res.setHeader("X-Request-Id", id);
      return id;
    },
    customLogLevel(_req, res, err) {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
    autoLogging: { ignore: (req) => req.url === "/health" || req.url.startsWith("/vendor/") || /\.(js|css|svg|png|jpe?g|woff2?|ico)(\?|$)/.test(req.url) },
    serializers: {
      // Email-link tokens and OAuth codes travel in query strings: never log their values.
      req: (req) => ({ id: req.id, method: req.method, url: redactUrl(req.url) }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
  }));
  app.use(requestTimeout(process.env.REQUEST_TIMEOUT_MS || 15000));
  app.use(ensureCsrfCookie);

  // Serve KaTeX locally (no CDN dependency; works even with restricted networks).
  app.use("/vendor/katex", express.static(path.join(__dirname, "node_modules", "katex", "dist")));

  const corsOrigin = String(process.env.CORS_ORIGIN || "").trim();
  if (corsOrigin) {
    app.use(
      cors({
        origin: corsOrigin.split(",").map((s) => s.trim()).filter(Boolean),
        credentials: true,
      })
    );
  }

  // Liveness: the process is up. No dependencies, no secrets.
  function healthHandler(_req, res) {
    res.set("Cache-Control", "no-store");
    res.json({ status: "ok", uptime: Math.round(process.uptime()), timestamp: Date.now() });
  }

  // The detailed readiness body (DB state, job ages, queue sizes, AI breaker) is shown only to
  // a request carrying X-Ready-Token equal to READY_DETAILS_TOKEN. Unset: never shown.
  function readyDetailsAllowed(req) {
    const expected = String(process.env.READY_DETAILS_TOKEN || "").trim();
    if (!expected) return false;
    const provided = String(req.get("x-ready-token") || "");
    // Hash both sides so the comparison is constant-time and length-safe.
    const a = crypto.createHash("sha256").update(provided).digest();
    const b = crypto.createHash("sha256").update(expected).digest();
    return crypto.timingSafeEqual(a, b);
  }

  // Readiness: can this instance serve traffic? 200 {status:"ready"} or 503 {status:"not_ready"}.
  function readyHandler(req, res) {
    const db = getDbStatus();
    const jobs = {};
    const jobAge = (worker) => (worker && worker.lastRunAt ? Math.round((Date.now() - new Date(worker.lastRunAt).getTime()) / 1000) : null);
    try {
      jobs.reminders = { lastRunSecondsAgo: jobAge(require("./services/reminderService").reminderService) };
      jobs.attemptSweeper = { lastRunSecondsAgo: jobAge(require("./services/attemptSweeper").attemptSweeper) };
      const ai = require("./services/aiInterpretationService");
      jobs.aiInterpretation = { lastRunSecondsAgo: jobAge(ai.interpretationWorker), breaker: ai.breakerState() };
    } catch (_err) {
      // Job modules unavailable: report what we have.
    }
    const attemptRoutes = require("./routes/attemptRoutes");
    const queue = attemptRoutes.attemptQueue ? attemptRoutes.attemptQueue.getStats() : null;
    const ready = db.ready;
    res.set("Cache-Control", "no-store");
    const status = ready ? "ready" : "not_ready";
    if (!readyDetailsAllowed(req)) return res.status(ready ? 200 : 503).json({ status });
    res.status(ready ? 200 : 503).json({
      status,
      db: { ready: db.ready, readyState: db.readyState },
      jobs,
      attemptQueue: queue ? { active: queue.activeCount, queued: queue.queued, max: queue.maxQueueSize } : null,
    });
  }

  app.get("/health", healthHandler);
  app.get("/api/health", healthHandler);
  app.get("/ready", readyHandler);
  // Every state-changing /api request must carry a valid CSRF header (see middleware/csrf.js).
  app.use("/api", requireCsrf);
  app.use("/api/upload-image", require("./routes/uploadRoutes"));

  app.use("/api", requireDbReady);
  app.use("/api/auth", require("./routes/authRoutes"));
  app.use("/api/account", require("./routes/accountRoutes"));
  app.use("/api/tests", require("./routes/testRoutes"));
  app.use("/api", require("./routes/attemptRoutes"));
  app.use("/api/reminders", require("./routes/reminderRoutes"));
  app.use("/api/bookmarks", require("./routes/bookmarkRoutes"));
  app.use("/api/admin", require("./routes/adminRoutes"));
  app.use("/api/calendar", require("./routes/calendarRoutes"));
  app.use("/api/materials", require("./routes/materialRoutes"));
  app.use("/api/mentor", require("./routes/mentorRoutes"));
  app.use("/api/whats-new", require("./routes/whatsNewRoutes"));
  app.use("/api/questions", require("./routes/questionRoutes"));
  app.use("/api/content-guard", require("./routes/contentGuardRoutes"));
  app.use("/api/internal/video", require("./routes/internalVideoRoutes"));
  app.use("/api/internal", require("./routes/internalRoutes"));

  // Only backend/public is web-served. The repo root and backend source are never exposed.
  const publicRoot = path.join(__dirname, "public");
  app.use(express.static(publicRoot, {
    etag: false,
    maxAge: 0,
    index: "index.html",
    setHeaders: (res) => {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    },
  }));
  // SPA fallback: the portal routes by hash (/#dashboard), so only a typed single-segment path
  // that names a real portal view (/dashboard, /login/) gets index.html. Any other extension-less
  // GET outside /api (/kuchbhi, /dashboard/unknown) gets the branded 404 page with a real 404
  // status; missing files and unknown API paths still fall through to the JSON 404.
  const SPA_VIEWS = new Set([
    "account", "activate", "admin", "admin-activity", "calendar", "chat", "dashboard", "exams",
    "forgot-password", "history", "instructions", "login", "packages", "progress",
    "reset-password", "resources", "results", "test", "updates",
  ]);
  app.get(/^\/(?!api(?:\/|$))[^.]*$/, (req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    const match = /^\/([^/]+)\/?$/.exec(req.path);
    if (match && SPA_VIEWS.has(match[1].toLowerCase())) return res.sendFile(path.join(publicRoot, "index.html"));
    res.status(404).sendFile(path.join(publicRoot, "404.html"));
  });

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
