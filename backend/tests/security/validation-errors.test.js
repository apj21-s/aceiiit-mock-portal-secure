// Bad input on the auth "complete" and password routes is a clean 400 with a message, never a
// 500. Guards the zod v4 upgrade: ZodError no longer has `.errors`, only `.issues`.
const { createApp } = require("../../app");
const { startDb, clearDb, stopDb } = require("../helpers/db");
const { createUser } = require("../helpers/fixtures");
const { newClient, loginClient } = require("../helpers/session");

let app;

beforeAll(async () => {
  await startDb();
  app = createApp();
});

afterEach(async () => {
  await clearDb();
});

afterAll(async () => {
  await stopDb();
});

test("activation and reset completion reject bad input with a 400 and a message", async () => {
  const client = await newClient(app);
  for (const url of ["/api/auth/activate/complete", "/api/auth/forgot-password/complete"]) {
    const res = await client.post(url, { email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(res.body.error.length).toBeGreaterThan(0);
  }
});

test("changing the password with a malformed body is a 400, not a crash", async () => {
  await createUser({ email: "student@test.local", name: "Student" });
  const client = await loginClient(app, "student@test.local");
  const res = await client.put("/api/auth/password", { newPassword: 42 });
  expect(res.status).toBe(400);
  expect(typeof res.body.error).toBe("string");
});
