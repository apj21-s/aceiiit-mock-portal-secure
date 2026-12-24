const { z } = require("zod");

// Boot-time environment validation. Production fails fast on any missing or weak
// security-critical setting; development and test stay lenient so local work is easy.

const MIN_SECRET_LENGTH = 32;
const DEFAULT_VIDEO_STORAGE_GB = 9.5; // R2's free plan ends at 10

function isTruthy(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

const httpsUrl = z
  .string()
  .url("must be a valid URL")
  .refine((value) => value.startsWith("https://"), "must use https:// in production");

const productionSchema = z
  .object({
    JWT_SECRET: z.string().min(MIN_SECRET_LENGTH, `must be at least ${MIN_SECRET_LENGTH} characters`),
    MONGODB_URI: z.string().min(1, "is required"),
    GOOGLE_CLIENT_ID: z.string().min(1, "is required"),
    APPLE_CLIENT_ID: z.string().optional(),
    INTERNAL_API_SECRET: z.string().min(MIN_SECRET_LENGTH, `must be at least ${MIN_SECRET_LENGTH} characters`),
    PORTAL_BASE_URL: httpsUrl,
    CALENDAR_TOKEN_KEY: z.string().min(MIN_SECRET_LENGTH, `must be at least ${MIN_SECRET_LENGTH} characters`),
    RESEND_API_KEY: z.string().optional(),
    BREVO_API_KEY: z.string().optional(),
    ALLOW_INSECURE_DEV_AUTH: z.string().optional(),
    // "true" demotes admins whose email is not in ADMIN_EMAILS (see adminEmailsStrictStatus).
    // Any other value, or unset, keeps admin roles sticky (the default).
    ADMIN_EMAILS_STRICT: z.string().optional(),
  })
  .passthrough()
  .superRefine((env, ctx) => {
    if (isTruthy(env.ALLOW_INSECURE_DEV_AUTH)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ALLOW_INSECURE_DEV_AUTH"],
        message: "must not be enabled in production",
      });
    }
    if (!String(env.RESEND_API_KEY || "").trim() && !String(env.BREVO_API_KEY || "").trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RESEND_API_KEY"],
        message: "an email provider key (RESEND_API_KEY or BREVO_API_KEY) is required",
      });
    }
  });

/**
 * Class videos on Cloudflare R2 behind a Worker (services/videoCopyService.js): { url, secret,
 * cookieDomain, maxBytes }, or null while they stay on Google Drive. Throws if it's half set.
 */
