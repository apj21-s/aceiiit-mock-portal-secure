const crypto = require("crypto");
const { Readable } = require("stream");

const { fakeDrive, REFRESH } = require("./fakeDrive");

// Google's servers as the real googleapis library sees them, over fake HTTP. Strict where Google
// is strict: a login belongs to the client (Google project) that issued it, and every API call
// needs one of the scopes in Google's reference for that method.

const SCOPE = "https://www.googleapis.com/auth/";
// https://developers.google.com/workspace/calendar/api/v3/reference/events (insert, update, delete).
// calendar.app.created is left out: it only covers calendars the app made, never "primary".
const EVENT_SCOPES = ["calendar", "calendar.events", "calendar.events.owned"].map((s) => SCOPE + s);
const KEY_ID = "fake-google-key";

// The library uses window.fetch when there is a window, and keeps the first one it sees; the
// portal itself calls the global one. So both stay the same function, whichever fake is running.
const realFetch = globalThis.fetch;
let current = null;
const currentFetch = (...args) => (current || realFetch)(...args);

function json(status, body) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fakeGoogle({ clients }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const drive = fakeDrive();
  const files = drive.impl.files(REFRESH);
  const events = new Map();
  const codes = new Map();
  const refreshTokens = new Map();
  const accessTokens = new Map();
  const requests = [];
  let n = 0;

  const idToken = (clientId, email) => {
    const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const body = `${part({ alg: "RS256", kid: KEY_ID, typ: "JWT" })}.${part({ iss: "https://accounts.google.com", aud: clientId, sub: `sub-${email}`, email, iat: now - 10, exp: now + 3600 })}`;
    return `${body}.${crypto.sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
  };
  const newAccessToken = (grant) => {
    n += 1;
    accessTokens.set(`access-${n}`, grant);
    return `access-${n}`;
  };

  /** The person clicks Allow on the consent screen behind `authUrl`; returns the code Google sends back. */
  function allow(authUrl, email) {
    const params = new URL(authUrl).searchParams;
    n += 1;
    codes.set(`code-${n}`, { clientId: params.get("client_id"), redirectUri: params.get("redirect_uri"), scopes: params.get("scope").split(" "), email });
    return `code-${n}`;
  }

  /** A login from earlier: the refresh token `clientId` was given for these scopes. */
  function login(grant) {
    n += 1;
    refreshTokens.set(`refresh-${n}`, grant);
    return `refresh-${n}`;
  }

  function token(form) {
    const clientId = form.get("client_id");
    if (!clients[clientId] || clients[clientId] !== form.get("client_secret")) return json(401, { error: "invalid_client" });
    if (form.get("grant_type") === "authorization_code") {
      const grant = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      if (!grant || grant.clientId !== clientId || grant.redirectUri !== form.get("redirect_uri")) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: newAccessToken(grant), refresh_token: login(grant), expires_in: 3599, token_type: "Bearer", scope: grant.scopes.join(" "), id_token: idToken(clientId, grant.email) });
    }
    const grant = refreshTokens.get(form.get("refresh_token"));
    if (!grant) return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
    if (grant.clientId !== clientId) return json(401, { error: "unauthorized_client", error_description: "Unauthorized" });
    return json(200, { access_token: newAccessToken(grant), expires_in: 3599, token_type: "Bearer", scope: grant.scopes.join(" ") });
  }

  function calendar(method, path, body) {
    const [, calendarId, id] = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path) || [];
    if (calendarId !== "primary") return json(404, { error: { code: 404, message: "Not Found" } });
    if (method === "POST" && !id) {
      n += 1;
      const event = { ...body, id: `event${n}` };
      events.set(event.id, event);
      return json(200, event);
    }
    if (!events.has(id)) return json(404, { error: { code: 404, message: "Not Found" } });
    if (method === "PUT") {
      events.set(id, { ...body, id });
      return json(200, events.get(id));
    }
    if (method === "DELETE") {
      events.delete(id);
      return new Response(null, { status: 204 });
    }
    return json(405, { error: { code: 405, message: `The portal shouldn't call ${method} on events` } });
  }

  async function driveFiles(method, url, headers, body) {
    const [, id, action] = /^\/drive\/v3\/files(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(url.pathname) || [];
    const params = Object.fromEntries(url.searchParams);
    let res;
    try {
      if (method === "GET" && !id) res = await files.list(params);
      else if (method === "GET" && action === "export") res = await files.export({ ...params, fileId: id });
      else if (method === "GET") res = await files.get({ ...params, fileId: id }, { headers: headers.get("range") ? { Range: headers.get("range") } : {} });
      else if (method === "POST" && !id) res = await files.create({ ...params, requestBody: body });
      else if (method === "PATCH") res = await files.update({ ...params, fileId: id, requestBody: body });
      else return json(405, { error: { code: 405, message: method } });
    } catch (err) {
      return json(err.code || 500, { error: { code: err.code || 500, message: err.message } });
    }
    if (res.data instanceof Readable) {
      // On the server the library fetches with node-fetch, whose body is a Node stream.
      return Object.defineProperty(new Response(null, { status: res.status, headers: res.headers }), "body", { value: res.data });
    }
    return json(200, res.data);
  }

  async function answer(method, url, headers, text) {
    const at = url.host + url.pathname;
    if (at === "oauth2.googleapis.com/token") return token(new URLSearchParams(text));
    if (at === "oauth2.googleapis.com/revoke") return json(refreshTokens.delete(url.searchParams.get("token")) ? 200 : 400, {});
    if (at === "www.googleapis.com/oauth2/v1/certs") return json(200, { [KEY_ID]: publicKey.export({ type: "spki", format: "pem" }) });
    const grant = accessTokens.get(String(headers.get("authorization") || "").replace(/^Bearer /, ""));
    if (!grant) return json(401, { error: { code: 401, message: "Invalid Credentials" } });
    const may = (scopes) => scopes.some((scope) => grant.scopes.includes(scope));
    const refused = () => json(403, { error: { code: 403, message: "Request had insufficient authentication scopes." } });
    const body = text ? JSON.parse(text) : undefined;
    if (url.pathname.startsWith("/calendar/v3/")) return may(EVENT_SCOPES) ? calendar(method, url.pathname, body) : refused();
    if (!may([`${SCOPE}drive`])) return refused();
    if (url.pathname === "/upload/drive/v3/files") {
      n += 1;
      return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/session/${n}` } });
    }
    if (url.pathname.startsWith("/drive/v3/files")) return driveFiles(method, url, headers, body);
    if (url.host === "thumbs.test") return new Response(Buffer.from("PNGDATA"), { status: 200, headers: { "content-type": "image/png" } });
    return json(404, { error: { code: 404, message: `Unknown Google URL ${at}` } });
  }

  async function fetch(input, init = {}) {
    const url = new URL(String(input.url || input));
    const method = String(init.method || input.method || "GET").toUpperCase();
    const headers = new Headers(init.headers || input.headers || {});
    const text = init.body === undefined || init.body === null ? "" : String(init.body);
    const res = await answer(method, url, headers, text);
    requests.push({ method, url: url.href, body: text, range: headers.get("range") || "", status: res.status });
    return res;
  }

  function start() {
    current = fetch;
    globalThis.window = { fetch: currentFetch };
    globalThis.fetch = currentFetch;
  }
  function stop() {
    current = null;
    delete globalThis.window;
    globalThis.fetch = realFetch;
  }

  return { allow, login, events, drive, refreshTokens, requests, start, stop };
}

module.exports = { fakeGoogle, SCOPE };
