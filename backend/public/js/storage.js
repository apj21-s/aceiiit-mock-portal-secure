(function () {
  window.AceIIIT = window.AceIIIT || {};

  var LOCAL_DB_KEY = "ugee.portal.db.v1";
  var SESSION_KEY = "ugee.portal.session.v1";

  var state = {
    db: {
      settings: {
        brandName: "AceIIIT",
        seriesName: "UGEE 2026",
      },
      tests: [],
      questions: [],
      questionCache: {},
      attempts: [],
      adminSnapshot: null,
      reminders: [],
      appConfig: {
        ugeeExamDate: null,
        featuredTestId: "",
        noticeTitle: "",
        noticeBody: "",
      },
      bookmarks: {},
    },
    // Auth is an httpOnly cookie set by the server; the browser only caches the user profile.
    session: {
      user: null,
    },
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
  }

  function loadJson(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key) || "null") || fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function saveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function loadState() {
    state.db = Object.assign(state.db, loadJson(LOCAL_DB_KEY, {}));
    state.db.settings = Object.assign(
      {
        brandName: "AceIIIT",
        seriesName: "UGEE 2026",
      },
      state.db.settings || {}
    );
    state.db.questionCache = state.db.questionCache || {};
    state.db.reminders = Array.isArray(state.db.reminders) ? state.db.reminders : [];
    state.db.appConfig = Object.assign({ ugeeExamDate: null, featuredTestId: "", noticeTitle: "", noticeBody: "" }, state.db.appConfig || {});
    state.db.bookmarks = state.db.bookmarks || {};
    state.db.bookmarksMigrated = state.db.bookmarksMigrated || {};
    // Study materials now live in Google Drive and are fetched per folder; drop old caches.
    delete state.db.studyMaterials;
    delete state.db.legacyStudyMaterials;
    // Drop client-only practice papers and attempts from older builds (practice is server-built now).
    state.db.tests = (state.db.tests || []).filter(function (t) { return !(t && String(t.id || "").indexOf("practice_") === 0); });
    state.db.attempts = (state.db.attempts || []).filter(function (a) {
      if (!a) return false;
      if (String(a.testId || "").indexOf("practice_") === 0) return false;
      // In-progress attempts must mirror a server session.
      return a.status !== "in_progress" || !!a.sessionId;
    });
    var storedSession = loadJson(SESSION_KEY, {}) || {};
    // Drop any bearer token persisted by older builds; sessions are cookie-only now.
    state.session = { user: storedSession.user || null, userAt: Number(storedSession.userAt) || 0 };
  }

  // state.session.userAt is a time (ms) by which the server is known to have held this copy of
  // the user: a GET /api/auth/me counts from when it was sent, this tab's own name change from
  // when its answer arrived. An older copy never replaces a newer one, so a slow /me sent before
  // a rename (here or in another tab), or a stale tab saving its state, can't bring back the old
  // name.
  function setSessionUser(user, at) {
    // Signed in again: the "signed out on this device" notice has done its job.
    if (user) { try { window.sessionStorage.removeItem("aceiiit.signedOutReason"); } catch (_e) {} }
    state.session.user = user || null;
    state.session.userAt = user ? Number(at) || Date.now() : 0;
  }

  // Another tab may have saved a newer copy of the same user (e.g. after renaming there).
  function adoptNewerStoredUser() {
    var current = state.session.user;
    if (!current) return false;
    var stored = loadJson(SESSION_KEY, {}) || {};
    var other = stored.user;
    if (!other || String(other.id || "") !== String(current.id || "")) return false;
    if (!(Number(stored.userAt || 0) > Number(state.session.userAt || 0))) return false;
    setSessionUser(other, stored.userAt);
    return true;
  }

  // Applies a /me answer for a request sent at `sentAt`, unless the user signed out or switched
  // accounts meanwhile, or the tab already holds a copy at least as new.
  function applyMeUser(user, sentAt) {
    var current = state.session.user;
    if (!user || !current || String(current.id || "") !== String(user.id || "")) return false;
    adoptNewerStoredUser();
    if (!(sentAt > Number(state.session.userAt || 0))) return false;
    var same = JSON.stringify(state.session.user) === JSON.stringify(user);
    setSessionUser(user, sentAt);
    saveState(same);
    return true;
  }

  // dataVersion goes up whenever this device's copy changes, so a page knows if it is out of date.
  // mutationSeq goes up when a change is sent and again when it is answered: portal data asked
  // for before that point may miss the change.
  var dataVersion = 0;
  var mutationSeq = 0;
  var refreshSeq = 0;
  var refreshInFlight = null;
  var lastRefresh = { at: 0, seq: 0, mutationSeq: 0, userId: "" };

  function saveState(unchanged) {
    if (unchanged !== true) dataVersion += 1;
    adoptNewerStoredUser();
    saveJson(LOCAL_DB_KEY, state.db);
    saveJson(SESSION_KEY, state.session);
  }

  function clearSession() {
    state.session = { user: null, userAt: 0 };
    saveState();
    // Never keep (or show) one user's bookmarks after sign-out; unsent changes stay queued.
    if (typeof bmOnSignOut === "function") bmOnSignOut();
  }

  function isAdmin(user) {
    return !!user && user.role === "admin";
  }

  function toNumber(value, fallback) {
    var parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function toBoolean(value, fallback) {
    if (value === true || value === false) return value;
    var normalized = String(value || "").trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "on" || normalized === "yes") return true;
    if (normalized === "false" || normalized === "0" || normalized === "off" || normalized === "no") return false;
    return fallback;
  }

  function normalizeNegativeMarks(value, fallback) {
    var parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    if (parsed === 0) return 0;
    return -Math.abs(parsed);
  }

  function getSectionDefaultMarking(section) {
    var normalized = String(section || "SUPR").toUpperCase() === "REAP" ? "REAP" : "SUPR";
    return normalized === "REAP"
      ? { marks: 2, negativeMarks: -0.5 }
      : { marks: 1, negativeMarks: -0.25 };
  }

  function mapAdminTestPayload(input, existing) {
    var source = input || {};
    var supr = source.sectionDurations && source.sectionDurations.SUPR !== undefined
      ? toNumber(source.sectionDurations.SUPR, existing && existing.sectionDurations ? existing.sectionDurations.SUPR : 60)
      : toNumber(source.suprDurationMinutes, existing && existing.sectionDurations ? existing.sectionDurations.SUPR : 60);
    var reap = source.sectionDurations && source.sectionDurations.REAP !== undefined
      ? toNumber(source.sectionDurations.REAP, existing && existing.sectionDurations ? existing.sectionDurations.REAP : 120)
      : toNumber(source.reapDurationMinutes, existing && existing.sectionDurations ? existing.sectionDurations.REAP : 120);

    var mapped = {};
    if (source.title !== undefined) mapped.title = String(source.title || "").trim();
    if (source.subtitle !== undefined) mapped.subtitle = String(source.subtitle || "").trim();
    if (source.series !== undefined) mapped.series = String(source.series || "UGEE 2026").trim();
    if (source.type !== undefined) mapped.type = source.type;
    if (source.status !== undefined) mapped.status = source.status;
    if (source.publishAt !== undefined) mapped.publishAt = source.publishAt || null;
    if (source.event !== undefined) mapped.event = source.event || { enabled: false };
    if (source.isFree !== undefined) mapped.isFree = toBoolean(source.isFree, false);
    if (source.displayOrder !== undefined) mapped.displayOrder = toNumber(source.displayOrder, existing && existing.displayOrder !== undefined ? existing.displayOrder : 100);

    if (source.suprDurationMinutes !== undefined || source.reapDurationMinutes !== undefined || source.sectionDurations) {
      mapped.sectionDurations = { SUPR: supr, REAP: reap };
    }
    if (Array.isArray(source.instructions)) mapped.instructions = source.instructions.slice();
    if (Array.isArray(source.benchmarkScores)) mapped.benchmarkScores = source.benchmarkScores.slice();
    if (source.shuffleQuestions !== undefined) mapped.shuffleQuestions = !!source.shuffleQuestions;
    if (source.shuffleOptions !== undefined) mapped.shuffleOptions = !!source.shuffleOptions;
    if (source.integrity && ["record", "warn", "strict"].indexOf(source.integrity.mode) !== -1) {
      mapped.integrity = {
        mode: source.integrity.mode,
        warnThreshold: Math.max(1, toNumber(source.integrity.warnThreshold, 1)),
        autoSubmitThreshold: Math.max(1, toNumber(source.integrity.autoSubmitThreshold, 5)),
      };
    }
    return mapped;
  }

  function mapAdminQuestionPayload(input) {
    var source = input || {};
    var section = String(source.section || "SUPR").toUpperCase() === "REAP" ? "REAP" : "SUPR";
    var defaults = getSectionDefaultMarking(section);
    return {
      section: section,
      topic: String(source.topic || "").trim(),
      difficulty: String(source.difficulty || "medium"),
      prompt: String(source.prompt || "").trim(),
      passage: String(source.passage || ""),
      imageUrls: Array.isArray(source.imageUrls) ? source.imageUrls.slice() : [],
      imageWidths: Array.isArray(source.imageWidths) ? source.imageWidths.map(function (w) { return Number(w) || 0; }) : undefined,
      options: Array.isArray(source.options) ? source.options.map(function (o) { return String(o || ""); }) : [],
      correctOption: toNumber(source.correctOption, 0),
      explanation: String(source.explanation || ""),
      marks: toNumber(source.marks, defaults.marks),
      negativeMarks: normalizeNegativeMarks(source.negativeMarks, defaults.negativeMarks),
    };
  }

  var CSRF_COOKIE = "aceiiit_csrf";

  function readCookie(name) {
    var parts = String(document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i += 1) {
      var pair = parts[i].trim();
      if (pair.indexOf(name + "=") === 0) {
        return decodeURIComponent(pair.slice(name.length + 1));
      }
    }
    return "";
  }

  async function ensureCsrfToken(forceRefresh) {
    var token = readCookie(CSRF_COOKIE);
    if (token && !forceRefresh) return token;
    var response = await fetch("/api/auth/csrf", { method: "GET", credentials: "same-origin", cache: "no-store" });
    var data = null;
    try {
      data = await response.json();
    } catch (_err) {
      data = null;
    }
    return readCookie(CSRF_COOKIE) || (data && data.csrfToken) || "";
  }

  function isMutating(method) {
    var normalized = String(method || "GET").toUpperCase();
    return normalized !== "GET" && normalized !== "HEAD" && normalized !== "OPTIONS";
  }

  async function parseResponse(response) {
    var text = await response.text();
    try {
      return text ? JSON.parse(text) : null;
    } catch (_err) {
      return null;
    }
  }

  // Single request path for the whole app: cookie session + CSRF header on mutations.
  // A stale CSRF token is refreshed and the request retried once.
  async function request(path, init, retried) {
    if (!isMutating(init && init.method)) return send(path, init, retried);
    mutationSeq += 1;
    try {
      return await send(path, init, retried);
    } finally {
      mutationSeq += 1;
    }
  }

  async function send(path, init, retried) {
    var options = Object.assign({}, init || {});
    var headers = Object.assign({}, options.headers || {});
    if (isMutating(options.method)) {
      headers["X-CSRF-Token"] = await ensureCsrfToken(false);
    }
    options.headers = headers;
    options.credentials = "same-origin";
    var response = await fetch(path, options);
    var data = await parseResponse(response);
    if (!response.ok) {
      if (response.status === 403 && data && data.code === "CSRF_FAILED" && !retried) {
        await ensureCsrfToken(true);
        return send(path, init, true);
      }
      if (response.status === 401) {
        // Session expired or was revoked; force re-login.
        if (data && data.code === "SESSION_REPLACED") {
          // Device cap: tell the login screen why this device was signed out.
          try { window.sessionStorage.setItem(SIGNED_OUT_REASON_KEY, String(data.error || "")); } catch (_e) {}
        }
        clearSession();
      }
      var message = (data && data.error) || ("Request failed (" + response.status + ")");
      var error = new Error(message);
      error.status = response.status;
      error.code = data && data.code;
      error.data = data || null;
      throw error;
    }
    return data;
  }

  async function api(path, options) {
    var init = Object.assign({}, options || {});
    init.headers = Object.assign({ "Content-Type": "application/json" }, init.headers || {});
    return request(path, init, false);
  }

  async function apiForm(path, method, formData) {
    return request(path, { method: method, body: formData }, false);
  }

  function mapRemoteAttempt(remote, userId) {
    if (remote && remote.resultsPending) {
      var pending = mapRemoteAttemptBase(remote, userId);
      pending.result = null;
      pending.resultSnapshot = null;
      return pending;
    }
    return mapRemoteAttemptBase(remote, userId);
  }

  function mapRemoteAttemptBase(remote, userId) {
    var result = {
      score: remote.score,
      accuracy: remote.accuracy,
      rank: remote.rank,
      percentile: remote.percentile,
      rankTotal: remote.rankTotal || 0,
      maxScore: remote.maxScore !== undefined ? remote.maxScore : null,
      correctCount: remote.correctCount,
      wrongCount: remote.wrongCount,
      skippedCount: remote.skippedCount,
      unattemptedCount: remote.unattemptedCount !== undefined ? remote.unattemptedCount : remote.skippedCount,
      timeTakenSeconds: remote.timeTakenSeconds,
      totalTime: remote.totalTime !== undefined ? remote.totalTime : remote.timeTakenSeconds,
      sectionScores: remote.sectionScores || null,
      analysis: remote.analysis || null,
    };
    return {
      id: remote.id,
      userId: userId,
      testId: remote.testId,
      status: "submitted",
      startedAt: remote.submittedAt || nowIso(),
      updatedAt: remote.submittedAt || nowIso(),
      submittedAt: remote.submittedAt || nowIso(),
      activeSection: "REAP",
      currentSection: "REAP",
      currentQuestionId: "",
      answers: {},
      visited: {},
      marked: {},
      timeSpent: {},
      lastActiveAt: remote.submittedAt || nowIso(),
      sectionTimers: null,
      result: result,
      resultSnapshot: {
        savedAt: nowIso(),
        testTitle: "",
        testSubtitle: "",
        startedAt: remote.submittedAt || nowIso(),
        submittedAt: remote.submittedAt || nowIso(),
        result: result,
      },
      attemptNumber: remote.attemptNumber || 1,
      sessionId: remote.sessionId || null,
      isPractice: !!remote.isPractice,
      submittedReason: remote.submittedReason || "submitted",
      // Live mock: submitted, results come out at resultsAt (no score yet, so stats skip it).
      resultsPending: !!remote.resultsPending,
      resultsAt: remote.resultsAt || null,
    };
  }

  function getQuestionCacheEntry(testId) {
    var raw = state.db.questionCache && state.db.questionCache[String(testId)];
    if (!raw) return null;
    if (Array.isArray(raw)) {
      return {
        questions: raw.slice(),
        updatedAt: null,
      };
    }
    return {
      questions: Array.isArray(raw.questions) ? raw.questions.slice() : [],
      updatedAt: raw.updatedAt || null,
    };
  }

  function setQuestionCacheEntry(testId, questions, updatedAt) {
    state.db.questionCache = state.db.questionCache || {};
    state.db.questionCache[String(testId)] = {
      questions: clone(questions || []),
      updatedAt: updatedAt || null,
    };
  }

  function mergeTestData(existing, incoming) {
    if (!existing) return incoming;

    var merged = Object.assign({}, existing, incoming);
    var incomingQuestionIds = Array.isArray(incoming.questionIds) ? incoming.questionIds.slice() : [];
    var existingQuestionIds = Array.isArray(existing.questionIds) ? existing.questionIds.slice() : [];

    if (!incomingQuestionIds.length && existingQuestionIds.length) {
      merged.questionIds = existingQuestionIds;
    } else {
      merged.questionIds = incomingQuestionIds;
    }

    if ((!incoming.questionCount || incoming.questionCount < merged.questionIds.length) && merged.questionIds.length) {
      merged.questionCount = merged.questionIds.length;
    }

    return merged;
  }

  function mergeAttemptData(existing, incoming) {
    if (!existing) return incoming;
    if (incoming && incoming.resultsPending) return incoming; // nothing to keep until results are out
    var merged = Object.assign({}, incoming);
    var existingResult = existing.result || null;
    var incomingResult = incoming.result || null;

    if (existing.status === "in_progress" && incoming.status !== "submitted") {
      return Object.assign({}, existing, incoming);
    }

    merged.startedAt = existing.startedAt || incoming.startedAt;
    merged.answers = existing.answers || incoming.answers || {};
    merged.visited = existing.visited || incoming.visited || {};
    merged.marked = existing.marked || incoming.marked || {};
    merged.timeSpent = existing.timeSpent || incoming.timeSpent || {};
    merged.sectionTimers = existing.sectionTimers || incoming.sectionTimers || null;

    if (existingResult || incomingResult) {
      merged.result = Object.assign({}, existingResult || {}, incomingResult || {});
      if (existingResult && existingResult.analysis && (!incomingResult || !incomingResult.analysis)) {
        merged.result.analysis = existingResult.analysis;
      }
      if (existingResult && existingResult.sectionScores && (!incomingResult || !incomingResult.sectionScores)) {
        merged.result.sectionScores = existingResult.sectionScores;
      }
      if (existingResult && existingResult.totalTime !== undefined && (!incomingResult || incomingResult.totalTime === undefined)) {
        merged.result.totalTime = existingResult.totalTime;
      }
      if (existingResult && existingResult.unattemptedCount !== undefined && (!incomingResult || incomingResult.unattemptedCount === undefined)) {
        merged.result.unattemptedCount = existingResult.unattemptedCount;
      }
    }

    if (existing.resultSnapshot || incoming.resultSnapshot) {
      merged.resultSnapshot = Object.assign({}, existing.resultSnapshot || {}, incoming.resultSnapshot || {});
      if (merged.result) {
        merged.resultSnapshot.result = merged.result;
      }
    }

    return merged;
  }

  function getCurrentUser() {
    return state.session.user ? clone(state.session.user) : null;
  }

  function mapReminderData(reminder) {
    return {
      id: String(reminder && reminder.id || ""),
      title: String(reminder && reminder.title || ""),
      testId: String(reminder && reminder.testId || ""),
      plannedAt: reminder && reminder.plannedAt ? reminder.plannedAt : null,
      remindAt: reminder && reminder.remindAt ? reminder.remindAt : null,
      reminderMinutes: Number(reminder && reminder.reminderMinutes || 300),
      subjectFocus: Array.isArray(reminder && reminder.subjectFocus) ? reminder.subjectFocus.slice(0, 3) : [],
      notes: String(reminder && reminder.notes || ""),
      sentAt: reminder && reminder.sentAt ? reminder.sentAt : null,
      failureReason: String(reminder && reminder.failureReason || ""),
    };
  }

  // The calls run together, except attempts: listing the active sessions submits the ones whose
  // time is over, and the attempts list must already contain those.
  async function fetchStudentData() {
    var active = api("/api/attempt/sessions/active", { method: "GET" }).catch(function () { return { sessions: [] }; });
    var payloads = await Promise.all([
      api("/api/tests", { method: "GET" }),
      active.then(function () { return api("/api/attempts", { method: "GET" }); }),
      api("/api/reminders", { method: "GET" }),
      active,
    ]);
    return { tests: payloads[0], attempts: payloads[1], reminders: payloads[2], active: payloads[3] };
  }

  async function fetchAdminData() {
    var payloads = await Promise.all([
      api("/api/admin/snapshot", { method: "GET" }),
      api("/api/reminders", { method: "GET" }),
    ]);
    return { snapshot: payloads[0], reminders: payloads[1] };
  }

  /** What the pages draw from, as text, without the fields that differ on every refresh. */
  function pageDataText() {
    return JSON.stringify([state.db.dataOwner, state.db.tests, state.db.questions, state.db.qotd, state.db.reminders, state.db.appConfig, state.db.adminSnapshot,
      (state.db.attempts || []).map(function (a) {
        return a && a.status === "in_progress" ? Object.assign({}, a, { updatedAt: "" }) : a;
      })], function (key, value) {
      // savedAt is this device's own stamp, new on every refresh.
      return key === "lastActiveAt" || key === "__version" || key === "savedAt" ? undefined : value;
    });
  }

  function applyStudentData(payload) {
    var testsPayload = payload.tests;
    var attemptsPayload = payload.attempts;
    var remindersPayload = payload.reminders;
    var activePayload = payload.active;
    var userId = state.session.user && state.session.user.id;
    var activeSessions = (activePayload && activePayload.sessions) || [];
    var activeById = activeSessions.reduce(function (acc, session) {
      acc[session.id] = session;
      return acc;
    }, {});
    if (activeSessions[0] && activeSessions[0].serverNow) syncServerClock(activeSessions[0].serverNow);

    // In-progress attempts mirror server sessions: keep only those still active on the
    // server (others were finalized there), refresh their deadlines, and add sessions
    // started on another device so they can be resumed (via takeover).
    var inProgress = (state.db.attempts || []).filter(function (a) {
      return a && a.status === "in_progress" && a.userId === userId && a.sessionId && activeById[a.sessionId];
    }).map(function (a) {
      return applySessionToAttempt(activeById[a.sessionId], a);
    });
    activeSessions.forEach(function (session) {
      var known = inProgress.some(function (a) { return a.sessionId === session.id; });
      if (!known) inProgress.push(applySessionToAttempt(session, null));
    });
    var inProgressOrPractice = inProgress;

    var existingTestsById = (state.db.tests || []).reduce(function (acc, test) {
      if (test && test.id) {
        acc[test.id] = test;
      }
      return acc;
    }, {});

    var serverPracticeTests = Array.isArray(testsPayload.practiceTests) ? testsPayload.practiceTests : [];
    var serverPracticeIds = serverPracticeTests.reduce(function (acc, t) { acc[t.id] = true; return acc; }, {});
    var localPracticeTests = (state.db.tests || []).filter(function (t) { return t && t.isPractice && !serverPracticeIds[t.id]; });

    state.db.tests = (testsPayload.tests || []).map(function (test) {
      return mergeTestData(existingTestsById[test.id], test);
    }).concat(serverPracticeTests.map(function (test) {
      return Object.assign({}, existingTestsById[test.id] || {}, test, { isPractice: true });
    }), localPracticeTests);
    state.db.questions = Array.isArray(testsPayload.questions) ? clone(testsPayload.questions) : [];
    state.db.qotd = testsPayload.qotd || null;
    state.db.questionCache = state.db.questionCache || {};
    var questionMap = (state.db.questions || []).reduce(function (acc, question) {
      if (question && question.id) {
        acc[question.id] = question;
      }
      return acc;
    }, {});

    (state.db.tests || []).forEach(function (test) {
      if (!test || !test.id) return;
      var questionIds = Array.isArray(test.questionIds) ? test.questionIds : [];
      if (!questionIds.length) return;
      var resolvedQuestions = questionIds.map(function (id) { return questionMap[id]; }).filter(Boolean);
      if (!resolvedQuestions.length) return;

      var existingCacheEntry = getQuestionCacheEntry(test.id);
      var shouldRefreshCache =
        !existingCacheEntry ||
        !Array.isArray(existingCacheEntry.questions) ||
        existingCacheEntry.questions.length !== resolvedQuestions.length ||
        String(existingCacheEntry.updatedAt || "") !== String(test.updatedAt || "");

      if (shouldRefreshCache) {
        setQuestionCacheEntry(test.id, resolvedQuestions, test.updatedAt || null);
      }
    });
    var nextTestsById = (state.db.tests || []).reduce(function (acc, test) {
      if (test && test.id) {
        acc[test.id] = test;
      }
      return acc;
    }, {});

    Object.keys(state.db.questionCache).forEach(function (testId) {
      var test = nextTestsById[testId];
      var cacheEntry = getQuestionCacheEntry(testId);
      if (!test || !cacheEntry) {
        delete state.db.questionCache[testId];
        return;
      }
      if (test.updatedAt && cacheEntry.updatedAt && String(test.updatedAt) !== String(cacheEntry.updatedAt)) {
        delete state.db.questionCache[testId];
        return;
      }
      if (Number(test.questionCount || 0) && cacheEntry.questions.length !== Number(test.questionCount || 0)) {
        delete state.db.questionCache[testId];
      }
    });
    var existingSubmittedById = (state.db.attempts || []).reduce(function (acc, attempt) {
      if (attempt && attempt.id) {
        acc[attempt.id] = attempt;
      }
      return acc;
    }, {});

    state.db.attempts = inProgressOrPractice.concat((attemptsPayload.attempts || []).map(function (remote) {
      var mapped = mapRemoteAttempt(remote, userId);
      return mergeAttemptData(existingSubmittedById[mapped.id], mapped);
    }));
    state.db.reminders = (remindersPayload.reminders || []).map(mapReminderData);
    state.db.appConfig = Object.assign({}, state.db.appConfig || {}, testsPayload.appConfig || {});
  }

  // Bumped on every admin refresh (every mutation ends in one), so the UI can tell when a
  // cached question-bank page is stale.
  var adminSnapshotVersion = 0;

  function applyAdminData(payload) {
    var snapshot = payload.snapshot;
    var remindersPayload = payload.reminders;
    adminSnapshotVersion += 1;
    snapshot.__version = adminSnapshotVersion;
    var localPracticeTests = (state.db.tests || []).filter(function (t) { return t && t.isPractice; });
    state.db.adminSnapshot = snapshot;
    state.db.tests = (snapshot.tests || []).concat(localPracticeTests);
    state.db.questions = snapshot.questions || [];
    state.db.questionCache = {};
    state.db.appConfig = Object.assign({}, state.db.appConfig || {}, snapshot.appConfig || {});
    state.db.reminders = (remindersPayload.reminders || []).map(mapReminderData);

    // Keep local in-progress attempts for admin too (rare but ok).
    var userId = state.session.user && state.session.user.id;
    var inProgress = (state.db.attempts || []).filter(function (a) {
      return a && a.status === "in_progress" && a.userId === userId;
    });
    state.db.attempts = inProgress.concat((snapshot.attempts || []).map(function (remote) {
      return mapRemoteAttempt(remote, String(remote.userId || userId || ""));
    }));
  }

  /** The portal's data for this user, applied once. `changed` is false when nothing is new. */
  function refreshFromRemote() {
    if (!state.session.user) return Promise.resolve({ changed: false });
    var userId = String(state.session.user.id || "");
    // Somebody already asked, and nothing was sent since: share that answer.
    if (refreshInFlight && refreshInFlight.userId === userId && refreshInFlight.mutationSeq === mutationSeq) {
      return refreshInFlight.promise;
    }
    var run = { userId: userId, mutationSeq: mutationSeq, promise: null };
    refreshInFlight = run;
    run.promise = runRefresh(run).finally(function () {
      if (refreshInFlight === run) refreshInFlight = null;
    });
    return run.promise;
  }

  async function runRefresh(run) {
    // Asked again when a change went out meanwhile (an exam just started, a plan just saved):
    // the first answer may be from before it.
    for (var tries = 0; tries < 4; tries += 1) {
      var admin = isAdmin(state.session.user);
      var seq = (refreshSeq += 1);
      var sentAt = Date.now();
      run.mutationSeq = mutationSeq;
      var pending = admin ? fetchAdminData() : fetchStudentData();
      pending.catch(function () {}); // reported below, unless the user is gone by then
      try {
        var me = await api("/api/auth/me", { method: "GET" });
        if (me && me.user) applyMeUser(me.user, sentAt);
      } catch (_err) {}
      if (!sameUser(run.userId)) return { changed: false };
      if (isAdmin(state.session.user) !== admin) continue;
      // Bookmarks sync in the background (throttled); sign-in never waits for them.
      bmStart(false);
      var payload = await pending;
      if (!sameUser(run.userId) || seq < lastRefresh.seq) return { changed: false };
      if (run.mutationSeq !== mutationSeq) {
        if (refreshInFlight && refreshInFlight !== run && refreshInFlight.mutationSeq === mutationSeq) return refreshInFlight.promise;
        continue;
      }

      var before = pageDataText();
      if (admin) applyAdminData(payload);
      else applyStudentData(payload);
      state.db.dataOwner = run.userId;
      // The Studio also shows things outside this data (question bank pages): any change counts.
      var changed = (admin && lastRefresh.mutationSeq !== mutationSeq) || before !== pageDataText();
      lastRefresh = { at: Date.now(), seq: seq, mutationSeq: mutationSeq, userId: run.userId };
      saveState(!changed);
      return { changed: changed };
    }
    return { changed: false };
  }

  function sameUser(userId) {
    return !!state.session.user && String(state.session.user.id || "") === userId;
  }

  /** True when this device holds portal data of this user (not of whoever signed in before). */
  function hasDataFor(userId) {
    return !!userId && String(state.db.dataOwner || "") === String(userId);
  }

  /** True when the data arrived within the last `ms` and no change was sent since. */
  function refreshedWithin(ms) {
    return !!state.session.user && lastRefresh.userId === String(state.session.user.id || "") &&
      lastRefresh.mutationSeq === mutationSeq && Date.now() - lastRefresh.at < ms;
  }

  async function touchPresence() {
    if (!state.session.user) {
      return { ok: false };
    }
    var sentAt = Date.now();
    var me = await api("/api/auth/me", { method: "GET" });
    if (me && me.user) applyMeUser(me.user, sentAt);
    return { ok: true, user: state.session.user ? clone(state.session.user) : null };
  }

  async function login(payload) {
    var sentAt = Date.now();
    var data = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: normalizeEmail(payload && payload.email),
        password: String(payload && payload.password || ""),
      }),
    });
    setSessionUser(data.user, sentAt);
    saveState();
    return { ok: true, user: clone(state.session.user) };
  }

  async function requestActivation(payload) {
    var data = await api("/api/auth/activate/request", {
      method: "POST",
      body: JSON.stringify({ email: normalizeEmail(payload && payload.email) }),
    });
    return data;
  }

  async function verifyActivationToken(token) {
    // POST keeps the one-time token out of the URL (and so out of server request logs).
    var data = await api("/api/auth/activate/verify", {
      method: "POST",
      body: JSON.stringify({ token: String(token || "").trim() }),
    });
    return data;
  }

  async function completeActivation(payload) {
    var sentAt = Date.now();
    var data = await api("/api/auth/activate/complete", {
      method: "POST",
      body: JSON.stringify({
        token: String(payload && payload.token || "").trim(),
        password: String(payload && payload.password || ""),
        name: payload && payload.name ? String(payload.name).trim() : undefined,
      }),
    });
    setSessionUser(data.user, sentAt);
    saveState();
    return { ok: true, user: clone(state.session.user) };
  }

  async function requestPasswordReset(payload) {
    var data = await api("/api/auth/forgot-password/request", {
      method: "POST",
      body: JSON.stringify({ email: normalizeEmail(payload && payload.email) }),
    });
    return data;
  }

  async function verifyResetToken(token) {
    // POST keeps the one-time token out of the URL (and so out of server request logs).
    var data = await api("/api/auth/forgot-password/verify", {
      method: "POST",
      body: JSON.stringify({ token: String(token || "").trim() }),
    });
    return data;
  }

  async function completePasswordReset(payload) {
    var data = await api("/api/auth/forgot-password/complete", {
      method: "POST",
      body: JSON.stringify({
        token: String(payload && payload.token || ""),
        password: String(payload && payload.password || ""),
        name: String(payload && payload.name || "")
      })
    });
    return data;
  }

  async function updatePassword(payload) {
    var data = await api("/api/auth/password", {
      method: "PUT",
      body: JSON.stringify(payload)
    });
    return data;
  }

  async function googleAuth(payload) {
    var body = {};
    if (payload && payload.credential) body.credential = String(payload.credential);
    if (payload && payload.email) body.email = normalizeEmail(payload.email);
    if (payload && payload.name) body.name = String(payload.name).trim();

    var sentAt = Date.now();
    var data = await api("/api/auth/google", {
      method: "POST",
      body: JSON.stringify(body),
    });
    setSessionUser(data.user, sentAt);
    saveState();
    return { ok: true, user: clone(state.session.user) };
  }

  async function getAuthConfig() {
    try {
      return await api("/api/auth/config", { method: "GET" });
    } catch (_err) {
      return { googleClientId: "" };
    }
  }

  async function getCalendarStatus() {
    try {
      return await api("/api/calendar/google/status", { method: "GET" });
    } catch (_err) {
      return { status: "disconnected", autoAddEnabled: false };
    }
  }

  async function getCalendarConnectUrl() {
    return api("/api/calendar/google/connect", { method: "GET" });
  }

  async function toggleCalendarAutoAdd(enabled) {
    return api("/api/calendar/google/auto-add", {
      method: "PUT",
      body: JSON.stringify({ enabled: enabled })
    });
  }

  async function disconnectCalendar() {
    return api("/api/calendar/google/disconnect", { method: "POST" });
  }

  function getSettings() {
    return clone(state.db.settings || {});
  }

  function updateSettings(input) {
    state.db.settings = Object.assign({}, state.db.settings || {}, input || {});
    saveState();
    return clone(state.db.settings);
  }

  function getTests() {
    return clone(state.db.tests || []);
  }

  function getQuestions() {
    return clone(state.db.questions || []);
  }

  function getQotd() {
    return state.db.qotd ? clone(state.db.qotd) : null;
  }

  function getTestById(testId) {
    return clone((state.db.tests || []).find(function (t) { return t.id === testId; }) || null);
  }

  function sortQuestionsSuprFirst(questions) {
    return (questions || []).slice().sort(function (a, b) {
      var aSec = String(a.section || "SUPR").toUpperCase();
      var bSec = String(b.section || "SUPR").toUpperCase();
      if (aSec === bSec) return 0;
      return aSec === "SUPR" ? -1 : 1;
    });
  }

  function getQuestionsForTest(testId) {
    var test = (state.db.tests || []).find(function (t) { return t.id === testId; }) || null;
    if (!test) return [];
    var questionIds = Array.isArray(test.questionIds) ? test.questionIds : [];
    var cacheEntry = getQuestionCacheEntry(testId);
    var cachedQuestions = cacheEntry && Array.isArray(cacheEntry.questions) ? cacheEntry.questions : [];
    var resolved = [];
    if (Array.isArray(cachedQuestions) && cachedQuestions.length) {
      if (!questionIds.length) {
        resolved = cachedQuestions.map(clone);
      } else {
        var cachedMap = cachedQuestions.reduce(function (acc, q) {
          acc[q.id] = q;
          return acc;
        }, {});
        resolved = questionIds.map(function (id) { return cachedMap[id]; }).filter(Boolean).map(clone);
      }
    } else {
      var questionMap = (state.db.questions || []).reduce(function (acc, q) {
        acc[q.id] = q;
        return acc;
      }, {});
      resolved = questionIds.map(function (id) { return questionMap[id]; }).filter(Boolean).map(clone);
    }
    return sortQuestionsSuprFirst(resolved);
  }

  function getAttemptById(attemptId) {
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || null;
    return attempt ? clone(attempt) : null;
  }

  async function getAttemptResult(attemptId) {
    var payload = await api("/api/result/" + encodeURIComponent(String(attemptId || "")), { method: "GET" });
    var remote = payload && payload.attempt ? payload.attempt : null;
    if (!remote) return null;

    var userId = state.session.user && state.session.user.id ? state.session.user.id : "";
    var mapped = mapRemoteAttempt(remote, userId);
    var attempts = state.db.attempts || [];
    var existingIndex = attempts.findIndex(function (item) {
      return item.id === remote.id || (item.status === "submitted" && item.testId === remote.testId && item.attemptNumber === remote.attemptNumber);
    });

    var mergedAttempt = mapped;
    if (existingIndex >= 0) {
      var existing = attempts[existingIndex] || {};
      mergedAttempt = mergeAttemptData(existing, mapped);
      attempts.splice(existingIndex, 1, mergedAttempt);
    } else {
      attempts = attempts.concat([mapped]);
    }

    state.db.attempts = attempts;
    saveState();
    return clone(mergedAttempt);
  }

  async function getTestQuestionsFromRemote(testId) {
    var payload = await api("/api/tests/" + encodeURIComponent(String(testId || "")) + "/questions", { method: "GET" });
    var questions = payload && payload.questions ? payload.questions : [];
    var currentTest = getTestById(testId);
    setQuestionCacheEntry(testId, questions, currentTest && currentTest.updatedAt ? currentTest.updatedAt : null);
    state.db.tests = (state.db.tests || []).map(function (test) {
      if (!test || test.id !== String(testId)) {
        return test;
      }
      return mergeTestData(test, {
        questionIds: questions.map(function (question) { return question.id; }),
        questionCount: questions.length,
      });
    });
    saveState();
    return clone(questions);
  }

  async function ensureTestQuestionsLoaded(testId) {
    var test = getTestById(testId);
    var expectedCount = test ? Number(test.questionCount || 0) : 0;
    var existing = getQuestionsForTest(testId);
    if (existing.length && (!expectedCount || existing.length >= expectedCount)) {
      return existing;
    }
    return getTestQuestionsFromRemote(testId);
  }

  // ===========================================================================
  // Exam sessions (server-authoritative). The local attempt object is a mirror of the
  // server AttemptSession: the server owns deadlines, section locks, saved answers and
  // finalization. The browser timer only displays the server deadline.
  // ===========================================================================
  var EXAM_TOKEN_PREFIX = "aceiiit.exam.";
  var AUTOSAVE_DEBOUNCE_MS = 3000;
  var AUTOSAVE_RETRY_MS = [3000, 6000, 15000, 30000];
  // A hung request must not block later saves (they are serialized behind it).
  var AUTOSAVE_TIMEOUT_MS = 15000;
  var serverClock = { serverMs: 0, perfMs: 0 };
  var autosaveState = {};

  function monotonicNow() {
    return (window.performance && typeof window.performance.now === "function") ? window.performance.now() : Date.now();
  }

  function syncServerClock(serverNowIso) {
    var parsed = Date.parse(serverNowIso || "");
    if (!Number.isFinite(parsed)) return;
    serverClock = { serverMs: parsed, perfMs: monotonicNow() };
  }

  // Server time that keeps ticking even if the device clock is changed mid-exam.
  function serverNow() {
    if (!serverClock.serverMs) return Date.now();
    return serverClock.serverMs + (monotonicNow() - serverClock.perfMs);
  }

  function getExamToken(sessionId) {
    try {
      return window.sessionStorage.getItem(EXAM_TOKEN_PREFIX + sessionId) || "";
    } catch (_err) {
      return "";
    }
  }

  function setExamToken(sessionId, token) {
    try {
      if (token) window.sessionStorage.setItem(EXAM_TOKEN_PREFIX + sessionId, token);
      else window.sessionStorage.removeItem(EXAM_TOKEN_PREFIX + sessionId);
    } catch (_err) {}
  }

  function examHeaders(sessionId, extra) {
    return Object.assign({ "X-Exam-Token": getExamToken(sessionId) }, extra || {});
  }

  function listToMap(list) {
    return (Array.isArray(list) ? list : []).reduce(function (acc, id) {
      acc[id] = true;
      return acc;
    }, {});
  }

  function mapToList(map) {
    return Object.keys(map || {}).filter(function (key) { return !!map[key]; });
  }

  function parseMs(iso) {
    var value = Date.parse(iso || "");
    return Number.isFinite(value) ? value : null;
  }

  function applySessionToAttempt(session, existing) {
    var base = existing ? clone(existing) : {};
    var userId = state.session.user && state.session.user.id;
    var answers = Object.assign({}, session.answers || {});
    // Keep answers that were changed locally but not yet acknowledged by the server.
    var pending = autosaveState[session.id] && autosaveState[session.id].dirtyAnswers;
    if (pending && existing && existing.answers) {
      Object.keys(pending).forEach(function (questionId) {
        if (existing.answers[questionId] === undefined) delete answers[questionId];
        else answers[questionId] = existing.answers[questionId];
      });
    }
    var reapStarted = !!session.deadlines.reapStartedAt;
    var attempt = Object.assign(base, {
      id: session.id,
      sessionId: session.id,
      userId: userId,
      testId: session.testId,
      status: "in_progress",
      startedAt: session.startedAt,
      updatedAt: nowIso(),
      submittedAt: null,
      activeSection: session.activeSection,
      currentSection: session.activeSection,
      currentQuestionId: (existing && existing.currentQuestionId) || session.currentQuestionId || "",
      answers: answers,
      visited: Object.assign(listToMap(session.visited), (existing && existing.visited) || {}),
      marked: existing && existing.marked ? existing.marked : listToMap(session.marked),
      timeSpent: Object.assign({}, session.timeSpent || {}, (existing && existing.timeSpent) || {}),
      lastActiveAt: nowIso(),
      isPractice: !!session.isPractice,
      serverDeadlines: {
        SUPR: parseMs(session.deadlines.SUPR),
        reapStartedAt: parseMs(session.deadlines.reapStartedAt),
        REAP: parseMs(session.deadlines.REAP),
        final: parseMs(session.deadlines.final),
      },
      serverDurations: session.durations,
      graceMs: session.graceMs,
      suprLocked: !!session.suprLocked,
      integrity: session.integrity || (base.integrity || null),
      lastSeq: Math.max(Number(base.lastSeq || 0), Number(session.lastSeq || 0)),
      sectionTimers: {
        SUPR: {
          startedAt: session.startedAt,
          durationMinutes: Math.round(Number(session.durations.SUPR || 0) / 60000),
          locked: !!session.suprLocked,
          completedAt: session.suprLocked ? (session.deadlines.reapStartedAt || null) : null,
        },
        REAP: {
          startedAt: reapStarted ? session.deadlines.reapStartedAt : null,
          durationMinutes: Math.round(Number(session.durations.REAP || 0) / 60000),
          locked: !reapStarted,
          completedAt: null,
        },
      },
      result: null,
      resultSnapshot: null,
    });
    return attempt;
  }

  function upsertLocalAttempt(attempt) {
    var attempts = (state.db.attempts || []).filter(function (a) { return a.id !== attempt.id; });
    state.db.attempts = attempts.concat([attempt]);
    saveState();
    return clone(attempt);
  }

  function examError(error) {
    var wrapped = error instanceof Error ? error : new Error(String(error || "Exam request failed"));
    return wrapped;
  }

  async function examRequest(sessionId, path, init) {
    var options = Object.assign({}, init || {});
    options.headers = examHeaders(sessionId, options.headers);
    try {
      var data = await api(path, options);
      if (data && data.session && data.session.serverNow) syncServerClock(data.session.serverNow);
      return data;
    } catch (error) {
      throw examError(error);
    }
  }

  async function loadExamPaper(sessionId, testId) {
    var data = await examRequest(sessionId, "/api/attempt/session/" + encodeURIComponent(sessionId) + "/paper", { method: "GET" });
    var questions = (data && data.questions) || [];
    setQuestionCacheEntry(testId, questions, null);
    state.db.tests = (state.db.tests || []).map(function (test) {
      if (!test || test.id !== String(testId)) return test;
      return mergeTestData(test, {
        questionIds: questions.map(function (question) { return question.id; }),
        questionCount: questions.length,
      });
    });
    saveState();
    return questions;
  }

  async function adoptSession(sessionView, examToken) {
    if (examToken) setExamToken(sessionView.id, examToken);
    syncServerClock(sessionView.serverNow);
    var existing = (state.db.attempts || []).find(function (a) { return a.id === sessionView.id; }) || null;
    var attempt = upsertLocalAttempt(applySessionToAttempt(sessionView, existing));
    await loadExamPaper(sessionView.id, sessionView.testId);
    return attempt;
  }

  /**
   * Starts or resumes the exam for a test. Throws an error with code
   * "EXAM_ACTIVE_ELSEWHERE" (and .sessionId) when the exam is bound to another
   * tab/device; call takeoverExam(sessionId) after the student confirms.
   */
  async function startExam(testId) {
    var local = (state.db.attempts || []).find(function (a) {
      return a.testId === testId && a.status === "in_progress" && a.sessionId;
    }) || null;
    var headers = local ? { "X-Exam-Token": getExamToken(local.sessionId) } : {};
    var data;
    try {
      data = await api("/api/attempt/start", { method: "POST", headers: headers, body: JSON.stringify({ testId: testId }) });
    } catch (error) {
      if (error && error.code === "EXAM_ACTIVE_ELSEWHERE" && error.data && error.data.sessionId) {
        error.sessionId = error.data.sessionId;
      }
      throw error;
    }
    if (local && local.sessionId !== data.session.id) {
      // The previous session ended on the server; drop its stale local mirror.
      state.db.attempts = (state.db.attempts || []).filter(function (a) { return a.id !== local.id; });
    }
    return adoptSession(data.session, data.examToken);
  }

  async function takeoverExam(sessionId) {
    var data = await api("/api/attempt/session/" + encodeURIComponent(sessionId) + "/takeover", { method: "POST", body: "{}" });
    return adoptSession(data.session, data.examToken);
  }

  async function ensureExamPaper(attemptId) {
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || null;
    if (!attempt || !attempt.sessionId) return [];
    return loadExamPaper(attempt.sessionId, attempt.testId);
  }

  function getInProgressAttempt(userId, testId) {
    var attempt = (state.db.attempts || []).find(function (a) {
      return a.userId === userId && a.testId === testId && a.status === "in_progress";
    }) || null;
    return attempt ? clone(attempt) : null;
  }

  // ---------------------------------------------------------------- autosave
  function getAutosave(sessionId) {
    if (!autosaveState[sessionId]) {
      // version: bumped on every local change that feeds the payload (patchAttempt). A save
      // only clears what it actually sent, so changes made while it was in flight stay dirty.
      autosaveState[sessionId] = { dirtyAnswers: {}, dirtyMeta: false, version: 0, ackedVersion: 0, backoffUntil: 0, timer: null, inFlight: null, failures: 0, status: "saved", closedAttemptId: null, bindingLost: false };
    }
    return autosaveState[sessionId];
  }

  function getAutosaveStatus(attemptId) {
    var entry = autosaveState[attemptId];
    if (!entry) return { status: "saved", closedAttemptId: null, bindingLost: false };
    return { status: entry.status, closedAttemptId: entry.closedAttemptId, bindingLost: entry.bindingLost };
  }

  function scheduleAutosave(sessionId, delayMs) {
    var entry = getAutosave(sessionId);
    if (entry.timer) window.clearTimeout(entry.timer);
    var delay = typeof delayMs === "number" ? delayMs : AUTOSAVE_DEBOUNCE_MS;
    // After a failure, routine saves wait out the backoff instead of shortening it.
    delay = Math.max(delay, entry.backoffUntil - Date.now());
    entry.timer = window.setTimeout(function () {
      entry.timer = null;
      flushAutosave(sessionId, { scheduled: true }).catch(function () {});
    }, Math.max(0, delay));
  }

  function normalizeAnswerValue(value) {
    return value === undefined || value === null || value === "" ? null : Number(value);
  }

  function buildProgressPayload(attempt, entry) {
    var answers = {};
    Object.keys(entry.dirtyAnswers).forEach(function (questionId) {
      answers[questionId] = normalizeAnswerValue(attempt.answers ? attempt.answers[questionId] : undefined);
    });
    var timeSpent = {};
    Object.keys(attempt.timeSpent || {}).forEach(function (questionId) {
      timeSpent[questionId] = Math.max(0, Math.round(Number(attempt.timeSpent[questionId] || 0)));
    });
    return {
      answers: answers,
      timeSpent: timeSpent,
      marked: mapToList(attempt.marked),
      visited: mapToList(attempt.visited),
      currentQuestionId: attempt.currentQuestionId || undefined,
    };
  }

  function handleSessionClosed(sessionId, error) {
    var entry = getAutosave(sessionId);
    var attemptId = error && error.data && error.data.attemptId;
    entry.status = "closed";
    entry.closedAttemptId = attemptId || entry.closedAttemptId || "pending";
  }

  /**
   * options.scheduled: a routine (timer) save; it respects the failure backoff. Explicit
   * flushes (submit, section advance, tab hidden) always send.
   */
  async function flushAutosave(sessionId, options) {
    var entry = getAutosave(sessionId);
    if (entry.inFlight) {
      await entry.inFlight.catch(function () {});
    }
    if (options && options.scheduled && entry.backoffUntil > Date.now()) {
      scheduleAutosave(sessionId);
      return null;
    }
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === sessionId; }) || null;
    if (!attempt || attempt.status !== "in_progress" || !attempt.sessionId) return null;
    if (!Object.keys(entry.dirtyAnswers).length && !entry.dirtyMeta) return null;

    var payload = buildProgressPayload(attempt, entry);
    // Snapshot exactly what this request carries.
    var sentAnswers = Object.assign({}, payload.answers);
    var sentVersion = entry.version;
    var seq = Number(attempt.lastSeq || 0) + 1;
    payload.seq = seq;
    entry.status = "saving";
    entry.inFlight = (async function () {
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timeoutId = controller ? window.setTimeout(function () { controller.abort(); }, AUTOSAVE_TIMEOUT_MS) : null;
      try {
        var data = await examRequest(sessionId, "/api/attempt/session/" + encodeURIComponent(sessionId) + "/answers", {
          method: "PUT",
          body: JSON.stringify(payload),
          signal: controller ? controller.signal : undefined,
        });
        if (sentVersion < entry.ackedVersion) return data; // an older response; newer state already acknowledged
        entry.ackedVersion = sentVersion;
        var latest = (state.db.attempts || []).find(function (a) { return a.id === sessionId; }) || attempt;
        Object.keys(sentAnswers).forEach(function (questionId) {
          // Clear only if the answer is still what we sent; a newer change stays dirty.
          if (normalizeAnswerValue(latest.answers ? latest.answers[questionId] : undefined) === sentAnswers[questionId]) {
            delete entry.dirtyAnswers[questionId];
          }
        });
        if (entry.version === sentVersion) entry.dirtyMeta = false;
        var stillDirty = Object.keys(entry.dirtyAnswers).length > 0 || entry.dirtyMeta;
        entry.failures = 0;
        entry.backoffUntil = 0;
        entry.status = stillDirty ? "pending" : "saved";
        entry.bindingLost = false;
        if (stillDirty) scheduleAutosave(sessionId, 0);
        var current = (state.db.attempts || []).find(function (a) { return a.id === sessionId; }) || null;
        if (current) {
          current.lastSeq = Math.max(seq, Number(data && data.session && data.session.lastSeq || 0));
          if (data && data.session) {
            current.serverDeadlines = applySessionToAttempt(data.session, current).serverDeadlines;
          }
          saveState();
        }
        return data;
      } catch (error) {
        var code = error && error.code;
        if (code === "SECTION_LOCKED" || code === "SECTION_NOT_STARTED" || code === "INVALID_OPTION" || code === "INVALID_QUESTION") {
          // The server rejected these answers (e.g. SUPR locked at its deadline): resync to server truth.
          entry.dirtyAnswers = {};
          entry.status = "saved";
          await resyncSession(sessionId).catch(function () {});
          return null;
        }
        if (code === "EXAM_EXPIRED" || code === "SESSION_CLOSED") {
          handleSessionClosed(sessionId, error);
          return null;
        }
        if (code === "EXAM_ACTIVE_ELSEWHERE") {
          entry.bindingLost = true;
          entry.status = "elsewhere";
          return null;
        }
        if (error && error.status === 401) {
          entry.status = "signed-out"; // the session expired: retrying can't help until login
          return null;
        }
        entry.failures += 1;
        var networkDown = (typeof navigator !== "undefined" && navigator.onLine === false) || !(error && error.status) && !(error && error.name === "AbortError");
        // offline: no network; retrying: the server answered with an error or timed out.
        entry.status = networkDown ? "offline" : "retrying";
        var delay = AUTOSAVE_RETRY_MS[Math.min(entry.failures - 1, AUTOSAVE_RETRY_MS.length - 1)];
        entry.backoffUntil = Date.now() + delay;
        scheduleAutosave(sessionId, delay);
        throw error;
      } finally {
        if (timeoutId) window.clearTimeout(timeoutId);
        entry.inFlight = null;
      }
    })();
    return entry.inFlight;
  }

  async function resyncSession(sessionId) {
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === sessionId; }) || null;
    if (!attempt) return null;
    var data = await examRequest(sessionId, "/api/attempt/start", {
      method: "POST",
      body: JSON.stringify({ testId: attempt.testId }),
    });
    if (data && data.session && data.session.id === sessionId) {
      var serverAnswers = data.session.answers || {};
      var updated = applySessionToAttempt(data.session, attempt);
      updated.answers = Object.assign({}, serverAnswers);
      upsertLocalAttempt(updated);
    }
    return data;
  }

  /** Best-effort flush when the page is being hidden/closed (fetch keepalive allows headers). */
  function flushAutosaveOnExit(sessionId) {
    var entry = autosaveState[sessionId];
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === sessionId; }) || null;
    if (!entry || !attempt || attempt.status !== "in_progress") return;
    if (!Object.keys(entry.dirtyAnswers).length && !entry.dirtyMeta) return;
    var payload = buildProgressPayload(attempt, entry);
    // If a save is in flight it holds seq lastSeq+1 with older values. This batch carries every
    // unacknowledged change (dirty keys stay dirty until acknowledged), so it takes lastSeq+2
    // and supersedes it whichever arrives first (the server applies only seq > lastSeq).
    payload.seq = Number(attempt.lastSeq || 0) + (entry.inFlight ? 2 : 1);
    try {
      fetch("/api/attempt/session/" + encodeURIComponent(sessionId) + "/answers", {
        method: "PUT",
        keepalive: true,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": readCookie(CSRF_COOKIE),
          "X-Exam-Token": getExamToken(sessionId),
        },
        body: JSON.stringify(payload),
      }).catch(function () {});
    } catch (_err) {}
  }

  function patchAttempt(attemptId, updater) {
    var attempts = state.db.attempts || [];
    var index = attempts.findIndex(function (a) { return a.id === attemptId; });
    if (index === -1) return null;
    var before = attempts[index];
    var draft = clone(before);
    updater(draft, state.db);
    draft.updatedAt = nowIso();
    draft.lastActiveAt = draft.updatedAt;
    attempts[index] = draft;
    state.db.attempts = attempts;
    saveState();

    if (draft.sessionId && draft.status === "in_progress") {
      var entry = getAutosave(draft.sessionId);
      var beforeAnswers = before.answers || {};
      var afterAnswers = draft.answers || {};
      Object.keys(Object.assign({}, beforeAnswers, afterAnswers)).forEach(function (questionId) {
        if (String(beforeAnswers[questionId]) !== String(afterAnswers[questionId])) {
          entry.dirtyAnswers[questionId] = true;
        }
      });
      if (JSON.stringify(before.timeSpent || {}) !== JSON.stringify(draft.timeSpent || {}) ||
          JSON.stringify(before.marked || {}) !== JSON.stringify(draft.marked || {}) ||
          JSON.stringify(before.visited || {}) !== JSON.stringify(draft.visited || {}) ||
          before.currentQuestionId !== draft.currentQuestionId) {
        entry.dirtyMeta = true;
      }
      if (Object.keys(entry.dirtyAnswers).length || entry.dirtyMeta) {
        entry.version += 1;
        if (entry.status === "saved") entry.status = "pending";
        scheduleAutosave(draft.sessionId);
      }
    }
    return clone(draft);
  }

  /** Locks SUPR on the server and starts REAP at server time. */
  async function advanceSection(attemptId) {
    await flushAutosave(attemptId).catch(function () {});
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || null;
    if (!attempt || !attempt.sessionId) return null;
    var data = await examRequest(attempt.sessionId, "/api/attempt/session/" + encodeURIComponent(attempt.sessionId) + "/advance", {
      method: "POST",
      body: "{}",
    });
    var updated = applySessionToAttempt(data.session, attempt);
    return upsertLocalAttempt(updated);
  }

  function replaceLocalWithResult(localId, remote) {
    var userId = state.session.user && state.session.user.id;
    var mapped = mapRemoteAttempt(remote, userId);
    var test = getTestById(remote.testId);
    mapped.resultSnapshot = {
      savedAt: nowIso(),
      testTitle: (test || {}).title || remote.testId,
      testSubtitle: (test || {}).subtitle || "",
      startedAt: mapped.startedAt,
      submittedAt: mapped.submittedAt,
      result: mapped.result,
    };
    state.db.attempts = (state.db.attempts || []).filter(function (a) {
      return a.id !== localId && a.id !== mapped.id;
    }).concat([mapped]);
    if (localId) setExamToken(localId, "");
    delete autosaveState[localId];
    saveState();
    return clone(mapped);
  }

  function wait(ms) {
    return new Promise(function (resolve) { window.setTimeout(resolve, ms); });
  }

  async function submitAttempt(attemptId) {
    var attempts = state.db.attempts || [];
    var localAttempt = attempts.find(function (a) { return a.id === attemptId; }) || null;
    if (!localAttempt) return null;
    if (localAttempt.status === "submitted") return clone(localAttempt);
    if (!localAttempt.sessionId) {
      throw new Error("This attempt was started by an older version of the portal. Please restart the test.");
    }
    var sessionId = localAttempt.sessionId;
    await flushAutosave(sessionId).catch(function () {});

    if (!localAttempt.submitKey) {
      localAttempt.submitKey = "submit-" + sessionId + "-" + Math.random().toString(36).slice(2, 10);
      saveState();
    }
    var latest = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || localAttempt;
    var entry = getAutosave(sessionId);
    var finalPayload = buildProgressPayload(latest, entry);
    var body = JSON.stringify({ sessionId: sessionId, answers: finalPayload.answers, timeSpent: finalPayload.timeSpent });

    var lastError = null;
    for (var tryIndex = 0; tryIndex < 4; tryIndex += 1) {
      try {
        var response = await examRequest(sessionId, "/api/attempt", {
          method: "POST",
          headers: { "Idempotency-Key": localAttempt.submitKey },
          body: body,
        });
        return replaceLocalWithResult(attemptId, response.attempt);
      } catch (error) {
        lastError = error;
        var code = error && error.code;
        if ((code === "EXAM_EXPIRED" || code === "SESSION_CLOSED") && error.data && error.data.attemptId) {
          // Time ran out: the server finalized the saved answers. Show that result.
          var remote = await getAttemptResult(error.data.attemptId);
          if (remote) return replaceLocalWithResult(attemptId, Object.assign({}, remote, { id: error.data.attemptId }));
          throw error;
        }
        var retryable = !error.status || error.status >= 500 || code === "IDEMPOTENCY_IN_PROGRESS" || code === "FINALIZE_BUSY";
        if (!retryable) throw error;
        await wait(1000 * Math.pow(2, tryIndex));
      }
    }
    throw lastError;
  }

  /** Quit/restart: submits the saved answers (counts as an attempt) and clears the local mirror. */
  async function discardAttempt(attemptId) {
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || null;
    if (!attempt) return { ok: true };
    if (!attempt.sessionId) {
      state.db.attempts = (state.db.attempts || []).filter(function (a) { return a.id !== attemptId; });
      saveState();
      return { ok: true };
    }
    await flushAutosave(attempt.sessionId).catch(function () {});
    var abandon = function () {
      return examRequest(attempt.sessionId, "/api/attempt/session/" + encodeURIComponent(attempt.sessionId) + "/abandon", { method: "POST", body: "{}" });
    };
    var response;
    try {
      response = await abandon();
    } catch (error) {
      if (error && error.code === "EXAM_ACTIVE_ELSEWHERE") {
        await takeoverExam(attempt.sessionId);
        response = await abandon();
      } else if (error && (error.code === "EXAM_EXPIRED" || error.code === "SESSION_CLOSED")) {
        response = null;
      } else {
        throw error;
      }
    }
    if (response && response.attempt) {
      replaceLocalWithResult(attemptId, response.attempt);
    } else {
      state.db.attempts = (state.db.attempts || []).filter(function (a) { return a.id !== attemptId; });
      saveState();
    }
    return { ok: true };
  }

  /** For an in-progress mirror whose server deadline passed: find the server-finalized attempt. */
  async function resolveExpiredAttempt(attemptId) {
    var attempt = (state.db.attempts || []).find(function (a) { return a.id === attemptId; }) || null;
    if (!attempt) return null;
    await api("/api/attempt/sessions/active", { method: "GET" }).catch(function () {});
    var payload = await api("/api/attempts", { method: "GET" });
    var match = ((payload && payload.attempts) || []).find(function (remote) {
      return remote.sessionId && remote.sessionId === attempt.sessionId;
    });
    if (!match) {
      state.db.attempts = (state.db.attempts || []).filter(function (a) { return a.id !== attemptId; });
      saveState();
      return null;
    }
    return replaceLocalWithResult(attemptId, match);
  }

  /** Sends integrity telemetry; the server owns the count and any strict-mode auto-submit. */
  async function sendIntegrityEvents(sessionId, events) {
    var data = await examRequest(sessionId, "/api/attempt/session/" + encodeURIComponent(sessionId) + "/events", {
      method: "POST",
      body: JSON.stringify({ events: events }),
    });
    if (data && data.autoSubmitted) {
      handleSessionClosed(sessionId, { data: { attemptId: data.attemptId } });
    }
    return data;
  }

  function isAttemptPastDeadline(attempt) {
    if (!attempt || attempt.status !== "in_progress" || !attempt.serverDeadlines) return false;
    var finalMs = attempt.serverDeadlines.REAP || attempt.serverDeadlines.final;
    return Number.isFinite(finalMs) && serverNow() > finalMs + Number(attempt.graceMs || 60000);
  }

  function listUserAttempts(userId) {
    return (state.db.attempts || [])
      .filter(function (a) { return a.userId === userId; })
      .slice()
      .sort(function (a, b) {
        var aTime = new Date(a.submittedAt || a.startedAt).getTime();
        var bTime = new Date(b.submittedAt || b.startedAt).getTime();
        return bTime - aTime;
      })
      .map(clone);
  }

  function getDashboardSnapshot(userId) {
    var tests = (state.db.tests || []).filter(function (t) { 
      // Scheduled tests are listed too (with their opening time); they can't be started early.
      if (t.status !== "live" && t.status !== "scheduled") return false;
      if (t.isPractice && t.createdBy !== userId) return false;
      return true;
    });
    var attempts = listUserAttempts(userId);
    var submitted = attempts.filter(function (a) { return a.status === "submitted" && a.result; });
    return {
      tests: clone(tests),
      attempts: clone(attempts),
      completedCount: submitted.length,
      bestScore: submitted.length ? Math.max.apply(null, submitted.map(function (a) { return a.result.score; })) : 0,
      bestPercentile: submitted.length ? Math.max.apply(null, submitted.map(function (a) { return a.result.percentile; })) : 0,
    };
  }

  function getAdminSnapshot() {
    return clone(state.db.adminSnapshot || { users: [], tests: [], questions: [], attempts: [] });
  }

  function getAppConfig() {
    return clone(state.db.appConfig || { ugeeExamDate: null, featuredTestId: "", noticeTitle: "", noticeBody: "" });
  }

  function listReminders() {
    return clone(state.db.reminders || []);
  }

  async function createTest(input) {
    var mapped = mapAdminTestPayload(input, null);
    var data = await api("/api/tests", { method: "POST", body: JSON.stringify(mapped) });
    await refreshFromRemote();
    return data.test || null;
  }

  function normalizeQuestionUploadFiles(value) {
    if (!value) return [];
    if (Array.isArray(value)) {
      return value.filter(Boolean);
    }
    return [value].filter(Boolean);
  }

  function appendQuestionUploadFiles(form, value) {
    var files = normalizeQuestionUploadFiles(value);
    files.forEach(function (file) {
      form.append(files.length === 1 ? "image" : "images", file);
    });
  }

  async function uploadQuestionImages(value) {
    var files = normalizeQuestionUploadFiles(value);
    if (!files.length) {
      return [];
    }
    var form = new FormData();
    appendQuestionUploadFiles(form, files);
    var data = await apiForm("/api/upload-image", "POST", form);
    if (Array.isArray(data && data.urls)) {
      return data.urls.slice();
    }
    if (data && data.url) {
      return [String(data.url)];
    }
    return [];
  }

  async function updateTest(testId, input) {
    var existing = getTestById(testId);
    var mapped = mapAdminTestPayload(input, existing);
    var data = await api("/api/tests/" + encodeURIComponent(testId), { method: "PUT", body: JSON.stringify(mapped) });
    await refreshFromRemote();
    return data.test || null;
  }

  async function reorderTests(testIdsInOrder) {
    var orderedIds = (testIdsInOrder || [])
      .map(function (id) { return String(id || "").trim(); })
      .filter(Boolean);
    // One request for the whole order (it used to be one PUT per test).
    await api("/api/admin/tests/reorder", { method: "POST", body: JSON.stringify({ ids: orderedIds }) });
    await refreshFromRemote();
  }


  async function deleteTest(testId) {
    await api("/api/tests/" + encodeURIComponent(testId), { method: "DELETE" });
    await refreshFromRemote();
    return { ok: true };
  }

  async function createQuestion(input) {
    var testId = input && input.testId ? String(input.testId) : "";
    var files = arguments.length > 1 ? arguments[1] : null;
    var mapped = mapAdminQuestionPayload(input);
    var form = new FormData();
    Object.keys(mapped).forEach(function (key) {
      if (mapped[key] === undefined || mapped[key] === null) return;
      if (key === "options" || key === "imageUrls" || key === "imageWidths") {
        form.append(key, JSON.stringify(mapped[key]));
      } else {
        form.append(key, String(mapped[key]));
      }
    });
    appendQuestionUploadFiles(form, files);
    var data = await apiForm("/api/admin/questions", "POST", form);
    if (testId && data && data.question && data.question.id) {
      await api("/api/admin/attach", { method: "POST", body: JSON.stringify({ testId: testId, questionId: data.question.id }) });
    }
    await refreshFromRemote();
    return data.question || null;
  }

  async function updateQuestion(questionId, input) {
    var testId = input && input.testId ? String(input.testId) : "";
    var files = arguments.length > 2 ? arguments[2] : null;
    var hasFields = false;
    if (input && typeof input === "object") {
      ["section", "topic", "difficulty", "prompt", "passage", "imageUrls", "imageWidths", "options", "correctOption", "explanation", "marks", "negativeMarks"].forEach(function (key) {
        if (Object.prototype.hasOwnProperty.call(input, key)) {
          hasFields = true;
        }
      });
    }
    var mapped = hasFields ? mapAdminQuestionPayload(input) : {};
    var form = new FormData();
    Object.keys(mapped).forEach(function (key) {
      if (mapped[key] === undefined || mapped[key] === null) return;
      if (key === "options" || key === "imageUrls" || key === "imageWidths") {
        form.append(key, JSON.stringify(mapped[key]));
      } else {
        form.append(key, String(mapped[key]));
      }
    });
    appendQuestionUploadFiles(form, files);
    var data = await apiForm("/api/admin/questions/" + encodeURIComponent(questionId), "PUT", form);
    if (testId) {
      await api("/api/admin/attach", { method: "POST", body: JSON.stringify({ testId: testId, questionId: questionId }) });
    }
    await refreshFromRemote();
    return data.question || null;
  }

  async function deleteQuestion(questionId) {
    await api("/api/admin/questions/" + encodeURIComponent(questionId), { method: "DELETE" });
    await refreshFromRemote();
    return { ok: true };
  }

  async function attachQuestionToTest(testId, questionId) {
    await api("/api/admin/attach", { method: "POST", body: JSON.stringify({ testId: testId, questionId: questionId }) });
    await refreshFromRemote();
    return { ok: true };
  }

  async function detachQuestionFromTest(testId, questionId) {
    await api("/api/admin/detach", { method: "POST", body: JSON.stringify({ testId: testId, questionId: questionId }) });
    await refreshFromRemote();
    return { ok: true };
  }

  async function attachQuestionsBulk(testId, questionIds) {
    await api("/api/admin/attach-bulk", { method: "POST", body: JSON.stringify({ testId: testId, questionIds: questionIds }) });
    await refreshFromRemote();
    return { ok: true };
  }

  // "What's new" notes: students get the newest unseen one; admins manage them in Studio.
  async function getWhatsNew(latest) {
    var data = await api("/api/whats-new" + (latest ? "?latest=1" : ""), { method: "GET" });
    return (data && data.note) || null;
  }

  async function markWhatsNewSeen() {
    return api("/api/whats-new/seen", { method: "POST", body: "{}" });
  }

  async function listReleaseNotes() {
    var data = await api("/api/admin/whats-new", { method: "GET" });
    return (data && data.notes) || [];
  }

  async function saveReleaseNote(id, note) {
    var data = await api("/api/admin/whats-new" + (id ? "/" + encodeURIComponent(id) : ""), { method: id ? "PUT" : "POST", body: JSON.stringify(note) });
    return data.note;
  }

  async function setReleaseNotePublished(id, published) {
    var data = await api("/api/admin/whats-new/" + encodeURIComponent(id) + (published ? "/publish" : "/unpublish"), { method: "POST", body: "{}" });
    return data.note;
  }

  async function deleteReleaseNote(id) {
    return api("/api/admin/whats-new/" + encodeURIComponent(id), { method: "DELETE" });
  }

  // Import from Excel/CSV: the preview saves nothing; the commit saves every question or none.
  async function previewQuestionImport(file, testId) {
    var form = new FormData();
    form.append("file", file);
    if (testId) form.append("testId", String(testId));
    return apiForm("/api/admin/questions/import/preview", "POST", form);
  }

  async function commitQuestionImport(questions, testId, options) {
    var body = { questions: questions || [] };
    if (testId) body.testId = String(testId);
    // Practice-bank imports: { bank: "practice", practiceTier: "free" | "paid" }, never a test.
    if (options && options.bank === "practice") {
      body.bank = "practice";
      body.practiceTier = options.practiceTier === "paid" ? "paid" : "free";
      delete body.testId;
    }
    var data = await api("/api/admin/questions/import/commit", { method: "POST", body: JSON.stringify(body) });
    await refreshFromRemote();
    return data;
  }

  async function detachQuestionsBulk(testId, questionIds) {
    await api("/api/admin/detach-bulk", { method: "POST", body: JSON.stringify({ testId: testId, questionIds: questionIds }) });
    await refreshFromRemote();
    return { ok: true };
  }

  async function reorderTestQuestions(testId, questionIds) {
    await api("/api/admin/reorder-questions", { method: "POST", body: JSON.stringify({ testId: testId, questionIds: questionIds }) });
    await refreshFromRemote();
    return { ok: true };
  }

  async function duplicateTest(testId) {
    var res = await api("/api/admin/test/" + encodeURIComponent(String(testId)) + "/duplicate", { method: "POST" });
    await refreshFromRemote();
    return res;
  }

  async function generateQuestionsRandom(params) {
    return api("/api/admin/generate-questions", { method: "POST", body: JSON.stringify(params || {}) });
  }

  async function attachRandomQuestionsToTest(testId, counts) {
    counts = counts || {};
    var suprNeeded = Number(counts.SUPR || 0);
    var reapNeeded = Number(counts.REAP || 0);
    var test = getTestById(testId);
    if (!test) throw new Error("Test not found.");

    var previousQuestionIds = (test.questions || []).slice();

    var allQuestions = getQuestions();
    var attachedQuestions = getQuestionsForTest(testId);
    var attachedIds = attachedQuestions.map(function (q) { return q.id; });

    var availableSupr = allQuestions.filter(function (q) {
      return String(q.section || "SUPR").toUpperCase() === "SUPR" && attachedIds.indexOf(q.id) === -1;
    });
    var availableReap = allQuestions.filter(function (q) {
      return String(q.section || "SUPR").toUpperCase() === "REAP" && attachedIds.indexOf(q.id) === -1;
    });

    function shuffle(arr) {
      var copy = arr.slice();
      for (var i = copy.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var temp = copy[i];
        copy[i] = copy[j];
        copy[j] = temp;
      }
      return copy;
    }

    var selectedSupr = shuffle(availableSupr).slice(0, suprNeeded).map(function (q) { return q.id; });
    var selectedReap = shuffle(availableReap).slice(0, reapNeeded).map(function (q) { return q.id; });

    var toAttach = selectedSupr.concat(selectedReap);
    if (!toAttach.length) {
      throw new Error("No additional available questions found in bank for SUPR or REAP sections.");
    }

    await attachQuestionsBulk(testId, toAttach);

    var updatedQuestions = getQuestionsForTest(testId);
    var sortedIds = sortQuestionsSuprFirst(updatedQuestions).map(function (q) { return q.id; });
    await reorderTestQuestions(testId, sortedIds);

    return {
      ok: true,
      attachedCount: toAttach.length,
      attachedIds: toAttach,
      previousQuestionIds: previousQuestionIds
    };
  }

  async function undoRandomQuestionsAttachment(testId, previousQuestionIds) {
    if (!Array.isArray(previousQuestionIds)) {
      throw new Error("No valid backup state to undo random generation.");
    }
    await reorderTestQuestions(testId, previousQuestionIds);
    return { ok: true, restoredCount: previousQuestionIds.length };
  }

  async function getAdminResults() {
    return api("/api/admin/results", { method: "GET" });
  }

  async function getAdminTrash() {
    return api("/api/admin/trash", { method: "GET" });
  }

  async function restoreTrash(kind, id) {
    var data = await api(
      "/api/admin/trash/" + encodeURIComponent(String(kind)) + "/" + encodeURIComponent(String(id)) + "/restore",
      { method: "POST" }
    );
    await refreshFromRemote();
    return data || { ok: true };
  }

  // Bulk helpers for the Studio: one request per item (each one is audited on the server),
  // a single refresh at the end. Items that fail are reported, the rest still go through.
  async function runEach(ids, request) {
    var done = [];
    var failed = [];
    var reattached = 0;
    for (var i = 0; i < ids.length; i++) {
      try {
        var data = await request(ids[i]);
        if (data && data.reattached) reattached += Number(data.reattached) || 0;
        done.push(ids[i]);
      } catch (error) {
        failed.push({ id: ids[i], message: (error && error.message) || "Failed." });
      }
    }
    if (done.length) await refreshFromRemote();
    return { done: done, failed: failed, reattached: reattached };
  }

  function deleteQuestionsMany(questionIds) {
    return runEach(questionIds || [], function (id) {
      return api("/api/admin/questions/" + encodeURIComponent(id), { method: "DELETE" });
    });
  }

  function restoreTrashMany(kind, ids) {
    return runEach(ids || [], function (id) {
      return api("/api/admin/trash/" + encodeURIComponent(String(kind)) + "/" + encodeURIComponent(String(id)) + "/restore", { method: "POST" });
    });
  }

  function purgeTrashMany(kind, ids) {
    return runEach(ids || [], function (id) {
      return api("/api/admin/trash/" + encodeURIComponent(String(kind)) + "/" + encodeURIComponent(String(id)) + "/purge", { method: "DELETE" });
    });
  }

  async function purgeTrash(kind, id) {
    await api(
      "/api/admin/trash/" + encodeURIComponent(String(kind)) + "/" + encodeURIComponent(String(id)) + "/purge",
      { method: "DELETE" }
    );
    await refreshFromRemote();
    return { ok: true };
  }

  async function deleteUser(userId) {
    await api("/api/admin/users/" + encodeURIComponent(String(userId)), { method: "DELETE" });
    await refreshFromRemote();
    return { ok: true };
  }

  async function exportMyData() {
    return api("/api/account/export", { method: "GET" });
  }

  // Server enforces the limits (3 changes, one per 72 h); the session copy is updated so every
  // place that shows the name picks it up on the next render.
  async function changeMyName(name) {
    var res = await api("/api/account/name", { method: "PATCH", body: JSON.stringify({ name: String(name || "") }) });
    if (state.session.user && res) {
      state.session.user.name = res.name;
      state.session.user.nameChangesLeft = res.nameChangesLeft;
      state.session.user.nextNameChangeAt = res.nextNameChangeAt;
      // The rename is committed by now: only a /me sent after this moment may replace this copy.
      state.session.userAt = Date.now();
      saveState();
    }
    return res;
  }

  async function deleteMyAccount(payload) {
    var res = await api("/api/account", { method: "DELETE", body: JSON.stringify(payload || {}) });
    clearSession();
    return res;
  }

  async function logoutAllDevices() {
    try {
      await api("/api/auth/logout-all", { method: "POST", body: "{}" });
    } finally {
      clearSession();
    }
  }

  async function getInterpretation(attemptId) {
    var data = await api("/api/analysis/" + encodeURIComponent(String(attemptId)) + "/interpretation", { method: "GET" });
    return data && data.interpretation ? data.interpretation : null;
  }

  async function getAttemptIntegrity(attemptId) {
    return api("/api/admin/attempts/" + encodeURIComponent(attemptId) + "/integrity", { method: "GET" });
  }

  async function invalidateAttempt(attemptId, reason, restore) {
    return api("/api/admin/attempts/" + encodeURIComponent(attemptId) + "/invalidate", {
      method: "POST",
      body: JSON.stringify({ reason: String(reason || ""), restore: !!restore }),
    });
  }

  async function getAdminLeaderboard(testId) {
    return api("/api/admin/leaderboard?testId=" + encodeURIComponent(String(testId || "")), { method: "GET" });
  }

  async function getAdminTestAnalytics(testId) {
    return api("/api/admin/test/" + encodeURIComponent(String(testId || "")) + "/analytics", { method: "GET" });
  }

  async function updateAppConfig(input) {
    var payload = await api("/api/admin/config", { method: "PUT", body: JSON.stringify(input || {}) });
    state.db.appConfig = Object.assign({}, state.db.appConfig || {}, payload && payload.appConfig ? payload.appConfig : {});
    if (state.db.adminSnapshot) {
      state.db.adminSnapshot.appConfig = clone(state.db.appConfig);
    }
    saveState();
    return clone(state.db.appConfig);
  }

  async function submitQotdAttempt(payload) {
    if (!state.session.user) return null;
    var res = await api("/api/tests/qotd-attempt", { method: "POST", body: JSON.stringify(payload || {}) });
    var result = res && res.result ? res.result : null;
    if (result && state.db.qotd && state.db.qotd.id === result.questionId) {
      state.db.qotd.attempt = result;
      saveState();
    }
    return result;
  }

  async function createReminder(input) {
    var payload = await api("/api/reminders", { method: "POST", body: JSON.stringify(input || {}) });
    if (payload && payload.reminder) {
      state.db.reminders = (state.db.reminders || []).concat([mapReminderData(payload.reminder)]);
      saveState();
      return mapReminderData(payload.reminder);
    }
    return null;
  }

  async function updateReminder(reminderId, input) {
    var payload = await api("/api/reminders/" + encodeURIComponent(String(reminderId || "")), { method: "PUT", body: JSON.stringify(input || {}) });
    if (payload && payload.reminder) {
      state.db.reminders = (state.db.reminders || []).map(function (item) {
        return item.id === String(reminderId || "") ? mapReminderData(payload.reminder) : item;
      });
      saveState();
      return mapReminderData(payload.reminder);
    }
    return null;
  }

  async function deleteReminder(reminderId) {
    await api("/api/reminders/" + encodeURIComponent(String(reminderId || "")), { method: "DELETE" });
    state.db.reminders = (state.db.reminders || []).filter(function (item) {
      return item.id !== String(reminderId || "");
    });
    saveState();
    return { ok: true };
  }

  async function getAttemptAnalysis(attemptId) {
    var attempt;
    var payload = await api("/api/analysis/" + encodeURIComponent(String(attemptId || "")), { method: "GET" });
    var summary = payload && payload.summary ? payload.summary : null;
    if (!summary) return null;
    attempt = (state.db.attempts || []).find(function (item) { return item.id === attemptId; });
    if (attempt && attempt.result) {
      attempt.result.analysis = summary.analysis || attempt.result.analysis || null;
      attempt.result.totalTime = summary.totalTime;
      attempt.result.unattemptedCount = summary.unattemptedCount;
      if (summary.sectionWise) {
        attempt.result.sectionScores = {
          SUPR: {
            score: Number(summary.sectionWise.SUPR && summary.sectionWise.SUPR.score || 0),
            correct: Number(summary.sectionWise.SUPR && summary.sectionWise.SUPR.correct || 0),
            wrong: Number(summary.sectionWise.SUPR && summary.sectionWise.SUPR.wrong || 0),
            skipped: Number(summary.sectionWise.SUPR && summary.sectionWise.SUPR.skipped || 0),
          },
          REAP: {
            score: Number(summary.sectionWise.REAP && summary.sectionWise.REAP.score || 0),
            correct: Number(summary.sectionWise.REAP && summary.sectionWise.REAP.correct || 0),
            wrong: Number(summary.sectionWise.REAP && summary.sectionWise.REAP.wrong || 0),
            skipped: Number(summary.sectionWise.REAP && summary.sectionWise.REAP.skipped || 0),
          },
        };
      }
      if (attempt.resultSnapshot) {
        attempt.resultSnapshot.result = clone(attempt.result);
      }
      saveState();
    }
    return summary;
  }

  // ---- Paid-content protection (js/contentGuard.js, docs/CONTENT_PROTECTION.md) ----
  var SIGNED_OUT_REASON_KEY = "aceiiit.signedOutReason";

  /** Why this device was signed out (device cap). Kept until the next sign-in (setSessionUser). */
  function takeSignedOutReason() {
    try {
      return window.sessionStorage.getItem(SIGNED_OUT_REASON_KEY) || "";
    } catch (_e) {
      return "";
    }
  }

  function adminContentGuardLookup(code) {
    return api("/api/admin/content-guard/lookup?code=" + encodeURIComponent(String(code || "")), { method: "GET" });
  }

  function adminContentGuardWatchList(days) {
    return api("/api/admin/content-guard/watch-list?days=" + encodeURIComponent(String(days || 7)), { method: "GET" });
  }

  function adminRevokeContentAccess(userId, reason) {
    return api("/api/admin/content-guard/users/" + encodeURIComponent(String(userId || "")) + "/revoke-access", { method: "POST", body: JSON.stringify({ reason: reason }) });
  }

  function adminRestoreContentAccess(userId) {
    return api("/api/admin/content-guard/users/" + encodeURIComponent(String(userId || "")) + "/restore-access", { method: "POST", body: "{}" });
  }

  function adminRevokeUserSessions(userId) {
    return api("/api/admin/users/" + encodeURIComponent(String(userId || "")) + "/revoke-sessions", { method: "POST", body: "{}" });
  }

  function getContentGuardContext() {
    return api("/api/content-guard/context", { method: "GET" });
  }

  /** keepalive: used when the page is being hidden/closed, so the batch still reaches the server. */
  function postContentGuardEvents(events, keepalive) {
    if (keepalive) {
      try {
        fetch("/api/content-guard/events", {
          method: "POST",
          keepalive: true,
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": readCookie(CSRF_COOKIE) },
          body: JSON.stringify({ events: events }),
        }).catch(function () {});
      } catch (_err) {}
      return Promise.resolve(null);
    }
    return api("/api/content-guard/events", { method: "POST", body: JSON.stringify({ events: events }) });
  }

  async function getAttemptQuestionReview(attemptId, page, limit) {
    var query = "?page=" + encodeURIComponent(String(page || 1)) + "&limit=" + encodeURIComponent(String(limit || 20));
    try {
      var resultPayload = await api("/api/result/" + encodeURIComponent(String(attemptId || "")) + query + "&includeReview=1", { method: "GET" });
      return {
        questions: resultPayload && resultPayload.questions ? resultPayload.questions : [],
        pagination: resultPayload && resultPayload.pagination ? resultPayload.pagination : {
          page: Number(page || 1),
          limit: Number(limit || 20),
          total: 0,
          pages: 1,
          hasMore: false,
        },
      };
    } catch (error) {
      if (error && error.status !== 404) {
        throw error;
      }
      return api("/api/analysis/" + encodeURIComponent(String(attemptId || "")) + "/questions" + query, { method: "GET" });
    }
  }

  // Admin question bank, paginated on the server. Results are merged into the local cache so
  // a bank question can be opened in the editor like an attached one.
  async function listAdminQuestions(params) {
    var query = Object.keys(params || {}).filter(function (key) {
      return params[key] !== undefined && params[key] !== null && params[key] !== "" && params[key] !== "all";
    }).map(function (key) {
      return encodeURIComponent(key) + "=" + encodeURIComponent(String(params[key]));
    }).join("&");
    var res = await api("/api/admin/questions" + (query ? "?" + query : ""), { method: "GET" });
    mergeQuestions(res.questions || []);
    return res;
  }

  // ---- Studio → Practice bank -------------------------------------------------------------
  // The separate bank custom practice draws from. Kept out of state.db.questions so these
  // questions never show up in the mock-test builder.
  async function getPracticeBank() {
    return api("/api/admin/practice-bank", { method: "GET" });
  }

  async function updatePracticeSettings(settings) {
    var data = await api("/api/admin/practice-bank/settings", { method: "PUT", body: JSON.stringify({ freeSessionLimit: Number(settings && settings.freeSessionLimit) }) });
    return (data && data.settings) || null;
  }

  async function listPracticeBankQuestions(params) {
    var all = Object.assign({}, params || {}, { bank: "practice" });
    var query = Object.keys(all).filter(function (key) {
      return all[key] !== undefined && all[key] !== null && all[key] !== "" && all[key] !== "all";
    }).map(function (key) {
      return encodeURIComponent(key) + "=" + encodeURIComponent(String(all[key]));
    }).join("&");
    return api("/api/admin/questions?" + query, { method: "GET" });
  }

  /** Creates (no id) or updates a practice-bank question. Only the given fields are sent. */
  async function savePracticeQuestion(questionId, input) {
    var form = new FormData();
    var fields = Object.assign({}, input || {}, { bank: "practice" });
    Object.keys(fields).forEach(function (key) {
      var value = fields[key];
      if (value === undefined || value === null) return;
      form.append(key, Array.isArray(value) ? JSON.stringify(value) : String(value));
    });
    var data = questionId
      ? await apiForm("/api/admin/questions/" + encodeURIComponent(questionId), "PUT", form)
      : await apiForm("/api/admin/questions", "POST", form);
    return (data && data.question) || null;
  }

  async function deletePracticeQuestion(questionId) {
    await api("/api/admin/questions/" + encodeURIComponent(questionId), { method: "DELETE" });
    return { ok: true };
  }

  function mergeQuestions(list) {
    var byId = {};
    (state.db.questions || []).forEach(function (q, index) { byId[q.id] = index; });
    (list || []).forEach(function (q) {
      if (byId[q.id] !== undefined) state.db.questions[byId[q.id]] = q;
      else {
        byId[q.id] = state.db.questions.length;
        state.db.questions.push(q);
      }
    });
  }

  /** Full backup: tests plus every question in the bank (fetched page by page). */
  async function exportData() {
    var all = [];
    for (var page = 1; page <= 1000; page += 1) {
      var res = await api("/api/admin/questions?limit=100&page=" + page, { method: "GET" });
      all = all.concat(res.questions || []);
      if (page >= (res.pages || 1)) break;
    }
    var tests = (state.db.tests || []).filter(function (t) { return t && !t.isPractice; });
    return JSON.stringify({ tests: tests, questions: all }, null, 2);
  }

  function importData() {
    throw new Error("Import is not supported in API mode.");
  }

  async function verifyUserPayment(userId) {
    var res = await api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/verify-payment", { method: "POST" });
    await refreshFromRemote();
    return res;
  }

  async function revokeUserPayment(userId) {
    var res = await api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/revoke-payment", { method: "POST" });
    await refreshFromRemote();
    return res;
  }

  async function listPayments(params) {
    var q = new URLSearchParams(params || {}).toString();
    return api("/api/admin/payments" + (q ? "?" + q : ""), { method: "GET" });
  }

  async function createPayment(input) {
    return api("/api/admin/payments", { method: "POST", body: JSON.stringify(input || {}) });
  }

  async function verifyPaymentNew(paymentId, sendEmail) {
    var res = await api("/api/admin/payments/" + encodeURIComponent(String(paymentId)) + "/verify", {
      method: "POST",
      body: JSON.stringify({ sendEmail: sendEmail !== false }),
    });
    await refreshFromRemote();
    return res;
  }

  async function revokePaymentNew(paymentId) {
    var res = await api("/api/admin/payments/" + encodeURIComponent(String(paymentId)) + "/revoke", { method: "POST" });
    await refreshFromRemote();
    return res;
  }

  async function resendPaymentEmail(paymentId) {
    return api("/api/admin/payments/" + encodeURIComponent(String(paymentId)) + "/resend-email", { method: "POST" });
  }

  async function resendReminderEmail(reminderId) {
    return api("/api/reminders/" + encodeURIComponent(String(reminderId)) + "/resend", { method: "POST" });
  }

  async function listUsersExtended(params) {
    var q = new URLSearchParams(params || {}).toString();
    return api("/api/admin/users-list" + (q ? "?" + q : ""), { method: "GET" });
  }

  async function getUserDetailsExtended(userId) {
    return api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/details", { method: "GET" });
  }

  // ACEIIIT Mentor (signed-in student). Tier and remaining replies always come from the server.
  async function getMentorUsage() {
    var data = await api("/api/mentor/usage", { method: "GET" });
    return data && data.usage ? data.usage : null;
  }

  async function listMentorConversations() {
    var data = await api("/api/mentor/conversations", { method: "GET" });
    return data && Array.isArray(data.conversations) ? data.conversations : [];
  }

  async function createMentorConversation(attemptId, questionId) {
    var body = attemptId ? { attemptId: String(attemptId) } : {};
    if (attemptId && questionId) body.questionId = String(questionId);
    var data = await api("/api/mentor/conversations", { method: "POST", body: JSON.stringify(body) });
    return data && data.conversation ? data.conversation : null;
  }

  async function getMentorConversation(conversationId) {
    return api("/api/mentor/conversations/" + encodeURIComponent(String(conversationId)), { method: "GET" });
  }

  async function deleteMentorConversation(conversationId) {
    return api("/api/mentor/conversations/" + encodeURIComponent(String(conversationId)), { method: "DELETE" });
  }

  async function sendMentorMessage(conversationId, content, clientMessageId) {
    return api("/api/mentor/conversations/" + encodeURIComponent(String(conversationId)) + "/messages", {
      method: "POST",
      body: JSON.stringify({ content: String(content || ""), clientMessageId: String(clientMessageId || "") }),
    });
  }

  async function getAdminMentor() {
    return api("/api/admin/mentor", { method: "GET" });
  }

  async function updateAdminMentor(patch) {
    return api("/api/admin/mentor", { method: "PUT", body: JSON.stringify(patch || {}) });
  }

  async function getUserSiteOrders(userId) {
    return api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/site-orders", { method: "GET" });
  }

  async function listSeasons() {
    return api("/api/admin/seasons", { method: "GET" });
  }

  async function createSeason(data) {
    return api("/api/admin/seasons", { method: "POST", body: JSON.stringify(data || {}) });
  }

  async function activateSeason(seasonId) {
    return api("/api/admin/seasons/" + encodeURIComponent(String(seasonId)) + "/activate", { method: "POST" });
  }

  async function archiveSeason(seasonId) {
    return api("/api/admin/seasons/" + encodeURIComponent(String(seasonId)) + "/archive", { method: "POST" });
  }

  async function duplicateSeason(seasonId, data) {
    return api("/api/admin/seasons/" + encodeURIComponent(String(seasonId)) + "/duplicate", { method: "POST", body: JSON.stringify(data || {}) });
  }

  async function publishTest(testId) {
    var res = await api("/api/admin/test/" + encodeURIComponent(String(testId)) + "/publish", { method: "POST" });
    await refreshFromRemote();
    return res;
  }

  async function getDashboardMetrics() {
    return api("/api/admin/dashboard", { method: "GET" });
  }

  async function getAuditLogs(params) {
    var q = new URLSearchParams(params || {}).toString();
    return api("/api/admin/audit-logs" + (q ? "?" + q : ""), { method: "GET" });
  }

  // ---------------------------------------------------------------------------------------------
  // Bookmarks: account-backed (/api/bookmarks), offline-first.
  //
  // Model: `base` is the server's list as last seen (mirrored to localStorage per user for
  // instant first paint and offline use). `queue` holds the user's unsynced changes (persisted
  // per user). What the UI sees is base with the queue replayed on top, so every change shows
  // at once and survives reloads; the queue flushes in order when online. On refetch the
  // server wins and only the still-queued changes are replayed. Old browser-only bookmarks
  // (state.db.bookmarks[userId]) keep showing until /api/bookmarks/import confirms them.
  // Only the signed-in user's bookmarks are ever loaded, shown or sent.
  // ---------------------------------------------------------------------------------------------
  var BM_CACHE_PREFIX = "aceiiit.bookmarks.v2.";
  var BM_QUEUE_PREFIX = "aceiiit.bookmarks.queue.v2.";
  var BM_LOCK_PREFIX = "aceiiit.bookmarks.lock.v2.";
  var BM_REFRESH_MIN_MS = 30 * 1000;
  var BM_IMPORT_CHUNK = 200;
  var BM_IMPORT_CHUNK_BYTES = 1500 * 1024;
  var BM_REASONS = ["silly", "concept", "formula", "tricky", "revisit"];
  var BM_SRS_DAYS = [0, 1, 3, 7, 14, 30];
  var BM_DAY_MS = 24 * 60 * 60 * 1000;
  var BM_IST_OFFSET_MS = 330 * 60 * 1000;
  var BM_OBJECT_ID = /^[a-f0-9]{24}$/i;
  var bmTabId = "t" + Math.random().toString(36).slice(2) + Date.now().toString(36);

  var bm = {
    userId: null,
    base: [],
    lastSyncedAt: null,
    queue: [],
    items: [],
    view: null,
    listeners: [],
    waiters: {},
    trash: {},
    chain: Promise.resolve(),
    retryTimer: null,
    backoffMs: 0,
    saveTimer: null,
    offline: false,
    lastError: null,
    lastRefreshAt: 0,
    migrating: false,
    serverOffsetMs: 0,
  };

  function bmSessionUserId() {
    return state.session.user && state.session.user.id ? String(state.session.user.id) : null;
  }

  function bmNow() {
    return Date.now() + bm.serverOffsetMs;
  }

  function bmOpId() {
    return "bm" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  }

  function bmLoadQueue(userId) {
    var q = loadJson(BM_QUEUE_PREFIX + userId, []);
    return Array.isArray(q) ? q.filter(function (op) { return op && op.opId && op.type; }) : [];
  }

  function bmSaveQueue(userId, queue) {
    try {
      if (queue.length) saveJson(BM_QUEUE_PREFIX + userId, queue);
      else localStorage.removeItem(BM_QUEUE_PREFIX + userId);
    } catch (_err) {
      // Storage full: the queue still lives in memory for this tab.
    }
  }

  /** Read-modify-write of the persisted queue in one synchronous step (other tabs share it). */
  function bmMutateQueue(fn) {
    if (!bm.userId) return;
    var queue = bmLoadQueue(bm.userId);
    queue = fn(queue) || queue;
    bmSaveQueue(bm.userId, queue);
    bm.queue = queue;
  }

  function bmWriteBase() {
    if (bm.saveTimer) { window.clearTimeout(bm.saveTimer); bm.saveTimer = null; }
    if (!bm.userId) return;
    try {
      saveJson(BM_CACHE_PREFIX + bm.userId, { items: bm.base, lastSyncedAt: bm.lastSyncedAt });
    } catch (_err) {
      // Storage full: the mirror is only a cache; the server keeps the bookmarks.
      try { localStorage.removeItem(BM_CACHE_PREFIX + bm.userId); } catch (_e) { /* ignore */ }
    }
  }

  function bmScheduleBaseWrite() {
    if (bm.saveTimer) window.clearTimeout(bm.saveTimer);
    bm.saveTimer = window.setTimeout(bmWriteBase, 300);
  }

  /** Points the in-memory store at this user (loading their mirror + queue). False if not signed in as them. */
  function bmEnsure(userId) {
    var current = bmSessionUserId();
    if (!userId || !current || String(userId) !== current) return false;
    if (bm.userId === current) return true;
    bmResetMemory();
    bm.userId = current;
    var cached = loadJson(BM_CACHE_PREFIX + current, null);
    bm.base = cached && Array.isArray(cached.items) ? cached.items.map(bmNormalize).filter(Boolean) : [];
    bm.lastSyncedAt = cached && cached.lastSyncedAt ? cached.lastSyncedAt : null;
    bm.queue = bmLoadQueue(current);
    bmRecompute(false);
    return true;
  }

  function bmResetMemory() {
    if (bm.retryTimer) window.clearTimeout(bm.retryTimer);
    if (bm.saveTimer) { window.clearTimeout(bm.saveTimer); bmWriteBase(); }
    Object.keys(bm.waiters).forEach(function (opId) {
      var err = new Error("Signed out before this bookmark change was sent. It will be sent next time you sign in.");
      err.code = "SIGNED_OUT";
      bm.waiters[opId].reject(err);
    });
    bm.userId = null;
    bm.base = [];
    bm.queue = [];
    bm.items = [];
    bm.view = null;
    bm.waiters = {};
    bm.trash = {};
    bm.retryTimer = null;
    bm.backoffMs = 0;
    bm.lastSyncedAt = null;
    bm.lastError = null;
    bm.lastRefreshAt = 0;
    bm.offline = false;
  }

  /** Sign-out: forget this user's bookmarks in memory and drop the mirror (unsent changes stay queued). */
  function bmOnSignOut() {
    var userId = bm.userId;
    bmResetMemory();
    if (userId) {
      try { localStorage.removeItem(BM_CACHE_PREFIX + userId); } catch (_err) { /* ignore */ }
    }
    bmNotify(userId);
  }

  function bmNotify(userId) {
    bm.listeners.slice().forEach(function (fn) {
      try { fn({ userId: userId || bm.userId }); } catch (_err) { /* a listener's bug must not break sync */ }
    });
  }

  function bmStr(value, max) {
    return typeof value === "string" ? value.slice(0, max) : (value === null || value === undefined ? "" : String(value).slice(0, max));
  }

  function bmNumOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  /** The normalized bookmark object every list/get function returns. */
  function bmNormalize(raw) {
    if (!raw || typeof raw !== "object" || !raw.id || !raw.questionId) return null;
    var s = raw.snapshot || {};
    var srs = raw.srs || {};
    return {
      id: String(raw.id),
      questionId: String(raw.questionId),
      seasonId: raw.seasonId || null,
      snapshot: {
        section: bmStr(s.section, 10),
        topic: bmStr(s.topic, 200),
        prompt: bmStr(s.prompt, 50000),
        passage: bmStr(s.passage, 100000),
        options: Array.isArray(s.options) ? s.options.map(function (o) { return bmStr(o, 10000); }) : [],
        correctOption: bmNumOrNull(s.correctOption),
        imageUrls: Array.isArray(s.imageUrls) ? s.imageUrls.map(function (u) { return bmStr(u, 2000); }) : [],
        imageWidths: Array.isArray(s.imageWidths) ? s.imageWidths.map(function (w) { return Number(w) || 0; }) : [],
        explanation: bmStr(s.explanation, 50000),
      },
      sources: Array.isArray(raw.sources) ? raw.sources.map(function (src) {
        return {
          attemptId: src && src.attemptId ? String(src.attemptId) : null,
          testId: src && src.testId ? String(src.testId) : null,
          testTitle: bmStr(src && src.testTitle, 200),
          questionNumber: bmNumOrNull(src && src.questionNumber),
          selectedOption: bmNumOrNull(src && src.selectedOption),
          status: src && (src.status === "correct" || src.status === "wrong") ? src.status : "skipped",
          timeSpent: Number(src && src.timeSpent) || 0,
          marks: bmNumOrNull(src && src.marks),
          negativeMarks: bmNumOrNull(src && src.negativeMarks),
          at: (src && src.at) || null,
        };
      }) : [],
      reasons: Array.isArray(raw.reasons) ? raw.reasons.filter(function (r) { return BM_REASONS.indexOf(r) !== -1; }) : [],
      note: bmStr(raw.note, 1000),
      collections: Array.isArray(raw.collections) ? raw.collections.map(function (c) { return bmStr(c, 40); }) : [],
      srs: {
        box: Number(srs.box) || 0,
        dueAt: srs.dueAt || null,
        lastReviewedAt: srs.lastReviewedAt || null,
        reviews: Number(srs.reviews) || 0,
        correctStreak: Number(srs.correctStreak) || 0,
        lapses: Number(srs.lapses) || 0,
      },
      masteredAt: raw.masteredAt || null,
      archivedAt: raw.archivedAt || null,
      createdAt: raw.createdAt || null,
      updatedAt: raw.updatedAt || null,
      pending: !!raw.pending,
    };
  }

  function bmFind(list, target) {
    if (!target) return -1;
    for (var i = 0; i < list.length; i += 1) {
      if ((target.id && list[i].id === target.id) || (target.questionId && list[i].questionId === target.questionId)) return i;
    }
    return -1;
  }

  function bmUniq(list) {
    return list.filter(function (v, i) { return list.indexOf(v) === i; });
  }

  function bmStartOfTomorrowIst(ms) {
    var local = ms + BM_IST_OFFSET_MS;
    return new Date(Math.floor(local / BM_DAY_MS) * BM_DAY_MS + BM_DAY_MS - BM_IST_OFFSET_MS).toISOString();
  }

  /** Same Leitner step as the server (controllers/bookmarkController.js nextSrs). */
  function bmNextSrs(srs, result, ms) {
    var box = Math.min(5, Math.max(0, Number(srs && srs.box) || 0));
    var reviews = (Number(srs && srs.reviews) || 0) + 1;
    var at = new Date(ms).toISOString();
    if (result === "again") {
      return { box: 1, dueAt: bmStartOfTomorrowIst(ms), lastReviewedAt: at, reviews: reviews, correctStreak: 0, lapses: (Number(srs && srs.lapses) || 0) + 1 };
    }
    var next = Math.min(5, box + 1);
    return { box: next, dueAt: new Date(ms + BM_SRS_DAYS[next] * BM_DAY_MS).toISOString(), lastReviewedAt: at, reviews: reviews, correctStreak: (Number(srs && srs.correctStreak) || 0) + 1, lapses: Number(srs && srs.lapses) || 0 };
  }

  function bmApplyPatch(item, patch, at) {
    if (Array.isArray(patch.reasons)) item.reasons = bmUniq(patch.reasons);
    if (patch.note !== undefined) item.note = String(patch.note);
    if (Array.isArray(patch.collections)) item.collections = bmUniq(patch.collections.map(function (c) { return String(c).trim(); }));
    if (patch.mastered !== undefined) item.masteredAt = patch.mastered ? (item.masteredAt || at) : null;
    if (patch.archived !== undefined) item.archivedAt = patch.archived ? (item.archivedAt || at) : null;
  }

  /** Optimistically applies one queued change to the list (mutates it). */
  function bmApplyOp(list, op) {
    var at = op.at || nowIso();
    var idx;
    var item;
    if (op.type === "save") {
      idx = bmFind(list, { questionId: op.questionId });
      if (idx === -1) {
        if (!op.local) return;
        item = bmNormalize(op.local);
        list.push(item);
      } else {
        item = list[idx];
        if (op.attemptId && !item.sources.some(function (s) { return s.attemptId === op.attemptId; }) && op.local && op.local.sources) {
          item.sources = item.sources.concat(op.local.sources);
        }
      }
      if (op.reasons) item.reasons = bmUniq(item.reasons.concat(op.reasons));
      if (op.note !== undefined) item.note = op.note;
    } else if (op.type === "update") {
      idx = bmFind(list, op.target);
      if (idx === -1) return;
      item = list[idx];
      bmApplyPatch(item, op.patch || {}, at);
    } else if (op.type === "review") {
      idx = bmFind(list, op.target);
      if (idx === -1) return;
      item = list[idx];
      item.srs = bmNextSrs(item.srs, op.result, Date.parse(at) || bmNow());
    } else if (op.type === "delete") {
      idx = bmFind(list, op.target);
      if (idx !== -1) list.splice(idx, 1);
      return;
    } else if (op.type === "restore") {
      if (bmFind(list, op.target) === -1 && op.local) list.push(bmNormalize(op.local));
      idx = bmFind(list, op.target);
      if (idx === -1) return;
      item = list[idx];
    } else if (op.type === "bulk") {
      (op.targets || []).forEach(function (target) {
        var i = bmFind(list, target);
        if (op.op === "restore") {
          if (i === -1 && target.local) { list.push(bmNormalize(target.local)); i = list.length - 1; }
          if (i !== -1) list[i].pending = true;
          return;
        }
        if (i === -1) return;
        var it = list[i];
        if (op.op === "delete") { list.splice(i, 1); return; }
        if (op.op === "addReason") it.reasons = bmUniq(it.reasons.concat([op.value]));
        if (op.op === "removeReason") it.reasons = it.reasons.filter(function (r) { return r !== op.value; });
        if (op.op === "addCollection" && it.collections.length < 20) it.collections = bmUniq(it.collections.concat([String(op.value).trim()]));
        if (op.op === "removeCollection") it.collections = it.collections.filter(function (c) { return c !== String(op.value).trim(); });
        if (op.op === "master") bmApplyPatch(it, { mastered: true }, at);
        if (op.op === "unmaster") bmApplyPatch(it, { mastered: false }, at);
        if (op.op === "archive") bmApplyPatch(it, { archived: true }, at);
        if (op.op === "unarchive") bmApplyPatch(it, { archived: false }, at);
        it.pending = true;
        it.updatedAt = at;
      });
      return;
    } else {
      return;
    }
    if (item) {
      item.pending = true;
      item.updatedAt = at;
    }
  }

  function bmRecompute(notify) {
    var list = bm.base.map(function (b) { return Object.assign({}, b, { pending: false }); });
    bm.queue.forEach(function (op) {
      try { bmApplyOp(list, op); } catch (_err) { /* a malformed op must not hide the rest */ }
    });
    bm.items = list;
    bm.view = null;
    if (notify !== false) bmNotify();
  }

  function bmUpsertBase(docs) {
    (docs || []).forEach(function (doc) {
      var item = bmNormalize(doc);
      if (!item) return;
      bm.base = bm.base.filter(function (b) { return b.id !== item.id && b.questionId !== item.questionId; });
      bm.base.push(item);
    });
  }

  function bmRemoveBase(ids) {
    var drop = {};
    (ids || []).forEach(function (id) { drop[String(id)] = true; });
    bm.base = bm.base.filter(function (b) { return !drop[b.id]; });
  }

  // ---- Legacy (browser-only) bookmarks -----------------------------------------------------------
  function bmLegacyList(userId) {
    var list = state.db.bookmarks && state.db.bookmarks[userId];
    return Array.isArray(list) ? list.filter(function (b) { return b && typeof b === "object"; }) : [];
  }

  function bmIsMigrated(userId) {
    return !bmLegacyList(userId).length || !!(state.db.bookmarksMigrated && state.db.bookmarksMigrated[userId]);
  }

  /** Legacy items not (yet) on the server, shown as pending bookmarks so nothing disappears. */
  function bmLegacyAsItems(userId) {
    if (bmIsMigrated(userId)) return [];
    return bmLegacyList(userId).map(function (b, index) {
      var qid = bmStr(b.id, 100);
      return {
        id: "legacy-local:" + (qid || index),
        questionId: qid,
        seasonId: null,
        snapshot: {
          section: bmStr(b.section, 10),
          topic: bmStr(b.topic, 200),
          prompt: bmStr(b.prompt, 50000),
          passage: bmStr(b.passage, 100000),
          options: Array.isArray(b.options) ? b.options.map(function (o) { return bmStr(o, 10000); }) : [],
          correctOption: bmNumOrNull(b.correctOption),
          imageUrls: Array.isArray(b.imageUrls) ? b.imageUrls.map(function (u) { return bmStr(u, 2000); }) : [],
          imageWidths: Array.isArray(b.imageWidths) ? b.imageWidths.map(function (w) { return Number(w) || 0; }) : [],
          explanation: bmStr(b.explanation, 50000),
        },
        sources: [{ attemptId: b.attemptId ? String(b.attemptId) : null, testId: b.testId ? String(b.testId) : null, testTitle: bmStr(b.testTitle, 200), questionNumber: bmNumOrNull(b.questionNumber), selectedOption: null, status: "skipped", timeSpent: 0, marks: null, negativeMarks: null, at: b.createdAt || null }],
        reasons: [],
        note: "",
        collections: [],
        srs: { box: 0, dueAt: null, lastReviewedAt: null, reviews: 0, correctStreak: 0, lapses: 0 },
        masteredAt: null,
        archivedAt: null,
        createdAt: b.createdAt || null,
        updatedAt: b.createdAt || null,
        pending: true,
        legacy: true,
      };
    });
  }

  /** Every bookmark the UI should show: synced + queued + not-yet-imported legacy ones. */
  function bmView(userId) {
    if (bm.view && bm.view.userId === userId) return bm.view.items;
    var items = bm.items.slice();
    var known = {};
    items.forEach(function (b) { known[b.questionId] = true; });
    bmLegacyAsItems(userId).forEach(function (b) {
      if (!b.questionId || !known[b.questionId]) items.push(b);
    });
    items.sort(function (a, b) { return String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")); });
    bm.view = { userId: userId, items: items };
    return items;
  }

  function bmImportChunks(items) {
    var chunks = [];
    var current = [];
    var bytes = 0;
    items.forEach(function (item) {
      var size = JSON.stringify(item).length;
      if (current.length && (current.length >= BM_IMPORT_CHUNK || bytes + size > BM_IMPORT_CHUNK_BYTES)) {
        chunks.push(current);
        current = [];
        bytes = 0;
      }
      current.push(item);
      bytes += size;
    });
    if (current.length) chunks.push(current);
    return chunks;
  }

  /** One-time import of browser-only bookmarks. Marked migrated only after every chunk is accepted. */
  async function bmMigrate(userId) {
    if (bmIsMigrated(userId) || bm.migrating) return;
    bm.migrating = true;
    try {
      var legacy = bmLegacyList(userId);
      var chunks = bmImportChunks(legacy);
      for (var i = 0; i < chunks.length; i += 1) {
        if (bmSessionUserId() !== userId) return;
        var res = await api("/api/bookmarks/import", { method: "POST", body: JSON.stringify({ items: chunks[i] }) });
        if (bm.userId === userId) bmUpsertBase(res && res.bookmarks);
      }
      if (bmSessionUserId() !== userId) return;
      // Only the items that were sent are dropped (by identity); anything else stays.
      state.db.bookmarks[userId] = bmLegacyList(userId).filter(function (b) { return legacy.indexOf(b) === -1; });
      if (!state.db.bookmarks[userId].length) {
        delete state.db.bookmarks[userId];
        state.db.bookmarksMigrated = state.db.bookmarksMigrated || {};
        state.db.bookmarksMigrated[userId] = nowIso();
      }
      saveState();
    } finally {
      bm.migrating = false;
    }
  }

  // ---- Sending queued changes -------------------------------------------------------------------
  function bmRun(task) {
    var run = bm.chain.then(task, task);
    bm.chain = run.catch(function () {});
    return run;
  }

  /** Cross-tab lock so two open tabs don't send the same queued change twice. */
  function bmTakeLock(userId) {
    var key = BM_LOCK_PREFIX + userId;
    try {
      var lock = loadJson(key, null);
      if (lock && lock.tab !== bmTabId && Number(lock.until) > Date.now()) return false;
      saveJson(key, { tab: bmTabId, until: Date.now() + 15000 });
      var check = loadJson(key, null);
      return !!check && check.tab === bmTabId;
    } catch (_err) {
      return true;
    }
  }

  function bmReleaseLock(userId) {
    try {
      var lock = loadJson(BM_LOCK_PREFIX + userId, null);
      if (lock && lock.tab === bmTabId) localStorage.removeItem(BM_LOCK_PREFIX + userId);
    } catch (_err) { /* ignore */ }
  }

  function bmServerId(target) {
    var list = bm.base;
    var idx = bmFind(list, target && target.id && BM_OBJECT_ID.test(target.id) ? { id: target.id } : null);
    if (idx === -1 && target && target.questionId) idx = bmFind(list, { questionId: target.questionId });
    return idx === -1 ? null : list[idx].id;
  }

  function bmUrl(id, suffix) {
    return "/api/bookmarks/" + encodeURIComponent(id) + (suffix || "");
  }

  /** Sends one queued change. Resolves with the server's answer, or null when it no longer applies. */
  async function bmSend(op) {
    var post = function (url, body, headers) {
      return api(url, { method: "POST", body: JSON.stringify(body || {}), headers: headers || {} });
    };
    var id;
    if (op.type === "save") {
      if (op.importItem) {
        var imported = await post("/api/bookmarks/import", { items: [op.importItem] });
        bmUpsertBase(imported && imported.bookmarks);
        return imported;
      }
      var body = { questionId: op.questionId, attemptId: op.attemptId };
      if (op.reasons) body.reasons = op.reasons;
      if (op.note !== undefined) body.note = op.note;
      var saved = await post("/api/bookmarks", body);
      bmUpsertBase([saved.bookmark]);
      return saved;
    }
    if (op.type === "fromAttempt") {
      var bulkSaved = await post("/api/bookmarks/from-attempt", { attemptId: op.attemptId, status: op.status });
      bmUpsertBase(bulkSaved && bulkSaved.bookmarks);
      return bulkSaved;
    }
    if (op.type === "bulk") {
      var ids = (op.targets || []).map(function (t) {
        if (op.op === "restore") return t.id && BM_OBJECT_ID.test(t.id) ? t.id : bmServerId(t);
        return bmServerId(t);
      }).filter(Boolean);
      if (!ids.length) return null;
      var bulk = await post("/api/bookmarks/bulk", op.value !== undefined ? { ids: ids, op: op.op, value: op.value } : { ids: ids, op: op.op });
      if (op.op === "delete") bmRemoveBase(bulk.ids);
      else bmUpsertBase(bulk.bookmarks);
      return bulk;
    }
    id = op.type === "restore" && op.target && op.target.id && BM_OBJECT_ID.test(op.target.id) ? op.target.id : bmServerId(op.target);
    if (!id) return null;
    if (op.type === "update") {
      var updated = await api(bmUrl(id), { method: "PATCH", body: JSON.stringify(op.patch || {}) });
      bmUpsertBase([updated.bookmark]);
      return updated;
    }
    if (op.type === "review") {
      var reviewed = await post(bmUrl(id, "/review"), { result: op.result }, { "Idempotency-Key": op.opId });
      bmUpsertBase([reviewed.bookmark]);
      return reviewed;
    }
    if (op.type === "delete") {
      var deleted = await api(bmUrl(id), { method: "DELETE" });
      bmRemoveBase([id]);
      return deleted;
    }
    if (op.type === "restore") {
      var restored = await post(bmUrl(id, "/restore"), {});
      bmUpsertBase([restored.bookmark]);
      return restored;
    }
    return null;
  }

  function bmIsRetryable(err) {
    var status = err && err.status;
    if (!status) return true; // network failure / offline
    if (status === 408 || status === 429 || status >= 500) return true;
    return status === 409 && (err.code === "IDEMPOTENCY_IN_PROGRESS" || err.code === "REVIEW_CONFLICT");
  }

  function bmScheduleRetry() {
    if (bm.retryTimer) window.clearTimeout(bm.retryTimer);
    bm.backoffMs = Math.min(60000, bm.backoffMs ? bm.backoffMs * 2 : 2000);
    bm.retryTimer = window.setTimeout(function () {
      bm.retryTimer = null;
      bmFlush();
    }, bm.backoffMs + Math.floor(Math.random() * 500));
  }

  function bmSettle(opId, ok, value) {
    var waiter = bm.waiters[opId];
    if (!waiter) return;
    delete bm.waiters[opId];
    if (ok) waiter.resolve(value);
    else waiter.reject(value);
  }

  /** Sends queued changes in order. Stops (and retries later) on network/server trouble. */
  function bmFlush() {
    return bmRun(async function () {
      var userId = bm.userId;
      if (!userId || bmSessionUserId() !== userId) return;
      bmMutateQueue(function (q) { return q; });
      if (!bm.queue.length) return;
      if (!bmTakeLock(userId)) {
        bmScheduleRetry();
        return;
      }
      var needsRefresh = false;
      try {
        while (bm.queue.length) {
          // Never send one user's queue under another user's session.
          if (bm.userId !== userId || bmSessionUserId() !== userId) return;
          var op = bm.queue[0];
          var result;
          try {
            result = await bmSend(op);
          } catch (err) {
            if (err && err.status === 401) return;
            if (bmIsRetryable(err)) {
              bm.offline = !err.status;
              bm.lastError = err.message || "Sync failed";
              bmRecompute();
              bmScheduleRetry();
              return;
            }
            // A review-page Save the server can't build from the attempt: keep the student's own
            // copy through the import path instead of losing it.
            if (op.type === "save" && op.payload && !op.importItem && err.code !== "BOOKMARK_LIMIT") {
              bmMutateQueue(function (q) {
                q.forEach(function (o) { if (o.opId === op.opId) o.importItem = o.payload; });
                return q;
              });
              continue;
            }
            // Refused by the server (validation, not found, limit): drop it, server wins.
            bm.lastError = err.message || "Bookmark change refused";
            needsRefresh = true;
            bmMutateQueue(function (q) { return q.filter(function (o) { return o.opId !== op.opId; }); });
            bmRecompute();
            bmSettle(op.opId, false, err);
            continue;
          }
          bm.offline = false;
          bm.backoffMs = 0;
          bmMutateQueue(function (q) { return q.filter(function (o) { return o.opId !== op.opId; }); });
          bmScheduleBaseWrite();
          bmRecompute();
          bmSettle(op.opId, true, result);
          try { saveJson(BM_LOCK_PREFIX + userId, { tab: bmTabId, until: Date.now() + 15000 }); } catch (_err) { /* ignore */ }
        }
      } finally {
        bmReleaseLock(userId);
      }
      if (needsRefresh) bm.lastRefreshAt = 0;
    });
  }

  /** Queues a change, applies it at once, and starts sending. Resolves when the server confirms. */
  function bmEnqueue(op) {
    op.opId = op.opId || bmOpId();
    op.at = op.at || new Date(bmNow()).toISOString();
    bmMutateQueue(function (q) { q.push(op); return q; });
    bmRecompute();
    var promise = new Promise(function (resolve, reject) {
      bm.waiters[op.opId] = { resolve: resolve, reject: reject };
    });
    if (typeof navigator !== "undefined" && navigator.onLine === false) bm.offline = true;
    else bmFlush();
    return promise;
  }

  /** Fetches the server list (after sending queued changes). Server wins; queued changes are replayed. */
  function bmRefresh(userId) {
    return bmRun(async function () {
      if (!bm.userId || bm.userId !== userId || bmSessionUserId() !== userId) return;
      var data = await api("/api/bookmarks?includeArchived=1", { method: "GET" });
      if (bm.userId !== userId || bmSessionUserId() !== userId) return;
      var serverMs = Date.parse(data && data.serverNow);
      if (Number.isFinite(serverMs)) bm.serverOffsetMs = serverMs - Date.now();
      bm.base = (data && Array.isArray(data.bookmarks) ? data.bookmarks : []).map(bmNormalize).filter(Boolean);
      bm.lastSyncedAt = nowIso();
      bm.lastRefreshAt = Date.now();
      bm.offline = false;
      bmMutateQueue(function (q) { return q; });
      bmWriteBase();
      bmRecompute();
    });
  }

  /** Called after sign-in / session restore: load the mirror, import legacy items, send queue, refetch. */
  function bmStart(force) {
    var userId = bmSessionUserId();
    if (!userId || !bmEnsure(userId)) return Promise.resolve();
    if (!force && bm.lastRefreshAt && Date.now() - bm.lastRefreshAt < BM_REFRESH_MIN_MS) return Promise.resolve();
    bm.lastRefreshAt = Date.now();
    return bmMigrate(userId)
      .catch(function (err) { bm.lastError = (err && err.message) || "Could not import saved bookmarks"; })
      .then(function () { return bmFlush(); })
      .then(function () { return bmRefresh(userId); })
      .catch(function (err) {
        bm.lastRefreshAt = 0;
        bm.offline = !(err && err.status);
        bm.lastError = (err && err.message) || "Could not load bookmarks";
        bmNotify();
      });
  }

  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("online", function () {
      bm.offline = false;
      bm.backoffMs = 0;
      bmStart(true);
    });
    window.addEventListener("offline", function () {
      bm.offline = true;
      bmNotify();
    });
    window.addEventListener("pagehide", function () {
      if (bm.saveTimer) bmWriteBase();
    });
    // Another tab changed this user's bookmarks: pick up its mirror and queue.
    window.addEventListener("storage", function (event) {
      if (!bm.userId || !event || !event.key) return;
      if (event.key === BM_QUEUE_PREFIX + bm.userId) {
        bm.queue = bmLoadQueue(bm.userId);
        bmRecompute();
      } else if (event.key === BM_CACHE_PREFIX + bm.userId) {
        var cached = loadJson(BM_CACHE_PREFIX + bm.userId, null);
        if (cached && Array.isArray(cached.items)) {
          bm.base = cached.items.map(bmNormalize).filter(Boolean);
          bm.lastSyncedAt = cached.lastSyncedAt || bm.lastSyncedAt;
          bmRecompute();
        }
      } else if (event.key === LOCAL_DB_KEY) {
        var db = loadJson(LOCAL_DB_KEY, {});
        state.db.bookmarks = (db && db.bookmarks) || {};
        state.db.bookmarksMigrated = (db && db.bookmarksMigrated) || {};
        bm.view = null;
        bmNotify();
      }
    });
  }

  // Another tab saved a newer copy of this user (e.g. renamed there): take it, and let the app
  // re-render if the name it shows changed.
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("storage", function (event) {
      if (!event || event.key !== SESSION_KEY) return;
      var before = state.session.user ? state.session.user.name : null;
      if (!adoptNewerStoredUser()) return;
      if (state.session.user.name !== before && typeof window.dispatchEvent === "function" && typeof Event === "function") {
        window.dispatchEvent(new Event("aceiiit:session-user"));
      }
    });
  }

  function bmRequireUser(userId) {
    if (!bmEnsure(userId)) {
      var err = new Error("Sign in to use bookmarks.");
      err.code = "NOT_SIGNED_IN";
      return err;
    }
    return null;
  }

  function bmTarget(id) {
    var key = String(id || "");
    var idx = bmFind(bm.items, { id: key });
    if (idx === -1) return null;
    return { id: bm.items[idx].id, questionId: bm.items[idx].questionId };
  }

  function bmNotFound() {
    var err = new Error("Bookmark not found (it may not be synced yet).");
    err.code = "BOOKMARK_NOT_FOUND";
    return err;
  }

  /** Flat shape for the current Resources > Bookmarks tab (kept until the new UI replaces it). */
  function bmFlat(item) {
    var src = item.sources.length ? item.sources[item.sources.length - 1] : {};
    var s = item.snapshot;
    return {
      id: item.legacy && !item.questionId ? "" : item.questionId,
      bookmarkId: item.id,
      section: s.section,
      topic: s.topic,
      prompt: s.prompt,
      passage: s.passage,
      options: s.options.slice(),
      correctOption: s.correctOption,
      imageUrls: s.imageUrls.slice(),
      imageWidths: s.imageWidths.slice(),
      explanation: s.explanation,
      questionNumber: src.questionNumber || null,
      testTitle: src.testTitle || "",
      attemptId: src.attemptId || "",
      testId: src.testId || "",
      createdAt: item.createdAt,
      pending: !!item.pending,
    };
  }

  /**
   * Legacy flat list for the current Resources > Bookmarks tab, oldest first (the tab reverses
   * it). Each object: {id (= question id), bookmarkId, section, topic, prompt, passage, options,
   * correctOption, imageUrls, imageWidths, explanation, questionNumber, testTitle, attemptId,
   * testId, createdAt, pending}. Archived bookmarks are left out. Synchronous.
   */
  function getBookmarks(userId) {
    if (!bmEnsure(userId)) return [];
    return bmView(String(userId))
      .filter(function (b) { return !b.archivedAt; })
      .slice()
      .sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); })
      .map(bmFlat);
  }

  /** Synchronous: is this question bookmarked (including unsynced and not-yet-imported ones)? */
  function hasBookmark(userId, questionId) {
    if (!questionId || !bmEnsure(userId)) return false;
    var key = String(questionId);
    // A save the server refused is kept via import under "legacy:<qid>": still the same question.
    return bmView(String(userId)).some(function (b) { return b.questionId === key || b.questionId === "legacy:" + key; });
  }

  /**
   * The review page's Save. Synchronous: shows at once, syncs in the background. `payload` is the
   * review card's data ({id: questionId, attemptId, section, topic, prompt, ...}); the server
   * builds the real bookmark from the attempt, the payload is only the optimistic copy.
   */
  function addBookmark(userId, payload) {
    if (!payload || !bmEnsure(userId)) return false;
    var questionId = bmStr(payload.id || payload.questionId, 100);
    if (questionId && hasBookmark(userId, questionId)) return true;
    var attemptId = bmStr(payload.attemptId, 40);
    var at = new Date(bmNow()).toISOString();
    var local = {
      id: "local:" + (questionId || bmOpId()),
      questionId: questionId || "local:" + bmOpId(),
      snapshot: payload,
      sources: [{ attemptId: attemptId || null, testId: payload.testId || null, testTitle: payload.testTitle || "", questionNumber: payload.questionNumber || null, status: "skipped", at: at }],
      createdAt: at,
      updatedAt: at,
    };
    var op = { type: "save", questionId: local.questionId, attemptId: attemptId, local: local, payload: payload };
    // Without a server attempt (or question id) the server can't build it: keep the copy via import.
    if (!BM_OBJECT_ID.test(questionId) || !BM_OBJECT_ID.test(attemptId)) op.importItem = payload;
    bmEnqueue(op).catch(function () { /* surfaced via getBookmarkSyncState().lastError */ });
    return true;
  }

  /** The review page's Unsave / the tab's Remove, by question id. Synchronous. */
  function removeBookmark(userId, questionId) {
    if (!bmEnsure(userId)) return false;
    var key = String(questionId || "");
    var legacy = bmLegacyList(userId);
    if (legacy.length) {
      var kept = legacy.filter(function (b) { return String(b.id || "") !== key; });
      if (kept.length !== legacy.length) {
        state.db.bookmarks[userId] = kept;
        saveState();
        bm.view = null;
      }
    }
    var idx = key ? bmFind(bm.items, { questionId: key }) : -1;
    if (idx === -1 && key) idx = bmFind(bm.items, { questionId: "legacy:" + key });
    if (idx !== -1) deleteBookmark(userId, bm.items[idx].id).catch(function () {});
    else bmNotify();
    return true;
  }

  /**
   * Full normalized bookmarks for this user, newest change first. Synchronous (from cache).
   * Each: {id, questionId, seasonId, snapshot: {section, topic, prompt, passage, options[],
   * correctOption, imageUrls[], imageWidths[], explanation}, sources: [{attemptId, testId,
   * testTitle, questionNumber, selectedOption, status, timeSpent, marks, negativeMarks, at}],
   * reasons[], note, collections[], srs: {box, dueAt, lastReviewedAt, reviews, correctStreak,
   * lapses}, masteredAt, archivedAt, createdAt, updatedAt, pending, legacy?}.
   * @param {string} userId
   * @param {{includeArchived?: boolean}} [options]
   */
  function listBookmarks(userId, options) {
    if (!bmEnsure(userId)) return [];
    var includeArchived = !!(options && options.includeArchived);
    return clone(bmView(String(userId)).filter(function (b) { return includeArchived || !b.archivedAt; }));
  }

  /** Re-fetches this user's bookmarks from the server (sending queued changes first). */
  function refreshBookmarks(userId) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    return bmStart(true).then(function () { return listBookmarks(userId, { includeArchived: true }); });
  }

  /**
   * Saves (or merges/restores) a bookmark from one of the student's attempts.
   * @param {string} userId
   * @param {{questionId: string, attemptId: string, reasons?: string[], note?: string}} input
   * @returns {Promise<{bookmark: object}>}
   */
  function saveBookmark(userId, input) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var questionId = bmStr(input && input.questionId, 100);
    var attemptId = bmStr(input && input.attemptId, 40);
    if (!BM_OBJECT_ID.test(questionId) || !BM_OBJECT_ID.test(attemptId)) {
      var bad = new Error("Invalid question or attempt.");
      bad.code = "VALIDATION_FAILED";
      return Promise.reject(bad);
    }
    var at = new Date(bmNow()).toISOString();
    var op = {
      type: "save",
      questionId: questionId,
      attemptId: attemptId,
      local: { id: "local:" + questionId, questionId: questionId, snapshot: (input && input.snapshot) || {}, sources: [{ attemptId: attemptId, at: at }], createdAt: at, updatedAt: at },
    };
    if (Array.isArray(input.reasons)) op.reasons = input.reasons.filter(function (r) { return BM_REASONS.indexOf(r) !== -1; });
    if (typeof input.note === "string") op.note = input.note.slice(0, 1000);
    return bmEnqueue(op);
  }

  /**
   * Bookmarks every wrong and/or skipped question of one of the student's attempts.
   * @param {string} userId
   * @param {string} attemptId
   * @param {"wrong"|"skipped"|"wrong+skipped"} status
   * @returns {Promise<{bookmarks: object[], added: number}>}
   */
  function saveWrongFromAttempt(userId, attemptId, status) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    return bmEnqueue({ type: "fromAttempt", attemptId: String(attemptId || ""), status: status || "wrong+skipped" });
  }

  /**
   * Edits a bookmark: {reasons?, note?, collections?, mastered?: bool, archived?: bool}.
   * @returns {Promise<{bookmark: object}>}
   */
  function updateBookmark(userId, id, patch) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var target = bmTarget(id);
    if (!target) return Promise.reject(bmNotFound());
    var clean = {};
    ["reasons", "note", "collections", "mastered", "archived"].forEach(function (key) {
      if (patch && patch[key] !== undefined) clean[key] = patch[key];
    });
    return bmEnqueue({ type: "update", target: target, patch: clean });
  }

  /**
   * Spaced-repetition review. Applied at once locally; the server decides the final state.
   * @param {"again"|"good"} result
   * @returns {Promise<{bookmark: object, suggestMastered: boolean}>} (resolves with the optimistic
   *   result and `queued: true` if the device is offline; the review is sent later)
   */
  function reviewBookmark(userId, id, result) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var target = bmTarget(id);
    if (!target) return Promise.reject(bmNotFound());
    var promise = bmEnqueue({ type: "review", target: target, result: result === "again" ? "again" : "good" });
    var idx = bmFind(bm.items, target);
    var optimistic = idx === -1 ? null : clone(bm.items[idx]);
    var offlineResult = optimistic ? { bookmark: optimistic, suggestMastered: optimistic.srs.correctStreak >= 3 && !optimistic.masteredAt, queued: true } : null;
    if (bm.offline && offlineResult) {
      promise.catch(function () {});
      return Promise.resolve(offlineResult);
    }
    return promise.then(function (res) {
      return { bookmark: bmNormalize(res && res.bookmark), suggestMastered: !!(res && res.suggestMastered) };
    });
  }

  /**
   * Applies one operation to many bookmarks (ids are bookmark ids, at most 500).
   * @param {"addReason"|"removeReason"|"addCollection"|"removeCollection"|"master"|"unmaster"|"archive"|"unarchive"|"delete"|"restore"} op
   * @returns {Promise<{bookmarks?: object[], ids?: string[]}>}
   */
  function bulkBookmarks(userId, ids, op, value) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var targets = (Array.isArray(ids) ? ids : []).slice(0, 500).map(function (id) {
      if (op === "restore") {
        var trashed = bm.trash[String(id)];
        return trashed ? { id: trashed.id, questionId: trashed.questionId, local: trashed } : { id: String(id) };
      }
      return bmTarget(id);
    }).filter(Boolean);
    if (op === "delete") targets.forEach(function (t) {
      var idx = bmFind(bm.items, t);
      if (idx !== -1) bm.trash[bm.items[idx].id] = clone(bm.items[idx]);
    });
    if (!targets.length) return Promise.resolve(op === "delete" ? { ids: [] } : { bookmarks: [] });
    var queued = { type: "bulk", targets: targets, op: op };
    if (value !== undefined) queued.value = value;
    return bmEnqueue(queued);
  }

  /**
   * Soft-deletes a bookmark (restorable for 30 days; use restoreBookmark for Undo).
   * @returns {Promise<{ok: true, id: string}>}
   */
  function deleteBookmark(userId, id) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var target = bmTarget(id);
    if (!target) return Promise.reject(bmNotFound());
    var idx = bmFind(bm.items, target);
    if (idx !== -1) bm.trash[bm.items[idx].id] = clone(bm.items[idx]);
    return bmEnqueue({ type: "delete", target: target });
  }

  /**
   * Undoes deleteBookmark (also works for bookmarks deleted on another device, by id).
   * @returns {Promise<{bookmark: object}>}
   */
  function restoreBookmark(userId, id) {
    var err = bmRequireUser(userId);
    if (err) return Promise.reject(err);
    var trashed = bm.trash[String(id)];
    var target = trashed ? { id: trashed.id, questionId: trashed.questionId } : { id: String(id || "") };
    return bmEnqueue({ type: "restore", target: target, local: trashed || null });
  }

  /**
   * Builds a practice paper from these bookmarks (online only). Same result as
   * generateMistakePractice: resolves with the new practice test id (open "instructions/<id>").
   * @param {{ids: string[], count?: number, timerMinutes?: number}} options
   * @returns {Promise<string>}
   */
  async function practiceBookmarks(userId, options) {
    var err = bmRequireUser(userId);
    if (err) throw err;
    var ids = bmUniq((options && Array.isArray(options.ids) ? options.ids : []).map(function (id) {
      var target = bmTarget(id);
      return target ? bmServerId(target) : null;
    }).filter(Boolean));
    if (!ids.length) {
      var none = new Error("None of these bookmarks are synced yet. Try again when you're online.");
      none.code = "BOOKMARKS_NONE";
      throw none;
    }
    var data = await api("/api/bookmarks/practice", {
      method: "POST",
      headers: { "Idempotency-Key": bmOpId() },
      body: JSON.stringify({
        ids: ids,
        count: Math.min(60, Math.max(1, Number(options && options.count) || 10)),
        timerMinutes: Math.min(180, Math.max(0, Number(options && options.timerMinutes) || 0)),
      }),
    });
    var test = Object.assign({}, data.test, { createdBy: userId });
    state.db.tests = (state.db.tests || []).filter(function (t) { return t.id !== test.id; }).concat([test]);
    saveState();
    return test.id;
  }

  /**
   * Subscribes to bookmark changes (cache, sync state, other tabs). Synchronous.
   * @param {function({userId: string}): void} callback
   * @returns {function(): void} unsubscribe
   */
  function onBookmarksChange(callback) {
    if (typeof callback !== "function") return function () {};
    bm.listeners.push(callback);
    return function () {
      bm.listeners = bm.listeners.filter(function (fn) { return fn !== callback; });
    };
  }

  /**
   * Synchronous sync status: {pending: number of unsent changes, lastSyncedAt: ISO|null,
   * offline: boolean, migrated: boolean (old browser bookmarks imported), lastError: string|null}.
   */
  function getBookmarkSyncState(userId) {
    if (!bmEnsure(userId)) return { pending: 0, lastSyncedAt: null, offline: false, migrated: true, lastError: null };
    return {
      pending: bm.queue.length + (bmIsMigrated(String(userId)) ? 0 : bmLegacyList(String(userId)).length),
      lastSyncedAt: bm.lastSyncedAt,
      offline: bm.offline || (typeof navigator !== "undefined" && navigator.onLine === false),
      migrated: bmIsMigrated(String(userId)),
      lastError: bm.lastError,
    };
  }

  // Study materials live in the admin's Google Drive; the server is the window onto it.
  function folderQuery(folderId) {
    return folderId ? "?folder=" + encodeURIComponent(String(folderId)) : "";
  }

  async function listMaterials(folderId) {
    return api("/api/materials" + folderQuery(folderId), { method: "GET" });
  }

  async function searchMaterials(query, course) {
    return api("/api/materials/search?q=" + encodeURIComponent(String(query || "")) + (course ? "&course=1" : ""), { method: "GET" });
  }

  /** Class recordings: { access, folderId } (folderId only with access). */
  async function getCourseStatus() {
    return api("/api/materials/course", { method: "GET" });
  }

  async function startRecording(fileId) {
    return api("/api/materials/files/" + encodeURIComponent(fileId) + "/play", { method: "POST", body: "{}" });
  }

  async function checkRecording(fileId, playId) {
    return api("/api/materials/files/" + encodeURIComponent(fileId) + "/play?play=" + encodeURIComponent(playId || ""), { method: "GET" });
  }

  /** Studio: copy a class video to the video storage again after it failed. */
  async function retryRecordingCopy(fileId) {
    return api("/api/materials/files/" + encodeURIComponent(fileId) + "/copy", { method: "POST", body: "{}" });
  }

  async function setCourseFolder(folderId) {
    return api("/api/materials/course-folder", { method: "POST", body: JSON.stringify({ folderId: folderId || null }) });
  }

  async function getUserCourseAccess(userId) {
    return api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/course-access", { method: "GET" });
  }

  async function setUserCourseAccess(userId, manual) {
    return api("/api/admin/users/" + encodeURIComponent(String(userId)) + "/course-access", { method: "POST", body: JSON.stringify({ manual: manual }) });
  }

  async function getDriveStatus() {
    var data = await api("/api/materials/drive", { method: "GET" });
    return data && data.drive ? data.drive : { connected: false };
  }

  async function connectDrive() {
    return api("/api/materials/drive/connect", { method: "POST", body: "{}" });
  }

  async function disconnectDrive() {
    return api("/api/materials/drive/disconnect", { method: "POST", body: "{}" });
  }

  async function setDriveRoot(folder) {
    return api("/api/materials/drive/root", { method: "POST", body: JSON.stringify({ folder: String(folder || "") }) });
  }

  async function refreshMaterialsCache() {
    return api("/api/materials/refresh", { method: "POST", body: "{}" });
  }

  async function createMaterialFolder(parentId, name) {
    var data = await api("/api/materials/folders", { method: "POST", body: JSON.stringify({ parentId: parentId || null, name: String(name || "") }) });
    return data.folder;
  }

  async function updateMaterialItem(itemId, patch) {
    var data = await api("/api/materials/items/" + encodeURIComponent(itemId), { method: "PATCH", body: JSON.stringify(patch || {}) });
    return data.item;
  }

  async function deleteMaterialItem(itemId) {
    return api("/api/materials/items/" + encodeURIComponent(itemId), { method: "DELETE" });
  }

  async function startDriveUpload(input) {
    return api("/api/materials/uploads/session", { method: "POST", body: JSON.stringify(input || {}) });
  }

  async function completeDriveUpload(fileId) {
    var data = await api("/api/materials/uploads/complete", { method: "POST", body: JSON.stringify({ fileId: String(fileId || "") }) });
    return data.file;
  }

  function getPracticeAttemptsCount(userId) {
    return (state.db.attempts || []).filter(function(a) { 
      if (a.userId !== userId) return false;
      var test = getTestById(a.testId);
      return test && test.isPractice;
    }).length;
  }

  async function getPracticeOptions(difficulty) {
    var query = difficulty && difficulty !== "all" ? "?difficulty=" + encodeURIComponent(difficulty) : "";
    return api("/api/tests/practice/options" + query, { method: "GET" });
  }

  /** How many of this student's questions are due for mistake practice. */
  async function getMistakeOptions() {
    return api("/api/tests/practice/mistakes", { method: "GET" });
  }

  /** A practice paper of the student's own wrong or skipped questions. */
  async function generateMistakePractice(userId, count, section, timerMinutes) {
    var data = await api("/api/tests/practice/mistakes", {
      method: "POST",
      body: JSON.stringify({ count: Number(count) || 10, section: section || "all", timerMinutes: Number(timerMinutes) || 0 }),
    });
    var test = Object.assign({}, data.test, { createdBy: userId });
    state.db.tests = (state.db.tests || []).filter(function (t) { return t.id !== test.id; }).concat([test]);
    saveState();
    return test.id;
  }

  async function reportQuestion(questionId, attemptId, reason, note) {
    return api("/api/questions/" + encodeURIComponent(questionId) + "/report", {
      method: "POST",
      body: JSON.stringify({ attemptId: String(attemptId), reason: reason, note: note || "" }),
    });
  }

  async function listQuestionReports(status) {
    return api("/api/admin/reports" + (status === "resolved" ? "?status=resolved" : ""), { method: "GET" });
  }

  async function getQuestionReportCounts() {
    var data = await api("/api/admin/reports/counts", { method: "GET" });
    return (data && data.counts) || {};
  }

  async function resolveQuestionReports(questionId, note) {
    return api("/api/admin/reports/" + encodeURIComponent(questionId) + "/resolve", { method: "POST", body: JSON.stringify({ note: note || "" }) });
  }

  /** Server-built practice paper drawn from questions this student can access. */
  async function generatePracticeTest(userId, subject, difficulty, count, timerMinutes) {
    var data = await api("/api/tests/practice", {
      method: "POST",
      body: JSON.stringify({
        subject: subject || "all",
        difficulty: difficulty || "all",
        count: Number(count) || 10,
        timerMinutes: Number(timerMinutes) || 0,
      }),
    });
    var test = Object.assign({}, data.test, { createdBy: userId });
    state.db.tests = (state.db.tests || []).filter(function (t) { return t.id !== test.id; }).concat([test]);
    saveState();
    return test.id;
  }

  window.AceIIIT.__store = {
    init: async function () {
      if (state.session.user) {
        try {
          await refreshFromRemote();
        } catch (_err) {}
      }
      return true;
    },
    getCurrentUser: getCurrentUser,
    refreshFromRemote: refreshFromRemote,
    hasDataFor: hasDataFor,
    refreshedWithin: refreshedWithin,
    getDataVersion: function () { return dataVersion; },
    touchPresence: touchPresence,
    subscribeToRemoteChanges: function () {
      return function () {};
    },
    login: login,
    requestActivation: requestActivation,
    verifyActivationToken: verifyActivationToken,
    completeActivation: completeActivation,
    requestPasswordReset: requestPasswordReset,
    verifyResetToken: verifyResetToken,
    completePasswordReset: completePasswordReset,
    updatePassword: updatePassword,
    googleAuth: googleAuth,
    getAuthConfig: getAuthConfig,
    logout: async function () {
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (_err) {}
      clearSession();
      return { ok: true };
    },
    getSettings: getSettings,
    updateSettings: updateSettings,
    getTests: getTests,
    getQuestions: getQuestions,
    getTestById: getTestById,
    getQuestionsForTest: getQuestionsForTest,
    getQotd: getQotd,
    getTestQuestionsFromRemote: getTestQuestionsFromRemote,
    ensureTestQuestionsLoaded: ensureTestQuestionsLoaded,
    listUserAttempts: listUserAttempts,
    getAttemptById: getAttemptById,
    getAttemptResult: getAttemptResult,
    getInProgressAttempt: getInProgressAttempt,
    startExam: startExam,
    takeoverExam: takeoverExam,
    ensureExamPaper: ensureExamPaper,
    advanceSection: advanceSection,
    flushAutosave: flushAutosave,
    flushAutosaveOnExit: flushAutosaveOnExit,
    getAutosaveStatus: getAutosaveStatus,
    resolveExpiredAttempt: resolveExpiredAttempt,
    sendIntegrityEvents: sendIntegrityEvents,
    getAttemptIntegrity: getAttemptIntegrity,
    getInterpretation: getInterpretation,
    exportMyData: exportMyData,
    deleteMyAccount: deleteMyAccount,
    changeMyName: changeMyName,
    logoutAllDevices: logoutAllDevices,
    invalidateAttempt: invalidateAttempt,
    isAttemptPastDeadline: isAttemptPastDeadline,
    serverNow: serverNow,
    discardAttempt: discardAttempt,
    patchAttempt: patchAttempt,
    submitAttempt: submitAttempt,
    markAttemptSubmissionCooldown: function () {
      return null;
    },
    getDashboardSnapshot: getDashboardSnapshot,
    getAdminSnapshot: getAdminSnapshot,
    getAppConfig: getAppConfig,
    listReminders: listReminders,
    createQuestion: createQuestion,
    updateQuestion: updateQuestion,
    deleteQuestion: deleteQuestion,
    createTest: createTest,
    updateTest: updateTest,
    reorderTests: reorderTests,
    deleteTest: deleteTest,
    attachQuestionToTest: attachQuestionToTest,
    detachQuestionFromTest: detachQuestionFromTest,
    attachQuestionsBulk: attachQuestionsBulk,
    previewQuestionImport: previewQuestionImport,
    getWhatsNew: getWhatsNew,
    getMistakeOptions: getMistakeOptions,
    generateMistakePractice: generateMistakePractice,
    reportQuestion: reportQuestion,
    listQuestionReports: listQuestionReports,
    getQuestionReportCounts: getQuestionReportCounts,
    resolveQuestionReports: resolveQuestionReports,
    markWhatsNewSeen: markWhatsNewSeen,
    listReleaseNotes: listReleaseNotes,
    saveReleaseNote: saveReleaseNote,
    setReleaseNotePublished: setReleaseNotePublished,
    deleteReleaseNote: deleteReleaseNote,
    commitQuestionImport: commitQuestionImport,
    detachQuestionsBulk: detachQuestionsBulk,
    reorderTestQuestions: reorderTestQuestions,
    duplicateTest: duplicateTest,
    generateQuestionsRandom: generateQuestionsRandom,
    attachRandomQuestionsToTest: attachRandomQuestionsToTest,
    undoRandomQuestionsAttachment: undoRandomQuestionsAttachment,
    getAdminResults: getAdminResults,
    getAdminTrash: getAdminTrash,
    restoreTrash: restoreTrash,
    purgeTrash: purgeTrash,
    deleteQuestionsMany: deleteQuestionsMany,
    restoreTrashMany: restoreTrashMany,
    purgeTrashMany: purgeTrashMany,
    deleteUser: deleteUser,
    verifyUserPayment: verifyUserPayment,
    revokeUserPayment: revokeUserPayment,
    listPayments: listPayments,
    createPayment: createPayment,
    verifyPaymentNew: verifyPaymentNew,
    revokePaymentNew: revokePaymentNew,
    resendPaymentEmail: resendPaymentEmail,
    listUsersExtended: listUsersExtended,
    getUserSiteOrders: getUserSiteOrders,
    getMentorUsage: getMentorUsage,
    listMentorConversations: listMentorConversations,
    createMentorConversation: createMentorConversation,
    getMentorConversation: getMentorConversation,
    deleteMentorConversation: deleteMentorConversation,
    sendMentorMessage: sendMentorMessage,
    getAdminMentor: getAdminMentor,
    updateAdminMentor: updateAdminMentor,
    getUserDetailsExtended: getUserDetailsExtended,
    listSeasons: listSeasons,
    createSeason: createSeason,
    activateSeason: activateSeason,
    archiveSeason: archiveSeason,
    duplicateSeason: duplicateSeason,
    publishTest: publishTest,
    getDashboardMetrics: getDashboardMetrics,
    getAuditLogs: getAuditLogs,
    getAdminLeaderboard: getAdminLeaderboard,
    getAdminTestAnalytics: getAdminTestAnalytics,
    updateAppConfig: updateAppConfig,
    createReminder: createReminder,
    updateReminder: updateReminder,
    deleteReminder: deleteReminder,
    resendReminderEmail: resendReminderEmail,
    uploadQuestionImages: uploadQuestionImages,
    submitQotdAttempt: submitQotdAttempt,
    getAttemptAnalysis: getAttemptAnalysis,
    getAttemptQuestionReview: getAttemptQuestionReview,
    getContentGuardContext: getContentGuardContext,
    adminContentGuardLookup: adminContentGuardLookup,
    adminContentGuardWatchList: adminContentGuardWatchList,
    adminRevokeUserSessions: adminRevokeUserSessions,
    adminRevokeContentAccess: adminRevokeContentAccess,
    adminRestoreContentAccess: adminRestoreContentAccess,
    postContentGuardEvents: postContentGuardEvents,
    takeSignedOutReason: takeSignedOutReason,
    exportData: exportData,
    listAdminQuestions: listAdminQuestions,
    getPracticeBank: getPracticeBank,
    updatePracticeSettings: updatePracticeSettings,
    listPracticeBankQuestions: listPracticeBankQuestions,
    savePracticeQuestion: savePracticeQuestion,
    deletePracticeQuestion: deletePracticeQuestion,
    importData: importData,
    isAdmin: isAdmin,
    getCalendarStatus: getCalendarStatus,
    getCalendarConnectUrl: getCalendarConnectUrl,
    toggleCalendarAutoAdd: toggleCalendarAutoAdd,
    disconnectCalendar: disconnectCalendar,
    getBookmarks: getBookmarks,
    addBookmark: addBookmark,
    removeBookmark: removeBookmark,
    hasBookmark: hasBookmark,
    listBookmarks: listBookmarks,
    refreshBookmarks: refreshBookmarks,
    saveBookmark: saveBookmark,
    saveWrongFromAttempt: saveWrongFromAttempt,
    updateBookmark: updateBookmark,
    reviewBookmark: reviewBookmark,
    bulkBookmarks: bulkBookmarks,
    deleteBookmark: deleteBookmark,
    restoreBookmark: restoreBookmark,
    practiceBookmarks: practiceBookmarks,
    onBookmarksChange: onBookmarksChange,
    getBookmarkSyncState: getBookmarkSyncState,
    listMaterials: listMaterials,
    searchMaterials: searchMaterials,
    getDriveStatus: getDriveStatus,
    connectDrive: connectDrive,
    disconnectDrive: disconnectDrive,
    setDriveRoot: setDriveRoot,
    getCourseStatus: getCourseStatus,
    startRecording: startRecording,
    checkRecording: checkRecording,
    setCourseFolder: setCourseFolder,
    retryRecordingCopy: retryRecordingCopy,
    getUserCourseAccess: getUserCourseAccess,
    setUserCourseAccess: setUserCourseAccess,
    refreshMaterialsCache: refreshMaterialsCache,
    createMaterialFolder: createMaterialFolder,
    updateMaterialItem: updateMaterialItem,
    deleteMaterialItem: deleteMaterialItem,
    startDriveUpload: startDriveUpload,
    completeDriveUpload: completeDriveUpload,
    generatePracticeTest: generatePracticeTest,
    getPracticeOptions: getPracticeOptions,
    getPracticeAttemptsCount: getPracticeAttemptsCount
  };

  // Synchronously hydrate state from localStorage so that app.js initial renderRoute() sees the authenticated user immediately
  loadState();
})();
