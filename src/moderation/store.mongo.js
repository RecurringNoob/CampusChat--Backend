/**
 * moderation/store.mongo.js: the MongoDB implementation of the store interface.
 * Deliberately thin: every rule lives in policy.js / moderation.service.js (unit-tested);
 * this file only translates to queries. It is covered by the MongoDB-backed CI run.
 */
import mongoose from "mongoose";
import { Report } from "./models/report.model.js";
import User from "../auth/models/user.model.js";

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const asId = (v) => (v == null ? v : String(v));

export function createMongoStore({ ReportModel = Report, UserModel = User } = {}) {
  return {
    isValidId: (id) => /^[a-f0-9]{24}$/i.test(String(id)),

    countReportsBy: (reporterId, since) =>
      ReportModel.countDocuments({ reporter: oid(reporterId), createdAt: { $gte: new Date(since) } }),

    findRecentReport: (reporterId, reportedId, since) =>
      ReportModel.findOne({ reporter: oid(reporterId), reported: oid(reportedId), createdAt: { $gte: new Date(since) } })
        .select("_id").lean(),

    async createReport(d) {
      const doc = await ReportModel.create({
        reporter: oid(d.reporter), reported: oid(d.reported),
        reason: d.reason, details: d.details, roomId: d.roomId,
        transcript: d.transcript.map((m) => ({ who: m.who, text: m.text, at: new Date(m.at) })),
        needsReview: d.needsReview, expireAt: new Date(d.expireAt),
      });                                                            // createdAt: set by Mongoose timestamps
      return { id: String(doc._id) };
    },

    markNeedsReview: (id) => ReportModel.updateOne({ _id: oid(id) }, { $set: { needsReview: true } }),

    recentReportsAbout: (reportedId, since) =>
      ReportModel.find({ reported: oid(reportedId), createdAt: { $gte: new Date(since) } })
        .select("reporter reason createdAt").sort({ createdAt: -1 }).limit(500).lean(),

    async getUser(id) {
      const u = await UserModel.findById(String(id)).select("role banned suspendedUntil lastSuspendedAt suspensionCount").lean();
      return u ? { ...u, id: String(u._id) } : null;
    },

    /** Conditional: unless `force`, only suspends a user who is not currently suspended. */
    async applySuspension(userId, { until, now, force = false }) {
      const filter = { _id: oid(userId), banned: { $ne: true } };
      if (!force) {
        filter.$or = [{ suspendedUntil: null }, { suspendedUntil: { $exists: false } }, { suspendedUntil: { $lte: new Date(now) } }];
      }
      const r = await UserModel.updateOne(filter, {
        $set: { suspendedUntil: until, lastSuspendedAt: new Date(now) },
        $inc: { suspensionCount: 1 },
      });
      return r.modifiedCount === 1;
    },

    async setBan(userId, banned) {
      const r = await UserModel.updateOne({ _id: oid(userId) }, { $set: { banned } });
      return r.matchedCount === 1;
    },

    async restoreUser(userId, { now }) {
      const r = await UserModel.updateOne(
        { _id: oid(userId) },
        { $set: { banned: false, lastSuspendedAt: new Date(now) }, $unset: { suspendedUntil: 1 } },
      );
      return r.matchedCount === 1;
    },

    async addBlock(blockerId, blockedId) {
      await UserModel.updateOne({ _id: oid(blockerId) }, { $addToSet: { blockedUsers: oid(blockedId) } });
    },

    async listReports({ status, needsReview, limit }) {
      const filter = { status, ...(needsReview ? { needsReview: true } : {}) };
      const rows = await ReportModel.find(filter)
        .sort({ needsReview: -1, createdAt: -1 }).limit(limit)
        .populate("reporter", "fullName email").populate("reported", "fullName email").lean();
      return rows.map((r) => ({
        id: String(r._id), reason: r.reason, details: r.details, transcript: r.transcript, roomId: r.roomId,
        status: r.status, needsReview: r.needsReview, createdAt: r.createdAt,
        reporter: r.reporter && { id: asId(r.reporter._id), fullName: r.reporter.fullName, email: r.reporter.email },
        reported: r.reported && { id: asId(r.reported._id), fullName: r.reported.fullName, email: r.reported.email },
      }));
    },

    async getReport(id) {
      const r = await ReportModel.findById(String(id)).lean();
      return r ? { ...r, id: String(r._id), reporter: asId(r.reporter), reported: asId(r.reported) } : null;
    },

    async resolveReport(id, p) {
      const r = await ReportModel.updateOne({ _id: oid(id), status: "open" }, {
        $set: { status: p.status, resolvedBy: oid(p.resolvedBy), resolvedAt: new Date(p.resolvedAt), resolution: p.resolution, expireAt: new Date(p.expireAt) },
      });
      return r.modifiedCount === 1;
    },
  };
}
