/**
 * src/auth/auth.routes.js
 *
 * Improvements:
 *  - OTP endpoints get their own tighter rate limiter
 */

import { Router }      from "express";
import passport        from "../config/passport.js";
import * as ctrl       from "../controllers/auth.controller.js";
import { protect }     from "../middleware/auth.middleware.js";
import { otpLimiter, loginEmailLimiter, registerEmailLimiter, verifyEmailLimiter, resendEmailLimiter }
  from "../middleware/rate.limit.middleware.js";
import { validate }    from "../middleware/validate.middleware.js";

const router = Router();

/* ── Email + password ── */
router.post("/register",
  validate({ fullName: "fullName", email: "email", password: "passwordNew" }),
  registerEmailLimiter, ctrl.register);
router.post("/verify-otp",
  validate({ email: "email", code: "code" }),
  otpLimiter, verifyEmailLimiter, ctrl.verifyEmail);
router.post("/login",
  validate({ email: "email", password: "passwordAny" }),
  loginEmailLimiter, ctrl.login);
router.post("/refresh",    ctrl.refresh);
router.post("/resend-otp",
  validate({ email: "email" }),
  otpLimiter, resendEmailLimiter, ctrl.resendOtp);
router.post("/logout",     protect, ctrl.logout);
router.get("/me",          protect, ctrl.getMe);

/* ── Google OAuth ── */
router.get(
  "/google",
  passport.authenticate("google", { scope: ["profile", "email"], session: false })
);
router.get(
  "/google/callback",
  passport.authenticate("google", { session: false, failureRedirect: "/api/auth/google/failed" }),
  ctrl.googleCallback
);
router.get("/google/failed", ctrl.googleFailure);

// /ice-config: STUN always; TURN only when configured. Undefined entries in `urls`
// make `new RTCPeerConnection()` throw in the browser, so they are filtered out.
router.get("/ice-config", protect, (_req, res) => {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  const turnUrls = [process.env.TURN_URL, process.env.TURN_URL_TCP, process.env.TURN_URL_TLS].filter(Boolean);
  if (turnUrls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({
      urls: turnUrls,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }
  res.set("Cache-Control", "no-store");
  res.json({ iceServers });
});

export default router;