// Display-name change rules. The name is the student's identity, so changes are validated
// and rate-limited on the server (the UI only mirrors these rules).
// \p{M} is allowed alongside \p{L} so combining vowel signs in Indic scripts are accepted.

const NAME_CHANGE_LIMIT = 3;
const NAME_CHANGE_COOLDOWN_MS = 72 * 60 * 60 * 1000;
const NAME_HISTORY_CAP = 10;
const NAME_MIN = 2;
const NAME_MAX = 60;

// Letters in any script, plus spaces, dot, apostrophe (straight or curly) and hyphen.
const ALLOWED = /^[\p{L}\p{M} .'’-]+$/u;
const LETTER = /\p{L}/gu;

/** Returns { ok: true, name } or { ok: false, error }. */
function validateDisplayName(raw) {
  if (typeof raw !== "string") return { ok: false, error: "Enter your name." };
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, error: "Enter your name." };
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return { ok: false, error: `Your name must be ${NAME_MIN} to ${NAME_MAX} characters long.` };
  }
  if (!ALLOWED.test(name)) {
    return { ok: false, error: "Use letters, spaces, dots, apostrophes and hyphens only." };
  }
  if ((name.match(LETTER) || []).length < 2) {
    return { ok: false, error: "Your name must contain at least 2 letters." };
  }
  return { ok: true, name };
}

/** Client-facing counters. Admins are not limited (null = unlimited). */
function nameChangeState(user, now = Date.now()) {
  if (!user || user.role === "admin") return { nameChangesLeft: null, nextNameChangeAt: null };
  const left = Math.max(0, NAME_CHANGE_LIMIT - Number(user.nameChangeCount || 0));
  const last = user.nameChangedAt ? new Date(user.nameChangedAt).getTime() : 0;
  const next = last && left > 0 && last + NAME_CHANGE_COOLDOWN_MS > now ? new Date(last + NAME_CHANGE_COOLDOWN_MS) : null;
  return { nameChangesLeft: left, nextNameChangeAt: next ? next.toISOString() : null };
}

module.exports = {
  NAME_CHANGE_LIMIT,
  NAME_CHANGE_COOLDOWN_MS,
  NAME_HISTORY_CAP,
  validateDisplayName,
  nameChangeState,
};
