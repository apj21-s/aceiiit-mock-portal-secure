# Legal review: Terms of Service and Privacy Policy (paid-content protection)

Last updated: 21 December 2026

> **This is not legal advice.** It is a researched draft and a list of gaps, prepared to help the owner brief a lawyer. Have a qualified Indian lawyer (data protection plus consumer law) review `backend/public/terms.html`, `backend/public/privacy.html` and this document before publishing. Laws and their commencement dates were checked on 21 December 2026 against the sources listed in section 7. Where only a secondary source was available, this is marked.

Files changed in this pass:
- `backend/public/terms.html`
- `backend/public/privacy.html`
- `docs/LEGAL_REVIEW.md` (this file)

No `.js`, `.css` or backend code was changed. Every unknown fact is a highlighted `[OWNER: ...]` placeholder (`<mark>` element, visible yellow on the page). **Do not publish with placeholders showing.**

---


> **Status (21 December 2026):** the owner chose short, plain pages for now. The live `terms.html` and `privacy.html` are the short versions: operator "AceIIIT, Hyderabad", contact support@aceiiit.in, not affiliated with IIIT Hyderabad, sharing paid content can remove access with an email appeal, Indian law with Hyderabad courts. The fuller drafts this review describes are in commit `acd8603`. Use them when the business grows or a lawyer reviews it. The under-18 items (section 3) apply from 13 May 2027.

## 1. Where the law stands on 21 December 2026

| Law | Status today | What it means for us |
|---|---|---|
| **Digital Personal Data Protection Act, 2023 (DPDP Act)** | Phased in by G.S.R. 843(E), 13 Nov 2025. Board provisions (ss. 18-26 etc.) in force since 13 Nov 2025. Consent Manager provisions (s. 6(9), s. 27(1)(d)) since 13 Nov 2026. **Core duties (ss. 3-17, incl. notice, consent, children, rights, breach, s. 44(2)) start 13 May 2027.** | Not yet enforceable against us, but only about 5 months away. The children's rules (s. 9) are the hardest to build for, so start now. |
| **DPDP Rules, 2025** (G.S.R. 846(E), 13 Nov 2025) | Rule 1(2): Rules 1, 2, 17-21 in force on publication. Rule 1(3): Rule 4 after one year. **Rule 1(4): Rules 3, 5-16, 22, 23 after eighteen months (13 May 2027).** | Notice contents (R.3), security and log retention (R.6), breach (R.7), retention (R.8), contact person (R.9), children (R.10, R.12 + Fourth Schedule), rights (R.14). |
| **DPDP (Removal of Difficulties) Order, 2026** (S.O. 5458(E), reported dated 5 Oct 2026) | In force | Reported as a wording fix to s. 9(1) ("of a person with disability"). It does not change the children's rules for us. *Secondary source only (S.S. Rana); check the Gazette text.* |
| **IT Act s. 43A + SPDI Rules, 2011** | **Still in force.** s. 44(2) of the DPDP Act, which omits s. 43A, is in the 18-month tranche (13 May 2027). | Until then: published privacy policy (R.4), consent for "sensitive personal data" such as passwords (R.5), **Grievance Officer name and contact on the website, grievances resolved within one month (R.5(9))**. |
| **Consumer Protection Act, 2019 + E-Commerce Rules, 2020** | In force | Mandatory disclosures (legal name, address, customer-care and grievance-officer contacts), grievance timelines, unfair-contract and unfair-trade-practice controls. |
| **Copyright Act, 1957 + Copyright Rules, 2013** | In force | Basis for ownership, the student licence, and takedown notices. |
| **IT (Intermediary Guidelines) Rules, 2021** | In force | **Likely not applicable.** The portal publishes its own content; students don't post content for other users. Revisit if forums, comments or user uploads visible to others are added. (Not researched in depth.) |
| **Indian Contract Act, 1872, s. 11** | In force | A minor can't make a binding contract (*Mohori Bibee v Dharmodas Ghose*, 1903). Terms and purchases for under-18s need a parent or guardian. |

**Penalties under the DPDP Act Schedule** (TRAI copy of the Act): up to Rs 250 crore for failing to take reasonable security safeguards; up to Rs 200 crore for failing to notify a breach; **up to Rs 200 crore for breach of the children's obligations in s. 9**; up to Rs 50 crore for any other breach.

---

## 2. What changed, section by section

### 2.1 `terms.html`

