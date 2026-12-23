// How often a video is read from R2, which is free up to 10 million times a month. The Worker's
// own code on a storage that counts; everything else about it is tested in worker.test.js.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import worker from "../src/index.js";

const MB = 1024 * 1024;
const SIZE = 500 * MB;
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

globalThis.FixedLengthStream = class {
  constructor() {
    return new TransformStream();
  }
};

let heads, gets, asked, answer, file = 0;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith("/refund")) return new Response(null, { status: 204 });
  asked += 1;
  const question = JSON.parse(init.body);
  return answer(question);
};
const yes = (bytes) => Response.json({ ok: true, receipt: "r", bytes, waitMs: 0 });

const BUCKET = {
  async head() {
    heads += 1;
    return { size: SIZE, httpMetadata: { contentType: "video/mp4" } };
  },
  async get(_key, { range }) {
    gets += 1;
    const MiB = new Uint8Array(MB);
    let left = range.length;
    const body = new ReadableStream({
      pull(stream) {
        const length = Math.min(left, MB);
        left -= length;
        if (length) stream.enqueue(MiB.subarray(0, length));
        if (!left) stream.close();
      },
    });
    return { size: SIZE, body };
  },
};

async function ask(range, agent, { leaveAfter = Infinity } = {}) {
  const left = new AbortController();
  const work = [];
  const request = {
    url: `https://class.test/v/file_${String(file).padStart(10, "0")}/v1?play=play-id-0123456789`,
    method: "GET",
    headers: new Headers({ Range: range, "User-Agent": agent, Cookie: "aceiiit_play=user1.0123456789abcdefghij" }),
    signal: left.signal,
  };
  const res = await worker.fetch(request, { BUCKET, PORTAL_URL: "https://portal.test", VIDEO_WORKER_SECRET: "x".repeat(32) }, { waitUntil: (p) => work.push(p.catch(() => {})) });
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      if (res.status === 206) bytes += chunk.length;
      if (bytes >= leaveAfter) left.abort();
    }
  } catch (err) {
    if (!left.signal.aborted) throw err;
  }
  await Promise.all(work);
  return { status: res.status, bytes };
}

beforeEach(() => {
  heads = gets = asked = 0;
  file += 1; // the Worker remembers the size of a file it has seen
  answer = ({ bytes }) => yes(bytes);
});

test("a whole class in Chrome: at most 2 reads per piece", async () => {
  let start = 0;
  let step = 0;
  answer = ({ bytes }) => yes(Math.min(bytes, MB * 2 ** Math.min(step++, 3)));
  while (start < SIZE) start += (await ask(`bytes=${start}-`, CHROME)).bytes;
  assert.equal(start, SIZE);
  assert.equal(heads, 1);
  assert.ok(asked <= 66, `${asked} pieces`);
  assert.ok(gets <= 2 * asked, `${gets} reads for ${asked} pieces`);
});

test("a whole class in one iPhone answer: at most 2 reads per piece", async () => {
  assert.equal((await ask(`bytes=0-${SIZE - 1}`, IPHONE)).bytes, SIZE);
  assert.ok(asked > 4 && asked < 50, `${asked} pieces`);
  assert.ok(gets <= 2 * asked, `${gets} reads for ${asked} pieces`);
});

test("a refused request: 2 at most, and leaving early never costs more", async () => {
  answer = () => Response.json({ error: "No.", code: "PLAY_REPLACED" }, { status: 409 });
  assert.equal((await ask("bytes=0-", CHROME)).status, 409);
  assert.deepEqual([heads, gets], [1, 1]);

  heads = gets = asked = 0;
  answer = ({ bytes }) => yes(bytes);
  await ask(`bytes=0-${SIZE - 1}`, IPHONE, { leaveAfter: 5 * MB });
  assert.ok(gets <= 2 * asked, `${gets} reads for ${asked} pieces`);
});
