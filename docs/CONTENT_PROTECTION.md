# Paid-content protection (question-wise review)

Last updated: 21 December 2026

This document covers how the portal protects paid mock questions, answers and solutions after a test:
- what each protection does and what it can't do
- how to configure it
- how an admin handles a leak
- what data it keeps
- how to test it
- how to reuse it elsewhere

## 1. The honest baseline

A web page **cannot stop screenshots, screen recording or a phone camera**. Every browser and OS
lets users capture the screen, and there is no web API to block it. Only native apps can block
capture, and only partly:
- **Android:** `FLAG_SECURE` blocks screenshots and screen recording.
- **iOS:** it can only detect capture after the fact.

So the protection rests on three goals:

| Goal | Meaning |
|---|---|
| **Traceable** | Every screenshot, photo or printout names the account it came from. |
| **Slow to copy in bulk** | No clean print or PDF, no copy-paste, no "dump the whole paper" API call, no group sharing one login. |
| **Evidence** | Blocked attempts and unusual volumes are recorded, so an admin can act on facts. |

## 2. Leak sources and what covers them

| Leak source | Protection | What still gets through |
|---|---|---|
| Screenshot / screen recording / phone photo | Tiled watermark: name, masked email, **ID code**, date. A faint dense layer repeats the code, so a crop still carries it. Options appear in the student's own shuffled exam order, a per-session fingerprint (see §3.3). | The capture itself. A determined user can blur or crop the watermark, or photograph at an angle. |
| Print / Save as PDF of the review | Print CSS replaces the page with a notice. Ctrl/Cmd+P and Ctrl/Cmd+S are intercepted and logged. | Screenshots (see above). |
| Copy-paste of text | `user-select: none`, and copy/cut/context-menu/drag are blocked inside protected areas. Text boxes still work. | DevTools or "view source" by a technical user, and OCR of screenshots. |
| Scripted scraping of the review API | Pages capped at 12 questions, at most 30 review requests per minute, and a daily cap of 1500 questions per student. Volume is logged. | Slow scraping under the caps. It still shows up on the watch list. |
| One paid account shared by a group | Device cap: 2 signed-in devices per student. The 3rd sign-in signs the oldest out, and that screen explains why. Logins are logged with hashed device data. | Members taking turns signing in. This shows up as "many browsers" and "device-cap sign-outs" on the watch list. |
| Bookmarks: save every question, then print | Printing stays allowed for personal revision. Every printed page carries the watermark stamp plus a "Printed for … personal study only" footer. The print is logged. | The sheet itself, but it names its owner. |
| Live mock answers shared during the event | Results and review are already held until the event's `resultsAt` (`services/liveEventService.js`). | Nothing new here. |
| Question images (Cloudinary URLs) | Not covered. URLs are random but public (see §9 Roadmap). | Anyone who has an image URL. |
| Insider / admin export | Admin "Export PDF" is admin-only and audited (unchanged). | Out of scope. |

## 3. What was built

### 3.1 Browser (`backend/public/js/contentGuard.js`)

**Public API:** `window.AceIIIT.contentGuard` with `protect(root, { kind, attemptId })`,
`release()`, `onRoute(view, parts, user)` and `stampPrintSheet(docEl, count)`.

**When protection turns on:**
- **Results page:** after the first page of question-wise review loads (`mountQuestionReviewLoader` in `app.js`). The score and analysis part of the page stays unprotected until answers are on screen.
- **Bookmarks:** on `#resources/bookmarks`.
- `renderRoute` calls `onRoute`, which removes everything when the student leaves those pages.

**Watermark:**
- One fixed overlay on `<body>`, `pointer-events: none`, above modals and the image lightbox.
- It is visible only while the protected area is on screen (IntersectionObserver).
- **Two layers:**
  - a diagonal tile with `Name · ma***@domain` / `ID XXXX-XXXX · AceIIIT · date`
  - a dense micro tile of just the code at about 3% opacity. To read it on a leaked image, raise contrast or levels in any photo editor.