| Section | Change | Legal basis |
|---|---|---|
| **Who we are** (new) | Legal name, address, customer-care email and phone (placeholders). A statement that we are independent of IIIT Hyderabad (owner to confirm). A statement that mock results don't predict UGEE results. | E-Commerce Rules r. 4(2): legal name, principal geographic address, website, customer-care and grievance-officer contacts must be "displayed prominently". The no-affiliation and no-guarantee wording lowers the risk of a misleading-advertisement claim (CPA s. 2(28), s. 2(47)). |
| **Agreeing to these terms** (new) | Acceptance. **Under-18s: a parent or guardian agrees for them and buys or approves paid series.** | Contract Act s. 11 (a minor lacks capacity). DPDP s. 9(1): verifiable parental consent from 13 May 2027. |
| **Your account** | Device limit stated exactly: 2 devices; the 3rd sign-in signs out the oldest and that screen says why. True-name requirement, because the name is in the watermark. | Transparency. Matches `MAX_ACTIVE_SESSIONS` default 2 in `services/sessionService.js`. If the env var changes, update the page. |
| **Our content and what you may do with it** (new) | Ownership under the Copyright Act. A personal, non-exclusive, non-transferable licence while access lasts. Clear "may" and "may not" lists: no sharing, no watermark removal, no scraping, no AI training, no account sharing. Personal notes and Bookmark printing are allowed. | Copyright Act s. 14 (exclusive rights: reproduce, issue copies, communicate to the public), s. 30 (licences), s. 51 (infringement). s. 52(1)(a)(i) allows fair dealing "for private or personal use, including research", so the terms target **sharing**, not personal study copies. |
| **How we protect paid content** (new) | Watermark contents, print/copy blocking, Bookmark printing allowed, what is recorded. Signals are reviewed by a person; nothing is decided automatically. | Transparency. DPDP s. 5 + R.3 (notice). |
| **If paid content from your account is shared** (replaces "may suspend … without a refund") | A 7-step fair process: (1) check the evidence; (2) optional urgent sign-out or pause, **max 14 days**; (3) notice by email, also to the parent of an under-18, and **7 days to reply**; (4) a reasoned, **graded** decision (warning; end access for the affected series; close the account for resale or wide sharing); (5) no refund only for a **clear** breach; (6) restore access plus lost days if wrong; (7) **appeal within 15 days** to the Grievance Officer, a different reviewer, a reply within 30 days. Plus takedown and legal action, and a statement that consumer rights are not affected. | CPA s. 2(46) "unfair contract": (ii) a penalty "wholly disproportionate" to the loss; (iv) unilateral termination "without reasonable cause"; (vi) unreasonable conditions. State and National Commissions can declare such terms void (s. 49(2), s. 59(2)). The old blanket "suspend … without a refund", with no process, was exposed under (ii), (iv) and (vi). A graded response with notice and appeal is the standard way to make it defensible. |
| **Fair use of exams** | Unchanged. | n/a |
| **Paid access** | Bought on www.aceiiit.in; price and season shown before paying; UPI with verification. Refund policy linked (`https://www.aceiiit.in/refund`, existing page) and summarised accurately. **New (owner to confirm): a pro-rata refund if we cancel or stop a series for reasons that aren't the student's fault.** Payment reversal clause kept. | E-Commerce Rules r. 4(10) (refunds within a reasonable time). r. 7(1)(a),(c) for inventory e-commerce (return/refund info, payment methods). r. 7(4): an inventory e-commerce entity can't refuse a refund or discontinue services where they are deficient or not as advertised. A strict no-refund policy cannot override that. |
| **Results and interpretations** | Adds that Mentor replies are guidance and can be wrong. | Misleading-claim risk. |
| **Availability** | Adds a fresh attempt where we can, if our fault blocks a paid mock. | Lowers the risk of a "deficiency in service" claim (CPA s. 2(11)). |
| **Our responsibility to you** (new) | Reasonable care. No liability for unforeseeable loss or events beyond control. A cap at the amount paid for the series. A carve-out: no limit where the law doesn't allow one (consumer rights, fraud, wilful default). | A blanket exclusion risks s. 2(46)(vi). A cap tied to the fee, with a statutory carve-out, is the usual approach. Indian consumer fora can still award compensation beyond contract terms. The carve-out keeps the clause from being misleading. |
| **Closing your account** (new) | Self-delete. We suspend or close only for a clear breach, following the process, or where the law requires. | s. 2(46)(iv) (no termination without reasonable cause). |
| **Changes to these terms** (new) | 7 days' notice of important changes. Already-bought access is not taken away. | s. 2(46)(vi). Unilateral variation without notice is a common unfair-term finding. |
| **Law and disputes** (new) | Indian law. Courts at the owner's city (placeholder). **An explicit right to file in the Consumer Commission where the consumer lives or works, and e-Daakhil and National Consumer Helpline 1915.** | CPA s. 34(2)(d): a complaint can be filed where the complainant resides or personally works for gain. A contract can't oust this. A forum clause without this carve-out would be misleading. |
| **Grievance Officer and contact** (new) | Name, designation, email, phone, address (placeholders). Acknowledge in 48 hours, resolve within one month. | E-Commerce Rules r. 4(4) (appoint and display name, contact, designation) and r. 4(5) (acknowledge in 48 hours, redress in one month). SPDI R.5(9) (one month). |

