// Shared settings for the browser E2E suites (run with `npm run test:e2e`).
const path = require("path");

const BACKEND = path.join(__dirname, "..", "..");
const CHROME_PATH = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const SHOTS_DIR = process.env.E2E_SHOTS_DIR || path.join(BACKEND, "node_modules", ".cache", "e2e-shots");

/**
 * A clean environment for the throwaway server: an in-memory DB and no backend/.env
 * (which may hold production credentials), so no real email/Sentry/AI calls happen.
 */
function serverEnv(extra) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ACEIIIT_SKIP_DOTENV: "1",
    NODE_ENV: "development",
    LOG_LEVEL: "warn",
    JWT_SECRET: "e2e-jwt-secret-0123456789abcdef-0123456789",
    AI_INTERPRETATION_ENABLED: "false",
    ...extra,
  };
}

const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

/**
 * A page that only talks to the local test server (plus data:/blob:). Third-party requests
 * (Google sign-in script, fonts, CDNs) are blocked so runs don't hang on the network or DNS.
 * Pass { allowFonts: true } for screenshot harnesses that should render the real typefaces.
 */
async function newHermeticPage(browserOrContext, { allowFonts = false } = {}) {
  const page = await browserOrContext.newPage();
  page.setDefaultNavigationTimeout(60000);
  await page.setRequestInterception(true);
  // Tests may set page.interceptHook = async (request) => true to take over a request
  // (delay, fail, respond); returning false falls through to the hermetic policy.
  page.interceptHook = null;
  page.on("request", async (request) => {
    if (page.interceptHook) {
      try {
        if (await page.interceptHook(request)) return;
      } catch (_err) {
        // fall through
      }
    }
    const url = request.url();
    if (/^(data|blob|about):/.test(url)) return request.continue();
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch (_err) {
      return request.abort();
    }
    if (host === "127.0.0.1" || host === "localhost" || (allowFonts && FONT_HOSTS.has(host))) {
      return request.continue();
    }
    return request.abort();
  });
  return page;
}

/**
 * Answers the portal's in-page dialogs (uiAlert / uiConfirm / uiPrompt in app.js) by clicking
 * their buttons, the way page.on("dialog") used to answer native ones.
 * decide({ kind, title, text }) may return "accept" (default), "dismiss", or a string to type
 * into a prompt before accepting; it can be async. onDialog, if given, sees every dialog.
 * Returns a function that stops answering.
 */
function answerDialogs(page, decide, onDialog) {
  let stopped = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    while (!stopped && !page.isClosed()) {
      try {
        const info = await page.evaluate(() => {
          const overlay = document.querySelector('.ui-dialog-overlay[data-dialog-state="open"]');
          if (!overlay || overlay.dataset.e2eHandled) return null;
          overlay.dataset.e2eHandled = "1";
          const title = overlay.querySelector(".ui-dialog-title");
          const body = overlay.querySelector(".ui-dialog-message");
          return {
            id: overlay.getAttribute("data-ui-dialog"),
            kind: overlay.getAttribute("data-dialog-kind"),
            title: title ? title.innerText.trim() : "",
            text: [title ? title.innerText : "", body ? body.innerText : ""].join("\n").trim(),
          };
        });
        if (info) {
          if (onDialog) onDialog(info);
          let answer = decide ? await decide(info) : "accept";
          if (answer === undefined || answer === null || answer === true) answer = "accept";
          if (answer === false) answer = "dismiss";
          await page.evaluate((id, ans) => {
            const overlay = document.querySelector(`.ui-dialog-overlay[data-ui-dialog="${id}"]`);
            if (!overlay) return;
            const input = overlay.querySelector(".ui-dialog-input");
            if (input && ans !== "accept" && ans !== "dismiss") {
              input.value = ans;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            const action = ans === "dismiss" && overlay.querySelector('[data-dialog-action="cancel"]') ? "cancel" : "confirm";
            overlay.querySelector(`[data-dialog-action="${action}"]`).click();
          }, info.id, answer);
        }
      } catch (_err) {
        // navigation or a closed page: try again on the next tick
      }
      await sleep(100);
    }
  })();
  return () => {
    stopped = true;
  };
}

module.exports = { BACKEND, CHROME_PATH, SHOTS_DIR, serverEnv, newHermeticPage, answerDialogs };
