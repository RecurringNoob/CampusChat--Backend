/**
 * src/auth/utils/jwt.util.js
 *
 * Single place for access-token signing and verification.
 * Used by token.service.js (signing), Passport (REST) and the Socket.IO
 * auth middleware (verification).
 */

import jwt from "jsonwebtoken";
import { authConfig } from "../config/auth.config.js";

export const signAccessToken = (userId) =>
  jwt.sign({ sub: String(userId) }, authConfig.jwt.accessSecret, {
    expiresIn: authConfig.jwt.accessExpiresIn,
  });

/** Throws JsonWebTokenError / TokenExpiredError on failure. */
export const verifyAccessToken = (token) =>
  jwt.verify(token, authConfig.jwt.accessSecret);
