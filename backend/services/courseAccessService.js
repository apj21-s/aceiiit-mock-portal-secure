const User = require("../models/User");
const { getSiteCustomer, isConfigured: siteConfigured } = require("./siteCustomerService");
const { normalizeEmail } = require("../utils/normalize");
const { logger, errorSummary } = require("../utils/logger");

// Who may open the class recordings and course notes (Resources → Class recordings).
//
// In order: admins; never while paid access is paused (docs/CONTENT_PROTECTION.md); an admin's
// own decision for this student (Studio → user Details), which wins either way; else an ACTIVE
// entitlement for the course on the AceIIIT site, matched by email. The mock series does not
// include the course. If the site can't be reached, the last answer it gave for this student
// stands, so an outage neither locks out buyers nor lets anyone new in.

const SITE_RETRY_MS = 60 * 1000;
let siteDownUntil = 0;

function courseResourceCodes() {
  return String(process.env.COURSE_RESOURCE_CODES || "CLASS_NOTES")
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter(Boolean);
}

async function siteSaysEnrolled(user) {
  const known = Boolean(user.courseAccess && user.courseAccess.siteActive);
  if (!siteConfigured() || Date.now() < siteDownUntil) return known;
  let site;
  try {
    site = await getSiteCustomer(normalizeEmail(user.normalizedEmail || user.email));
  } catch (err) {
    siteDownUntil = Date.now() + SITE_RETRY_MS;
    logger.warn({ err: errorSummary(err) }, "course access: site lookup failed, using the last known answer");
    return known;
  }
  const codes = courseResourceCodes();
  const active = (site.entitlements || []).some((e) => e && e.status === "ACTIVE" && codes.includes(String(e.resourceCode || "").toUpperCase()));
  if (active !== known) await User.updateOne({ _id: user._id }, { $set: { "courseAccess.siteActive": active } });
  return active;
}

/** { access, source } for a user document (lean): source is "admin", "manual", "site" or null. */
async function courseAccessOf(user) {
  if (!user || user.deletedAt) return { access: false, source: null };
  if (user.role === "admin") return { access: true, source: "admin" };
  if (user.accessRevocation && user.accessRevocation.at) return { access: false, source: "paused" };
  const manual = (user.courseAccess && user.courseAccess.manual) || "";
  if (manual) return { access: manual === "granted", source: "manual" };
  return (await siteSaysEnrolled(user)) ? { access: true, source: "site" } : { access: false, source: null };
}

/** The same rule for the signed-in user (req.auth). */
async function hasCourseAccess(auth) {
  if (!auth || !auth.userId) return false;
  if (auth.role === "admin") return true;
  const user = await User.findById(auth.userId).select("email normalizedEmail role deletedAt accessRevocation.at courseAccess").lean();
  return (await courseAccessOf(user)).access;
}

function resetCourseAccessState() {
  siteDownUntil = 0;
}

module.exports = { hasCourseAccess, courseAccessOf, courseResourceCodes, resetCourseAccessState };