### 2.2 `privacy.html`

| Section | Change | Legal basis |
|---|---|---|
| **Who we are** (new) | Legal name and address of the Data Fiduciary. Data protection contact person and email (placeholders). | DPDP s. 8(9) + R.9: publish the business contact of the DPO, or of "a person who is able to answer" questions. A DPO is mandatory only for Significant Data Fiduciaries (s. 10), so a named contact person is enough. SPDI R.4. |
| **What we collect** | Paid-content bullet shortened to a pointer. | n/a |
| **Paid-content protection** (new section, `#paid-content-protection`) | Itemised: watermark (with the example mask format; the code is a one-way function of the account ID); the blocked-action types recorded, with count per day, test, short detail and hashed IP/UA; review volume per day; signed-in devices (label, time, hashed IP/UA, explained in plain words); the device limit; access decisions (date, reason, records changed). Purpose limitation (no ads, marketing or grading). Who sees it (admins: code lookup, devices, watch list). Human review. Retention (180 days for events; the code, device list and decisions for the life of the account). **Placeholder for the decision on under-18s.** | DPDP R.3(b): "an itemised description of such personal data" and "the specified purpose". s. 6(1): consent limited to the specified purpose. s. 8(7): erase when the purpose is served. Matches `models/ContentGuardEvent.js` (TTL 180 days, `ipHashes`/`uaHashes`/`detail`), `models/User.js` (`activeSessions`, `watermarkCode`, `accessRevocation`) and `services/accountPurgeService.js`. |
| **Children and parents** (new) | Under-18s need a parent or guardian to agree. **Placeholder for the parental-consent step.** No advertising, no targeted ads, no sale. Parents can exercise rights. | DPDP s. 9(1), s. 9(3), s. 2(j)(i) (for a child, the Data Principal includes the parent). R.10. |
| **How we use your data** | Rewritten as purpose per data category. Explicit "no advertising, no marketing profiles". | R.3(b)(ii) (specified purposes). SPDI R.4(iii). |
| **Sharing** | Adds that processors may only use data to serve us, that **some process data outside India**, and that legal-requirement and legal-claim disclosures happen. Takedown notices carry post details, not account details. | DPDP s. 8(2) (processor under contract). s. 16 (cross-border transfer allowed unless restricted by notification; disclose anyway). s. 17(1)(a) (enforcing legal rights). The owner should confirm provider regions. |
| **Security, and what happens if something goes wrong** (new) | Salted hashes, encrypted tokens, hashed IP/UA, logged admin actions. A breach-notice promise to users and to the Board. | DPDP s. 8(5), s. 8(6). R.6 (safeguards). R.7 (tell users "without delay"; tell the Board without delay, with a detailed report within 72 hours). SPDI R.8. Matches `utils/crypto.js` (AES-256-GCM). |
| **Retention** | Adds the 180-day signal retention and that the purge deletes the code, device list and signals. **Placeholder about the one-year log rule from 13 May 2027.** | DPDP s. 8(7), R.8(3) (see open item O-9). |
| **Your choices and rights** | Adds: access (download; protection records on request by email); correction; withdrawal of consent (as easy as giving it); **nomination**; complaint to the Grievance Officer, then the Data Protection Board. A 48-hour acknowledgement and 30-day answer. | DPDP ss. 11 (access), 12 (correction/erasure), 13 (grievance; must be used before going to the Board, s. 13(3)), 14 (nominate). s. 6(4)-(6) (withdrawal). R.14(1) (publish the means and identifiers needed). R.14(3) (publish a response period of **no more than 90 days**; we commit to 30). R.3(c) (link for withdrawal, rights and complaints to the Board). |
| **Contact and Grievance Officer** | Support email, data protection contact, Grievance Officer (name, designation, email, phone), postal address. | SPDI R.5(9). DPDP s. 8(9)/(10), R.9. E-Commerce r. 4(4). |
| **Google user data sections** | **Unchanged (byte-identical)**, as the Google API Services User Data Policy and Limited Use disclosures require. | n/a |

---

## 3. Children's data: the critical issue

### 3.1 What the law says

