const pino = require("pino");

// Structured JSON logging. Secrets in headers/bodies are redacted before they are written.
const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-internal-api-secret"]',
  'req.headers["x-exam-token"]',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  "*.password",
  "*.passwordHash",
  "*.token",
  "*.refreshToken",
  "*.apiKey",
  "*.secret",
];

const logger = pino({
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  base: { service: "aceiiit-portal" },
  timestamp: pino.stdTimeFunctions.isoTime,
});

/**
 * A safe summary of a (often third-party) error for logs. Google API errors carry the
 * request config, including the Authorization header, so never log the raw object.
 */
function errorSummary(err) {
  if (!err) return undefined;
  return {
    message: String(err.message || err),
    code: err.code,
    status: err.status || (err.response && err.response.status),
  };
}

// Query parameters whose values are credentials: one-time email-link tokens, OAuth codes/state
// and identity tokens. Their values never reach logs; every other parameter is kept as sent.
const SENSITIVE_QUERY_PARAMS = new Set(["token", "code", "state", "credential", "id_token", "access_token", "refresh_token"]);

/**
 * Returns the URL with the values of sensitive query parameters replaced by [REDACTED].
 * The path and all other parameters are left byte-for-byte unchanged.
 */
function redactUrl(url) {
  const raw = String(url == null ? "" : url);
  const q = raw.indexOf("?");
  if (q === -1) return raw;
  const query = raw.slice(q + 1);
  const redacted = query.split("&").map((pair) => {
    const eq = pair.indexOf("=");
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "));
    } catch (_err) {
      // Malformed escape: match on the raw key.
    }
    key = key.trim().toLowerCase().replace(/\[\]$/, "");
    if (eq === -1 || !SENSITIVE_QUERY_PARAMS.has(key)) return pair;
    return `${rawKey}=[REDACTED]`;
  });
  return `${raw.slice(0, q)}?${redacted.join("&")}`;
}

module.exports = { logger, REDACT_PATHS, SENSITIVE_QUERY_PARAMS, errorSummary, redactUrl };
