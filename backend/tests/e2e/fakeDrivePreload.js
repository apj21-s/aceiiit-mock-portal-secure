// Loaded into the throwaway e2e server (node -r): Google Drive is the in-memory fake from
// tests/helpers/fakeDrive.js, holding one open folder and one course-only folder with a real MP4.
const fs = require("fs");
const path = require("path");
const { fakeDrive } = require("../helpers/fakeDrive");
const drive = require("../../services/driveService");

const FOLDER = drive.FOLDER_MIME;
const fake = fakeDrive();
const add = (id, props) => {
  const item = fake.add(props);
  fake.items.delete(item.id);
  item.id = id;
  fake.items.set(id, item);
};
// The smallest valid one-page PDF pdf-lib can open.
const PDF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
add("rootFolderId0001", { name: drive.DEFAULT_ROOT_NAME, mimeType: FOLDER, parents: ["myDriveRootId001"] });
add("openFolderId0001", { name: "Physics", mimeType: FOLDER, parents: ["rootFolderId0001"] });
add("courseFolder0001", { name: "Class recordings", mimeType: FOLDER, parents: ["rootFolderId0001"] });
add("recordingVideo01", { name: "Class 1 - Rotational motion.mp4", mimeType: "video/mp4", parents: ["courseFolder0001"], content: fs.readFileSync(path.join(__dirname, "../fixtures/class-recording.mp4")), videoMediaMetadata: { durationMillis: "90000" } });
add("recordingNotes01", { name: "Class 1 - Notes.pdf", mimeType: "application/pdf", parents: ["courseFolder0001"], content: PDF, permissions: [{ type: "anyone" }] });
add("recordingZip0001", { name: "Class 1 - Extras.zip", mimeType: "application/zip", parents: ["courseFolder0001"], content: "PK" });
drive.setDriveImplementation(fake.impl);