- **s. 2(f):** a "child" is anyone under 18. Most UGEE aspirants on the portal are 16-18, so a large share of users are children in law.
- **s. 9(1):** before processing **any** personal data of a child, get **verifiable consent of the parent** "in such manner as may be prescribed". This covers the whole account (name, email, attempts, Mentor chat), not just the protection signals.
- **s. 9(2):** no processing "likely to cause any detrimental effect on the well-being of a child".
- **s. 9(3):** "A Data Fiduciary shall not undertake **tracking or behavioural monitoring of children** or targeted advertising directed at children." This is a **prohibition, not a consent rule**. Parental consent does not unlock it. Only an exemption does.
- **s. 9(4):** exemptions from (1) and (3) only for classes or purposes prescribed in the Rules. s. 9(5) allows a notified age threshold for "verifiably safe" fiduciaries. That needs a government notification for a specific fiduciary, which is not realistic for us.
- **Rule 10:** take "appropriate technical and organisational measures" so the parent's verifiable consent is obtained **before** processing. Use due diligence that the person claiming to be the parent is an identifiable adult, by reference to (a) reliable identity and age details already held, or (b) identity and age details voluntarily provided **(i) by the individual** or (ii) via a virtual token from an authorised entity (e.g. DigiLocker). Illustrations 1-4 assume consent is taken **before the child's account is created**.
- **Rule 12 + Fourth Schedule:**
  - **Part A, item 3:** an "educational institution" ("an institution of learning that imparts education, including vocational education") is exempt from s. 9(1) and (3) only where "processing is restricted to tracking and behavioural monitoring (a) for the educational activities of such institution; or (b) in the interests of safety of children enrolled with such institution."
  - **Part B, item 6:** processing to confirm that a user is not a child, and for Rule 10 due diligence, is exempt. **This lets us ask for age at sign-up without parental consent first.**
- **s. 17(1):** Chapter II (which includes s. 9) does not apply where (a) "processing … is necessary for enforcing any legal right or claim", or (c) it is "in the interest of prevention, detection, investigation or prosecution of any offence or contravention of any law". Wilful copyright infringement is an offence under Copyright Act s. 63.
- **Commencement:** all of this applies from **13 May 2027**. Penalty for breach of s. 9: up to **Rs 200 crore**.

### 3.2 Is our content protection "tracking or behavioural monitoring"?

The Act does not define the phrase. Taken element by element:

| Element | Data kept about the child? | Risk of being "tracking / behavioural monitoring" | Why |
|---|---|---|---|
| Visible watermark (name, masked email, code, date) | Only the code (derived from the user ID) | **Low** | Shows the child their own data. It records nothing about behaviour. It is like a name on an exam paper. |
| Code lookup after a leak | Reads the code-to-account mapping | **Low** | Triggered by a specific leak; it is processing "necessary for enforcing a legal right" (s. 17(1)(a)). |
| Print/copy/right-click blocking | None (if not logged) | **Low** | A client-side control with no data stored. |
| Device cap (2 sessions) | Session IDs + labels | **Low-medium** | Session management for security and licence enforcement. Comparable to "log out other devices" on every streaming service. Adding IP/UA hashes moves it towards fingerprinting. |
| Rate limits, daily cap | Per-day counter | **Low-medium** | A security control. Risk grows with retention: 180 days of daily counts is a behavioural history. |
| **Blocked-action logs** (print, copy, screenshot key, tamper), with hashed IP/UA, 180 days | Yes | **High** | Systematic recording of a child's in-page behaviour, kept over time. |
| **Daily review-volume history** (180 days) | Yes | **High** | A time series of study behaviour per child. |
| **Login events + browsers-in-30-days + watch-list scoring** | Yes | **High** | Scoring accounts by behaviour patterns across devices and days is close to the plain meaning of "behavioural monitoring". |
| Existing **exam integrity** telemetry (tab leaves, full screen, copy/paste) | Yes | **Medium-high** | Behavioural monitoring, but closely tied to an educational activity (exam fairness). The Part A argument is strongest here *if* we count as an educational institution. |

**Do the exemptions save the high-risk elements?**
- **Educational institution (Part A, item 3):** weak. Whether an online test-prep business is an "institution of learning that imparts education" is untested. Coaching bodies are arguably within the plain words, but regulators may read "institution" as schools, colleges and recognised bodies. Even if it applies, the condition limits it to monitoring "for the educational activities of such institution" or child safety. **Anti-piracy is commercial IP protection, not an educational activity.** Do not rely on it for content-protection signals. It may support exam integrity telemetry.
- **s. 17(1)(a) (enforcing a legal right or claim):** strong for **reactive** processing: looking up the account behind a specific leaked screenshot and preserving evidence for that case. Weak for **proactive, blanket** collection from every child in case a leak happens; "necessary" will be read strictly.
- **s. 17(1)(c) (prevention or detection of an offence):** arguable for proactive measures because it says "prevention". But it is untested, the Board may read it as aimed at law enforcement, and relying on it to monitor all minors is aggressive.

