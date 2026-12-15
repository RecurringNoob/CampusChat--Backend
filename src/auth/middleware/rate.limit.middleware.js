/**
 * src/auth/middleware/rate.limit.middleware.js
 *
 * A 6-digit OTP has only 1,000,000 possibilities, so limits alone are not enough (see the
 * atomic attempt counter in otp.service.js), but they stop cheap abuse.
 *
 * NOTE: on a campus network hundreds of students share ONE public IP (NAT). Per-IP limits
 * must therefore be generous, and the tight limits are keyed by the target EMAIL instead.
 * Run these AFTER validate() so req.body.email is a normalised string.
 */

import rateLimit from "express-rate-limit";

const common = { standardHeaders: true, legacyHeaders: false };
const limited = (error) => ({ error, code: "RATE_LIMITED" });

/** Applied to all /api/auth routes (per IP, generous because of shared campus IPs) */
export const authLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: limited("Too many requests, please try again later."),
});

/** Per-IP backstop for OTP routes */
export const otpLimiter = rateLimit({
  ...common,
  windowMs: 10 * 60 * 1000,
  max: 60,
  message: limited("Too many OTP attempts, please try again later."),
});

/** Per-email limiter factory: emailLimiter("login", 10, 15 * 60_000) */
export const emailLimiter = (name, max, windowMs) =>
  rateLimit({
    ...common,
    windowMs,
    max,
    keyGenerator: (req) => `${name}:${typeof req.body?.email === "string" ? req.body.email : "none"}`,
    message: limited("Too many attempts for this account, please try again later."),
  });

export const loginEmailLimiter    = emailLimiter("login",    10, 15 * 60 * 1000);
export const registerEmailLimiter = emailLimiter("register",  5, 60 * 60 * 1000);
export const verifyEmailLimiter   = emailLimiter("verify",   10, 10 * 60 * 1000);
export const resendEmailLimiter   = emailLimiter("resend",    3, 10 * 60 * 1000);
