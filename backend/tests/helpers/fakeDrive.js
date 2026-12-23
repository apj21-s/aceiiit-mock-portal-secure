const { Readable } = require("stream");

const { FOLDER_MIME: FOLDER } = require("../../services/driveService");

const REFRESH = "1//refresh-token-secret-never-shown";
const DRIVE_TOKEN = "ya29.short-lived-token-never-shown";

/** An in-memory Google Drive for driveService.setDriveImplementation(fake.impl). */
function fakeDrive() {
  const items = new Map();
  let n = 0;
  const calls = { sessions: [], revoked: [] };
  // A file's size comes from its content, or is just stated (size: "500000000") for a big one.
  const sizeOf = (item) => (item.content ? String(Buffer.byteLength(item.content)) : item.size);
  const fake = { items, calls, failNext: null };
  const add = (props) => {
    n += 1;
    const item = { id: `item${String(n).padStart(6, "0")}xyz`, modifiedTime: "2026-10-15T10:00:00.000Z", trashed: false, parents: [], ...props };
    items.set(item.id, item);
    return item;
  };
  fake.add = add;
  add({ id: "myDriveRootId001", name: "My Drive", mimeType: FOLDER });
  fake.outside = add({ name: "private-taxes.pdf", mimeType: "application/pdf", parents: ["myDriveRootId001"], content: "SECRET" });
  const notFound = () => Object.assign(new Error("File not found"), { code: 404 });
  const matches = (q, item) => {
    if (item.trashed) return false;
    let m;
    if ((m = /^name = '(.+)' and mimeType = '(.+)' and 'root' in parents and trashed = false$/.exec(q))) {
      return item.name === m[1] && item.mimeType === m[2] && item.parents.includes("myDriveRootId001");
    }
    if ((m = /^name contains '(.+)' and trashed = false$/.exec(q))) return item.name.toLowerCase().includes(m[1].toLowerCase());
    const parents = [...q.matchAll(/'([A-Za-z0-9_-]+)' in parents/g)].map((x) => x[1]);
    return parents.some((p) => item.parents.includes(p));
  };
  const check = () => {
    if (fake.failNext) {
      const e = fake.failNext;
      fake.failNext = null;
      throw e;
    }
  };
  const files = {
    async list({ q }) {
      check();
      const out = [...items.values()].filter((it) => matches(q, it)).sort((a, b) => (a.mimeType === FOLDER) === (b.mimeType === FOLDER) ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.mimeType === FOLDER ? -1 : 1);
      return { data: { files: out.map(({ content, ...rest }) => ({ ...rest, size: sizeOf({ content, ...rest }) })) } };
    },
    async get({ fileId, alt, fields }, opts = {}) {
      check();
      const item = items.get(fileId);
      if (!item) throw notFound();
      if (alt === "media") {
        const body = Buffer.from(item.content || "");
        const range = opts.headers && opts.headers.Range;
        if (range) {
          const [, s, e] = /bytes=(\d*)-(\d*)/.exec(range);
          const start = Number(s || 0);
          const end = e ? Number(e) : body.length - 1;
          // A fetch Headers object, as the real client (gaxios 7) returns.
          return { status: 206, headers: new Headers({ "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${body.length}` }), data: Readable.from([body.subarray(start, end + 1)]) };
        }
        return { status: 200, headers: new Headers({ "content-length": String(body.length) }), data: Readable.from([body]) };
      }
      if (fields === "thumbnailLink") return { data: { thumbnailLink: item.hasThumbnail ? `https://thumbs.test/${item.id}` : "" } };
      const { content, ...rest } = item;
      return { data: { ...rest, size: sizeOf(item) } };
    },
    async export({ fileId }) {
      if (!items.get(fileId)) throw notFound();
      return { status: 200, headers: {}, data: Readable.from([Buffer.from("%PDF-exported")]) };
    },
    async create({ requestBody }) {
      check();
      const item = add({ name: requestBody.name, mimeType: requestBody.mimeType, parents: requestBody.parents || ["myDriveRootId001"] });
      return { data: { ...item } };
    },
    async update({ fileId, addParents, removeParents, requestBody = {} }) {
      check();
      const item = items.get(fileId);
      if (!item) throw notFound();
      if (requestBody.name) item.name = requestBody.name;
      if (requestBody.trashed) item.trashed = true;
      if (requestBody.folderColorRgb !== undefined) item.folderColorRgb = requestBody.folderColorRgb;
      if (addParents) item.parents = item.parents.filter((p) => !String(removeParents || "").split(",").includes(p)).concat([addParents]);
      return { data: { ...item } };
    },
  };
  return Object.assign(fake, {
    impl: {
      authUrl: (state) => `https://accounts.google.test/o/oauth2/auth?state=${state}`,
      exchangeCode: async (code) => (code === "good-code" ? { refreshToken: REFRESH, email: "owner@gmail.test" } : { refreshToken: "", email: "" }),
      revoke: async (token) => calls.revoked.push(token),
      files: (token) => {
        if (token !== REFRESH) throw new Error("wrong token");
        return files;
      },
      createUploadSession: async (token, meta) => {
        calls.sessions.push(meta);
        return `https://www.googleapis.test/upload/session/${calls.sessions.length}`;
      },
      accessToken: async () => DRIVE_TOKEN,
      thumbnail: async () => new Response(Buffer.from("PNGDATA"), { status: 200, headers: { "content-type": "image/png" } }),
    },
  });
}

module.exports = { fakeDrive, REFRESH, DRIVE_TOKEN };
