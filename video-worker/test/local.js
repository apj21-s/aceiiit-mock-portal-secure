// The real Worker on wrangler's own local runtime (Miniflare) and local R2, with a fake portal and a
// fake Drive. Not `wrangler dev`: its extra proxy doesn't pass on that a client left before the answer.
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve("wrangler"))("miniflare"); // the copy wrangler uses

export const HOST = "127.0.0.1";
export const WORKER_PORT = 5400;
const PORTAL_PORT = 5401;
const DRIVE_PORT = 5402;
export const SECRET = "local-test-secret-0123456789abcdefghij";
export const TOKEN = "ya29.local-test-google-token";
export const MB = 1024 * 1024;

// File contents that can be made at any offset: a random block, repeated. Its odd length means a
// wrong offset gives different bytes.
const block = crypto.randomBytes(MB + 7);
export function* content(start, end) {
  for (let at = start; at <= end;) {
    const from = at % block.length;
    const part = block.subarray(from, Math.min(block.length, from + end - at + 1));
    at += part.length;
    yield part;
  }
}
export function hashOf(start, end) {
  const hash = crypto.createHash("sha256");
  for (const part of content(start, end)) hash.update(part);
  return hash.digest("hex");
}

/** portal.admit(question, n) decides; everything the Worker sent is kept in asked and refunds. */
export const portal = {
  reset() {
    this.asked = [];
    this.refunds = [];
    this.problems = [];
    this.admit = () => ({});
    this.onRefund = () => {};
  },
};
portal.reset();
const portalServer = http.createServer(async (req, res) => {
  let text = "";
  for await (const part of req) text += part;
  const body = JSON.parse(text);
  if (req.method !== "POST" || req.headers.authorization !== `Bearer ${SECRET}`) portal.problems.push(req.url);
  if (req.url === "/api/internal/video/refund") {
    portal.refunds.push(body);
    portal.onRefund(body);
    res.writeHead(204).end();
    return;
  }
  if (req.url !== "/api/internal/video/admit") portal.problems.push(req.url);
  portal.asked.push(body);
  const n = portal.asked.length;
  const { status = 200, headers = {}, json, raw, bytes = body.bytes, waitMs = 0, delay = 0 } = await portal.admit(body, n);
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(raw ?? JSON.stringify(json ?? { ok: true, receipt: `receipt-${n}`, bytes, waitMs }));
});

/** drive.files: id > size. drive.answer can change the status, headers or the bytes sent. */
export const drive = { files: new Map(), requests: [], answer: () => ({}) };
const driveServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://drive");
  const id = url.pathname.replace("/drive/v3/files/", "");
  const [, start, end] = (/^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "") || []).map(Number);
  drive.requests.push({ id, query: url.search, authorization: req.headers.authorization, start, end });
  const change = drive.answer({ start, end });
  const size = drive.files.get(id) || 0;
  const length = change.length ?? end - start + 1;
  res.writeHead(change.status ?? 206, { "Content-Type": "video/mp4", "Content-Range": change.range ?? `bytes ${start}-${end}/${size}`, "Content-Length": length });
  const body = Readable.from(content(start, start + (change.cutAt ?? length) - 1));
  body.pipe(res, { end: change.cutAt === undefined });
  if (change.cutAt !== undefined) body.once("end", () => setTimeout(() => res.destroy(), 50));
  res.once("close", () => body.destroy());
});

export const portalUp = async () => once(portalServer.listen(PORTAL_PORT, HOST), "listening");
export async function portalDown() {
  portalServer.closeAllConnections();
  await new Promise((resolve) => portalServer.close(resolve));
}

let folder;
let mf;
export let logged = "";

/** Runs src/index.js as wrangler.jsonc says; only the addresses and the secret are test values. */
export async function startWorker(secret = SECRET) {
  const { workerOptions, main } = unstable_getMiniflareWorkerOptions(fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)));
  const { compatibilityDate, compatibilityFlags, r2Buckets } = workerOptions;
  const options = convertV4MiniflareOptions({
    host: HOST,
    port: WORKER_PORT,
    resourcePersistencePath: folder,
    handleStructuredLogs: ({ message }) => (logged += `${message}\n`),
    workers: [{
      name: "class-video",
      modules: true,
      script: fs.readFileSync(main, "utf8"),
      compatibilityDate,
      compatibilityFlags,
      r2Buckets,
      bindings: { PORTAL_URL: `http://${HOST}:${PORTAL_PORT}`, DRIVE_BASE: `http://${HOST}:${DRIVE_PORT}`, ...(secret && { VIDEO_WORKER_SECRET: secret }) },
    }],
  });
  if (mf) await mf.setOptions(options);
  else mf = new Miniflare(options);
  await mf.ready;
  return mf.getR2Bucket("BUCKET", "class-video");
}

export async function startServers() {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "class-video-"));
  await Promise.all([portalUp(), once(driveServer.listen(DRIVE_PORT, HOST), "listening")]);
}
export async function stopAll() {
  if (mf) await mf.dispose();
  for (const server of [portalServer, driveServer]) {
    server.closeAllConnections();
    server.close();
  }
  if (folder) fs.rmSync(folder, { recursive: true, force: true });
}

// Every answer the Worker gives, to look for leaked secrets at the end.
export const seen = [];
const agent = new http.Agent({ keepAlive: false });

/**
 * One request. The body is hashed, not kept. `leaveAfter`: closes the connection after that many
 * bytes. `broken` tells that the answer ended before its Content-Length.
 */
export function call(url, { method = "GET", headers = {}, json, leaveAfter, leaveAfterMs } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const body = json === undefined ? undefined : typeof json === "string" ? json : JSON.stringify(json);
    const req = http.request({ host: HOST, port: WORKER_PORT, path: url, method, agent, headers: { ...headers, ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}) } });
    let left = false;
    const leave = (extra) => {
      left = true;
      req.socket.resetAndDestroy(); // a plain close looks like "still listening" to the server
      resolve({ left: true, ...extra });
    };
    if (leaveAfterMs) setTimeout(leave, leaveAfterMs);
    req.on("error", (err) => left || reject(err));
    req.on("response", (res) => {
      const hash = crypto.createHash("sha256");
      const small = [];
      let bytes = 0;
      const answeredMs = Date.now() - started;
      const finish = (broken) => {
        if (left) return;
        const text = bytes <= 4096 ? Buffer.concat(small).toString() : "";
        seen.push(JSON.stringify([res.statusCode, res.rawHeaders, text]));
        let data;
        try {
          data = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, bytes, hash: hash.digest("hex"), text, data, broken, answeredMs, ms: Date.now() - started });
      };
      res.on("data", (part) => {
        bytes += part.length;
        hash.update(part);
        if (bytes <= 4096) small.push(part);
        if (leaveAfter && bytes >= leaveAfter && !left) leave({ status: res.statusCode, bytes });
      });
      res.on("end", () => finish(!res.complete));
      res.on("error", () => finish(true));
    });
    req.end(body);
  });
}

export async function until(ready, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
