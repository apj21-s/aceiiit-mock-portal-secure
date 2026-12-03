// One-time email-link tokens and OAuth codes must never be written to request logs, and the
// token-verify endpoints accept the token in a POST body (GET kept for older cached pages).
const crypto = require("crypto");
const pino = require("pino");

const AuthToken = require("../../models/AuthToken");
const { logger, redactUrl } = require("../../utils/logger");
const { createApp } = require("../../app");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { newClient } = require("../helpers/session");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function makeToken(purpose, { expired = false, used = false } = {}) {
  const raw = crypto.randomBytes(32).toString("hex");
  await AuthToken.create({
    email: "student@test.local",
    tokenHash: sha256(raw),
    purpose,
    expiresAt: new Date(Date.now() + (expired ? -60 : 3600) * 1000),
    usedAt: used ? new Date() : null,
  });
  return raw;
}

describe("redactUrl", () => {
  test("redacts credential parameters and keeps everything else verbatim", () => {
    expect(redactUrl("/api/auth/activate/verify?token=abc123")).toBe("/api/auth/activate/verify?token=[REDACTED]");
    expect(redactUrl("/api/materials/drive/callback?code=4%2F0Ab&state=xyz&scope=a%20b")).toBe(
      "/api/materials/drive/callback?code=[REDACTED]&state=[REDACTED]&scope=a%20b"
    );
    expect(redactUrl("/x?Token=a&ID_TOKEN=b&access_token=c&credential=d&page=2")).toBe(
      "/x?Token=[REDACTED]&ID_TOKEN=[REDACTED]&access_token=[REDACTED]&credential=[REDACTED]&page=2"
    );
    expect(redactUrl("/x?%74oken=a")).toBe("/x?%74oken=[REDACTED]");
    expect(redactUrl("/x?token[]=a&token[]=b")).toBe("/x?token[]=[REDACTED]&token[]=[REDACTED]");
    expect(redactUrl("/api/admin/users?page=1&limit=20&search=ab")).toBe("/api/admin/users?page=1&limit=20&search=ab");
    expect(redactUrl("/api/health")).toBe("/api/health");
    expect(redactUrl("/x?token")).toBe("/x?token");
    expect(redactUrl("/x?%E0%A4%A=1&token=s")).toBe("/x?%E0%A4%A=1&token=[REDACTED]");
  });
});

describe("token verify endpoints and request logs", () => {
  let app;
  let lines;
  let writeSpy;
  let previousLevel;

  beforeAll(async () => {
    await startDb();
    // Capture what pino-http writes: raise the (silent in tests) level before the app builds
    // its request logger, and intercept the destination stream.
    previousLevel = logger.level;
    logger.level = "info";
    const stream = logger[pino.symbols.streamSym];
    writeSpy = jest.spyOn(stream, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    app = createApp();
  });
  beforeEach(() => {
    lines = [];
  });
  afterEach(clearDb);
  afterAll(async () => {
    writeSpy.mockRestore();
    logger.level = previousLevel;
    await stopDb();
  });

  const requestLogs = () =>
    lines
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch (_err) {
          return null;
        }
      })
      .filter((entry) => entry && entry.req);

  const cases = [
    ["activate", "activation", "Activation token is missing.", "Activation link is invalid or has expired. Please request a new activation link."],
    ["forgot-password", "password_reset", "Reset token is missing.", "Password reset link is invalid or has expired. Please request a new link."],
  ];

  describe.each(cases)("/api/auth/%s/verify", (route, purpose, missingMessage, invalidMessage) => {
    const url = `/api/auth/${route}/verify`;

    test("valid token: POST and GET both answer 200 with the email", async () => {
      const client = await newClient(app);
      const raw = await makeToken(purpose);
      const post = await client.post(url, { token: raw });
      const get = await client.get(`${url}?token=${raw}`);
      expect(post.status).toBe(200);
      expect(post.body).toEqual({ ok: true, email: "student@test.local" });
      expect(get.status).toBe(200);
      expect(get.body).toEqual(post.body);
    });

    test("verify does not consume the token", async () => {
      const client = await newClient(app);
      const raw = await makeToken(purpose);
      await client.post(url, { token: raw });
      const doc = await AuthToken.findOne({ tokenHash: sha256(raw) });
      expect(doc.usedAt).toBeNull();
    });

    test.each([
      ["unknown", async () => crypto.randomBytes(32).toString("hex")],
      ["expired", async () => makeToken(purpose, { expired: true })],
      ["already used", async () => makeToken(purpose, { used: true })],
    ])("%s token: POST and GET give the same 400", async (_label, make) => {
      const client = await newClient(app);
      const raw = await make();
      const post = await client.post(url, { token: raw });
      const get = await client.get(`${url}?token=${raw}`);
      expect(post.status).toBe(400);
      expect(post.body).toEqual({ error: invalidMessage });
      expect(get.status).toBe(400);
      expect(get.body).toEqual(post.body);
    });

    test("missing token: POST and GET give the same 400", async () => {
      const client = await newClient(app);
      const post = await client.post(url, {});
      const get = await client.get(url);
      expect(post.status).toBe(400);
      expect(post.body).toEqual({ error: missingMessage });
      expect(get.body).toEqual(post.body);
      const nonString = await client.post(url, { token: { $ne: null } });
      expect(nonString.status).toBe(400);
      expect(nonString.body).toEqual({ error: missingMessage });
    });

    test("POST without the CSRF header is refused like every other mutation", async () => {
      const client = await newClient(app);
      const raw = await makeToken(purpose);
      const res = await client.agent.post(url).send({ token: raw });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("CSRF_FAILED");
    });

    test("the raw token never reaches the request log (GET or POST)", async () => {
      const client = await newClient(app);
      const raw = await makeToken(purpose);
      await client.get(`${url}?token=${raw}&lang=en`);
      await client.post(url, { token: raw });
      const entries = requestLogs().filter((entry) => entry.req.url.startsWith(url));
      expect(entries.length).toBe(2);
      expect(entries.map((entry) => entry.req.url).sort()).toEqual([url, `${url}?token=[REDACTED]&lang=en`].sort());
      expect(lines.join("\n")).not.toContain(raw);
    });
  });

  test("OAuth callback code/state are redacted in the request log", async () => {
    const client = await newClient(app);
    await client.get("/api/calendar/google/callback?code=SECRET-CODE-123&state=SECRET-STATE-456");
    const entry = requestLogs().find((e) => e.req.url.startsWith("/api/calendar/google/callback"));
    expect(entry).toBeTruthy();
    expect(entry.req.url).toBe("/api/calendar/google/callback?code=[REDACTED]&state=[REDACTED]");
    expect(lines.join("\n")).not.toMatch(/SECRET-CODE-123|SECRET-STATE-456/);
  });

  test("static assets and /health are still not request-logged", async () => {
    const client = await newClient(app);
    await client.get("/health");
    await client.get("/js/storage.js?v=1.0.52");
    expect(requestLogs().filter((e) => e.req.url === "/health" || e.req.url.startsWith("/js/"))).toEqual([]);
  });
});
