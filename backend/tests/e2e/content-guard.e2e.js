// Browser checks for paid-content protection (docs/CONTENT_PROTECTION.md):
// - the question-wise review gets the owner's watermark (name, masked email, ID code), only
//   once answers are on screen, and it comes back if someone deletes it (reported as tamper);
// - copy / right-click are blocked inside the review, but text boxes still work;
// - printing the review prints a notice instead of the page;
// - leaving the results page removes the watermark and the blocks;
// - bookmark print sheets stay printable but carry the watermark stamp;
// - Studio → Content protection finds the student from the watermark code;
// - a third sign-in signs the first browser out and its login screen says why.
// Usage: node tests/e2e/content-guard.e2e.js
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage, answerDialogs } = require("./helpers");

const PORT = 4991;
const BASE = `http://127.0.0.1:${PORT}`;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[content-guard-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "content-guard");
const PASSWORD = "Passw0rd!long";

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "content-guard-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "contentguarde2e";
  await mongoose.connect(uri);
  const User = req("models/User");
  const Question = req("models/Question");
  const Test = req("models/Test");
  const Season = req("models/Season");
  const Entitlement = req("models/Entitlement");
  const season = await Season.create({ name: "UGEE 2026", year: 2026, status: "active", isDefaultActive: true });
  const hash = await bcrypt.hash(PASSWORD, 4);
  const base = { status: "active", isActivated: true, emailVerified: true, passwordHash: hash };
  const student = await User.create({ ...base, name: "Riya Sharma", email: "riya@test.local" });
  await User.create({ ...base, name: "Admin", email: "admin@test.local", role: "admin" });
  await Entitlement.create({ userId: student._id, email: student.email, normalizedEmail: student.email, seasonId: season._id, tier: "paid", status: "active", source: "admin" });
  const qs = await Question.insertMany(
    Array.from({ length: 6 }, (_, i) => ({
      section: i < 3 ? "SUPR" : "REAP",
      topic: "logic",
      difficulty: "medium",
      prompt: `Paid question ${i + 1}: which is the largest?`,
      options: [`${i}1`, `${i}2`, `${i}3`, `${i}4`],
      correctOption: 3,
      explanation: `The largest value is ${i}4.`,
      marks: 4,
      negativeMarks: -1,
    }))
  );
  const mock = await Test.create({
    title: "UGEE 2026 Paid Mock 1",
    isFree: false,
    status: "live",
    seasonId: season._id,
    sectionDurations: { SUPR: 60, REAP: 120 },
    durationMinutes: 180,
    questionIds: qs.map((q) => q._id),
    shuffleOptions: true,
  });
  await mongoose.disconnect();

  const server = spawn(process.execPath, ["server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT) }) });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  server.stderr.on("data", (d) => (serverLog += d));
  for (let i = 0; i < 40; i += 1) {
    try {
      if ((await fetch(`${BASE}/ready`)).status === 200) break;
    } catch (_e) {
      /* not up yet */
    }
    await sleep(250);
  }

  const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg) => (cond ? log("PASS", msg) : (log("FAIL", msg), failures.push(msg)));

  async function login(page, email) {
    await page.goto(`${BASE}/#/login`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#login-email");
    await page.type("#login-email", email);
    await page.type("#login-password", PASSWORD);
    await page.click("#login-submit-btn");
    await page.waitForFunction(() => !/login/.test(location.hash), { timeout: 15000 });
  }

  try {
    const context1 = await browser.createBrowserContext();
    const page = await newHermeticPage(context1);
    await page.setViewport({ width: 1366, height: 900 });
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    answerDialogs(page, null, (d) => log("dialog:", d.text.split("\n")[0]));
    await login(page, "riya@test.local");

    const attemptId = await page.evaluate(async (testId) => {
      const csrf = decodeURIComponent(document.cookie.match(/aceiiit_csrf=([^;]+)/)[1]);
      const h = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
      const s = await (await fetch("/api/attempt/start", { method: "POST", headers: h, body: JSON.stringify({ testId }) })).json();
      const eh = { ...h, "X-Exam-Token": s.examToken };
      const paper = await (await fetch(`/api/attempt/session/${s.session.id}/paper`, { headers: eh })).json();
      await fetch(`/api/attempt/session/${s.session.id}/answers`, {
        method: "PUT",
        headers: eh,
        body: JSON.stringify({ seq: 1, answers: Object.fromEntries(paper.questions.map((q) => [q.id, 0])), timeSpent: Object.fromEntries(paper.questions.map((q) => [q.id, 30])) }),
      });
      const out = await (await fetch("/api/attempt", { method: "POST", headers: { ...eh, "Idempotency-Key": "content-guard-e2e-1" }, body: JSON.stringify({ sessionId: s.session.id }) })).json();
      return out.attempt.id;
    }, String(mock._id));
    check(Boolean(attemptId), "a paid mock attempt was submitted");

    // ---- Results page: no watermark until the review is opened ----
    await page.goto(`${BASE}/#/results/${attemptId}`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#load-question-review", { timeout: 15000 });
    check(!(await page.$("#cg-watermark")), "the score page alone has no watermark");
    await page.evaluate(() => document.getElementById("load-question-review").click());
    await page.waitForSelector(".analysis-review-card", { timeout: 10000 });
    await page.waitForSelector("#cg-watermark", { timeout: 5000 }).catch(() => null);
    await page.evaluate(() => document.getElementById("analysis-review-root").scrollIntoView());
    await sleep(500);
    const mark = await page.evaluate(() => {
      const el = document.getElementById("cg-watermark");
      if (!el) return null;
      const big = el.querySelector(".cg-watermark-big");
      return {
        visible: el.classList.contains("is-visible"),
        bg: decodeURIComponent(getComputedStyle(big).backgroundImage),
        z: getComputedStyle(el).zIndex,
        pointer: getComputedStyle(el).pointerEvents,
        guarded: document.body.classList.contains("content-guard-active"),
      };
    });
    check(mark && mark.visible && mark.pointer === "none" && mark.guarded, "opening the review shows the watermark over the page without blocking clicks");
    const code = mark && (mark.bg.match(/ID ([2-9A-Z]{4}-[2-9A-Z]{4})/) || [])[1];
    check(Boolean(mark && /Riya Sharma/.test(mark.bg) && /ri\*\*\*@test\.local/.test(mark.bg) && code), `watermark names the student, masks the email and shows the ID (${code || "no code"}) ${mark && mark.bg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200)}`);
    await page.screenshot({ path: path.join(SHOTS, "review-watermark.png") });

    // ---- Options in the student's exam order ----
    const reviewOrderOk = await page.evaluate(async (id) => {
      const res = await (await fetch(`/api/result/${id}?includeReview=1&limit=50`)).json();
      return { n: res.questions.length, limit: res.pagination.limit, keysFollowText: res.questions.every((q) => String(q.options[q.correctOption]).endsWith("4")) };
    }, attemptId);
    check(reviewOrderOk.limit === 12 && reviewOrderOk.keysFollowText, `review pages are capped at 12 and the correct answer follows its text (${JSON.stringify(reviewOrderOk)})`);

    // ---- Copy / right-click blocked; text boxes still fine ----
    const blocks = await page.evaluate(() => {
      const card = document.querySelector(".analysis-review-card .rich-text") || document.querySelector(".analysis-review-card");
      const copy = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
      card.dispatchEvent(copy);
      const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      card.dispatchEvent(menu);
      const box = document.createElement("textarea");
      document.getElementById("analysis-review-root").appendChild(box);
      const boxCopy = new ClipboardEvent("copy", { bubbles: true, cancelable: true });
      box.dispatchEvent(boxCopy);
      box.remove();
      const userSelect = getComputedStyle(card).userSelect || getComputedStyle(card).webkitUserSelect;
      return { copy: copy.defaultPrevented, menu: menu.defaultPrevented, box: boxCopy.defaultPrevented, userSelect };
    });
    check(blocks.copy && blocks.menu && !blocks.box && blocks.userSelect === "none", `copy and right-click are blocked on solutions, not in text boxes (${JSON.stringify(blocks)})`);

    // ---- Print shows a notice, not the solutions ----
    await page.emulateMediaType("print");
    const printed = await page.evaluate(() => ({
      app: (() => { let el = document.getElementById("app"); while (el && el !== document.body) { if (getComputedStyle(el).display === "none") return "none"; el = el.parentElement; } return "shown"; })(),
      notice: getComputedStyle(document.body, "::after").content,
    }));
    await page.emulateMediaType("screen");
    check(printed.app === "none" && /Printing is turned off/.test(printed.notice), `printing the review prints a notice instead of the page (${JSON.stringify(printed).slice(0, 160)})`);
    const ctrlP = await page.evaluate(() => {
      const e = new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e.defaultPrevented;
    });
    check(ctrlP, "Ctrl+P is intercepted on the review");

    // ---- Scrolled away from the review: the watermark fades out and the page stays responsive ----
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(800);
    const scrolled = await page.evaluate(() => {
      const t0 = performance.now();
      return new Promise((resolve) => setTimeout(() => resolve({ lag: performance.now() - t0, count: document.querySelectorAll("#cg-watermark").length }), 50));
    });
    check(scrolled.count === 1 && scrolled.lag < 1000, `off-screen review keeps one quiet watermark and a responsive page (${JSON.stringify(scrolled)})`);
    await page.evaluate(() => document.getElementById("analysis-review-root").scrollIntoView());
    await sleep(400);

    // ---- Tamper: removing the watermark brings it back and is reported ----
    await page.evaluate(() => document.getElementById("cg-watermark").remove());
    await sleep(400);
    check(Boolean(await page.$("#cg-watermark")), "a deleted watermark is put back");
    await page.evaluate(() => {
      const el = document.getElementById("cg-watermark");
      el.style.display = "none";
    });
    await sleep(2600);
    check(await page.evaluate(() => getComputedStyle(document.getElementById("cg-watermark")).display !== "none"), "a hidden watermark is put back");

    // Save one question to bookmarks for the bookmark checks below.
    await page.evaluate(() => document.querySelector(".analysis-review-card .js-bookmark-toggle").click());
    await sleep(1500);

    // ---- Leaving the results page lifts everything ----
    await page.goto(`${BASE}/#/dashboard`, { waitUntil: "networkidle2" });
    await sleep(500);
    const after = await page.evaluate(() => ({ mark: Boolean(document.getElementById("cg-watermark")), guarded: document.body.classList.contains("content-guard-active") }));
    check(!after.mark && !after.guarded, "leaving the results page removes the watermark and the blocks");

    // ---- Clicking "Review answers" the moment the page opens: the page's own re-render while its
    // data arrives must not throw the loaded questions away ----
    await page.goto(`${BASE}/#/results/${attemptId}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#load-question-review", { timeout: 15000 });
    await page.evaluate(() => document.getElementById("load-question-review").click());
    await sleep(5000);
    const early = await page.evaluate(() => ({ cards: document.querySelectorAll(".analysis-review-card").length, mark: Boolean(document.getElementById("cg-watermark")) }));
    check(early.cards > 0 && early.mark, `an early click keeps the review open through the page's re-render (${JSON.stringify(early)})`);
    // ---- Coming back to the tab keeps the student's place in the review ----
    await sleep(1500);
    await page.evaluate(() => document.querySelectorAll(".analysis-review-card")[3].scrollIntoView());
    await sleep(400);
    const before = await page.evaluate(() => { window.__appChild = document.getElementById("app").firstElementChild; return Math.round(window.scrollY); });
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("visibilitychange")); });
    await sleep(2500);
    const back = await page.evaluate(() => ({ y: Math.round(window.scrollY), same: document.getElementById("app").firstElementChild === window.__appChild, cards: document.querySelectorAll(".analysis-review-card").length }));
    check(back.same && back.cards > 0 && Math.abs(back.y - before) < 5, `returning to the tab doesn't redraw the review or move the page (${before} -> ${JSON.stringify(back)})`);
    // Any other redraw (e.g. the name changed in another tab) reopens the review at the same place.
    await page.evaluate(() => window.dispatchEvent(new Event("aceiiit:session-user")));
    await sleep(3000);
    const redrawn = await page.evaluate(() => ({ y: Math.round(window.scrollY), cards: document.querySelectorAll(".analysis-review-card").length, mark: Boolean(document.getElementById("cg-watermark")) }));
    check(redrawn.cards > 0 && redrawn.mark && Math.abs(redrawn.y - before) < 60, `a redraw reopens the review where the student was (${before} -> ${JSON.stringify(redrawn)})`);

    await page.goto(`${BASE}/#/dashboard`, { waitUntil: "networkidle2" });
    await sleep(500);

    // Signals reach the server (flushed on leaving the page).
    await sleep(4500);
    await mongoose.connect(uri);
    const ContentGuardEvent = req("models/ContentGuardEvent");
    const types = (await ContentGuardEvent.find({ userId: student._id }).lean()).map((e) => e.type);
    check(["copy_attempt", "context_menu", "print_attempt", "watermark_tamper", "review_fetch"].every((t) => types.includes(t)), `signals were stored (${Array.from(new Set(types)).join(", ")})`);

    // ---- Bookmarks: protected page, print sheet carries the stamp ----
    await page.goto(`${BASE}/#/resources/bookmarks`, { waitUntil: "networkidle2" });
    await page.waitForSelector("[data-bmx-strip='print']", { timeout: 15000 }).catch(() => null);
    check(await page.evaluate(() => document.body.classList.contains("content-guard-active")), "the bookmarks page is protected");
    const hasPrintButton = Boolean(await page.$("[data-bmx-strip='print']"));
    check(hasPrintButton, "bookmarks offer Print");
    if (hasPrintButton) {
      await page.evaluate(() => document.querySelector("[data-bmx-strip='print']").click());
      await page.waitForSelector(".bmx-print-doc .cg-print-stamp", { timeout: 5000 }).catch(() => null);
      const sheet = await page.evaluate(() => ({
        stamp: Boolean(document.querySelector(".bmx-print-doc .cg-print-stamp svg text")),
        footer: (document.querySelector(".cg-print-footer") || {}).textContent || "",
      }));
      check(sheet.stamp && /Printed for Riya Sharma/.test(sheet.footer), "the bookmark print sheet carries the watermark and a 'printed for' line");
      await page.emulateMediaType("print");
      const printSheet = await page.evaluate(() => ({
        doc: getComputedStyle(document.querySelector(".bmx-print")).display,
        stamp: getComputedStyle(document.querySelector(".cg-print-stamp")).display,
        notice: getComputedStyle(document.body, "::after").content,
      }));
      await page.emulateMediaType("screen");
      check(printSheet.doc !== "none" && printSheet.stamp !== "none" && !/Printing is turned off/.test(printSheet.notice), `bookmark sheets still print, with the stamp (${JSON.stringify(printSheet)})`);
      await page.screenshot({ path: path.join(SHOTS, "bookmark-print-sheet.png") });
      await page.evaluate(() => document.querySelector("[data-bmx-print-close]").click());
    }

    // ---- Studio → Content protection finds the student by code ----
    const adminCtx = await browser.createBrowserContext();
    const admin = await newHermeticPage(adminCtx);
    await admin.setViewport({ width: 1366, height: 900 });
    admin.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    let adminDecide = null;
    answerDialogs(admin, (info) => (adminDecide ? adminDecide(info) : "accept"), () => {});
    await login(admin, "admin@test.local");
    await admin.goto(`${BASE}/#/admin`, { waitUntil: "networkidle2" });
    await admin.waitForSelector(".js-studio-tab[data-tab='protection']", { timeout: 15000 });
    await admin.click(".js-studio-tab[data-tab='protection']");
    await admin.waitForSelector("#cg-lookup-code", { timeout: 10000 });
    await admin.type("#cg-lookup-code", (code || "").toLowerCase().replace("-", " "));
    await sleep(1500); // let any Studio re-render land: the typed code must survive it
    const typedValue = await admin.$eval("#cg-lookup-code", (el) => el.value);
    check(typedValue.replace(/\s/g, "").length === 8, `the typed code survives Studio re-renders ("${typedValue}" from "${code}")`);
    await admin.evaluate(() => document.querySelector("#cg-lookup-form button[type='submit']").click());
    await admin.waitForFunction(() => /riya@test\.local/.test((document.getElementById("cg-lookup-result") || {}).textContent || ""), { timeout: 8000 }).catch(() => null);
    const found = await admin.evaluate(() => (document.getElementById("cg-lookup-result") || {}).textContent || "");
    check(/riya@test\.local/.test(found) && /print attempt/.test(found), `Studio lookup finds the student from the watermark code and lists their signals (${found.slice(0, 160)})`);
    await admin.waitForFunction(() => /riya@test\.local/.test((document.getElementById("cg-watch-list") || {}).textContent || ""), { timeout: 8000 }).catch(() => null);
    check(/riya@test\.local/.test(await admin.evaluate(() => document.getElementById("cg-watch-list").textContent)), "the student is on the watch list");
    await admin.screenshot({ path: path.join(SHOTS, "studio-protection.png") });

    // ---- Revoke paid access from the lookup card, then restore it ----
    adminDecide = (info) => (info.kind === "prompt" ? "Shared review screenshots (e2e)" : "accept");
    await admin.evaluate(() => document.querySelector("#cg-lookup-result [data-cg-revoke-access]").click());
    await admin.waitForSelector("#cg-lookup-result [data-cg-restore]", { timeout: 8000 }).catch(() => null);
    const revokedCard = await admin.evaluate(() => (document.getElementById("cg-lookup-result") || {}).textContent || "");
    check(/Access revoked/.test(revokedCard) && /Shared review screenshots/.test(revokedCard), "Revoke access asks for a reason and the card shows the student as revoked");
    const locked = await page.evaluate(async (id) => (await fetch(`/api/result/${id}?includeReview=1`)).status, attemptId);
    check(locked === 402, `the revoked student's question review is locked (${locked})`);
    await admin.evaluate(() => document.querySelector("#cg-lookup-result [data-cg-restore]").click());
    await admin.waitForSelector("#cg-lookup-result [data-cg-revoke-access]", { timeout: 8000 }).catch(() => null);
    const unlocked = await page.evaluate(async (id) => (await fetch(`/api/result/${id}?includeReview=1`)).status, attemptId);
    check(Boolean(await admin.$("#cg-lookup-result [data-cg-revoke-access]")) && unlocked === 200, `Restore access brings the review back (${unlocked})`);

    // ---- Device cap: a third sign-in signs the first browser out ----
    for (let i = 0; i < 2; i += 1) {
      const ctx = await browser.createBrowserContext();
      const other = await newHermeticPage(ctx);
      await login(other, "riya@test.local");
      await ctx.close();
    }
    await page.goto(`${BASE}/#/dashboard`, { waitUntil: "networkidle2" });
    await page.evaluate(() => fetch("/api/auth/me").then(() => {})).catch(() => null);
    await page.reload({ waitUntil: "networkidle2" });
    await page.waitForSelector("#login-email", { timeout: 15000 }).catch(() => null);
    const notice = await page.evaluate(() => (document.querySelector(".cg-signed-out-notice") || {}).textContent || "");
    check(/signed in on another device/.test(notice), `the signed-out browser's login screen says why (${notice.slice(0, 80)})`);
    await page.screenshot({ path: path.join(SHOTS, "signed-out-notice.png") });

    check(pageErrors.length === 0, `no page errors (${pageErrors.length})`);
  } catch (err) {
    failures.push(`exception: ${err.message}`);
    log("EXCEPTION", err.stack);
  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await sleep(300);
    await mongoose.disconnect().catch(() => {});
    await mongod.stop();
    fs.rmSync(dbPath, { recursive: true, force: true });
  }
  if (pageErrors.length) log("page errors:", pageErrors.slice(0, 5));
  const serverErrors = serverLog.split("\n").filter((l) => /Error|rror:/.test(l) && !/MONGOOSE/.test(l));
  if (serverErrors.length) log("server errors:", serverErrors.slice(0, 10));
  log(failures.length ? `FAILED (${failures.length})` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})();
