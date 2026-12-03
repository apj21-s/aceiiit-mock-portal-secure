// Regression: after a rename the old name came back in the header/dashboard. The client cached
// the user from GET /api/auth/me and let any /me answer replace it, so a /me sent before the
// rename (keep-alive, sync, another tab) that answered after it restored the old name, and a
// stale tab saving its state wrote the old name back to localStorage for every tab.
// These tests load the real backend/public/js/storage.js in a sandbox with a scripted fetch.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const STORAGE_JS = fs.readFileSync(path.join(__dirname, "../../public/js/storage.js"), "utf8");
const SESSION_KEY = "ugee.portal.session.v1";
const USER = { id: "u1", name: "Ummu", email: "s@example.com", role: "student", nameChangesLeft: 3, nextNameChangeAt: null };

function memoryStorage(shared) {
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(shared, k) ? shared[k] : null),
    setItem: (k, v) => { shared[k] = String(v); },
    removeItem: (k) => { delete shared[k]; },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
}

/** One browser tab running storage.js. `shared` is the localStorage both tabs see. */
function openTab(shared, routes) {
  const listeners = {};
  const window = {
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: (event) => { (listeners[event.type] || []).forEach((fn) => fn(event)); return true; },
    setTimeout, clearTimeout,
    sessionStorage: memoryStorage({}),
    performance: { now: () => Date.now() },
  };
  const fetch = (url, init) => {
    const method = String((init && init.method) || "GET").toUpperCase();
    const handler = routes[`${method} ${url}`];
    if (!handler) return Promise.resolve(jsonResponse({}, 200));
    return Promise.resolve(handler(init)).then((body) => jsonResponse(body));
  };
  const sandbox = {
    window, fetch,
    localStorage: memoryStorage(shared),
    document: { cookie: "aceiiit_csrf=test" },
    navigator: { onLine: true },
    Event: class { constructor(type) { this.type = type; } },
    console, Date, JSON, Math, Promise, setTimeout, clearTimeout, URLSearchParams,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(STORAGE_JS, sandbox, { filename: "storage.js" });
  return { store: window.AceIIIT.__store, window, listeners };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("client session keeps a renamed user's new name", () => {
  test("a /me sent before the rename but answered after it does not restore the old name", async () => {
    const shared = { [SESSION_KEY]: JSON.stringify({ user: USER }) };
    const slowMe = deferred();
    const routes = {
      "GET /api/auth/me": () => slowMe.promise,
      "PATCH /api/account/name": () => ({ name: "arco", nameChangesLeft: 2, nextNameChangeAt: "2026-12-07T00:00:00.000Z" }),
    };
    const { store } = openTab(shared, routes);

    const ping = store.touchPresence(); // keep-alive /me in flight, server read the old name
    await tick();
    await store.changeMyName("arco");
    expect(store.getCurrentUser().name).toBe("arco");

    slowMe.resolve({ user: { ...USER } }); // the old copy arrives after the rename
    await ping;

    expect(store.getCurrentUser().name).toBe("arco");
    expect(JSON.parse(shared[SESSION_KEY]).user.name).toBe("arco");
  });

  test("a /me sent after the rename still updates the session", async () => {
    const shared = { [SESSION_KEY]: JSON.stringify({ user: USER }) };
    let serverName = "Ummu";
    const routes = {
      "GET /api/auth/me": () => ({ user: { ...USER, name: serverName } }),
      "PATCH /api/account/name": () => { serverName = "arco"; return { name: "arco", nameChangesLeft: 2, nextNameChangeAt: null }; },
    };
    const { store } = openTab(shared, routes);
    await store.changeMyName("arco");
    await new Promise((r) => setTimeout(r, 2));
    serverName = "Arco Two"; // e.g. an admin-side change later on
    await store.touchPresence();
    expect(store.getCurrentUser().name).toBe("Arco Two");
  });

  test("a stale tab saving its state does not write the old name back, and picks up the new one", async () => {
    const shared = { [SESSION_KEY]: JSON.stringify({ user: USER }) };
    let serverName = "Ummu";
    const routes = {
      "GET /api/auth/me": () => ({ user: { ...USER, name: serverName } }),
      "PATCH /api/account/name": () => { serverName = "arco"; return { name: "arco", nameChangesLeft: 2, nextNameChangeAt: null }; },
    };
    const staleTab = openTab(shared, routes);
    const otherStaleTab = openTab(shared, routes);
    await staleTab.store.touchPresence();
    await otherStaleTab.store.touchPresence();
    expect(staleTab.store.getCurrentUser().name).toBe("Ummu");

    await new Promise((r) => setTimeout(r, 2));
    const renameTab = openTab(shared, routes);
    await renameTab.store.changeMyName("arco");
    expect(JSON.parse(shared[SESSION_KEY]).user.name).toBe("arco");

    // A stale tab that saves anything (here: a settings write) must not put "Ummu" back.
    otherStaleTab.store.updateSettings({ seriesName: "UGEE 2026" });
    expect(JSON.parse(shared[SESSION_KEY]).user.name).toBe("arco");
    expect(otherStaleTab.store.getCurrentUser().name).toBe("arco");

    // A stale tab hears about it through the storage event and re-renders.
    let rerendered = 0;
    staleTab.window.addEventListener("aceiiit:session-user", () => { rerendered += 1; });
    staleTab.listeners.storage.forEach((fn) => fn({ key: SESSION_KEY }));
    expect(staleTab.store.getCurrentUser().name).toBe("arco");
    expect(rerendered).toBe(1);

    // A fresh page load reads the new name from localStorage.
    expect(openTab(shared, routes).store.getCurrentUser().name).toBe("arco");
  });

  test("a /me answered after sign-out does not sign the user back in", async () => {
    const shared = { [SESSION_KEY]: JSON.stringify({ user: USER }) };
    const slowMe = deferred();
    const routes = { "GET /api/auth/me": () => slowMe.promise, "POST /api/auth/logout": () => ({ ok: true }) };
    const { store } = openTab(shared, routes);
    const ping = store.touchPresence();
    await tick();
    await store.logout();
    slowMe.resolve({ user: { ...USER } });
    await ping;
    expect(store.getCurrentUser()).toBeNull();
  });
});