- **Tamper handling:** a MutationObserver plus a 2-second check rebuild the overlay if someone deletes or hides it. This is reported once per page as `watermark_tamper`. A rate cap (10 rebuilds per 5 seconds) stops a fight with an extension from freezing the page.

**Blocks** (inside the protected area, the bookmark study session and the image lightbox):
- copy, cut, context menu, drag
- Ctrl/Cmd+P and Ctrl/Cmd+S
- `@media print` notice. A separate `#app` rule is needed because of a global `#app { display: flex !important }`.
- Inputs, textareas, selects, `contenteditable` and anything marked `[data-cg-allow]` stay usable.

**Signals:**
- Types: `print_attempt`, `copy_attempt`, `context_menu`, `blocked_shortcut`, `screenshot_key` (PrintScreen, and Win/Cmd+Shift+S/3/4/5 where the browser sees them), `watermark_tamper`, `bookmark_print`.
- They are batched every 4 seconds and sent with `keepalive` when the page is hidden.

**Admins** see the watermark but keep copy and print, since they write the content.

**Device-cap notice:** when the server answers `401 SESSION_REPLACED`, `storage.js` remembers the reason, and the login screen shows it until the next sign-in.

### 3.2 Server

| Piece | File | What it does |
|---|---|---|
| Device cap | `services/sessionService.js`, `middleware/auth.js`, `models/User.js` (`activeSessions`) | Every sign-in gets a random `sid` in the JWT and on the user. Only the newest `MAX_ACTIVE_SESSIONS` are valid. `requireAuth` answers `401 SESSION_REPLACED` for an evicted device. Logout frees its slot. A password change keeps this device and drops the rest. "Sign out all" (`revokeAllSessions`) clears the list. Cookies from before this release (no `sid`) stay valid until they expire, or are upgraded when `/auth/me` renews them. |
| Review paging | `controllers/attemptController.js` (`reviewPaging`, `reviewPage`) | `limit` is clamped, not rejected, to `REVIEW_PAGE_MAX` on `/api/result/:id?includeReview=1` and `/api/analysis/:id/questions`. |
| Burst limit | `middleware/rateLimit.js` (`reviewLimiter`) | `REVIEW_PAGES_PER_MINUTE` per student, on review requests only. Answers `429 REVIEW_RATE_LIMITED`. |
| Daily cap | `services/contentGuardService.js` (`meterReviewPage`) | Questions served per student per IST day. Over the cap the answer is `429 REVIEW_DAILY_LIMIT`; score and analysis still load. Admins are not metered. |
| Options in exam order | `contentGuardService.shapeReviewItems` | See §3.3. |
| Watermark code | `contentGuardService.watermarkCodeFor` | 8 characters, `XXXX-XXXX`, from an alphabet without 0/O/1/I/L. It is an HMAC of the user id, stored on the user (unique), and created on first use. |
| Evidence store | `models/ContentGuardEvent.js` | One document per user + IST day + type + attempt, with a running count, hashed IP/UA sets and the last detail. TTL is 180 days. |
| API | `routes/contentGuardRoutes.js` | `GET /api/content-guard/context` returns the watermark details. `POST /api/content-guard/events` takes at most 20 events per batch, at most 30 batches per minute. |
| Admin API | `routes/adminRoutes.js` | `GET /api/admin/content-guard/lookup?code=` and `GET /api/admin/content-guard/watch-list?days=` |
| Account purge | `services/accountPurgeService.js` | Deletes the user's `ContentGuardEvent` records. |

### 3.3 Options in the student's exam order

When a test has **Shuffle options** turned on, each exam session already sees options in its own
seeded order. The review now shows that same order: the student sees what they saw in the exam,
and a leaked screenshot's option order matches one session. With 4 options, each question has 24
possible orders, so 3 or 4 questions in one screenshot usually single out the session.

**Questions that keep their original order:**
- the explanation or prompt names options, such as "option (B)", "(c) is correct", "answer is b" or "A and B"
- an option points at other options, such as "All of the above" or "Both A and B"

