// Browser test of every wait in the portal: a page without data opens as a skeleton in the page's
// own shape, a page this device already has opens at once, actions show the clipboard, and a slow
// or failed load says so. No screen is ever blank.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage } = require("./helpers");

const PORT = 4994;
const BASE = `http://127.0.0.1:${PORT}`;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[loading-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "loading");
fs.mkdirSync(SHOTS, { recursive: true });

const PASSWORD = "Passw0rd!long";
const DATA = /\/api\/(tests|attempts|reminders|attempt\/sessions\/active|admin\/snapshot|result\/[^/]+)$/;
const SKELETON = ".page-skel";
const DASHBOARD = ".dashboard-tests-list .js-open-instructions, .dashboard-tests-list .js-open-result";
const OVERLAY = "[data-sync-overlay='true']";

(async () => {
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "loading-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "loading";
  await mongoose.connect(uri);
  const season = await req("models/Season").create({ name: "UGEE 2026", year: 2026, status: "active", isDefaultActive: true });
  const account = { status: "active", isActivated: true, emailVerified: true, passwordHash: await bcrypt.hash(PASSWORD, 4) };
  const User = req("models/User");
  // One student per flow: one flow's exam must not be another's news.
  for (const name of ["first", "known", "google", "slow", "results", "exam", "sections"]) await User.create({ name: "Pupil Kumar", email: `${name}@test.local`, ...account });
  await User.create({ name: "Second Student", email: "second@test.local", ...account });
  await User.create({ name: "Admin", email: "admin@test.local", role: "admin", ...account });
  const questions = await req("models/Question").insertMany([1, 2].map((n) => ({ section: n === 1 ? "SUPR" : "REAP", topic: "Mechanics", prompt: `Question ${n}`, options: ["a", "b", "c", "d"], correctOption: 0 })));
  const Test = req("models/Test");
  const tests = [];
  for (const title of ["Mock 1", "Mock 2", "Mock 3", "Mock 4"]) tests.push(await Test.create({ title, isFree: true, status: "live", seasonId: season._id, questionIds: questions.map((q) => q._id) }));
  await req("models/AppConfig").create({ key: "global", noticeTitle: "", noticeBody: "Mock 4 is live\nGood luck", ugeeExamDate: new Date("2027-05-02T00:00:00"), featuredTestId: tests[0]._id });

  const server = spawn(process.execPath, ["server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT), ADMIN_EMAILS: "admin@test.local", GOOGLE_CLIENT_ID: "loading-e2e.apps.googleusercontent.com" }) });
  for (let i = 0; i < 160; i += 1) { try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch (_e) { /* not up yet */ } await sleep(250); }

  // One browser per lane: a page behind another one in the same browser draws no frames.
  const browsers = await Promise.all([0, 1].map(() => puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox"] })));
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg, info) => { (cond ? log("PASS", msg) : (log("FAIL", msg, info === undefined ? "" : JSON.stringify(info)), failures.push(msg))); };

  /** A signed-out page. page.net: { delay, fail, calls } controls the portal's data requests. */
  const open = async (browser, { width = 1366, height = 768, theme = "light", hash = "#/login", mobile = false } = {}) => {
    const context = await browser.createBrowserContext();
    const page = await newHermeticPage(context);
    page.net = { delay: 0, fail: false, calls: [], googleUser: "" };
    page.interceptHook = async (request) => {
      const url = request.url();
      if (url.startsWith("https://accounts.google.com/gsi/client")) {
        await request.respond({ status: 200, contentType: "text/javascript", body: "window.google={accounts:{id:{initialize:function(o){window.__google=o.callback},prompt:function(){},renderButton:function(){}}}};" });
        return true;
      }
      const pathname = new URL(url).pathname;
      if (pathname === "/api/auth/google") {
        await sleep(300);
        await request.respond({ status: 200, contentType: "application/json", body: page.net.googleUser });
        return true;
      }
      if (page.net.slowSubmit && pathname === "/api/attempt") { await sleep(900); return false; }
      if (!DATA.test(pathname)) return false;
      page.net.calls.push(pathname);
      if (page.net.delay) await sleep(page.net.delay);
      if (page.net.fail) { await request.abort(); return true; }
      return false;
    };
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    page.on("response", async (r) => { if (/\/api\/auth\/login$/.test(r.url()) && r.ok()) page.net.googleUser = await r.text().catch(() => ""); });
    await page.setViewport({ width, height, isMobile: mobile, hasTouch: mobile });
    // Every frame: was #app ever empty while no clipboard covered it, and did a veil appear?
    await page.evaluateOnNewDocument((t) => {
      if (!localStorage.getItem("ugee.portal.db.v1")) localStorage.setItem("ugee.portal.db.v1", JSON.stringify({ settings: { theme: t } }));
      window.__seen = { blank: 0, veil: 0, skeleton: 0 };
      // Stands in for a change made in the Studio: the server's test list says "Mock 2" differently.
      const realFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await realFetch(...args);
        if (!window.__mock2 || !/\/api\/tests$/.test(String(args[0]))) return response;
        return new Response((await response.text()).replaceAll('"Mock 2"', JSON.stringify(window.__mock2)), { status: response.status });
      };
      const look = () => {
        const app = document.getElementById("app");
        const veil = document.querySelector("[data-sync-overlay='true']");
        if (app && document.readyState === "complete" && !app.children.length && !veil) window.__seen.blank += 1;
        if (veil) window.__seen.veil += 1;
        if (document.querySelector(".page-skel")) window.__seen.skeleton += 1;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, theme);
    await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
    return page;
  };
  const seen = (page) => page.evaluate(() => { const now = window.__seen; window.__seen = { blank: 0, veil: 0, skeleton: 0 }; return now; });
  const go = (page, hash) => page.evaluate((h) => { location.hash = h; }, hash);
  const ready = (page, selector = DASHBOARD) => page.waitForSelector(selector, { timeout: 15000 });
  const signIn = async (page, email) => {
    await page.waitForSelector("#login-email", { timeout: 15000 });
    await page.type("#login-email", email);
    await page.type("#login-password", PASSWORD);
    await page.click("#login-submit-btn");
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  const settle = (page) => page.waitForFunction(() => !document.querySelector(".page-skel, .page-skel-leaving, [data-sync-overlay='true']"), { timeout: 15000 });

  /** Where the parts that both the skeleton and the real page have sit. */
  const layout = (page) => page.evaluate(() => {
    const y = (selector) => { const el = document.querySelector(selector); return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : null; };
    return { title: y("h1"), next: y(".db-next"), list: y(".db-mocks"), tabs: y(".db-tabs"), first: y(".dashboard-test-row"), second: y(".dashboard-test-row:nth-of-type(2)"), overflow: document.documentElement.scrollWidth - window.innerWidth };
  });
  const shift = (a, b) => Math.max(...["title", "next", "tabs", "list", "first", "second"].map((key) => (a[key] === null || b[key] === null ? 0 : Math.abs(a[key] - b[key]))));

  const flows = {
    // The first sign-in on a device, on a desktop and two phones, in both themes.
    async firstSignIn(browser) {
      for (const [name, options] of [["desktop", {}], ["phone", { width: 390, height: 844, mobile: true }], ["small-dark", { width: 320, height: 640, mobile: true, theme: "dark" }], ["desktop-dark", { theme: "dark" }]]) {
        const page = await open(browser, options);
        page.net.delay = 700;
        await signIn(page, "first@test.local");
        await page.waitForSelector(SKELETON, { timeout: 8000 });
        const words = await page.$eval("#app", (el) => el.innerText);
        const before = await layout(page);
        await sleep(250);
        await shot(page, `dashboard-${name}-1-skeleton`);
        await ready(page);
        await shot(page, `dashboard-${name}-2-handover`);
        await settle(page);
        await sleep(400);
        const after = await layout(page);
        await shot(page, `dashboard-${name}-3-ready`);
        const s = await seen(page);
        check(/Pupil/.test(words) && /All\s+Free\s+Paid/i.test(words) && s.blank === 0 && s.veil === 0, `${name}: signing in opens the dashboard's skeleton, never a blank page or a veil`, s);
        check(shift(before, after) <= 32 && before.overflow <= 0, `${name}: the real dashboard lands where its skeleton was`, { before, after });
        if (name === "desktop") {
          const counts = page.net.calls.reduce((acc, p) => { acc[p] = (acc[p] || 0) + 1; return acc; }, {});
          check(Object.values(counts).every((n) => n === 1), "signing in asks for each part of the data once", counts);
        }
        await page.browserContext().close();
      }
    },

    // Reloads, page changes, news from the server, and a second student on the same device.
    async knownDevice(browser) {
      const page = await open(browser);
      await signIn(page, "known@test.local");
      await ready(page);
      await settle(page);
      await sleep(600);
      page.net.delay = 700;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".dashboard-test-row", { timeout: 3000 });
      await page.evaluate(() => { document.querySelector(".dashboard-layout-shell").dataset.same = "1"; });
      page.net.calls.length = 0;
      await sleep(2000);
      const s = await seen(page);
      check(s.skeleton === 0 && s.veil === 0, "a reload shows the saved dashboard at once, without skeleton or veil", s);
      check(await page.$("[data-same='1']") !== null, "a refresh without news leaves the page alone");

      const started = Date.now();
      await go(page, "#exams");
      await page.waitForSelector(".exam-catalog-row", { timeout: 3000 });
      check(Date.now() - started < 450, "another page opens on the click, before its refresh is back", Date.now() - started);

      // News: the open page takes it in, but not while the student is typing.
      await go(page, "#exams/practice");
      await page.waitForSelector("#prac-count");
      await sleep(4500);
      await page.evaluate(() => { window.__mock2 = "Mock 2 (new)"; });
      await go(page, "#exams/mock-tests");
      await page.waitForFunction(() => /Mock 2 \(new\)/.test(document.getElementById("app").innerText), { timeout: 6000 });
      check(true, "news from the server reaches the open page by itself");
      await sleep(3100);
      await page.evaluate(() => { window.__mock2 = "Mock 2 (again)"; });
      await go(page, "#exams/practice");
      await page.waitForSelector("#prac-timer");
      await page.select("#prac-timer", "45");
      await sleep(2600);
      check(await page.$eval("#prac-timer", (el) => el.value) === "45", "a refresh doesn't undo a choice the student just made");

      // Opening from far down a page starts at the top; Back returns to the place.
      await go(page, "#dashboard");
      await ready(page);
      await sleep(400);
      await page.evaluate(() => window.scrollTo(0, 500));
      await page.evaluate(() => document.querySelector('.nav-tab-link[href="#progress"]').click());
      await page.waitForFunction(() => /PREPARATION PROGRESS/.test(document.querySelector("h1").textContent));
      const top = await page.evaluate(() => window.scrollY);
      await page.goBack();
      await ready(page);
      await sleep(300);
      const back = await page.evaluate(() => window.scrollY);
      check(top === 0 && Math.abs(back - 500) <= 5, "a new page opens at its top, and Back returns to the same place", { top, back });

      // Somebody else signs in here.
      await page.evaluate(() => window.AceIIIT.auth.logout().then(() => { location.hash = "#/login"; }));
      await signIn(page, "second@test.local");
      await page.waitForSelector(SKELETON, { timeout: 8000 });
      check(/Second/.test(await page.$eval("#app", (el) => el.innerText)), "another student on this device gets a skeleton, not the last student's page");
      await ready(page);
      await page.browserContext().close();
    },

    // Google sign-in: the clipboard while Google answers, then straight to the skeleton.
    async google(browser) {
      const page = await open(browser);
      await signIn(page, "google@test.local");
      await ready(page);
      await sleep(1600);
      // Cleared from a page without the portal: an open portal could save its data back.
      await page.goto(`${BASE}/health`);
      await page.evaluate(() => { localStorage.clear(); });
      await page.goto(`${BASE}/#/login`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__google && document.querySelector("#login-email"), { timeout: 10000 });
      await sleep(1500);
      page.net.delay = 700;
      await seen(page);
      page.evaluate(() => { window.__google({ credential: "x" }); });
      await page.waitForSelector(`${OVERLAY} .app-loading-screen__animation`, { timeout: 4000 });
      const art = await page.$eval(`${OVERLAY} .app-loading-screen__animation`, (img) => img.src);
      await page.waitForSelector(SKELETON, { timeout: 5000 });
      await ready(page);
      const s = await seen(page);
      check(s.blank === 0 && s.veil > 0 && s.skeleton > 0, "Google sign-in goes from the clipboard to the skeleton to the page, never blank", s);
      check(art.startsWith("blob:"), "the clipboard is already on the device when it is needed", art.slice(0, 80));
      await page.browserContext().close();
    },

    // A slow connection brings the clipboard in; a dead one says so and offers another try.
    async slowAndFailed(browser) {
      const page = await open(browser, { width: 390, height: 844, mobile: true });
      page.net.delay = 5000;
      await signIn(page, "slow@test.local");
      await page.waitForSelector(".skel-slow", { timeout: 7000 });
      await sleep(700);
      const slow = await page.evaluate(() => {
        const card = document.querySelector(".skel-slow-card").getBoundingClientRect();
        const bar = document.querySelector(".bottom-tabbar").getBoundingClientRect();
        const img = document.querySelector(".skel-slow-clipboard");
        return { drawn: img.complete && img.naturalWidth > 0, inside: card.left >= 0 && card.right <= innerWidth, aboveBar: card.bottom <= bar.top };
      });
      check(slow.drawn && slow.inside && slow.aboveBar, "after a few seconds the clipboard joins the skeleton, above the tab bar", slow);
      await shot(page, "slow-phone");
      page.net.delay = 0;
      page.net.fail = true;
      await page.waitForSelector("#retry-data", { timeout: 9000 }).catch(() => null);
      // The held requests may still arrive; start over with a device that has nothing.
      await page.evaluate(() => { localStorage.removeItem("ugee.portal.db.v1"); });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector("#retry-data", { timeout: 9000 });
      await sleep(400);
      await shot(page, "failed-phone");
      check(/Couldn't load|offline/.test(await page.$eval("#app", (el) => el.innerText)), "a failed load says so instead of an endless skeleton or an empty dashboard");
      page.net.fail = false;
      await page.click("#retry-data");
      await ready(page);
      check(true, "Try again brings the page");
      await page.browserContext().close();
    },

    // Exam to result: one clipboard from Submit to the score. Later visits get the skeleton.
    async results(browser) {
      const page = await open(browser);
      await signIn(page, "results@test.local");
      await ready(page);
      const id = await page.evaluate(async (testId) => {
        const store = window.AceIIIT.__store;
        const attempt = await store.startExam(testId);
        const done = await store.submitAttempt(attempt.id);
        return done.id;
      }, String(tests[0]._id));
      page.net.delay = 700;
      await seen(page);
      await go(page, `#/results/${id}`);
      await page.waitForSelector(`${SKELETON} .rs-hero`, { timeout: 3000 });
      await sleep(300);
      await shot(page, "results-1-skeleton");
      await page.waitForSelector("#retake-test", { timeout: 8000 });
      await settle(page);
      await shot(page, "results-2-ready");
      const s = await seen(page);
      check(s.veil === 0 && s.blank === 0, "a report opens as a skeleton", s);
      await page.evaluate(() => { document.querySelector(".rs-page").dataset.same = "1"; window.dispatchEvent(new Event("focus")); });
      await sleep(2200);
      check(await page.$(".rs-page[data-same='1']") !== null, "coming back to the tab leaves the report as it was");
      await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
      await sleep(100);
      await go(page, "#dashboard");
      await ready(page);
      await sleep(1800);
      check(await page.$(".dashboard-layout-shell") !== null, "a late result never lands on another page");
      await page.browserContext().close();
    },

    async submitFromExam(browser) {
      const page = await open(browser);
      await signIn(page, "exam@test.local");
      await ready(page);
      await sleep(1500);
      await go(page, `#/instructions/${tests[2]._id}`);
      await page.waitForSelector("#ready-check");
      await page.click("#ready-check");
      await page.click("#begin-test");
      await page.waitForFunction(() => /^#\/test\//.test(location.hash), { timeout: 10000 });
      await sleep(1200);
      // Follow the clipboard: it must be the same picture all the way.
      await page.evaluate(() => {
        window.__clip = { nodes: new Set(), words: [], gaps: 0 };
        const look = () => {
          const img = document.querySelector("[data-sync-overlay='true'] .app-loading-screen__animation");
          const word = document.querySelector("[data-sync-overlay='true'] .app-loading-screen__text");
          // "Starting REAP." has its own clipboard; the one that counts starts with Submit.
          if (word && word.textContent === "Submitting your paper." && window.__clip.words.at(-1) !== word.textContent) { window.__clip.nodes.clear(); window.__clip.gaps = 0; }
          if (img) window.__clip.nodes.add(img);
          else if (window.__clip.nodes.size && !document.querySelector("#retake-test")) window.__clip.gaps += 1;
          if (word && window.__clip.words.at(-1) !== word.textContent) window.__clip.words.push(word.textContent);
          requestAnimationFrame(look);
        };
        look();
      });
      page.net.delay = 900;
      page.net.slowSubmit = true;
      const labels = await page.$$eval("button", (all) => all.filter((b) => /submit|reap/i.test(b.textContent)).map((b) => `${b.id}|${b.className}|${b.textContent.trim()}`));
      const answer = async () => {
        for (let i = 0; i < 24; i += 1) {
          const clicked = await page.evaluate(() => {
            if (/^#\/results\//.test(location.hash)) return "done";
            const visible = (b) => b.offsetParent && !b.disabled;
            const dialog = [...document.querySelectorAll('.ui-dialog-overlay [data-dialog-action="confirm"], .admin-modal-overlay button.button-primary, [role="dialog"] button.button-primary')].find(visible);
            const next = dialog || [...document.querySelectorAll("button")].find((b) => visible(b) && /^(submit|proceed|start reap|move to reap|continue to reap|go to reap|end supr|finish)/i.test(b.textContent.trim()));
            if (next) next.click();
            return next ? next.textContent.trim() : "";
          });
          if (clicked === "done") return true;
          await sleep(400);
        }
        return false;
      };
      const arrived = await answer();
      check(arrived, "the exam can be submitted", labels);
      if (arrived) {
        await page.waitForSelector("#retake-test", { timeout: 10000 });
        const clip = await page.evaluate(() => ({ pictures: window.__clip.nodes.size, words: window.__clip.words, gaps: window.__clip.gaps }));
        const last = clip.words.slice(-2);
        check(last[0] === "Submitting your paper." && last[1] === "Checking your answers." && clip.gaps === 0 && clip.pictures === 1, "one clipboard stays from Submit to the score", clip);
        await settle(page);
        check(await page.$(OVERLAY) === null, "the clipboard leaves once the score is there");
      }
      await page.browserContext().close();
    },

    async studio(browser) {
      const page = await open(browser, { hash: "#/login" });
      await signIn(page, "admin@test.local");
      await ready(page, ".dashboard-test-row .button");
      await sleep(700);
      await page.evaluate(() => { localStorage.removeItem("ugee.portal.db.v1"); });
      page.net.delay = 900;
      await page.goto(`${BASE}/?studio#/admin`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(`${SKELETON} .skel-studio`, { timeout: 5000 });
      await sleep(250);
      await shot(page, "studio-1-skeleton");
      await page.waitForSelector(".studio-sidebar", { timeout: 9000 });
      await settle(page);
      await shot(page, "studio-2-ready");
      const s = await seen(page);
      check(s.blank === 0 && s.veil === 0, "the Studio opens as a skeleton too", s);
      await page.browserContext().close();
    },

    async sections(browser) {
      const page = await open(browser, { width: 390, height: 844, mobile: true });
      page.net.delay = 1000000; // the data never comes: every page has its own skeleton
      await signIn(page, "sections@test.local");
      await page.waitForSelector(SKELETON);
      for (const [hash, title] of [["exams", "EXAMINATION PLATFORM"], ["exams/practice", "EXAMINATION PLATFORM"], ["progress", "PREPARATION PROGRESS"], ["updates", "OFFICIAL UPDATES"], ["account", "ACCOUNT SETTINGS"]]) {
        await go(page, `#${hash}`);
        await page.waitForFunction((t) => (document.querySelector("h1") || {}).textContent === t, { timeout: 3000 }, title);
        const m = await page.evaluate(() => ({ skeleton: Boolean(document.querySelector(".page-skel .skel")), overflow: document.documentElement.scrollWidth - innerWidth }));
        check(m.skeleton && m.overflow <= 0, `${hash}: opens as its own skeleton and fits a phone`, m);
        await shot(page, `section-${hash.replace("/", "-")}`);
      }
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      check(await page.$eval(".skel", (el) => getComputedStyle(el).animationName) === "none", "reduced motion: the blocks stay still");
      await page.browserContext().close();
    },
  };

  const only = (process.env.LOADING_FLOWS || "").split(",").filter(Boolean);
  const names = Object.keys(flows).filter((name) => !only.length || only.includes(name));
  try {
    // Two at a time: enough to be quick, few enough that timings stay honest on a laptop.
    const queue = names.slice();
    await Promise.all(browsers.map(async (browser) => {
      while (queue.length) {
        const name = queue.shift();
        try { await flows[name](browser); } catch (error) { check(false, `${name} ran to its end`, String(error && error.stack || error).slice(0, 400)); }
      }
    }));
    check(pageErrors.length === 0, "no page errors", pageErrors.slice(0, 3));
  } finally {
    await Promise.all(browsers.map((b) => b.close()));
    server.kill("SIGTERM");
    await mongoose.disconnect();
    await mongod.stop();
    fs.rmSync(dbPath, { recursive: true, force: true });
  }
  log(failures.length ? `${failures.length} FAILED` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
