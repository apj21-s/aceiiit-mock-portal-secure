// Failed logins are limited per email + browser/address, so somebody who only knows a
// student's email can't lock the student out. A per-email ceiling still caps guessing
// across many addresses, except from a browser that has signed in to that email before.
const { createApp } = require("../../app");
const User = require("../../models/User");
const { LOGIN_EMAIL_CEILING } = require("../../middleware/rateLimit");
const { DEVICE_COOKIE } = require("../../utils/loginDevice");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser, DEFAULT_PASSWORD } = require("../helpers/fixtures");
const { newClient } = require("../helpers/session");

const LOCKED = "Too many login attempts for this account. Please wait 15 minutes or reset your password.";

let app;

beforeAll(async () => {
  await startDb();
  app = createApp();
});

afterEach(clearDb);
afterAll(stopDb);

function login(client, email, password, ip) {
  const req = client.post("/api/auth/login", { email, password });
  return ip ? req.set("CF-Connecting-IP", ip) : req;
}

async function fail(client, email, ip, count) {
  const statuses = [];
  for (let i = 0; i < count; i += 1) statuses.push((await login(client, email, "wrong-password", ip)).status);
  return statuses;
}

test("failures from another address don't lock the owner out", async () => {
  await createUser({ email: "victim@test.local" });
  const attacker = await newClient(app);
  expect(await fail(attacker, "victim@test.local", "203.0.113.9", 8)).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);

  const owner = await newClient(app);
  const res = await login(owner, "victim@test.local", DEFAULT_PASSWORD, "198.51.100.7");
  expect(res.status).toBe(200);
  expect(res.body.user.email).toBe("victim@test.local");
  // No per-account lock is written.
  const stored = await User.findOne({ email: "victim@test.local" });
  expect(stored.lockedUntil).toBeNull();
});

test("a user mistyping from one address sees 401 x5 then the same 429, even with the right password", async () => {
  await createUser({ email: "typo@test.local" });
  const client = await newClient(app);
  expect(await fail(client, "typo@test.local", "198.51.100.20", 5)).toEqual([401, 401, 401, 401, 401]);
  const res = await login(client, "typo@test.local", DEFAULT_PASSWORD, "198.51.100.20");
  expect(res.status).toBe(429);
  expect(res.body).toEqual({ error: LOCKED });
});

test("a few typos followed by the right password still sign in and set the known-device cookie", async () => {
  await createUser({ email: "fewtypos@test.local" });
  const client = await newClient(app);
  expect(await fail(client, "fewtypos@test.local", "198.51.100.21", 3)).toEqual([401, 401, 401]);
  const res = await login(client, "fewtypos@test.local", DEFAULT_PASSWORD, "198.51.100.21");
  expect(res.status).toBe(200);
  const cookie = (res.headers["set-cookie"] || []).find((c) => c.startsWith(`${DEVICE_COOKIE}=`));
  expect(cookie).toMatch(/HttpOnly/i);
  expect(cookie).toMatch(/Path=\/api\/auth/);
  expect(cookie).toMatch(/SameSite=Lax/i);
});

test("the per-email ceiling stops guessing spread across many addresses", async () => {
  await createUser({ email: "spread@test.local" });
  for (let i = 0; i < LOGIN_EMAIL_CEILING; i += 1) {
    const c = await newClient(app);
    expect((await login(c, "spread@test.local", "wrong-password", `203.0.113.${i + 1}`)).status).toBe(401);
  }
  const fresh = await newClient(app);
  const res = await login(fresh, "spread@test.local", DEFAULT_PASSWORD, "198.51.100.99");
  expect(res.status).toBe(429);
  expect(res.body).toEqual({ error: LOCKED });
});

test("unknown emails behave the same as existing ones under the ceiling", async () => {
  await createUser({ email: "real@test.local" });
  const statuses = async (email) => {
    const out = [];
    for (let i = 0; i <= LOGIN_EMAIL_CEILING; i += 1) {
      const c = await newClient(app);
      out.push((await login(c, email, "wrong-password", `192.0.2.${i + 1}`)).status);
    }
    return out;
  };
  expect(await statuses("real@test.local")).toEqual(await statuses("nobody-here@test.local"));
});

test("a browser that signed in before keeps access while the email is being hammered", async () => {
  await createUser({ email: "known@test.local" });
  const owner = await newClient(app);
  expect((await login(owner, "known@test.local", DEFAULT_PASSWORD, "198.51.100.50")).status).toBe(200);
  await owner.post("/api/auth/logout");

  // Ceiling tripped from many addresses, including the owner's own address.
  for (let i = 0; i < LOGIN_EMAIL_CEILING; i += 1) {
    const c = await newClient(app);
    await login(c, "known@test.local", "wrong-password", i < 5 ? "198.51.100.50" : `203.0.113.${i + 1}`);
  }
  const stranger = await newClient(app);
  expect((await login(stranger, "known@test.local", DEFAULT_PASSWORD, "203.0.113.200")).status).toBe(429);

  const res = await login(owner, "known@test.local", DEFAULT_PASSWORD, "198.51.100.50");
  expect(res.status).toBe(200);
});

test("the known-device bucket still allows only 5 failures", async () => {
  await createUser({ email: "devcap@test.local" });
  const client = await newClient(app);
  expect((await login(client, "devcap@test.local", DEFAULT_PASSWORD)).status).toBe(200);
  await client.post("/api/auth/logout");
  expect(await fail(client, "devcap@test.local", null, 6)).toEqual([401, 401, 401, 401, 401, 429]);
});

test("a known-device cookie for another email, or a forged one, gives no exemption", async () => {
  await createUser({ email: "a@test.local" });
  await createUser({ email: "b@test.local" });
  const client = await newClient(app);
  expect((await login(client, "a@test.local", DEFAULT_PASSWORD)).status).toBe(200);
  await client.post("/api/auth/logout");

  for (let i = 0; i < LOGIN_EMAIL_CEILING; i += 1) {
    const c = await newClient(app);
    await login(c, "b@test.local", "wrong-password", `203.0.113.${i + 1}`);
  }
  // The cookie is for a@, so b@ is under the ceiling.
  expect((await login(client, "b@test.local", DEFAULT_PASSWORD, "198.51.100.60")).status).toBe(429);

  const forged = await newClient(app);
  const res = await forged
    .post("/api/auth/login", { email: "b@test.local", password: DEFAULT_PASSWORD })
    .set("CF-Connecting-IP", "198.51.100.61")
    .set("Cookie", `${DEVICE_COOKIE}=abc.def; aceiiit_csrf=${forged.csrf}`);
  expect(res.status).toBe(429);
});