**Turn Shuffle options on for paid mocks** (Studio → Setup) to get this fingerprint. Papers without
shuffling are unchanged.

Bookmarks are unaffected: they rebuild their snapshot from server data in the original order.

### 3.4 Admin: Studio → Content protection

- **Find who leaked a screenshot:**
  1. Type the code from after "ID" in the watermark. Case and spaces don't matter.
  2. You get the account, its signed-in devices, 30 days of signals, and the actions below.
- **Actions** (lookup card and each watch-list row):
  - **Sign out all devices.**
  - **Revoke access** (asks for a reason, kept in the audit log). It switches off every active paid entitlement and verified payment for the student, across all seasons. That's the same reach as Payments → Revoke, but it remembers exactly which records it switched off.
    - The student can still sign in and see scores and free tests.
    - Paid mocks, paid practice and question review answer `402`, with the message "Your paid access is paused after a content review … write to support@aceiiit.in" (`accessPaused: true`) instead of "buy Test Series".
    - Every page shows the student a red "paid access paused" banner, and locked mocks say "Paid access paused" with no Buy button.
    - The student is emailed the reason and told to appeal by replying or writing to support@aceiiit.in. If the email fails, the action still stands and Studio says "Email not sent", so write to them by hand.
    - The row then shows an **Access revoked** badge; hover it to see the reason.
    - A student with no active paid access (for example, already revoked from Payments) can't be revoked here (`409 NOTHING_TO_REVOKE`). Otherwise Restore would have nothing to bring back.
  - **Restore access** switches back on exactly those records, and nothing that was revoked another way (for example, a refund). The student is emailed that access is back.
  - Both actions are recorded as `USER_ACCESS_REVOKED` / `USER_ACCESS_GRANTED`.
  - API: `POST /api/admin/content-guard/users/:id/revoke-access` with body `{ reason }`, and `POST …/restore-access`. Admin accounts can't be revoked.
- **Watch list** (1, 7, 30 or 90 days): accounts scored by:
  - print, screenshot-key and tamper attempts
  - device-cap sign-outs
  - daily review volume ≥ `REVIEW_FLAG_QUESTIONS`
  - browsers in 30 days ≥ `DEVICE_FLAG_COUNT`

  Each row lists the reasons. These are **signals, not proof**: shared family laptops, a new phone and a habit of pressing Ctrl+P all happen innocently.

### 3.5 Terms and privacy

- `public/terms.html`: new "Paid questions and solutions" section and a device-limit sentence.
- `public/privacy.html`: new "Paid-content protection" bullet (watermark, signals, device list with hashed IP/UA, 180-day retention).
- **Owner: review this wording before merging.** It is a policy statement, including "end paid access without a refund".

### 3.6 Class recordings and course notes

