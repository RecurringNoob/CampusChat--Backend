/**
 * src/auth/models/token.model.js
 *
 * Refresh tokens are opaque 512-bit random strings; only their SHA-256 hash is stored.
 * Each login creates a "family"; every rotation stays in the family. Rotated tokens are
 * kept (marked `used`) until their TTL so that a replay can be detected and the whole
 * family revoked.
 */

import mongoose from "mongoose";

const tokenSchema = new mongoose.Schema({
  userId:    { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  tokenHash: { type: String, required: true },  // sha256 hex of the raw token
  family:    { type: String, required: true },  // one per login session
  used:      { type: Boolean, default: false },
  usedAt:    { type: Date },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now },
});

tokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // auto-purge expired
tokenSchema.index({ userId: 1 });
tokenSchema.index({ family: 1 });
// partial index: legacy documents (from the bcrypt+prefix scheme) have no tokenHash
tokenSchema.index(
  { tokenHash: 1 },
  { unique: true, partialFilterExpression: { tokenHash: { $type: "string" } } }
);

export const Token = mongoose.model("Token", tokenSchema);
