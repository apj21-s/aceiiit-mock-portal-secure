// Browser test of the admin's Edit buttons on the dashboard: notice board, exam date and
// Next Up test. A save changes only its own setting, a failed save keeps the typed text, and
// students see the result without any Edit button.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage } = require("./helpers");

const PORT = 4989;
const BASE = `http://127.0.0.1:${PORT}`;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[dashboard-settings-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "dashboard-settings");
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "dashboard-settings-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "dashboardsettings";
  await mongoose.connect(uri);
  const User = req("models/User");
  const Question = req("models/Question");
  const Test = req("models/Test");
  const Season = req("models/Season");
  const AppConfig = req("models/AppConfig");
  const season = await Season.create({ name: "UGEE 2026", year: 2026, status: "active", isDefaultActive: true });
  const hash = await bcrypt.hash("Passw0rd!long", 4);
  const account = { status: "active", isActivated: true, emailVerified: true, passwordHash: hash };
  await User.create({ name: "Admin", email: "admin@test.local", role: "admin", ...account });
  await User.create({ name: "Pupil", email: "pupil@test.local", ...account });
  const qs = await Question.insertMany([{ section: "SUPR", topic: "t", prompt: "Q1", options: ["a", "b", "c", "d"], correctOption: 0 }]);
  const questionIds = qs.map((q) => q._id);
  const mockA = await Test.create({ title: "Mock A", isFree: true, status: "live", seasonId: season._id, questionIds });
  const mockB = await Test.create({ title: "Mock B", isFree: true, status: "live", seasonId: season._id, questionIds });
  await AppConfig.create({ key: "global", noticeTitle: "", noticeBody: "Old line one\nOld line two", ugeeExamDate: new Date("2026-05-02T00:00:00"), featuredTestId: mockA._id });
  const saved = () => AppConfig.findOne({ key: "global" }).lean();

  const server = spawn(process.execPath, ["server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT), ADMIN_EMAILS: "admin@test.local" }) });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  for (let i = 0; i < 160; i += 1) { try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch (_e) {} await sleep(250); }

  const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox"] });
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg) => { (cond ? log("PASS", msg) : (log("FAIL", msg), failures.push(msg))); };
  const signIn = async (email, viewport) => {
    const context = await browser.createBrowserContext();
    const page = await newHermeticPage(context);
    await page.setViewport(viewport);
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    await page.goto(`${BASE}/#/login`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#login-email");
    await page.type("#login-email", email);
    await page.type("#login-password", "Passw0rd!long");
    await page.click("#login-submit-btn");
    await page.waitForFunction(() => location.hash.length > 2 && !/login/.test(location.hash), { timeout: 15000 });
    await page.goto(`${BASE}/#/dashboard`, { waitUntil: "networkidle2" });
    await page.waitForSelector(".db-columns .mp-agenda", { timeout: 15000 });
    await sleep(700);
    return page;
  };
  try {
    const admin = await signIn("admin@test.local", { width: 1366, height: 900 });
    const FIELD = ".ui-dialog-overlay:not(.is-closing) .ui-dialog-input";
    const open = async (setting) => {
      const button = await admin.evaluateHandle((s) => [...document.querySelectorAll(`.js-dashboard-edit[data-setting="${s}"]`)].find((el) => el.offsetParent), setting);
      await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await sleep(150);
      await button.click();
      await admin.waitForSelector(FIELD, { visible: true, timeout: 5000 });
      await sleep(300);
    };
    const press = (action) => admin.click(`.ui-dialog-overlay:not(.is-closing) [data-dialog-action="${action}"]`);
    const closed = () => admin.waitForFunction(() => !document.querySelector(".ui-dialog-overlay"), { timeout: 8000 });
    const fill = (name, value) => admin.$eval(`.ui-dialog-overlay [name="${name}"]`, (el, v) => { el.value = v; }, value);
    const visibleText = (selector) => admin.evaluate((s) => ([...document.querySelectorAll(s)].find((el) => el.offsetParent) || {}).innerText || "", selector);

    const settings = await admin.evaluate(() => [...document.querySelectorAll(".js-dashboard-edit")].filter((el) => el.offsetParent).map((el) => el.dataset.setting).sort().join());
    check(settings === "examDate,nextUp,notice", `admin sees one Edit button per setting (${settings})`);
    await admin.screenshot({ path: path.join(SHOTS, "admin-dashboard.png"), fullPage: true });

    // Notice: opens with the current text; Enter in the message is a new line, not a save.
    await open("notice");
    check((await admin.$eval('[name="noticeBody"]', (el) => el.value)) === "Old line one\nOld line two", "notice form opens with the current message");
    await admin.screenshot({ path: path.join(SHOTS, "notice-form.png") });
    await fill("noticeBody", "");
    await admin.type('[name="noticeBody"]', "Mock B is live\nGood luck <b>all</b>");
    check((await admin.$(FIELD)) !== null, "Enter in the message adds a line and keeps the form open");

    // A failed save keeps the form and its text.
    let fail = true;
    admin.interceptHook = async (r) => {
      if (!fail || !/\/api\/admin\/config$/.test(r.url())) return false;
      await r.respond({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Server is busy" }) });
      return true;
    };
    await press("confirm");
    await admin.waitForFunction(() => { const e = document.querySelector(".ui-dialog-error"); return e && !e.hidden && e.textContent; }, { timeout: 8000 });
    check(/Server is busy/.test(await visibleText(".ui-dialog-error")) && /Mock B is live/.test(await admin.$eval('[name="noticeBody"]', (el) => el.value)), "a failed save shows the error and keeps the text");
    check((await saved()).noticeBody === "Old line one\nOld line two", "a failed save changes nothing");
    await admin.screenshot({ path: path.join(SHOTS, "notice-error.png") });
    fail = false;
    await admin.mouse.click(8, 450);
    await sleep(300);
    check((await admin.$(FIELD)) !== null, "a tap outside the form doesn't throw the text away");
    await press("confirm");
    await closed();
    check((await visibleText(".db-notice p")) === "Mock B is live\nGood luck <b>all</b>", "the new notice shows at once, as plain text");
    let config = await saved();
    check(config.noticeBody === "Mock B is live\nGood luck <b>all</b>" && String(config.featuredTestId) === String(mockA._id) && config.ugeeExamDate.getTime() === new Date("2026-05-02T00:00:00").getTime(), "saving the notice leaves the exam date and Next Up test alone");
    check((await admin.evaluate(() => document.activeElement.dataset.setting)) === "notice", "focus returns to the notice's Edit button");

    // Cancel and Escape change nothing.
    await open("notice");
    await fill("noticeBody", "Never saved");
    await press("cancel");
    await closed();
    await open("notice");
    check((await admin.$eval('[name="noticeBody"]', (el) => el.value)) === "Mock B is live\nGood luck <b>all</b>", "Cancel drops the edit");
    await admin.keyboard.press("Escape");
    await closed();
    check((await saved()).noticeBody === "Mock B is live\nGood luck <b>all</b>", "Cancel and Escape save nothing");

    // Next Up test.
    check((await visibleText(".db-next h2")) === "Mock A", "Next Up starts on the chosen test");
    await open("nextUp");
    await admin.select('[name="featuredTestId"]', String(mockB._id));
    await admin.screenshot({ path: path.join(SHOTS, "next-up-form.png") });
    await press("confirm");
    await closed();
    check((await visibleText(".db-next h2")) === "Mock B" && String((await saved()).featuredTestId) === String(mockB._id), "Next Up changes to the picked test");

    // Exam date.
    const nextYear = new Date().getFullYear() + 1;
    await open("examDate");
    check((await admin.$eval('[name="ugeeExamDate"]', (el) => el.value)) === "2026-05-02", "exam date form opens with the current date");
    await fill("ugeeExamDate", `${nextYear}-04-25`);
    await press("confirm");
    await closed();
    check((await visibleText(".rail-exam-date")).includes(`25/04/${nextYear}`) && (await visibleText(".mp-picture")).includes(`days to UGEE ${nextYear}`) && (await visibleText(".editorial-meta-date")).includes(`UGEE ${nextYear} PREPARATION`), "the new exam date and its year show at once");
    config = await saved();
    check(config.ugeeExamDate.getTime() === new Date(`${nextYear}-04-25T00:00:00`).getTime() && /Mock B is live/.test(config.noticeBody) && String(config.featuredTestId) === String(mockB._id), "saving the date leaves the notice and Next Up test alone");

    // The student sees the results and no Edit button.
    const pupil = await signIn("pupil@test.local", { width: 1366, height: 900 });
    const student = await pupil.evaluate(() => ({ edits: document.querySelectorAll(".js-dashboard-edit, .rail-exam-date").length, text: document.body.innerText }));
    check(student.edits === 0, "a student has no Edit button");
    check(/Mock B is live/.test(student.text) && student.text.includes(`UGEE ${nextYear}`) && (await pupil.$eval(".db-next h2", (el) => el.innerText)) === "Mock B", "the student sees the new notice, year and Next Up test");
    const refused = await pupil.evaluate(async () => {
      const token = (await (await fetch("/api/auth/csrf")).json()).csrfToken;
      return (await fetch("/api/admin/config", { method: "PUT", headers: { "Content-Type": "application/json", "X-CSRF-Token": token }, body: JSON.stringify({ noticeBody: "hacked" }) })).status;
    });
    check(refused === 403 && (await saved()).noticeBody !== "hacked", `the server refuses a student's save (${refused})`);

    // An empty notice and no exam date are allowed; Next Up can go back to automatic.
    await open("notice");
    await fill("noticeBody", "   ");
    await press("confirm");
    await closed();
    check((await saved()).noticeBody === "" && /No notice is showing/i.test(await visibleText(".db-notice")) && (await admin.evaluate(() => [...document.querySelectorAll('.js-dashboard-edit[data-setting="notice"]')].some((el) => el.offsetParent))), "an empty notice clears the board and Edit stays");
    await open("examDate");
    await fill("ugeeExamDate", "");
    await press("confirm");
    await closed();
    check((await saved()).ugeeExamDate === null && /not set/i.test(await visibleText(".rail-exam-date")), "the exam date can be cleared");
    await open("nextUp");
    await admin.select('[name="featuredTestId"]', "");
    await press("confirm");
    await closed();
    check(!(await saved()).featuredTestId, "Next Up can go back to automatic");
    await AppConfig.updateOne({ key: "global" }, { $set: { noticeBody: "Phone check", ugeeExamDate: new Date(`${nextYear}-04-25T00:00:00`) } });

    // Phone and tablet widths, and dark mode.
    for (const width of [360, 390, 820]) {
      await admin.setViewport({ width, height: 800, isMobile: width < 800, hasTouch: true });
      await admin.reload({ waitUntil: "networkidle2" });
      await admin.waitForSelector(".js-dashboard-edit", { timeout: 15000 });
      await sleep(700);
      const layout = await admin.evaluate(() => ({ shown: [...document.querySelectorAll(".js-dashboard-edit")].filter((el) => el.offsetParent).map((el) => el.dataset.setting).sort().join(), overflow: document.documentElement.scrollWidth > window.innerWidth, off: [...document.querySelectorAll(".js-dashboard-edit")].filter((el) => el.offsetParent && el.getBoundingClientRect().right > window.innerWidth).length }));
      // A phone keeps the exam date with the calendar, in the Plan tab.
      if (width < 800) {
        await admin.click('.db-tabs [data-tab="plan"]');
        layout.shown = await admin.evaluate(() => [...document.querySelectorAll(".js-dashboard-edit")].filter((el) => el.offsetParent && el.getBoundingClientRect().right <= window.innerWidth).map((el) => el.dataset.setting).sort().join());
      }
      check(layout.shown === "examDate,nextUp,notice" && !layout.overflow && !layout.off, `at ${width}px every Edit button shows once and fits (${JSON.stringify(layout)})`);
      await admin.screenshot({ path: path.join(SHOTS, `admin-${width}.png`), fullPage: true });
      await open("notice");
      const box = await admin.$eval(".ui-dialog", (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; });
      check(box.left >= 0 && box.right <= box.vw && box.bottom <= box.vh + 1, `at ${width}px the form fits the screen`);
      await admin.screenshot({ path: path.join(SHOTS, `notice-form-${width}.png`) });
      await press("cancel");
      await closed();
    }
    await admin.setViewport({ width: 1366, height: 900 });
    await admin.reload({ waitUntil: "networkidle2" });
    await admin.waitForSelector(".js-dashboard-edit", { timeout: 15000 });
    await admin.evaluate(() => { document.body.dataset.theme = "dark"; });
    await open("notice");
    await admin.screenshot({ path: path.join(SHOTS, "notice-form-dark.png") });
    await press("cancel");
    await closed();
  } catch (err) {
    failures.push(`exception: ${err.message}`);
    log("EXCEPTION", err.stack);
  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await mongoose.disconnect();
    await mongod.stop();
    fs.rmSync(dbPath, { recursive: true, force: true });
  }
  if (pageErrors.length) { log("page errors:", pageErrors.slice(0, 5)); failures.push("page errors"); }
  const serverErrors = serverLog.split("\n").filter((l) => /Error|rror:/.test(l) && !/MONGOOSE/.test(l));
  if (serverErrors.length) log("server errors:", serverErrors.slice(0, 10));
  log(failures.length ? `FAILED (${failures.length})` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})();