**Conclusion:** keep the watermark, the blocks, the device cap and the post-leak lookup for minors. **Stop the persistent behavioural signals (event logs, volume history, login/browser history, watch-list scoring) for under-18 accounts by 13 May 2027**, unless a lawyer signs off on an s. 17 basis. Regardless of signals, **every under-18 account needs verifiable parental consent before the account is created** (s. 9(1) + R.10).

### 3.3 Recommended path (code and flow)

**Step 1: age declaration at sign-up (now; allowed under Fourth Schedule Part B, item 6)**
- Signup form (`public/js/app.js` signup view; auth controller and `models/User.js`): add date of birth (or year and month) and a mandatory, **unticked** "I agree to the Terms and Privacy Policy" checkbox.
- Store `dob` (or `isMinor` + `ageDeclaredAt`) and `consent: { termsVersion, privacyVersion, acceptedAt, method }`. Under DPDP s. 6(10), the fiduciary must prove consent was given, so record it.
- For Google and Apple sign-in, ask for date of birth on first sign-in before the account is activated.

**Step 2: parental consent for under-18s (build before 13 May 2027)**
- If the user is under 18, create a `pending` account holding only what's needed to reach the parent (child email, parent email). Part B item 6 covers this due-diligence processing. Don't create attempts, Mentor data and so on until consent is given.
- Email the parent a one-time link (reuse `models/AuthToken.js`). The parent page shows the full notice (R.3), asks for the parent's name, a declaration that they are the parent or guardian and are 18 or over, and their year of birth. **R.10(1)(b)(i) allows details "voluntarily provided … by the individual"**, so self-declaration is a permitted reference point. Optionally offer DigiLocker age verification (R.10(1)(b)(ii)) for stronger assurance.
- Store `guardian: { name, email, declaredAdult: true, method: "self-declared" | "digilocker", consentAt, noticeVersion }`. Send copies of decisions (suspensions, breach notices) to this email.
- Let the parent withdraw consent from the same link (R.3(c)(i): withdrawal as easy as giving).
- Lawyer to confirm whether self-declaration plus email control is enough "due diligence" for our risk level, or whether DigiLocker should be mandatory.
- Transition: existing under-18 users need the same parental consent before 13 May 2027. Plan an in-app prompt plus email campaign from early 2027.

**Step 3: content protection for under-18 accounts (by 13 May 2027)**
- `services/contentGuardService.js`:
  - `recordEvent` / `recordClientEvents`: skip persistence when the user is a minor, except a **per-day counter with a 2-day TTL** used only to enforce `REVIEW_DAILY_QUESTION_CAP` (security limit, not history).
  - Watch list: exclude minors.
  - `lookupByCode`: keep, as post-leak enforcement under s. 17(1)(a).
- `services/sessionService.js`: for minors, keep `sid`, `createdAt` and the device label (needed for the cap and the "signed-in devices" UI), but **don't store `ipHash`/`uaHash`** and don't write the `login` event.
- `public/js/contentGuard.js`: no change needed. Blocks and the watermark stay; events are simply dropped server-side. Optionally don't send them at all for minors.
- Exam integrity (`IntegrityEvent`): get a lawyer's view on the educational-activity argument. A conservative option is to keep in-exam enforcement (strict-mode auto-submit) but shorten retention of minors' integrity events to the result-finalisation window.
- When a user turns 18 (from the stored DOB), switch to adult handling automatically.
- Update `privacy.html` "Paid-content protection" (the placeholder) to say exactly what is and isn't recorded for under-18s.

**Alternative (simpler, more restrictive):** make the paid tier 18+ only, or require that the parent is the account holder. This is not practical for a UGEE audience; not recommended.

---

## 4. Implementation changes recommended for compliance

