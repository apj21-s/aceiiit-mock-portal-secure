// Browser checks for Resources → Class recordings, on the real server with a fake Google Drive:
// - a student without the course sees one locked page and no names;
// - a course student browses, watches (play, seek, speed, fullscreen) with their name on the
//   video, has no download, and can't open the video's address on its own;
// - removing the watermark pauses and reports; a second device takes over; leaving stops it;
// - comfort: starts by itself, skips add up, controls step aside, keys, double-tap, resume;
// - admins: the course-only mark, sharing warnings, and giving or removing access.
// Usage: node tests/e2e/class-recordings.e2e.js [locked|student|comfort|admin]
// The parts are independent (own server, database and port), so they can run side by side.
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage, answerDialogs } = require("./helpers");

const PARTS = ["locked", "student", "comfort", "admin"];
const ONLY = process.argv[2] || "";
if (ONLY && !PARTS.includes(ONLY)) throw new Error(`Unknown part "${ONLY}". Use one of: ${PARTS.join(", ")}`);
const runs = (part) => !ONLY || ONLY === part;
const PORT = 5001 + PARTS.indexOf(ONLY) + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN_KEY = "test-calendar-token-key-0123456789abcdef";
process.env.CALENDAR_TOKEN_KEY = TOKEN_KEY;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[class-recordings-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "class-recordings");
const VIDEO = "recordingVideo01";

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "class-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "classe2e";
  await mongoose.connect(uri);
  const User = req("models/User");
  await req("models/Season").create({ name: "UGEE 2026", year: 2026, status: "active", isDefaultActive: true });
  const hash = await bcrypt.hash("Passw0rd!long", 4);
  const person = (name, email, extra) => User.create({ name, email, status: "active", isActivated: true, emailVerified: true, passwordHash: hash, ...extra });
  await person("Riya Sharma", "riya@test.local", { courseAccess: { manual: "granted" } });
  const free = await person("Karan Free", "karan@test.local");
  await person("Admin", "admin@test.local", { role: "admin" });
  await req("models/DriveConnection").create({ refreshToken: req("utils/crypto").encryptSecret(req("tests/helpers/fakeDrive").REFRESH), accountEmail: "owner@gmail.test", rootFolderId: "rootFolderId0001", rootFolderName: "AceIIIT Study Materials" });
  await req("models/AppConfig").create({ key: "global", course: { folderId: "courseFolder0001" } });

  const server = spawn(process.execPath, ["-r", path.join(__dirname, "fakeDrivePreload.js"), "server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT), ADMIN_EMAILS: "admin@test.local", CALENDAR_TOKEN_KEY: TOKEN_KEY }) });
  let serverLog = "";
  server.stdout.on("data", (d) => (serverLog += d));
  server.stderr.on("data", (d) => (serverLog += d));
  for (let i = 0; i < 160; i += 1) { try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch (_e) { /* not up yet */ } await sleep(250); }

  const browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"] });
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg) => { (cond ? log("PASS", msg) : (log("FAIL", msg), failures.push(msg))); };
  const until = (page, fn, arg, timeout = 10000) => page.waitForFunction(fn, { timeout }, arg).then(() => true).catch(() => false);
  const open = async (email) => {
    const context = await browser.createBrowserContext();
    const page = await newHermeticPage(context);
    await page.setViewport({ width: 1366, height: 900 });
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    answerDialogs(page, () => "accept");
    await page.goto(`${BASE}/#/login`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#login-email");
    await page.type("#login-email", email);
    await page.type("#login-password", "Passw0rd!long");
    await page.click("#login-submit-btn");
    await page.waitForFunction(() => location.hash.length > 2 && !/login/.test(location.hash), { timeout: 15000 });
    return page;
  };
  const playing = (page, past) => until(page, (t) => { const v = document.querySelector(".rp-video"); return Boolean(v && !v.paused && v.currentTime > t); }, past);
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  try {
    // ---------------- Without the course ----------------
    if (runs("locked")) {
    const outsider = await open("karan@test.local");
    const bodies = [];
    outsider.on("response", (r) => { if (/\/api\/materials/.test(r.url())) r.text().then((t) => bodies.push(t)).catch(() => {}); });
    await outsider.goto(`${BASE}/#/resources/class`, { waitUntil: "networkidle2" });
    check(await until(outsider, () => /for Class \+ Notes students/.test(document.body.innerText)), "without the course: a locked card");
    check((await outsider.$eval("#class-recordings a.button", (a) => a.href)) === "https://www.aceiiit.in/ugee-course", "the card links to the course page");
    // How much of the curve shows, in the drawing's own units (320 is all of it).
    await outsider.evaluate(() => { window.curveDrawn = () => { const r = document.querySelector(".course-reveal"); const b = document.querySelector(".course-slate > svg"); if (!r) return -1; const box = b.getBoundingClientRect(); return Math.round((r.getBoundingClientRect().right - box.left) / box.width * 640 - 300); }; });
    const lockedScene = () => outsider.evaluate(() => ({ open: document.querySelector(".course-locked").classList.contains("is-open"), end: window.curveDrawn() }));
    await until(outsider, () => window.curveDrawn() === 40);
    const stopped = await lockedScene();
    await shot(outsider, "locked-1366");
    await outsider.hover("#class-recordings a.button");
    await until(outsider, () => window.curveDrawn() === 320);
    const solved = await lockedScene();
    await shot(outsider, "locked-open-1366");
    await outsider.mouse.move(5, 5);
    await until(outsider, () => document.querySelector(".course-locked:not(.is-open)"));
    const again = await lockedScene();
    check(!stopped.open && stopped.end === 40 && solved.open && solved.end === 320 && !again.open && again.end === 40, `the padlock stops the curve, opens on the course link and closes again (${stopped.end}, ${solved.end}, ${again.end})`);
    await outsider.focus(".course-ledge .is-duster");
    await outsider.keyboard.press("Enter");
    const wiped = await until(outsider, () => window.curveDrawn() === 320);
    await outsider.click(".course-slate figcaption");
    const redrawn = await until(outsider, () => document.querySelector(".course-locked:not(.is-open)"));
    check(wiped && redrawn, "the duster works from the keyboard, and a click on the board draws the lock again");
    const cutOff = [];
    const wide = [];
    for (const width of [320, 360, 390]) {
      await outsider.setViewport({ width, height: 800, isMobile: true, hasTouch: true });
      await outsider.reload({ waitUntil: "networkidle2" });
      await until(outsider, () => document.querySelector(".section-sub-tabs .is-active"));
      const over = await outsider.evaluate(() => {
        const tab = document.querySelector(".section-sub-tabs .is-active").getBoundingClientRect();
        return Math.round(tab.right - document.querySelector(".section-sub-tabs").getBoundingClientRect().right);
      });
      if (over > 1) cutOff.push(`${width}: ${over}px`);
      await until(outsider, () => document.querySelector(".course-locked"));
      if (await outsider.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) wide.push(width);
    }
    check(!cutOff.length, `the open tab is fully visible on narrow phones (${cutOff.join(", ") || "320, 360, 390"})`);
    check(!wide.length, `the locked page fits narrow phones (${wide.join(", ") || "320, 360, 390"})`);
    await outsider.setViewport({ width: 1366, height: 900 });
    await outsider.goto(`${BASE}/#/resources/class/watch/${VIDEO}`, { waitUntil: "networkidle2" });
    check(await until(outsider, () => /are for Class \+ Notes students/.test((document.querySelector(".rp-stage") || {}).innerText || "")), "a shared watch link doesn't play for them");
    await outsider.goto(`${BASE}/#/resources/materials`, { waitUntil: "networkidle2" });
    await until(outsider, () => document.querySelectorAll(".drive-folder").length > 0);
    await sleep(300);
    check(!/Rotational|courseFolder|Class recordings"/.test(bodies.join("")) && bodies.length >= 3, `no recording names or ids reach their browser (${bodies.length} responses)`);
    await outsider.close();
    }

    // ---------------- Course student ----------------
    if (runs("student")) {
    const page = await open("riya@test.local");
    await page.goto(`${BASE}/#/resources/class`, { waitUntil: "networkidle2" });
    await until(page, () => document.querySelectorAll(".drive-file").length === 3);
    const list = await page.evaluate(() => ({
      crumbs: document.querySelector(".drive-crumbs").innerText.trim(),
      downloads: document.querySelectorAll('[href*="download=1"]').length,
      video: Array.from(document.querySelectorAll(".drive-file-name")).find((a) => /Rotational/.test(a.innerText)).getAttribute("href"),
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
    }));
    check(list.crumbs === "Class recordings" && list.downloads === 0 && !list.overflow, "a course student sees the files, with no download buttons");
    check(list.video === `#resources/class/watch/${VIDEO}`, "videos open in the portal's player");
    await shot(page, "list-1366");

    await page.evaluate(() => Array.from(document.querySelectorAll(".drive-file-name")).find((a) => /Rotational/.test(a.innerText)).click());
    check(await until(page, () => { const v = document.querySelector(".rp-video"); return v && v.readyState >= 1 && v.duration > 80; }), "the player loads the recording");
    check(await playing(page, 0.5), "it starts by itself");
    const mark = await page.evaluate(() => (document.querySelector(".rp-mark-tag") || {}).textContent || "");
    check(/Riya Sharma/.test(mark) && /ri\*\*\*@test\.local/.test(mark) && /ID [0-9A-Z]{4}-[0-9A-Z]{4}/.test(mark), `the student's name and ID are on the video (${mark})`);
    await sleep(400);
    await shot(page, "player-1366");
    const covered = await page.evaluate(() => {
      document.querySelector(".rp-controls").scrollIntoView({ block: "end" });
      return Array.from(document.querySelectorAll(".rp-controls > :not(.rp-time)")).filter((c) => { const b = c.getBoundingClientRect(); return !c.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }).map((c) => c.dataset.rp);
    });
    check(!covered.length, `nothing covers the controls (${covered.join(", ") || "none"})`);

    await page.evaluate(() => { const s = document.querySelector('[data-rp="seek"]'); s.value = "60"; s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); });
    check(await playing(page, 60.3), "skipping to the middle keeps playing");
    await page.select('[data-rp="speed"]', "1.5");
    check((await page.$eval(".rp-video", (v) => v.playbackRate)) === 1.5, "speed can be changed");

    // A background refresh redraws the page under the player.
    const before = await page.$eval(".rp-video", (v) => { v.dataset.same = "1"; return v.currentTime; });
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await sleep(500);
    check(await page.evaluate((t) => { const v = document.querySelector(".rp-video"); return v.dataset.same === "1" && v.currentTime >= t; }, before), "a page refresh in the background doesn't restart the class");

    await page.click('[data-rp="full"]');
    check(await until(page, () => document.fullscreenElement === document.querySelector(".rp-stage") && document.fullscreenElement.contains(document.querySelector(".rp-mark"))), "fullscreen keeps the name on the video");
    await sleep(300);
    await shot(page, "fullscreen");
    await page.evaluate(() => document.exitFullscreen());
    await until(page, () => !document.fullscreenElement);

    const url = await page.$eval(".rp-video", (v) => v.src);
    const fetched = await page.evaluate((u) => fetch(u, { headers: { Range: "bytes=0-" } }).then((r) => r.status), url);
    const tab = await page.browserContext().newPage();
    const direct = await tab.goto(url).catch(() => null);
    check(fetched === 403 && direct && [403, 416].includes(direct.status()), `the video's address doesn't work outside the player (fetch ${fetched}, tab ${direct && direct.status()})`);
    await tab.close();
    await page.bringToFront();

    if (await page.$eval(".rp-video", (v) => v.paused)) await page.click('[data-rp="play"]');
    await page.evaluate(() => document.querySelector(".rp-mark").remove());
    check(await until(page, () => document.querySelector(".rp-video").paused && document.querySelector(".rp-mark")), "removing the name pauses the video and puts the name back");
    await page.evaluate(() => { document.querySelector(".rp-mark").style.opacity = "0"; });
    check(await until(page, () => getComputedStyle(document.querySelector(".rp-mark")).opacity === "1"), "hiding it doesn't work either");
    await sleep(4500);
    const signals = await req("models/ContentGuardEvent").find({}).lean();
    check(signals.some((s) => s.type === "watermark_tamper" && s.detail === "class recording") && signals.some((s) => s.type === "recording_play"), "it's reported for Content protection");

    const notes = await page.evaluate(() => fetch("/api/materials/files/recordingNotes01/content").then(async (r) => ({ status: r.status, size: (await r.arrayBuffer()).byteLength, type: r.headers.get("content-type") })));
    check(notes.status === 200 && notes.type === "application/pdf" && notes.size > 600, `notes come stamped (${notes.size} bytes)`);

    // The same account on a second device.
    const phone = await open("riya@test.local");
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await phone.goto(`${BASE}/#/resources/class`, { waitUntil: "networkidle2" });
    await until(phone, () => document.querySelectorAll(".drive-file").length === 3);
    await shot(phone, "list-390");
    await phone.goto(`${BASE}/#/resources/class/watch/${VIDEO}`, { waitUntil: "networkidle2" });
    await until(phone, () => { const v = document.querySelector(".rp-video"); return v && v.readyState >= 1; });
    check(await playing(phone, 0.5), "a second device can take over");
    const fit = await phone.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1, tap: Math.min(...Array.from(document.querySelectorAll(".rp-btn")).filter((b) => b.offsetParent).map((b) => Math.min(b.getBoundingClientRect().width, b.getBoundingClientRect().height))), cut: Array.from(document.querySelectorAll(".rp-controls > *")).some((c) => c.getBoundingClientRect().right > innerWidth), opacity: getComputedStyle(document.querySelector(".rp-controls")).opacity }));
    check(!fit.overflow && !fit.cut && fit.tap >= 44 && fit.opacity === "1", `phones: no sideways scroll, every control visible, 44px targets (${JSON.stringify(fit)})`);
    await sleep(300);
    await shot(phone, "player-390");
    await page.bringToFront();
    // The short test clip is already buffered, so make the first device ask for more, as a real
    // class does every few MB.
    await page.evaluate(() => { const v = document.querySelector(".rp-video"); v.src += "&more=1"; });
    check(await until(page, () => /another device/.test((document.querySelector(".rp-stage") || {}).innerText || "")), "the first device stops and says why");
    await shot(page, "replaced-1366");
    await page.click(".rp-message button");
    check(await playing(page, 0.5), "and can take it back");

    const kept = await page.evaluateHandle(() => document.querySelector(".rp-video"));
    await page.goto(`${BASE}/#/dashboard`, { waitUntil: "networkidle2" });
    check(await until(page, (v) => v.paused && !v.getAttribute("src"), kept), "leaving the page stops the sound");
    await phone.close();
    await page.close();
    }

    // ---------------- Comfort: what students expect from YouTube ----------------
    if (runs("comfort")) {
    const page = await open("riya@test.local");
    const asked = [];
    page.on("request", (r) => { if (/content\?play=/.test(r.url())) asked.push(r.headers().range); });
    const at = () => page.$eval(".rp-video", (v) => v.currentTime);
    const near = (t, room = 4) => until(page, ([want, within]) => { const v = document.querySelector(".rp-video"); return v && !v.seeking && Math.abs(v.currentTime - want) <= within; }, [t, room]);
    const has = (name) => page.$eval(".rp-stage", (n, c) => n.classList.contains(c), name);
    await page.goto(`${BASE}/#/resources/class/watch/${VIDEO}`, { waitUntil: "networkidle2" });
    check(await playing(page, 0.3), "a class starts by itself");
    const fits = await page.evaluate(() => { const b = document.querySelector(".rp-stage").getBoundingClientRect(); return { bottom: Math.round(b.bottom), width: Math.round(b.width), window: innerHeight, header: getComputedStyle(document.querySelector(".section-page-header")).display }; });
    check(fits.bottom <= fits.window && fits.width > 900 && fits.header === "none", `the whole picture and its controls fit the window (${JSON.stringify(fits)})`);

    const stage = await (await page.$(".rp-stage")).boundingBox();
    const middle = [stage.x + stage.width / 2, stage.y + stage.height / 3];
    await page.mouse.move(...middle);
    await page.mouse.move(middle[0] + 5, middle[1]);
    check(!(await has("is-idle")), "moving the mouse shows the controls");
    check(await until(page, () => document.querySelector(".rp-stage").classList.contains("is-idle") && getComputedStyle(document.querySelector(".rp-controls")).opacity === "0"), "they step aside after a few seconds, even with the mouse resting on the video");
    await shot(page, "comfort-idle");

    await page.mouse.click(...middle);
    check(await until(page, () => document.querySelector(".rp-video").paused && getComputedStyle(document.querySelector(".rp-big")).display === "grid"), "a click pauses and shows the big play button");
    await shot(page, "comfort-paused");
    await page.keyboard.press("k");
    check(await playing(page, 0), "k plays again");

    const bar = await (await page.$('[data-rp="bar"]')).boundingBox();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
    const tip = await page.$eval('[data-rp="tip"]', (n) => ({ shown: getComputedStyle(n).display, text: n.textContent }));
    check(tip.shown === "block" && /^0:4[3-7]$/.test(tip.text), `pointing at the bar shows the time there (${tip.text})`);
    await page.mouse.click(bar.x + bar.width * 0.3, bar.y + bar.height / 2);
    check(await near(27, 5), "clicking the bar goes there");

    await page.keyboard.press("0");
    await near(0);
    const from = await at();
    for (let i = 0; i < 3; i += 1) await page.keyboard.press("l");
    const bubble = await page.$eval('[data-rp="bubble"]', (n) => n.textContent);
    check(bubble === "+30 s" && (await near(from + 30)), `three quick skips add up (${bubble})`);
    await page.keyboard.press("ArrowLeft");
    check(await near(from + 25), "the left arrow goes back 5 seconds");
    await page.keyboard.press("5");
    check(await near(45), "5 goes to the middle");
    await page.keyboard.down("Shift");
    await page.keyboard.press(">");
    await page.keyboard.up("Shift");
    await page.focus(".rp-stage");
    for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowDown");
    const taste = await page.$eval(".rp-video", (v) => [v.playbackRate, Math.round(v.volume * 100)]);
    check(taste[0] === 1.25 && taste[1] === 80, `speed and volume keys work (${taste})`);

    // Leave at about 0:50 and come back.
    await page.evaluate(() => { const s = document.querySelector('[data-rp="seek"]'); s.value = "50"; s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); });
    await playing(page, 50.2);
    await page.click(".rp-back");
    check(await until(page, () => /1 min left/.test((document.querySelector(".drive-watch") || {}).textContent || "")), "the list shows how much of a class is left");
    await shot(page, "comfort-list");
    await page.evaluate(() => Array.from(document.querySelectorAll(".drive-file-name")).find((a) => /Rotational/.test(a.innerText)).click());
    check(await until(page, () => /Continuing from 0:5\d/.test((document.querySelector(".rp-status") || {}).textContent || "")) && (await playing(page, 49)), "a class carries on from where it was left");
    await shot(page, "comfort-resume");
    const kept = await page.$eval(".rp-video", (v) => [v.playbackRate, Math.round(v.volume * 100)]);
    check(kept[0] === 1.25 && kept[1] === 80, "speed and volume are remembered");
    await page.click(".rp-status button");
    check(await near(0), "Start over goes to the beginning");
    asked.length = 0;
    await page.evaluate(() => { const v = document.querySelector(".rp-video"); v.currentTime = v.duration - 0.6; });
    check(await until(page, () => document.querySelector(".rp-video").ended && /Watch again/.test(document.querySelector('[data-rp="play"]').title)), "at the end it offers to watch again");
    await page.click(".rp-big");
    check(await playing(page, 0.1) && (await at()) < 10, "and does");

    // Reconnecting: the picture, place and speed stay; nothing jumps back to 0:00.
    await page.evaluate(() => { document.querySelector(".rp-video").currentTime = 40; });
    await near(40);
    await page.evaluate(() => {
      window.seen = { times: [], speeds: [], blank: 0, still: false };
      window.watcher = setInterval(() => {
        const time = document.querySelector('[data-rp="time"]');
        if (time) { window.seen.times.push(time.textContent); window.seen.speeds.push(document.querySelector('[data-rp="speed"]').value); }
        const still = document.querySelector(".rp-still");
        if (still) window.seen.still = still.tagName;
        const v = document.querySelector(".rp-video");
        if (!still && !(v && v.readyState >= 2)) window.seen.blank += 1;
      }, 15);
      document.querySelector(".rp-video").dispatchEvent(new Event("error"));
    });
    await until(page, () => window.seen.still);
    const again = await playing(page, 39);
    await sleep(300);
    const seen = await page.evaluate(() => { clearInterval(window.watcher); return { ...window.seen, times: [...new Set(window.seen.times)], speeds: [...new Set(window.seen.speeds)], left: Boolean(document.querySelector(".rp-still")) }; });
    check(again && seen.times.every((t) => /^0:4\d \/ 1:30$/.test(t)) && seen.speeds.join() === "1.25" && seen.still === "CANVAS" && !seen.blank && !seen.left, `a reconnect keeps the picture, time and speed (${JSON.stringify(seen)})`);

    // The browser itself can't play on (a file without points to jump to): don't retry forever.
    const broken = () => page.evaluate(() => { const v = document.querySelector(".rp-video"); Object.defineProperty(v, "error", { value: { code: 3 } }); v.dispatchEvent(new Event("error")); });
    await broken();
    await until(page, () => { const v = document.querySelector(".rp-video"); return v && !v.error && v.currentTime > 39 && !v.seeking; });
    await broken();
    check(await until(page, () => /converting to MP4/.test((document.querySelector(".rp-message") || {}).textContent || "")), "a file the browser can't jump around in is explained");
    await page.click(".rp-message button");
    check(await playing(page, 0.1) && (await at()) < 10, "and still plays from the start");

    // The rest of the portal syncing slowly doesn't hold up a class.
    await page.click(".rp-back");
    await page.waitForSelector(".drive-file-name");
    const wait = await page.evaluate(async () => {
      const real = window.fetch;
      window.fetch = (url, opts) => (/materials/.test(String(url)) ? real(url, opts) : new Promise((r) => setTimeout(r, 5000)).then(() => real(url, opts)));
      const from = performance.now();
      Array.from(document.querySelectorAll(".drive-file-name")).find((a) => /Rotational/.test(a.innerText)).click();
      while (!document.querySelector(".rp-stage") && performance.now() - from < 4000) await new Promise((r) => setTimeout(r, 10));
      return Math.round(performance.now() - from);
    });
    check(wait < 600, `a class opens at once, whatever else is loading (${wait} ms)`);
    await page.close();

    const phone = await open("riya@test.local");
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await phone.goto(`${BASE}/#/resources/class/watch/${VIDEO}`, { waitUntil: "networkidle2" });
    await phone.reload({ waitUntil: "networkidle2" });
    await playing(phone, 0.2);
    const video = await (await phone.$(".rp-video")).boundingBox();
    const right = [video.x + video.width * 0.85, video.y + video.height / 2];
    await phone.touchscreen.tap(...right);
    await sleep(450);
    check(await phone.$eval(".rp-video", (v) => !v.paused), "one tap doesn't pause by accident");
    const start = await phone.$eval(".rp-video", (v) => v.currentTime);
    await phone.touchscreen.tap(...right);
    await phone.touchscreen.tap(...right);
    await phone.touchscreen.tap(...right);
    const skipped = await phone.$eval('[data-rp="bubble"]', (n) => n.textContent);
    check(skipped === "+20 s" && (await until(phone, (t) => document.querySelector(".rp-video").currentTime > t, start + 18)), `double-tap skips 10 seconds and another tap adds 10 (${skipped})`);
    await phone.screenshot({ path: path.join(SHOTS, "comfort-390.png") });
    await phone.setViewport({ width: 360, height: 740, isMobile: true, hasTouch: true });
    const rows = await phone.evaluate(() => {
      document.querySelector(".rp-video").pause();
      document.querySelector('[data-rp="time"]').textContent = "1:02:33 / 1:45:00";
      const top = (n) => Math.round(document.querySelector(`[data-rp="${n}"]`).getBoundingClientRect().top / 20);
      return { buttons: new Set(["play", "back", "ahead", "speed", "full"].map(top)).size, bar: Math.round(document.querySelector('[data-rp="bar"]').getBoundingClientRect().width), sideways: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    check(rows.buttons === 1 && rows.bar > 180 && !rows.sideways, `a long class's controls fit a small phone (${JSON.stringify(rows)})`);
    await phone.screenshot({ path: path.join(SHOTS, "comfort-360.png") });
    await phone.close();
    }

    // ---------------- Admin ----------------
    if (runs("admin")) {
    const admin = await open("admin@test.local");
    await admin.goto(`${BASE}/#/admin`, { waitUntil: "networkidle2" });
    await admin.waitForSelector('.js-studio-tab[data-tab="materials"]', { timeout: 20000 });
    await admin.evaluate(() => document.querySelector('.js-studio-tab[data-tab="materials"]').click());
    await until(admin, () => document.querySelectorAll(".drive-folder").length === 2);
    check((await admin.$$eval(".drive-folder", (f) => f.map((x) => x.innerText.replace(/\s+/g, " ")).join("|"))).includes("Course students only"), "Studio marks the course-only folder");
    await shot(admin, "studio-root");
    await admin.evaluate(() => Array.from(document.querySelectorAll(".drive-folder-link")).find((b) => /Class recordings/.test(b.innerText)).click());
    await until(admin, () => document.querySelectorAll(".drive-file").length === 3);
    const studio = await admin.evaluate(() => document.getElementById("materials-studio").innerText);
    check(/Shared outside the portal/.test(studio) && /Class 1 - Notes\.pdf/.test(studio) && /Restricted/.test(studio), "Studio warns about a file with a public Drive link");
    check(/Students can't open this type/.test(studio), "Studio says which files students can't open");
    await shot(admin, "studio-course");
    const menu = async (name) => {
      await admin.evaluate(() => { const c = document.querySelector(".drive-crumbs button.drive-crumb"); if (c) c.click(); });
      await until(admin, () => document.querySelectorAll(".drive-folder").length === 2);
      await admin.evaluate((n) => Array.from(document.querySelectorAll(".drive-folder")).find((f) => f.innerText.includes(n)).querySelector("[data-drive-menu]").click(), name);
    };
    await menu("Physics");
    await admin.click('[data-drive-do="course-on"]');
    check(await until(admin, () => Array.from(document.querySelectorAll(".drive-folder")).some((f) => /Physics/.test(f.innerText) && /Course students only/.test(f.innerText))), "a folder can be made course-only from its menu");
    await menu("Class recordings");
    await admin.click('[data-drive-do="course-on"]');
    await until(admin, () => Array.from(document.querySelectorAll(".drive-folder")).some((f) => /Class recordings/.test(f.innerText) && /Course students only/.test(f.innerText)));

    await admin.evaluate(() => document.querySelector('.js-studio-tab[data-tab="payments"]').click());
    await sleep(500);
    await admin.waitForSelector('.js-admin-user-filter[data-filter="all"]', { timeout: 10000 });
    await admin.evaluate(() => document.querySelector('.js-admin-user-filter[data-filter="all"]').click());
    await admin.waitForSelector(`.js-view-user-details[data-id="${free._id}"]`, { timeout: 10000 });
    await admin.evaluate((id) => document.querySelector(`.js-view-user-details[data-id="${id}"]`).click(), String(free._id));
    check(await until(admin, () => /no access/i.test((document.querySelector("[data-course-access]") || {}).innerText || "")), "user details show the student has no access");
    await admin.click('[data-course-set="granted"]');
    check(await until(admin, () => /can watch/i.test(document.querySelector("[data-course-access]").innerText) && /given by an admin/.test(document.querySelector("[data-course-access]").innerText)), "an admin can give access");
    await shot(admin, "studio-access");
    check((await User.findById(free._id).lean()).courseAccess.manual === "granted", "and it's saved");
    }
    check(pageErrors.length === 0, `no page errors (${pageErrors.length})`);
  } catch (err) {
    failures.push(`exception: ${err.message}`);
    log("EXCEPTION", err.stack);
  } finally {
    await browser.close();
    server.kill("SIGTERM");
    await mongoose.disconnect();
    await sleep(300);
    await mongod.stop();
    fs.rmSync(dbPath, { recursive: true, force: true });
  }
  if (pageErrors.length) log("page errors:", pageErrors.slice(0, 5));
  const serverErrors = serverLog.split("\n").filter((l) => /Error|rror:/.test(l) && !/MONGOOSE/.test(l));
  if (serverErrors.length) log("server errors:", serverErrors.slice(0, 10));
  log(failures.length ? `FAILED (${failures.length})` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})();
