import passport from "../config/passport.js";
import { assertUserActive } from "../../moderation/policy.js";

// Protects routes — requires valid Bearer JWT
export const protect = (req, res, next) =>
  passport.authenticate("jwt", { session: false }, (err, user) => {
    if (err)    return next(err);
    if (!user)  return res.status(401).json({ error: "Unauthorized", code: "AUTH_REQUIRED" });
    try { assertUserActive(user); } catch (e) { return next(e); }   // ACCOUNT_SUSPENDED / ACCOUNT_BANNED (403)
    req.user = user;
    next();
  })(req, res, next);

// Attaches user if token present, but doesn't block guests
export const optionalAuth = (req, _res, next) =>
  passport.authenticate("jwt", { session: false }, (_err, user) => {
    if (user) req.user = user;
    next();
  })(req, _res, next);