| # | Where | Current behaviour | Change | Why |
|---|---|---|---|---|
| I-1 | Signup (`public/js/app.js`, auth controller, `models/User.js`) | No age capture. No explicit terms acceptance; links only in the footer. | Age declaration, an unticked consent checkbox, a stored consent record (version + time), and the parental flow (section 3.3). | DPDP ss. 6, 9(1), R.10. Contract Act s. 11. |
| I-2 | `services/contentGuardService.js`, `services/sessionService.js` | Signals, login events and hashed IP/UA are stored for every student, including minors. | Section 3.3, step 3. | DPDP s. 9(3). |
| I-3 | `contentGuardService.revokeAccess` | Revokes **all** active entitlements and verified payments in every season. **Sends no email** ("No emails are sent"). | (a) Email the student, and the guardian if a minor, with the reason, the evidence summary, a 7-day reply deadline and the appeal route. (b) Allow revoking **only the affected season**, matching the terms ("the affected test series"). (c) Add a `pause` state with `pausedUntil` (max 14 days) distinct from a final decision, and remind the admin before it lapses. (d) Record the student's reply and the appeal outcome in the audit log. | Terms process. CPA s. 2(46)(ii),(iv). |
| I-4 | `controllers/attemptController.js` `REVIEW_LOCKED` | A revoked student sees "Question review for this paid paper needs an active Pro Test Series." | If `accessRevocation` is set, show "Paid access on this account is paused or ended after a content-sharing review. Check your email or contact support@aceiiit.in." | A misleading message to a paying customer risks an unfair trade practice claim (s. 2(47)). |
| I-5 | `controllers/accountController.js` `exportMyData` | The export omits `watermarkCode`, `activeSessions`, `ContentGuardEvent` and `accessRevocation`. | Add them, or keep the manual email route the privacy page now promises. | DPDP s. 11 (right to a summary of the data processed). |
| I-6 | `models/ContentGuardEvent.js` TTL (180 days), `services/accountPurgeService.js` | Signals are deleted at 180 days. Purge deletes everything 30 days after account deletion. | Before 13 May 2027, confirm with a lawyer how R.6(1)(e) and R.8(3) apply: keep "logs … for a minimum period of one year" (R.8(3) illustration: even if the user deletes the account). Likely fix: keep a minimal **processing/audit log** (not the behavioural signals) for 365 days, separate from user data. | DPDP R.6(1)(e), R.8(3). |
| I-7 | `services/sessionService.js` `fingerprintHash` | HMAC keyed with `JWT_SECRET`, truncated to 16 hex characters. | Use a dedicated key (e.g. `DEVICE_HASH_KEY`) so rotating the JWT secret doesn't break comparisons. Treat hashes as **pseudonymous personal data**, not anonymous: anyone with the key can brute-force the IPv4 space. The privacy text already avoids calling them anonymous. | DPDP R.6(1)(a) (obfuscation/masking is a safeguard, not anonymisation). |
| I-8 | Commerce site (`~/Documents/AceIIIT`, not this repo) | `refund.html`: "Strict No-Refund Policy … all purchases are final". `terms.html`: "modify or discontinue … without notice … not liable". `privacy.html`: "We do not share … with third parties" and collects phone, UPI screenshot and UTR. | Add refunds for non-delivery, deficient service and discontinuation. Add a notice period for changes. Align the privacy text with the real processors and with this portal policy. Add a legal name, address and Grievance Officer to the footer. | E-Commerce r. 4(2), r. 7(4). CPA s. 2(46)(iv),(vi). DPDP s. 5. |
| I-9 | Session-cap env | `MAX_ACTIVE_SESSIONS` is configurable. | If it changes from 2, update `terms.html` ("up to 2 devices") and `privacy.html`. | Accuracy. |

---

## 5. Open items for the owner and the lawyer

