const AppConfig = require("../models/AppConfig");
const Test = require("../models/Test");

// Private practice papers (custom practice, mistake practice, bookmark practice) share these
// rules: SUPR first, minutes split by question count, and the free-account paper limit.

// Untimed papers show no countdown, but the server still closes them at this cap.
const UNTIMED_PRACTICE_MINUTES = 300;
// Default free-account allowance; admins change it in Studio → Practice bank (AppConfig.practice).
const FREE_PRACTICE_LIMIT = 1;

const PRACTICE_LIMIT_ERROR = { error: "You've used the practice sessions included with a free account. Buy the test series for unlimited practice.", code: "PRACTICE_LIMIT" };

function shuffleInPlace(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

const sectionOf = (question) => (question.section === "REAP" ? "REAP" : "SUPR");

/**
 * Splits a paper's minutes between its sections by question count. A section with no
 * questions gets 0 (the session then skips it); each present section gets at least a minute.
 */
function splitPracticeMinutes(totalMinutes, counts) {
  if (!counts.SUPR) return { SUPR: 0, REAP: totalMinutes };
  if (!counts.REAP) return { SUPR: totalMinutes, REAP: 0 };
  const total = Math.max(2, totalMinutes);
  const supr = Math.min(total - 1, Math.max(1, Math.round((total * counts.SUPR) / (counts.SUPR + counts.REAP))));
  return { SUPR: supr, REAP: total - supr };
}

function practiceTestView(test) {
  return {
    id: String(test._id),
    title: test.title,
    subtitle: test.subtitle,
    series: test.series,
    isPractice: true,
    isFree: true,
    status: "live",
    untimed: Boolean(test.untimed),
    createdBy: String(test.ownerUserId),
    questionIds: [],
    questionCount: Array.isArray(test.questionIds) ? test.questionIds.length : 0,
    sectionDurations: test.sectionDurations,
    durationMinutes: test.durationMinutes,
    createdAt: test.createdAt,
  };
}

/** Saves a private practice paper: SUPR first, then REAP, minutes split by question count. */
async function createPracticePaper(ownerUserId, selected, label, timerMinutes) {
  selected.sort((a, b) => (sectionOf(a) === sectionOf(b) ? 0 : sectionOf(a) === "SUPR" ? -1 : 1));
  const counts = { SUPR: 0, REAP: 0 };
  selected.forEach((q) => { counts[sectionOf(q)] += 1; });
  const untimed = timerMinutes === 0;
  const totalMinutes = untimed ? UNTIMED_PRACTICE_MINUTES : timerMinutes;
  const sectionDurations = splitPracticeMinutes(totalMinutes, counts);
  const questionWord = selected.length === 1 ? "Question" : "Questions";
  return Test.create({
    title: `Practice: ${label}`.slice(0, 120),
    subtitle: `${selected.length} ${questionWord} • ${untimed ? "Untimed" : `${totalMinutes} Mins`}`,
    series: "Practice",
    type: "practice",
    isFree: true,
    isPractice: true,
    status: "practice",
    untimed,
    ownerUserId,
    sectionDurations,
    durationMinutes: sectionDurations.SUPR + sectionDurations.REAP,
    questionIds: selected.map((q) => q._id),
  });
}

/** How many practice papers (of any kind) a free account may create in total. */
async function getFreePracticeLimit() {
  const config = await AppConfig.findOne({ key: "global" }).select("practice").lean();
  const value = config && config.practice ? Number(config.practice.freeSessionLimit) : NaN;
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : FREE_PRACTICE_LIMIT;
}

/** Practice papers this user has created so far (deleted ones still count). */
function practicePapersUsed(userId) {
  return Test.countDocuments({ ownerUserId: userId, status: "practice" });
}

/** Free accounts get getFreePracticeLimit() practice papers in total (of any kind). */
async function freePracticeLimitReached(req, isAdmin, entitledSeasonIds) {
  if (isAdmin || entitledSeasonIds.size > 0) return false;
  const [used, limit] = await Promise.all([practicePapersUsed(req.auth.userId), getFreePracticeLimit()]);
  return used >= limit;
}

module.exports = {
  UNTIMED_PRACTICE_MINUTES,
  FREE_PRACTICE_LIMIT,
  PRACTICE_LIMIT_ERROR,
  shuffleInPlace,
  sectionOf,
  splitPracticeMinutes,
  practiceTestView,
  createPracticePaper,
  freePracticeLimitReached,
  getFreePracticeLimit,
  practicePapersUsed,
};
