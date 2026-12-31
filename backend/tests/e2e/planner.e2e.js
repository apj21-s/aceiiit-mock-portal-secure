// Browser test of the student dashboard: planning a mock from the list, the calendar and the
// saved screen, the locked rows, the phone's three tabs and the Exam calendar page.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage } = require("./helpers");

const PORT = 4995;
const BASE = `http://127.0.0.1:${PORT}`;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[planner-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "planner");
fs.mkdirSync(SHOTS, { recursive: true });

(async () => {
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "planner-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "planner";
  await mongoose.connect(uri);
  const User = req("models/User");
  const Question = req("models/Question");
  const Test = req("models/Test");
  const Season = req("models/Season");
  const Reminder = req("models/Reminder");
  const season = await Season.create({ name: "UGEE", year: new Date().getFullYear() + 1, status: "active", isDefaultActive: true });
  const passwordHash = await bcrypt.hash("Passw0rd!long", 4);
  await User.create({ name: "Pupil", email: "pupil@test.local", status: "active", isActivated: true, emailVerified: true, passwordHash });
  const qs = await Question.insertMany([{ section: "SUPR", topic: "t", prompt: "Q1", options: ["a", "b", "c", "d"], correctOption: 0 }]);
  const questionIds = qs.map((q) => q._id);
  for (const [title, isFree] of [["Mock A", true], ["Mock B", true], ["Paid Mock", false]]) {
    await Test.create({ title, isFree, status: "live", seasonId: season._id, questionIds, sectionDurations: { SUPR: 60, REAP: 120 }, durationMinutes: 180 });
  }

  const server = spawn(process.execPath, ["server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT) }) });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  server.stderr.on("data", (d) => (serverLog += d));
  for (let i = 0; i < 160; i += 1) { try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch (_e) { /* not up yet */ } await sleep(250); }

  const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox"] });
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg) => { (cond ? log("PASS", msg) : (log("FAIL", msg), failures.push(msg))); };
  try {
    const page = await newHermeticPage(await browser.createBrowserContext());
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    await page.setViewport({ width: 1366, height: 900 });
    const text = (selector) => page.evaluate((s) => ([...document.querySelectorAll(s)].find((el) => el.getClientRects().length) || {}).innerText || "", selector);
    const press = async (selector) => {
      const shown = await page.evaluateHandle((s) => [...document.querySelectorAll(s)].find((el) => el.getClientRects().length), selector);
      await shown.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await sleep(250);
      await shown.click();
      await sleep(350);
    };
    const row = (title) => page.evaluate((t) => { const r = [...document.querySelectorAll(".db-row")].find((el) => el.innerText.includes(t)); return `.db-row:nth-child(${[...r.parentNode.children].indexOf(r) + 1})`; }, title);
    await page.goto(`${BASE}/#/login`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#login-email");
    await page.type("#login-email", "pupil@test.local");
    await page.type("#login-password", "Passw0rd!long");
    await page.click("#login-submit-btn");
    await page.waitForSelector(".mp-agenda", { timeout: 15000 });
    await sleep(700);

    // ---- The calendar starts on today ----
    check(/^Today/.test(await text(".mp-agenda")) && /Nothing planned/.test(await text(".mp-agenda")), "the calendar opens on today, with nothing planned");
    check(/shows up here after your first mock/.test(await text(".hero-progress")), "a new student's progress card says what will appear there");

    // ---- Plan from the list, on the third day shown ----
    const mockB = await row("Mock B");
    await press(`${mockB} .js-plan-test`);
    check(/Plan a mock/.test(await text(".mp-dialog")) && (await page.$eval('[data-mp-field="mockId"]', (el) => el.selectedOptions[0].text)) === "Mock B", "Plan mock opens the form with that mock chosen");
    await press("[data-mp-pick]:nth-child(3)");
    await press("[data-mp-save]");
    await page.waitForSelector(".mp-sheet.is-saved", { timeout: 10000 });
    const done = await text(".mp-sheet");
    check(/Mock B is planned/.test(done) && /Reminder email/.test(done) && /Calendar invite/.test(done), "the saved screen says what was planned and what happens next");
    check(/calendar\.google\.com\/calendar\/render/.test(await page.$eval(".mp-sheet a", (el) => el.href)), "without Google connected it offers Add to Google Calendar");
    await page.screenshot({ path: path.join(SHOTS, "saved.png") });
    await press("[data-mp-close]");
    await sleep(500);
    let plans = await Reminder.find().lean();
    check(plans.length === 1, `the server holds one plan (${plans.length})`);
    check(/PLANNED/i.test(await text(mockB)) && /Mock B/.test(await text(".mp-agenda")), "the list and the calendar both show the plan");
    await page.screenshot({ path: path.join(SHOTS, "dashboard.png"), fullPage: true });

    // ---- The same plan twice is refused; a change is not a second plan ----
    await press("[data-mp-new]");
    await page.select('[data-mp-field="mockId"]', await page.$eval('[data-mp-field="mockId"]', (el) => [...el.options].find((o) => o.text === "Mock B").value));
    const planned = new Date(plans[0].plannedAt || plans[0].remindAt);
    const plannedDay = `${planned.getFullYear()}-${String(planned.getMonth() + 1).padStart(2, "0")}-${String(planned.getDate()).padStart(2, "0")}`;
    await page.evaluate((day) => { const b = document.querySelector(`[data-mp-pick="${day}"]`); if (b) b.click(); }, plannedDay);
    await sleep(250);
    await press("[data-mp-save]");
    check(/already planned at this time/.test(await text(".mp-error")), "the same mock at the same time is refused");
    await press("[data-mp-close]");
    await press("[data-mp-change]");
    check(/Change plan/.test(await text(".mp-dialog")), "Change opens the plan");
    await page.$eval('[data-mp-field="minutes"]', (el) => { el.selectedIndex -= 1; el.dispatchEvent(new Event("change", { bubbles: true })); });
    await press("[data-mp-save]");
    await page.waitForSelector(".mp-sheet.is-saved", { timeout: 10000 });
    check(/Mock B is updated/.test(await text(".mp-sheet")) && (await Reminder.countDocuments()) === 1, "a change updates the same plan");
    await press("[data-mp-close]");

    // ---- Exam calendar page ----
    await page.evaluate(() => { location.hash = "#/updates/events"; });
    await page.waitForSelector(".plan-page .mp-agenda", { timeout: 10000 }).catch(() => null);
    await sleep(500);
    check(/Coming up/.test(await text(".plan-page")) && /Mock B/.test(await text(".mp-soon")), "the Exam calendar page lists what is coming up");
    await page.screenshot({ path: path.join(SHOTS, "exam-calendar.png"), fullPage: true });
    await page.evaluate(() => { location.hash = "#/dashboard"; });
    await page.waitForSelector(".db-row", { timeout: 10000 });
    await sleep(500);

    // ---- A locked row leads to the packages ----
    const paid = await row("Paid Mock");
    check(/LOCKED/i.test(await text(paid)) && /BUY SERIES/i.test(await text(paid)), "a paid mock shows Locked and Buy series");

    // ---- Phone: one list at a time ----
    for (const width of [390, 320]) {
      await page.setViewport({ width, height: 760, isMobile: true, hasTouch: true });
      await page.reload({ waitUntil: "networkidle2" });
      await page.waitForSelector(".db-tabs", { visible: true, timeout: 15000 });
      await sleep(600);
      for (const [tab, shown, hidden] of [["plan", ".mp-month", ".db-mocks"], ["question", ".db-question", ".mp-month"], ["tests", ".db-mocks", ".db-question"]]) {
        await press(`.db-tabs [data-tab="${tab}"]`);
        const seen = await page.evaluate((a, b) => {
          const on = (s) => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0; };
          return { shown: on(a), hidden: on(b), over: document.documentElement.scrollWidth - innerWidth, pressed: document.querySelectorAll('.db-tabs [aria-pressed="true"]').length, screens: document.documentElement.scrollHeight / innerHeight };
        }, shown, hidden);
        check(seen.shown && !seen.hidden && seen.over <= 0 && seen.pressed === 1 && seen.screens < 2.6, `at ${width}px the ${tab} tab shows only its list and stays short (${JSON.stringify(seen)})`);
        await page.screenshot({ path: path.join(SHOTS, `phone-${width}-${tab}.png`), fullPage: true });
      }
    }

    // ---- Delete asks first ----
    await press('.db-tabs [data-tab="plan"]');
    if (!(await page.$("[data-mp-ask]"))) await press(`[data-mp-day="${plannedDay}"]`);
    await press("[data-mp-ask]");
    check((await Reminder.countDocuments()) === 1 && /Keep it/.test(await text(".mp-agenda")), "Delete asks before it deletes");
    await press("[data-mp-delete]");
    await sleep(700);
    plans = await Reminder.find().lean();
    check(plans.length === 1 && !!plans[0].cancelledAt && !/Mock B/.test(await text(".mp-agenda")), "the plan is cancelled and off the calendar after confirming");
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