| ID | Item | Who | Recommended decision |
|---|---|---|---|
| O-1 | **Legal entity and name.** E-Commerce r. 4(1)(a) (2020 Gazette text) says an e-commerce entity "shall be a company incorporated under the Companies Act" (or a listed foreign or Indian-controlled form). | Owner + lawyer | If AceIIIT is a proprietorship or partnership, ask the lawyer whether r. 4(1)(a) bites and whether to incorporate (Pvt Ltd or OPC). Then fill the legal name everywhere. |
| O-2 | Principal geographic address (HQ and branches) | Owner | Use the registered office. A PO box or co-working address is fine if it is the legal address. |
| O-3 | **Grievance Officer**: name, designation, email, phone, postal address | Owner | Appoint a named person (the founder is fine at this size). Create `grievance@aceiiit.in`. r. 4(1) also requires a nodal contact person resident in India. |
| O-4 | Data protection contact person + email | Owner | Same person as the Grievance Officer, with `privacy@aceiiit.in`. A DPO is not required unless notified as a Significant Data Fiduciary (s. 10). |
| O-5 | Customer-care phone number | Owner | r. 4(2)(d) lists "e-mail address, fax, landline and mobile numbers of customer care". At least one phone number is advisable. |
| O-6 | Governing city for courts | Owner + lawyer | The city of the registered office. The consumer-forum carve-out must stay. |
| O-7 | Not affiliated with IIIT Hyderabad (terms, "Who we are") | Owner | Confirm and keep. Delete it if there is any formal tie, and describe the tie accurately instead. |
| O-8 | **Pro-rata refund if we cancel or discontinue** (terms, "Paid access") | Owner + lawyer | Keep it. It aligns with r. 7(4) and makes the no-refund-for-breach term easier to defend. Update `aceiiit.in/refund` to match. |
| O-9 | **One-year log retention from 13 May 2027** (R.6(1)(e), R.8(3)) vs 180-day TTL and the 30-day purge | Lawyer | See I-6. Keep a minimal audit log for 365 days. Keep behavioural signals short, and none for minors. |
| O-10 | **Parental consent method**: self-declaration + email vs DigiLocker | Lawyer | Start with self-declaration + parent email verification (R.10(1)(b)(i)). Add DigiLocker if the lawyer considers it necessary for due diligence. |
| O-11 | **Signals for minors**: turn off vs rely on s. 17(1)(a)/(c) | Lawyer | Turn off persistent signals for minors (section 3.3). Keep the watermark, blocks, device cap without hashes, and the post-leak lookup. |
| O-12 | Exam integrity telemetry for minors | Lawyer | Get a view on Part A item 3 (educational institution). Meanwhile, shorten minors' retention. |
| O-13 | "No refund for a clear breach" (terms) | Lawyer | Defensible as proportionate when limited to deliberate or proven sharing, with notice, a hearing and an appeal. Confirm that wording. |
| O-14 | 14-day pause limit, 7-day reply window, 15-day appeal window | Owner | Keep these numbers unless operations can't meet them. The admin UI needs a pause state (I-3). |
| O-15 | **Copyright chain of title** | Owner + lawyer | Under s. 17 the **author** is first owner unless they are an employee under a contract of service. Freelance or contributor question writers keep copyright unless there is a **written, signed assignment** (s. 19(1)) identifying the work, rights, duration and territory (s. 19(2); if the duration is unstated, it defaults to 5 years and the territory to India, s. 19(5)-(6)). Get assignments from every contributor. Questions adapted from past UGEE papers may involve IIIT Hyderabad's copyright; get advice on how they are adapted and used. |
| O-16 | Processor regions (Resend/Brevo, Cloudinary, Gemini, hosting) | Owner | Confirm. The privacy text says "some process data outside India". Permitted unless the government restricts a country (s. 16). |
| O-17 | Data Protection Board website for the complaint link | Owner | Secondary sources point to `dpbi.gov.in`. Verify, then add a link in the privacy "Complain" bullet (R.3(c)(iii) requires a description of how to complain to the Board). |
| O-18 | Ministry of Education Coaching Centre Guidelines (2024) | Lawyer | The reported "no enrolment below 16" rule targets coaching centres. Commentators say it is unclear whether it applies to online platforms. Check the state rules where the business is registered. Probably not applicable, but confirm. |
| O-19 | Breach-response runbook | Owner | Write a one-page plan: who decides, user email template, Board report within 72 hours (R.7(2)(b)). |
| O-20 | Commerce site policies (I-8) | Owner + lawyer | Fix before the next sales season. They are the pages a consumer forum will read first. |

---

## 6. Top risks, ranked

1. **Children's data (from 13 May 2027).** No age gate and no parental consent for under-18s (s. 9(1)). Persistent behavioural signals and watch-list scoring apply to minors (s. 9(3), which consent can't cure). Penalty up to Rs 200 crore. Highest priority because it needs real engineering (section 3.3).
2. **Suspension and revocation without process.** The old "end paid access without a refund" term had no notice or appeal. The current `revokeAccess` removes every season and sends no notice, and the student sees a misleading message. Exposure under CPA s. 2(46)(ii),(iv),(vi) and s. 2(47); a consumer forum can void the term. The terms are now fixed; the code (I-3, I-4) still needs to match.
3. **Missing mandatory disclosures, in force now.** No legal name, address or Grievance Officer on either site (E-Commerce r. 4(2),(4),(5); SPDI R.5(9) while s. 43A remains until 13 May 2027). Entity form may also matter (O-1).
4. **Capacity and proof of consent.** Minors can't contract (Contract Act s. 11), and there is no recorded acceptance of terms or privacy at sign-up. This weakens both the licence and enforcement against a leaker, and the DPDP s. 6(10) burden of proving consent.
5. **Copyright chain of title.** Without written assignments from question writers (s. 19), AceIIIT may not own the copyright it relies on for takedowns, terms enforcement and any s. 63 complaint.

