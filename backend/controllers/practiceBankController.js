const { z } = require("zod");

const AppConfig = require("../models/AppConfig");
const Question = require("../models/Question");
const Test = require("../models/Test");
const { getFreePracticeLimit } = require("../services/practicePaperService");

// Studio → Practice bank: the separate question bank used by custom practice. Questions
// themselves are created, edited, imported and deleted through the normal admin question
// endpoints with bank: "practice"; this controller adds the overview and the plan settings.

/** GET /admin/practice-bank: counts by tier, section, difficulty and topic, plus settings. */
async function getPracticeBankSummary(req, res, next) {
  try {
    const [rows, papersCreated, freeSessionLimit] = await Promise.all([
      Question.aggregate([
        { $match: { bank: "practice", deletedAt: null } },
        {
          $group: {
            _id: { section: "$section", topic: "$topic", difficulty: "$difficulty", tier: "$practiceTier" },
            count: { $sum: 1 },
          },
        },
      ]),
      Test.countDocuments({ status: "practice" }),
      getFreePracticeLimit(),
    ]);
    const totals = { total: 0, free: 0, paid: 0 };
    const bySection = { SUPR: { free: 0, paid: 0 }, REAP: { free: 0, paid: 0 } };
    const byDifficulty = { easy: { free: 0, paid: 0 }, medium: { free: 0, paid: 0 }, hard: { free: 0, paid: 0 } };
    const topics = new Map();
    rows.forEach(({ _id: key, count }) => {
      const tier = key.tier === "paid" ? "paid" : "free";
      const section = key.section === "REAP" ? "REAP" : "SUPR";
      const difficulty = byDifficulty[key.difficulty] ? key.difficulty : "medium";
      totals.total += count;
      totals[tier] += count;
      bySection[section][tier] += count;
      byDifficulty[difficulty][tier] += count;
      const name = String(key.topic || "").trim();
      const topicKey = `${section}|${name.toLowerCase()}`;
      const entry = topics.get(topicKey) || { section, topic: name, free: 0, paid: 0 };
      entry[tier] += count;
      topics.set(topicKey, entry);
    });
    res.json({
      totals,
      bySection,
      byDifficulty,
      topics: Array.from(topics.values()).sort((a, b) => a.section.localeCompare(b.section) || a.topic.localeCompare(b.topic)),
      papersCreated,
      settings: { freeSessionLimit },
    });
  } catch (err) {
    next(err);
  }
}

const settingsSchema = z.object({
  freeSessionLimit: z.coerce.number().int().min(0).max(1000),
}).strict();

/** PUT /admin/practice-bank/settings: how many practice papers a free account may create. */
async function updatePracticeSettings(req, res, next) {
  try {
    const input = settingsSchema.parse(req.body || {});
    await AppConfig.findOneAndUpdate(
      { key: "global" },
      { $set: { "practice.freeSessionLimit": input.freeSessionLimit, updatedBy: req.auth.userId }, $setOnInsert: { key: "global" } },
      { upsert: true, new: true }
    );
    res.json({ settings: { freeSessionLimit: input.freeSessionLimit } });
  } catch (err) {
    next(err);
  }
}

module.exports = { getPracticeBankSummary, updatePracticeSettings };
