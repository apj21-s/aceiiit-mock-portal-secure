const { PDFDocument, StandardFonts, degrees, rgb } = require("pdf-lib");

const { guardContext } = require("./contentGuardService");

// Course notes: every page of a PDF a student opens carries their name, masked email and ID
// code, drawn into the file itself, so a saved or forwarded copy still says whose it is (look
// the code up in Studio → Content protection). A PDF that can't be stamped isn't sent.

const MAX_BYTES = 30 * 1024 * 1024; // the whole file is held in memory while it's stamped
const MAX_CONCURRENT = 2;

class StampError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

let running = 0;
const waiting = [];

async function withSlot(fn) {
  if (running >= MAX_CONCURRENT) await new Promise((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

async function readAll(stream) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_BYTES) {
      stream.destroy();
      throw new StampError(413, "NOTES_TOO_LARGE", "These notes are too large to open here (over 30 MB). Ask your instructor for a smaller PDF.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The built-in PDF fonts only cover Latin letters; the email and code always identify. */
function latin(text) {
  return String(text || "").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim();
}

async function stamp(bytes, who) {
  let pdf;
  try {
    pdf = await PDFDocument.load(bytes);
  } catch (_err) {
    throw new StampError(422, "NOTES_UNREADABLE", "These notes can't be opened here (the PDF is locked or damaged). Ask your instructor to upload it again without a password.");
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const owner = [latin(who.name), latin(who.email)].filter(Boolean).join("  ");
  const code = `ID ${who.code}  AceIIIT`;
  const grey = rgb(0.45, 0.45, 0.48);
  pdf.getPages().forEach((page) => {
    const { x, y, width, height } = page.getCropBox();
    const size = Math.max(9, Math.min(width, height) / 38);
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 2; col += 1) {
        const at = { x: x + width * (0.06 + col * 0.48), y: y + height * (0.06 + row * 0.25) };
        page.drawText(owner, { ...at, size, font, color: grey, opacity: 0.2, rotate: degrees(24) });
        page.drawText(code, { x: at.x + size * 0.5, y: at.y - size * 1.2, size, font, color: grey, opacity: 0.2, rotate: degrees(24) });
      }
    }
    page.drawText(`${owner}  ${code}  For personal study only`, { x: x + 12, y: y + 8, size: 7, font, color: grey, opacity: 0.8 });
  });
  pdf.setKeywords([who.code]);
  return Buffer.from(await pdf.save());
}

/** The stamped bytes of a PDF stream for this student. */
async function stampForStudent(stream, auth) {
  const who = await guardContext(auth);
  if (!who.code) {
    stream.destroy();
    throw new StampError(503, "NOTES_UNAVAILABLE", "These notes can't be opened right now. Try again in a moment.");
  }
  return withSlot(async () => stamp(await readAll(stream), who));
}

module.exports = { stampForStudent, MAX_STAMP_BYTES: MAX_BYTES };
