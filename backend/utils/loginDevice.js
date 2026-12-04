const crypto = require("crypto");
const net = require("net");

// Login throttling helpers.
//
// Failed logins are counted per email + client, never per account alone, so somebody who
// only knows a student's email can't lock the student out:
//  - clientIp(): the caller's address. Public requests reach Render through Cloudflare,
//    which sets CF-Connecting-IP and rejects requests that try to supply it themselves.
//    Without that header (local runs, tests) Express's req.ip is used.
//  - A "known device" cookie, set after any successful sign-in, marks a browser that has
//    signed in to that email before. Its failures are counted for that browser only, and
//    the per-email ceiling (brute-force protection across many addresses) does not apply.

const DEVICE_COOKIE = "aceiiit_login_device";
const DEVICE_COOKIE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

function normalizeLoginEmail(value) {
  return String(value || "").toLowerCase().trim();
}

function clientIp(req) {
  const cf = String(req.get("cf-connecting-ip") || "").trim();
  if (cf && net.isIP(cf)) return cf;
  return req.ip;
}

function deviceKey() {
  // Derived from JWT_SECRET so no new secret is needed; rotating JWT_SECRET forgets devices.
  return crypto.createHmac("sha256", String(process.env.JWT_SECRET || "")).update("login-device-cookie-v1").digest();
}

function signDevice(email, nonce) {
  return crypto.createHmac("sha256", deviceKey()).update(`${normalizeLoginEmail(email)}|${nonce}`).digest("base64url");
}

function deviceCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/auth",
    maxAge: DEVICE_COOKIE_MAX_AGE_MS,
  };
}

/** Marks this browser as one that has signed in to `email`. */
function setKnownDeviceCookie(res, email) {
  const normalized = normalizeLoginEmail(email);
  if (!normalized) return;
  const nonce = crypto.randomBytes(16).toString("base64url");
  res.cookie(DEVICE_COOKIE, `${nonce}.${signDevice(normalized, nonce)}`, deviceCookieOptions());
}

/** The device id when the request carries a valid known-device cookie for `email`, else null. */
function knownDeviceId(req, email) {
  const normalized = normalizeLoginEmail(email);
  const raw = req.cookies && req.cookies[DEVICE_COOKIE];
  if (!normalized || typeof raw !== "string" || raw.length > 200) return null;
  const [nonce, sig] = raw.split(".");
  if (!nonce || !sig) return null;
  const expected = Buffer.from(signDevice(normalized, nonce));
  const provided = Buffer.from(sig);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return null;
  return nonce;
}

module.exports = { DEVICE_COOKIE, normalizeLoginEmail, clientIp, setKnownDeviceCookie, knownDeviceId };
