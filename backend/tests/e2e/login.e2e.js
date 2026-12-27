// Browser test of the sign-in screen: the forms, the Google button (Google's script is faked),
// Ace's reactions and the warm-up questions (js/loginDesk.js).
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const puppeteer = require("puppeteer-core");
const { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage } = require("./helpers");

const PORT = 4992;
const BASE = `http://127.0.0.1:${PORT}`;
const req = (m) => require(path.join(BACKEND, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[login-e2e]", ...a);
const SHOTS = path.join(SHOTS_DIR, "login");
fs.mkdirSync(SHOTS, { recursive: true });

// Google's script, as far as the page uses it: renderButton adds an iframe that is 20px wider
// than asked for (with negative margins), or one without a size when Google refuses the site.
const fakeGoogle = (refuses) => `
  window.__prompts = 0;
  window.google = { accounts: { id: {
    initialize: function () {},
    prompt: function () { window.__prompts += 1; },
    renderButton: function (el, options) {
      var frame = document.createElement("iframe");
      frame.style.cssText = ${refuses}
        ? "display:block;border:0;width:0;height:0"
        : "display:block;border:0;margin:-2px -10px;height:44px;width:" + (options.width + 20) + "px";
      el.appendChild(frame);
    }
  } } };`;

// Right answers, worked out here rather than read from the page.
const ANSWERS = [
  [/clock at 3:15/, `${Math.abs(30 * 3 + 15 / 2 - 6 * 15)}°`],
  [/squares of any size/, String([1, 2, 3].reduce((sum, size) => sum + (4 - size) ** 2, 0))],
  [/Six friends/, String((6 * 5) / 2)],
  [/coins/, `${2 ** 3 - 1}/${2 ** 3}`],
];

(async () => {
  const { MongoMemoryServer } = req("node_modules/mongodb-memory-server");
  const mongoose = req("node_modules/mongoose");
  const bcrypt = req("node_modules/bcryptjs");
  const dataRoot = path.join(BACKEND, "node_modules/.cache/mongodb-test-data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const dbPath = fs.mkdtempSync(path.join(dataRoot, "login-e2e-"));
  const mongod = await MongoMemoryServer.create({ instance: { dbPath } });
  const uri = mongod.getUri() + "login";
  await mongoose.connect(uri);
  await req("models/User").create({ name: "Pupil", email: "pupil@test.local", status: "active", isActivated: true, emailVerified: true, passwordHash: await bcrypt.hash("Passw0rd!long", 4) });
  await mongoose.disconnect();

  const server = spawn(process.execPath, ["server.js"], { cwd: BACKEND, env: serverEnv({ MONGODB_URI: uri, PORT: String(PORT), GOOGLE_CLIENT_ID: "login-e2e.apps.googleusercontent.com" }) });
  for (let i = 0; i < 160; i += 1) { try { if ((await fetch(`${BASE}/ready`)).status === 200) break; } catch (_e) { /* not up yet */ } await sleep(250); }

  const [browser, second] = await Promise.all([0, 1].map(() => puppeteer.launch({ executablePath: CHROME_PATH, headless: true, args: ["--no-sandbox"] })));
  const failures = [];
  const pageErrors = [];
  const check = (cond, msg) => { (cond ? log("PASS", msg) : (log("FAIL", msg), failures.push(msg))); };
  const open = async ({ width = 1366, height = 655, refuses = false, hash = "#/login", inBrowser = browser } = {}) => {
    const page = await newHermeticPage(await inBrowser.createBrowserContext());
    page.interceptHook = async (request) => {
      if (!request.url().startsWith("https://accounts.google.com/gsi/client")) return false;
      await request.respond({ status: 200, contentType: "text/javascript", body: fakeGoogle(refuses) });
      return true;
    };
    page.on("pageerror", (e) => pageErrors.push(e.stack || e.message));
    await page.setViewport({ width, height });
    await page.goto(`${BASE}/${hash}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#login-email", { timeout: 15000 });
    return page;
  };
  try {
    // ---- Google and Apple ----
    for (const width of [1920, 1366, 390, 320]) {
      const page = await open({ width, height: 800 });
      await page.waitForSelector(".login-google-cover.is-ready", { timeout: 10000 });
      const m = await page.evaluate(() => {
        const face = document.getElementById("social-google-btn").getBoundingClientRect();
        const fields = document.querySelector(".login-fields").getBoundingClientRect();
        const y = face.top + face.height / 2;
        const spots = [[face.left + 2, y], [face.right - 2, y], [face.left + 12, face.top + 2], [face.right - 12, face.bottom - 2]];
        return {
          full: Math.abs(face.width - fields.width) < 4,
          covered: spots.every(([x, top]) => document.elementFromPoint(x, top).tagName === "IFRAME"),
          apple: /apple/i.test(document.querySelector(".aceiiit-login-viewport").textContent) || Boolean(document.querySelector('script[src*="apple"]')),
        };
      });
      check(m.full && m.covered, `at ${width}px the Google button is as wide as the fields and clickable edge to edge`);
      if (width === 1366) check(!m.apple, "no Apple button and no Apple script");
      await page.browserContext().close();
    }
    const refused = await open({ refuses: true });
    await sleep(900);
    await refused.click("#social-google-btn");
    check((await refused.evaluate(() => window.__prompts)) === 1, "if Google refuses its button, a click opens Google's popup");
    await refused.browserContext().close();

    // ---- The form and Ace ----
    const page = await open();
    const says = () => page.$eval(".ld-live", (el) => [...el.querySelectorAll(".ld-num:not([hidden]) span, .ld-words span")].map((part) => part.textContent).join(" "));
    check(!/\d/.test(await says()), "off duty, Ace chats: no countdown until somebody is at the question");
    await page.waitForSelector(".login-ace.is-desk.is-3d, .login-ace.is-desk.is-still", { timeout: 10000 });
    check(true, "Ace appears, in 3D or as a picture where there is no graphics chip");
    const mood = () => page.$eval(".aceiiit-login-viewport", (el) => el.dataset.ace);
    await page.type("#login-email", "pupil@test.local");
    check((await mood()) === "idle", "Ace watches while the email is typed");
    await page.keyboard.press("Tab");
    check((await page.evaluate(() => document.activeElement.id)) === "login-password", "Tab goes from the email straight to the password");
    await page.keyboard.type("not-the-password");
    check((await mood()) === "shades" && /Not looking/.test(await says()), "shades on while a password is typed");
    check((await page.$$eval(".login-mark-fill path", (paths) => paths.map((p) => getComputedStyle(p).opacity).slice(0, 2).join())) === "1,1", "a field that is filled in correctly gets its bubble shaded");
    await page.click('[data-for="login-password"]');
    await sleep(60);
    check((await mood()) === "shut" && (await page.$eval("#login-password", (el) => el.type)) === "text", "Show reveals the password and Ace shuts its eyes");
    await page.click("#login-submit-btn");
    await page.waitForSelector("#auth-feedback.is-error:not(.u-hidden)", { timeout: 10000 });
    check(/Create account/.test(await page.$eval("#auth-feedback", (el) => el.textContent)), "a wrong password names the button that exists");
    check((await page.$eval("#login-submit-btn", (el) => el.textContent)) === "Log in", "the button is ready again");

    // ---- The warm-up questions ----
    await page.evaluate(() => document.activeElement.blur());
    await page.hover(".ld-ask");
    await page.waitForFunction(() => /^8\d$/.test(document.querySelector(".ld-num:not([hidden])")?.textContent || ""), { timeout: 8000 });
    check(true, "the countdown starts when the pointer reaches the question");
    const seen = new Set();
    for (let i = 0; i < 4; i += 1) {
      const ask = await page.$eval(".ld-ask", (el) => el.textContent);
      const [, right] = ANSWERS.find(([pattern]) => pattern.test(ask)) || [];
      const options = await page.$$eval(".ld-option > span:last-child", (els) => els.map((el) => el.textContent));
      const pick = i === 1 ? (options.indexOf(right) + 1) % 4 : options.indexOf(right);
      seen.add(ask);
      await (await page.$$(".ld-option"))[pick].click();
      const marked = await page.$eval(".ld-option.is-right > span:last-child", (el) => el.textContent);
      const result = await page.$eval(".ld-result", (el) => el.textContent);
      check(marked === right && (i === 1 ? /^It's/ : /^Right(, in \d+ seconds)?\./).test(result), `"${ask.slice(0, 32)}..." marks ${right} (${i === 1 ? "wrong pick" : "right pick"})`);
      await page.click(".ld-next");
      await page.waitForFunction((old) => document.querySelector(".ld-ask").textContent !== old, { timeout: 5000 }, ask);
      await sleep(400);
    }
    check(seen.size === 4, "four different questions, then round again");

    // ---- Poking Ace, and room for everything it says ----
    const face = await page.$eval(".login-ace.is-desk", (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.bottom - (r.width / 3.6) * 1.5]; });
    await page.mouse.click(face[0], face[1]);
    check(/Hehe/.test(await says()), "Ace giggles when poked");
    const tight = [];
    for (const width of [1920, 1366, 1180, 1024, 901, 768, 390, 360, 320]) {
      await page.setViewport({ width, height: 800 });
      const spill = await page.evaluate(() => {
        const live = [...document.querySelectorAll(".ld-live")].find((el) => el.offsetWidth); // desk, or card on phones
        const number = live.querySelector(".ld-num");
        const words = live.querySelector(".ld-words");
        const S = window.AceIIIT.loginDesk.SAYS;
        const alone = Object.entries(S).filter(([name]) => !["counting", "right"].includes(name))
          .flatMap(([, said]) => (Array.isArray(said[0]) ? said : [said])).flatMap((entry) => entry.slice(0, 2));
        const beside = ["seconds flat.", ...S.right.map((one) => one[0]), ...S.counting.map((step) => step[1])];
        const inside = (digits, text) => {
          if (number) { number.hidden = !digits; number.innerHTML = digits ? "<span>8</span><span>8</span>" : ""; }
          words.innerHTML = `<span>${text}</span>`;
          return live.getBoundingClientRect().right - words.firstChild.getBoundingClientRect().right;
        };
        const room = Math.min(...alone.map((text) => inside(false, text)), ...(number ? beside : []).map((text) => inside(true, text)));
        return Math.round(room);
      });
      if (spill < 6) tight.push(`${width}: ${spill}px`);
    }
    check(!tight.length, `every line Ace can say fits the bubble at 9 widths${tight.length ? " " + tight.join("; ") : ""}`);
    await page.setViewport({ width: 1366, height: 655 });
    const faceless = await page.evaluate(async () => {
      const S = window.AceIIIT.loginDesk.SAYS;
      const worn = Object.entries(S).flatMap(([name, said]) => (Array.isArray(said[0]) ? said : [said])
        .flatMap((entry) => entry.slice(name === "right" ? 1 : 2)));
      const known = window.AceIIIT.ace3d.FACES;
      const pictures = await Promise.all(known.map(async (name) => (await fetch(`assets/ace/${name}.webp`)).ok));
      return [...worn.filter((name) => !known.includes(name)), ...known.filter((_name, i) => !pictures[i])];
    });
    check(!faceless.length, `every line has a face, and every face has its picture ${faceless.join(", ")}`);

    // ---- Signing in still works ----
    await page.$eval("#login-password", (el) => { el.value = ""; });
    await page.type("#login-password", "Passw0rd!long");
    await page.click("#login-submit-btn");
    await page.waitForFunction(() => /dashboard/.test(location.hash), { timeout: 15000 });
    check(true, "the right password opens the dashboard");
    await page.browserContext().close();

    // ---- Phones: the form and Ace, nothing else ----
    for (const [width, height] of [[343, 563], [375, 553], [360, 640], [375, 667], [390, 800], [412, 797], [430, 932]]) {
      const phone = await open({ width, height });
      await phone.waitForSelector(".login-ace.is-card.is-3d, .login-ace.is-card.is-still", { timeout: 10000 });
      const m = await phone.evaluate(() => ({
        question: document.querySelector(".login-desk").offsetHeight,
        scroll: document.scrollingElement.scrollHeight - innerHeight,
        said: document.querySelector(".ld-live.is-card").innerText.trim(),
        below: document.querySelector(".auth-credit").getBoundingClientRect().top - document.querySelector(".login-card").getBoundingClientRect().bottom,
        tabs: document.querySelector(".login-tabs").getBoundingClientRect().top - document.querySelector(".ld-live.is-card").getBoundingClientRect().bottom,
      }));
      check(!m.question && m.scroll <= 0 && m.said && m.tabs >= 0, `${width}x${height}: one screen without the question, Ace talks above the tabs${m.scroll > 0 ? ` (scrolls ${m.scroll}px)` : ""}`);
      check(m.below < 75, `${width}x${height}: no empty band under the card (${Math.round(m.below)}px)`);
      // A phone's address bar makes the visible part shorter than 100vh; nothing may ask for more.
      const asked = await phone.evaluate(() => {
        document.documentElement.style.setProperty("--app-vh", `${innerHeight - 60}px`);
        return ["#app", ".page-shell", ".aceiiit-login-viewport"].map((name) => innerHeight - parseFloat(getComputedStyle(document.querySelector(name)).minHeight));
      });
      check(asked.every((less) => less === 60), `${width}x${height}: no empty strip under the page when the address bar shows`);
      const tabs = () => phone.$eval(".login-tabs", (el) => el.getBoundingClientRect().top);
      const before = await tabs();
      await phone.evaluate(() => document.querySelector('.login-tab[data-auth-switch="activate"]').click());
      check((await tabs()) === before, `${width}x${height}: the tabs stay put between Log in and Create account`);
      await phone.browserContext().close();
    }

    // ---- Every form, every size ----
    const forms = [["login", "#/login"], ["create", "#/login", "activate"], ["forgot", "#/login", "forgot-password"], ["set-password", "#/activate?token=x"], ["reset", "#/reset-password?token=x"]];
    const sizes = async ([name, hash, mode], i) => {
      const view = await open({ hash, inBrowser: i % 2 ? second : browser });
      if (mode) await view.click(`[data-auth-switch="${mode}"]`);
      const bad = [];
      for (const [width, height] of [[1920, 1000], [1366, 655], [1024, 768], [844, 390], [768, 1024], [390, 800], [320, 640]]) {
        for (const theme of ["light", "dark"]) {
          await view.setViewport({ width, height });
          await view.evaluate((t) => { document.body.dataset.theme = t; }, theme);
          const state = await view.evaluate(() => ({
            over: document.scrollingElement.scrollWidth - innerWidth,
            forms: [...document.querySelectorAll(".login-card form")].filter((f) => f.offsetHeight).length,
            tab: document.querySelector('.login-tab[aria-current]').textContent,
            sheet: document.querySelector(".ld-sheet").scrollWidth - document.querySelector(".ld-sheet").clientWidth,
          }));
          if (state.over > 1 || state.sheet > 1 || state.forms !== 1 || state.tab !== (/^(create|set)/.test(name) ? "Create account" : "Log in")) bad.push(`${width} ${theme} ${JSON.stringify(state)}`);
          if (theme === "light" && (width === 1366 || width === 390 || width === 320)) await view.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) });
        }
      }
      check(!bad.length, `${name}: one form behind the right tab, nothing wider than the screen${bad.length ? " " + bad.join("; ") : ""}`);
      await view.browserContext().close();
    };
    // Two browsers side by side; inside one browser only the page in front takes screenshots.
    const inTurn = async (half) => { for (let i = half; i < forms.length; i += 2) await sizes(forms[i], i); };
    await Promise.all([inTurn(0), inTurn(1)]);
  } catch (err) {
    failures.push(`exception: ${err.message}`);
    log("EXCEPTION", err.stack);
  } finally {
    await Promise.all([browser.close(), second.close()]);
    server.kill("SIGTERM");
    await mongod.stop();
    fs.rmSync(dbPath, { recursive: true, force: true });
  }
  if (pageErrors.length) { log("page errors:", pageErrors.slice(0, 5)); failures.push("page errors"); }
  log(failures.length ? `FAILED (${failures.length})` : "ALL PASSED");
  process.exit(failures.length ? 1 : 0);
})();