Also notable: the one-year log retention rule (O-9) and the strict no-refund commerce policy (I-8).

---

## 7. Sources

Primary sources (statute and Gazette text) unless marked *secondary*.

**DPDP**
- DPDP Act, 2023 (Gazette text, TRAI copy; read for ss. 2, 8, 9, 17, 44(2) and the Schedule): https://www.trai.gov.in/sites/default/files/2024-09/DPDT_11082024.pdf
- DPDP Act on India Code: https://www.indiacode.nic.in/handle/123456789/22037
- DPDP Rules, 2025, G.S.R. 846(E), 13 Nov 2025. Read in full (Rules 1, 3, 6-10, 12, 14 and the Third, Fourth and Seventh Schedules) from a copy of the Gazette text at https://dpdpa.com/DPDP_Rules_2025_English_only.pdf. Official Gazette: https://egazette.gov.in/WriteReadData/2025/267650.pdf
- Commencement notification G.S.R. 843(E): https://egazette.gov.in/WriteReadData/2025/267647.pdf (could not be fetched directly). Section-by-section dates taken from *secondary* TCSA: https://www.tcsa.in/learn/is-the-dpdp-act-in-force, consistent with Rule 1 of G.S.R. 846(E).
- PIB backgrounder on the DPDP Rules (penalties, 90-day response, phased rollout): https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- DPDP (Removal of Difficulties) Order, 2026, *secondary*: https://ssrana.in/articles/dpdp-removal-of-difficulties-order-2026-what-has-been-changed-for-childrens-data-and-sdf-audits/
- Data Protection Board portal, *secondary*: https://ksandk.com/newsletter/meity-dpbi-portal-consent-manager-registration/

**IT Act / SPDI**
- SPDI Rules, 2011: https://www.wipo.int/wipolex/en/text/494931 and https://prsindia.org/files/bills_acts/bills_parliament/2011/IT_Rules_2011.pdf

**Consumer**
- Consumer Protection (E-Commerce) Rules, 2020, G.S.R. 462(E), Gazette text (read for rr. 2, 4, 7): https://taxguru.in/wp-content/uploads/2020/07/Consumer-Protection-E-Commerce-Rules-2020.pdf
- Consumer Protection Act, 2019, s. 2(46): https://indiankanoon.org/doc/62183455/
- Consumer Protection Act, 2019, s. 34: https://www.advocatekhoj.com/library/bareacts/consumerprotection2019/34.php
- e-Daakhil: https://edaakhil.nic.in/ · National Consumer Helpline: https://consumerhelpline.gov.in/

**Copyright**
- Copyright Act, 1957 (India Code PDF): https://www.indiacode.nic.in/bitstream/123456789/1367/1/a195714.pdf
- Chapter IV (ownership, assignment): https://copyright.gov.in/Copyright_Act_1957/chapter_iv.html
- Copyright Rules, 2013, Chapter XIV (r. 75 notice and takedown: the intermediary acts within 36 hours and disables access for 21 days pending a court order): https://copyright.gov.in/Copyright_Rules_2013/chapter_xiv.html

**Other**
- Contract Act s. 11 / *Mohori Bibee v Dharmodas Ghose* (1903), *secondary*: https://en.wikipedia.org/wiki/Mohori_Bibee_v_Dharmodas_Ghose
- Ministry of Education, Guidelines for Registration and Regulation of Coaching Centres, 2024: https://education.gov.in/sites/upload_files/mhrd/files/document-reports/Guideliens_Coaching_Centres_en.pdf (could not fetch; scope as reported by *secondary* Careers360: https://news.careers360.com/coaching-centre-guidelines-loopholes-neet-jee-main-cuet-allen-kota-hyderabad-online-age-limit-fees/amp)
- Children's data and coaching platforms, *secondary* (Chambers, 5 Aug 2026): https://chambers.com/articles/schools-coaching-centres-platforms-processing-children-s-data-are-you-compliant

**Repo facts reused**
- `support@aceiiit.in` (existing pages, app footer)
- Refund policy page `https://www.aceiiit.in/refund` (commerce repo `refund.html`, `cleanUrls: true` in `vercel.json`)
- UPI + UTR payment flow (commerce `checkout.html`)
- Device cap default 2 (`services/sessionService.js`)
- Signal TTL 180 days (`models/ContentGuardEvent.js`)
- Purge coverage (`services/accountPurgeService.js`)
- Revocation behaviour (`services/contentGuardService.js` `revokeAccess`)
- Export coverage (`controllers/accountController.js` `exportMyData`)