function videoSettings(env = process.env) {
  const value = (name) => String(env[name] || "").trim();
  const url = value("VIDEO_WORKER_URL");
  const secret = value("VIDEO_WORKER_SECRET");
  if (!url && !secret) return null;
  if (!url || !secret) throw new Error("VIDEO_WORKER_URL and VIDEO_WORKER_SECRET must be set together");
  const worker = URL.canParse(url) ? new URL(url) : null;
  if (!worker || worker.origin !== url) throw new Error("VIDEO_WORKER_URL must look like https://class.example.com, with nothing after the domain");
  if (secret.length < MIN_SECRET_LENGTH) throw new Error(`VIDEO_WORKER_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  const cookieDomain = value("VIDEO_COOKIE_DOMAIN").toLowerCase();
  if (cookieDomain && !/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cookieDomain)) throw new Error("VIDEO_COOKIE_DOMAIN must be a domain like .example.com");
  if (isProduction(env)) {
    if (worker.protocol !== "https:") throw new Error("VIDEO_WORKER_URL must use https:// in production");
    // The portal sets the cookie, the Worker must receive it: otherwise no video would ever play.
    const portalHost = URL.canParse(value("PORTAL_BASE_URL")) ? new URL(value("PORTAL_BASE_URL")).hostname : "";
    const reached = cookieDomain ? `.${worker.hostname}`.endsWith(`.${cookieDomain.replace(/^\./, "")}`) : worker.hostname === portalHost;
    if (!reached) throw new Error("VIDEO_COOKIE_DOMAIN must cover the domain in VIDEO_WORKER_URL");
  }
  const storageGb = Number(value("VIDEO_STORAGE_GB") || DEFAULT_VIDEO_STORAGE_GB);
  if (!(storageGb > 0)) throw new Error("VIDEO_STORAGE_GB must be a number above 0");
  return { url, secret, cookieDomain, maxBytes: Math.floor(storageGb * 1e9) };
}

/**
 * The OAuth client that connects the admin's Google Drive: { id, secret }, or null while it isn't
 * set. It must belong to its own Google project (DEPLOYMENT.md, "Study materials"): full Drive
 * access on the sign-in project would put that project's Google verification at risk.
 */
function driveClient(env = process.env) {
  const id = String(env.GOOGLE_DRIVE_CLIENT_ID || "").trim();
  const secret = String(env.GOOGLE_DRIVE_CLIENT_SECRET || "").trim();
  if (!id && !secret) return null;
  if (!id || !secret) throw new Error("GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET must be set together");
  // A client id starts with its project's number.
  const project = (clientId) => String(clientId || "").trim().split("-")[0];
  if (project(id) === project(env.GOOGLE_CLIENT_ID)) throw new Error("GOOGLE_DRIVE_CLIENT_ID must come from a different Google project than GOOGLE_CLIENT_ID");
  return { id, secret };
}

function formatIssues(error) {
  return error.issues.map((issue) => `${issue.path.join(".") || "env"} ${issue.message}`).join("; ");
}

/**
 * Validates the environment. Throws in production when the configuration is unsafe.
 * In non-production environments it only enforces the minimum needed to run.
 */
function validateEnv(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "development").trim();
  if (nodeEnv === "production") {
    const result = productionSchema.safeParse(env);
    if (!result.success) {
      throw new Error(`Invalid production environment: ${formatIssues(result.error)}`);
    }
    videoSettings(env);
    driveClient(env);
    return { nodeEnv, insecureDevAuth: false };
  }

  if (!String(env.JWT_SECRET || "").trim()) {
    throw new Error("JWT_SECRET is required (set it in backend/.env)");
  }
  videoSettings(env);
  driveClient(env);
  return { nodeEnv, insecureDevAuth: isTruthy(env.ALLOW_INSECURE_DEV_AUTH) };
}

/** Dev-only mock OAuth is allowed only when explicitly enabled outside production. */
function isInsecureDevAuthAllowed(env = process.env) {
  return isTruthy(env.ALLOW_INSECURE_DEV_AUTH) && String(env.NODE_ENV || "").trim() !== "production";
}

function isProduction(env = process.env) {
  return String(env.NODE_ENV || "").trim() === "production";
}

// Deliberately simple: one "@", no spaces, commas or semicolons, and a dot in the domain.
const ADMIN_EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/**
 * Whether ADMIN_EMAILS_STRICT demotion is in force. It is only when the flag is "true" AND
 * ADMIN_EMAILS parses (the same way isAdminEmail parses it: comma-separated, trimmed,
 * lower-cased) to at least one entry with every entry a plausible email. An empty or
 * malformed list never demotes anyone (fail safe), so a bad deploy can't lock out every admin.
 */
function adminEmailsStrictStatus(env = process.env) {
  const flag = String(env.ADMIN_EMAILS_STRICT || "").trim().toLowerCase();
  const strict = flag === "true";
  const unrecognized = flag !== "" && flag !== "true" && flag !== "false";
  const entries = String(env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean);
  if (!strict) return { strict, active: false, unrecognized, adminCount: entries.length, reason: null };
  if (!entries.length) return { strict, active: false, unrecognized, adminCount: 0, reason: "ADMIN_EMAILS is empty" };
  if (!entries.every((entry) => ADMIN_EMAIL_PATTERN.test(entry))) {
    return { strict, active: false, unrecognized, adminCount: entries.length, reason: "ADMIN_EMAILS has an entry that is not an email address" };
  }
  return { strict, active: true, unrecognized, adminCount: entries.length, reason: null };
}

module.exports = { validateEnv, videoSettings, driveClient, isInsecureDevAuthAllowed, isProduction, adminEmailsStrictStatus, MIN_SECRET_LENGTH };
