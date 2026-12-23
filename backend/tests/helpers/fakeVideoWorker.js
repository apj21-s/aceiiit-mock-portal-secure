const WORKER_URL = "https://class.test.invalid";
const WORKER_SECRET = "test-video-worker-secret-0123456789abcdef";

/**
 * The copying half of the video Worker, in memory. handle(url, init) answers what the portal's
 * fetch() would get, or returns null for any other address. `answer(call)` can replace the
 * answer to one call: return a Response, throw for no answer, or return nothing to go on.
 */
function fakeVideoWorker() {
  const fake = { objects: new Map(), uploads: new Map(), calls: [], answer: null };
  let n = 0;
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const routes = {
    "POST /copy/start": ({ key, contentType }) => {
      n += 1;
      fake.uploads.set(`upload-${n}`, { key, contentType, parts: new Map() });
      return json(200, { uploadId: `upload-${n}` });
    },
    "POST /copy/part": ({ uploadId, key, partNumber, start, end, driveToken }) => {
      const upload = fake.uploads.get(uploadId);
      if (!upload || upload.key !== key || !driveToken) return json(404, { error: "No such upload", code: "NO_UPLOAD" });
      upload.parts.set(partNumber, end - start + 1);
      return json(200, { partNumber, etag: `etag-${partNumber}` });
    },
    "POST /copy/finish": ({ key, uploadId, parts, size }) => {
      const upload = fake.uploads.get(uploadId);
      if (!upload) return json(404, { error: "No such upload", code: "NO_UPLOAD" });
      fake.uploads.delete(uploadId);
      const stored = parts.reduce((sum, part) => sum + upload.parts.get(part.partNumber), 0);
      if (stored !== size) return json(502, { error: "The stored size differs", code: "SIZE_MISMATCH" });
      fake.objects.set(key, stored);
      return json(200, { size: stored });
    },
    "POST /copy/abort": ({ uploadId }) => {
      fake.uploads.delete(uploadId);
      return new Response(null, { status: 204 });
    },
    "POST /copy/delete": ({ key }) => {
      fake.objects.delete(key);
      return new Response(null, { status: 204 });
    },
    "GET /copy/usage": () => {
      const objects = [...fake.objects].map(([key, size]) => ({ key, size }));
      return json(200, { bytes: objects.reduce((sum, o) => sum + o.size, 0), objects });
    },
  };
  fake.handle = async (url, init = {}) => {
    if (!String(url).startsWith(WORKER_URL)) return null;
    const call = { path: String(url).slice(WORKER_URL.length), body: init.body ? JSON.parse(init.body) : null, signal: init.signal };
    fake.calls.push(call);
    if (init.headers.Authorization !== `Bearer ${WORKER_SECRET}`) return json(401, { error: "Unauthorized", code: "UNAUTHORIZED" });
    return (fake.answer && (await fake.answer(call))) || routes[`${init.method} ${call.path}`](call.body);
  };
  fake.count = (path) => fake.calls.filter((call) => call.path === path).length;
  return fake;
}

module.exports = { fakeVideoWorker, WORKER_URL, WORKER_SECRET };