| Leak | What covers it |
|---|---|
| Opening them without paying | `courseAccessService` is asked on every listing, search, thumbnail and byte. Paused access (3.4) closes them too. |
| Copying the video file | A play id is needed for every byte, only the newest one works, and only in the player. Files come 8 MB at a time (iPhone, iPad and Mac Safari need longer answers; those check the sign-in, access and play id again every 8 MB while sending), paced to about 4 times watching speed (never below 0.8 MB/s, so skipping around stays smooth), with `COURSE_VIDEOS_PER_DAY` different recordings a day (`recordingPlayService`). |
| Copying it from R2 (when switched on) | The bucket is private. The Worker (`video-worker/`) asks the portal before every piece, with the same checks and speed limit, and sends nothing without a yes. The address also needs a cookie only the browser that pressed play has. In a long iPhone answer the checks come every 24 MB from the fifth piece on (every 45 MB for files near 2 GB). The portal itself no longer sends class videos to students. |
| Sharing a login | One recording plays on one device at a time, on top of the device cap. |
| Screen recording | The name, masked email and ID code move over the video every 20 seconds, on top of the page watermark (the full tile shows in fullscreen, where the page watermark can't) (`public/js/recordingPlayer.js`). Removing them pauses the video, and the third time stops it. |
| Forwarding notes | The server writes the name, masked email and ID code into every PDF page before sending it (`pdfStampService`). A PDF that can't be stamped isn't sent. |
| A public Google Drive link | Studio warns about it. The portal can't block it. |

**What this can't do:** a screen recorder or a phone camera still works, and a determined developer
could save the video slowly, or remove a stamp from a PDF. Blocking screen recording needs a paid
video host with DRM.

New signals: `recording_play` (opened), `recording_limited` (daily limit, or loading faster than
watching), and `watermark_tamper` with detail "class recording".

## 4. Configuration

All are optional environment variables, also listed in `DEPLOYMENT.md` and `backend/.env.example`.

| Variable | Default | Effect |
|---|---|---|
| `MAX_ACTIVE_SESSIONS` | 2 | Devices per student. `0` = no cap. |
| `ADMIN_MAX_ACTIVE_SESSIONS` | 10 | Devices per admin. |
| `REVIEW_PAGE_MAX` | 12 | Questions per review request. The frontend asks for 12. |
| `REVIEW_PAGES_PER_MINUTE` | 30 | Review requests per student per minute. |
| `REVIEW_DAILY_QUESTION_CAP` | 1500 | Review questions per student per IST day. `0` = no cap. |
| `REVIEW_FLAG_QUESTIONS` | 600 | Daily review volume that flags a student on the watch list. |
| `DEVICE_FLAG_COUNT` | 4 | Browsers signing in within 30 days that flags a student. |
| `COURSE_VIDEOS_PER_DAY` | 6 | Different class recordings per student per IST day. `0` = no cap. |
| `REVIEW_WATERMARK` | on | `off` hides the watermark, on class recordings too (PDF stamps stay). Blocks and limits stay. |

**Tuning advice:**
- If students complain about being signed out, raise `MAX_ACTIVE_SESSIONS` to 3 before turning the cap off.
- A full UGEE mock is about 90 questions. 1500 a day is about 16 complete reviews, far above normal study.

## 5. Leak response playbook

1. **Collect the leak.** Save the screenshot, PDF or link, and note where it was found (group name, date).
2. **Read the code.** Look for `ID XXXX-XXXX` in the diagonal text. If it was cropped:
   1. Open the image in any editor and push contrast or levels hard. The faint micro layer repeats the code across the whole page.
   2. Failing that, match the option order of 3 or 4 questions against the attempts of that paper (shuffled papers only).
3. **Look it up.** Go to Studio → Content protection, find the account and check its signals (print or screenshot attempts, many browsers, evictions).
4. **Act, proportionally.**
   1. **First case:** Sign out all devices, then email the student quoting the terms. Give them a chance to respond.
   2. **Confirmed sharing, or a repeat:** use **Revoke access** with a clear reason. The student sees the reason in the email, so write it for them. **Restore access** undoes it exactly, for example after an appeal (they reply to that email) or a fixed-term penalty.
   3. **Commercial resale:** revoke, and consider disabling the account. Get legal advice before any refund decision.
   4. Record the decision; revoke and restore are audit-logged with the reason.
5. **Take it down.** Report the post to the platform (Telegram, Drive and YouTube all have copyright reporting). Keep a copy of the evidence.
6. **Reduce the damage.** For a widely leaked paper, swap questions from the bank before the next cohort takes it.

### Reading experience safeguards

- **Tab return:** the results page used to redraw itself whenever the tab regained focus. While the question review is open it now leaves the page alone, so the student keeps their place.
- **Other redraws** (such as an early click while the page loads, or a name change in another tab): the review reopens the same pages and scrolls back to where the student was.
- Both are covered by the e2e test.

## 6. Data and privacy

**What is stored:**
- on the user: the watermark code and the list of signed-in devices, each with a browser/OS label and 16-hex-char HMAC hashes of IP and user agent
- on the user, for course students: the recording playing now and which recordings were opened today
- per day: counters of review volume and blocked actions (`ContentGuardEvent`)

**What is never stored:** raw IPs, raw user agents or screenshots.

**Retention:** 180 days (TTL index). Records are removed when the account is purged.

**What never reaches the browser:** the device list and the code are kept out of `/auth/me` (`User.toJSON`). The code reaches the student's browser only through `/api/content-guard/context`, so it can be drawn in the watermark.

## 7. Tests

- **`backend/tests/features/content-guard.test.js`** (Jest, 12 tests):
  - device cap, logout freeing a slot, cap off, password change
  - no leakage of the device list or code
  - page clamp, daily cap, admin exemption
  - exam-order options, with letter-referencing explanations kept in place
  - code lookup, signals, watch list
- **`backend/tests/e2e/content-guard.e2e.js`** (Puppeteer + system Chrome, part of `npm run test:e2e`):
  - watermark appears only after the review opens and names the student
  - copy and right-click are blocked, text boxes are not
  - print notice, Ctrl+P
  - delete or hide → rebuilt and reported
  - off-screen page stays responsive
  - leaving the page lifts everything
  - signals stored
  - bookmark print sheet stamped and still printable
  - Studio lookup survives re-renders
  - watch list
  - 3rd sign-in → notice on the evicted browser

  Screenshots are saved to `node_modules/.cache/e2e-shots/content-guard/`.

**Run:**
```
cd backend
npx jest tests/features/content-guard.test.js
node tests/e2e/content-guard.e2e.js
```

## 8. Further uses (reusing the pieces)

- **Other paid pages.** `contentGuard.protect(rootEl, { kind: "…" })` works on any page.
  - Candidates: the planned PYQ Lab solutions, study-material previews, mentor answers quoting paid questions.
  - Add the page's view to `onRoute` so protection lifts when the student leaves.
- **Proving ownership.** The watermark code ties any leaked capture to an account. That evidence supports a takedown notice or a terms-based suspension.
- **Paid-tier enforcement.** The device cap also stops "one subscription, five students" for future paid products, with no extra work.
- **Abuse analytics.**
  - `ContentGuardEvent` gives per-day counts per student. Review volume is also a useful *engagement* signal: who actually studies their solutions.
  - Aggregate it in Studio → Analytics later.
- **Refund and dispute checks.** Before approving a refund, the watch list shows whether the account bulk-reviewed or printed everything first.
- **Exam integrity.** The same `#app` print fix now also blocks printing during exams. Before this, `body.exam-integrity-active *` lost to the global `#app` rule, so exams could be printed.

## 9. Roadmap (not built here)

Ordered by value for effort:

1. **Authenticated question images.** Upload paid images to Cloudinary as `type: "authenticated"` and serve short-lived signed URLs from the review API, or proxy them. Today, image URLs are public to anyone who has them. This needs a migration of existing images.
2. **Question variants per paper.** Keep 2 or 3 variants (numbers or options changed) of each paid question and deal them per session. A leaked set then fits only some students, and the variant itself identifies the leaker.
3. **Android app or TWA with `FLAG_SECURE`.** This is the only real screenshot block, and only on Android. iOS can only detect capture.
4. **Release solutions after a mock's window closes for everyone**, not only for live events. A paper-level "solutions open at" date would stop early takers feeding answers to later ones.
5. **Leak monitoring.** A weekly search of Telegram, Drive and YouTube for "AceIIIT mock" and paper titles. Keep a takedown template ready.
6. **Studio toggles** for the settings in §4, so changes don't need a redeploy.
7. **Hidden text canaries.** Per-user zero-width characters or wording variants in text. Skipped for now because they can break KaTeX, and copying is blocked anyway.

## 10. Known limits

- A technical user with DevTools can read the review JSON for pages they are entitled to, within the caps. That is inherent to showing content in a browser.
- `screenshot_key` only fires where the browser receives the key: PrintScreen on Windows and Linux, and some shortcuts. OS tools and phone cameras are invisible to it.
- The watermark can be cropped or edited out of an image. The micro layer and option order make that harder, not impossible.
- Blocking print or copy can annoy honest students. Bookmarks printing is kept as the sanctioned way to get paper copies.
