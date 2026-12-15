/**
 * src/auth/services/token.service.js
 *
 *  - Lookup by SHA-256 hash (exact index hit; bcrypt is pointless for 512-bit random tokens).
 *  - Rotation is an atomic claim (findOneAndUpdate used:false -> true), so concurrent
 *    refreshes can't both succeed.
 *  - Reuse detection: replaying an already-rotated token revokes the whole session family
 *    (unless it happens within a short grace window, e.g. two tabs refreshing together).
 *  - createTokenService() takes its dependencies so it can be unit-tested without MongoDB.
 */

import crypto from "crypto";
import { Token } from "../models/token.model.js";
import { signAccessToken } from "../utils/jwt.util.js";
import User from "../models/user.model.js";
import { assertUserActive } from "../../moderation/policy.js";

const err = (msg, code) => Object.assign(new Error(msg), { code });
const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");

export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Default: look the account up and throw ACCOUNT_SUSPENDED / ACCOUNT_BANNED if restricted. */
const defaultAssertActive = async (userId) => {
  assertUserActive(await User.findById(String(userId)).select("suspendedUntil banned").lean());
};

export function createTokenService({
  TokenModel = Token,
  assertActive = defaultAssertActive,
  sign = signAccessToken,
  now = () => Date.now(),
  refreshTtlMs = REFRESH_TTL_MS,
  reuseGraceMs = 10_000,
} = {}) {
  const issueRefreshToken = async (userId, family = crypto.randomUUID()) => {
    const raw = crypto.randomBytes(64).toString("hex"); // 128 hex chars
    await TokenModel.create({
      userId,
      family,
      tokenHash: sha256(raw),
      expiresAt: new Date(now() + refreshTtlMs),
    });
    return raw;
  };

  const rotateRefreshToken = async (raw) => {
    if (typeof raw !== "string" || raw.length !== 128) {
      throw err("Invalid refresh token", "REFRESH_TOKEN_INVALID");
    }
    const tokenHash = sha256(raw);
    const t = new Date(now());

    const old = await TokenModel.findOneAndUpdate(
      { tokenHash, used: false, expiresAt: { $gt: t } },
      { $set: { used: true, usedAt: t } }
    );

    if (!old) {
      // Unknown / expired / already used. Already-used past the grace window = replay
      // of a stolen token -> kill the family so the thief AND the victim must re-login.
      const seen = await TokenModel.findOne({ tokenHash });
      if (seen?.used && now() - new Date(seen.usedAt).getTime() > reuseGraceMs) {
        await TokenModel.deleteMany({ family: seen.family });
      }
      throw err("Invalid or expired refresh token", "REFRESH_TOKEN_INVALID");
    }

    try {
      await assertActive(old.userId);
    } catch (e) {
      await TokenModel.deleteMany({ family: old.family });   // a restricted account keeps no session
      throw e;
    }

    return {
      accessToken: sign(old.userId),
      refreshToken: await issueRefreshToken(old.userId, old.family),
    };
  };

  /** Logout of ONE session (the family this refresh token belongs to). */
  const revokeSession = async (raw) => {
    if (typeof raw !== "string") return false;
    const seen = await TokenModel.findOne({ tokenHash: sha256(raw) });
    if (!seen) return false;
    await TokenModel.deleteMany({ family: seen.family });
    return true;
  };

  /** Logout everywhere. */
  const revokeAllTokens = (userId) => TokenModel.deleteMany({ userId });

  return { issueRefreshToken, rotateRefreshToken, revokeSession, revokeAllTokens };
}

const defaultService = createTokenService();
export const { issueRefreshToken, rotateRefreshToken, revokeSession, revokeAllTokens } = defaultService;
export { signAccessToken };
