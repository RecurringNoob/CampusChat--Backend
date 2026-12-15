/**
 * moderation/models/report.model.js
 *
 * Retention: a report expires 90 days after it is resolved, and in any case 180 days after it
 * was filed (TTL index on `expireAt`). The reported user never sees who reported them.
 */
import mongoose from "mongoose";
import { REPORT_REASONS, POLICY } from "../policy.js";

const reportSchema = new mongoose.Schema(
  {
    reporter: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reported: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    reason:   { type: String, enum: REPORT_REASONS, required: true },
    details:  { type: String, maxlength: POLICY.detailsMax, default: "" },
    roomId:   { type: String },
    // Chat lines of the call, labelled from the REPORTER's point of view.
    transcript: [{
      _id: false,
      who:  { type: String, enum: ["reporter", "reported"] },
      text: { type: String, maxlength: POLICY.detailsMax },
      at:   Date,
    }],
    status:      { type: String, enum: ["open", "dismissed", "actioned"], default: "open" },
    needsReview: { type: Boolean, default: false },
    resolvedBy:  { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    resolvedAt:  Date,
    resolution:  { type: String, maxlength: 200 },
    expireAt:    Date,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

reportSchema.index({ reported: 1, createdAt: -1 });
reportSchema.index({ reporter: 1, createdAt: -1 });
reportSchema.index({ status: 1, needsReview: -1, createdAt: -1 });
reportSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const Report = mongoose.models.Report ?? mongoose.model("Report", reportSchema);
