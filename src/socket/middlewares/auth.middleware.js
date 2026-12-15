/**
 * socket/middlewares/auth.middleware.js
 *
 *  - Distinguishes AUTH_EXPIRED (client should refresh + reconnect) from INVALID_TOKEN.
 *  - Rejects suspended / banned accounts at connect time (SUSPENDED / BANNED, with err.data.until).
 *    A failing status lookup denies the connection (fail closed).
 *  - The dev bypass needs BOTH NODE_ENV=development AND SOCKET_DEV_BYPASS=true.
 *  - socket.user is { id } only: never the raw JWT payload.
 */

import { verifyAccessToken } from "../../auth/utils/jwt.util.js";
import { debug } from "../utils/debug.js";

const devBypass = () =>
  process.env.NODE_ENV === "development" && process.env.SOCKET_DEV_BYPASS === "true";

export const createSocketAuth = ({ getAccountStatus = async () => null } = {}) => async (socket, next) => {
  if (devBypass()) {
    debug("[socketAuth] DEV BYPASS for socket:", socket.id);
    socket.user = { id: socket.id };
    return next();
  }

  const token = socket.handshake.auth?.token;
  if (typeof token !== "string" || !token) return next(new Error("AUTH_REQUIRED"));

  let payload;
  try {
    payload = verifyAccessToken(token); // throws on invalid/expired
  } catch (err) {
    return next(new Error(err.name === "TokenExpiredError" ? "AUTH_EXPIRED" : "INVALID_TOKEN"));
  }

  const id = String(payload.sub);
  try {
    const restriction = await getAccountStatus(id);
    if (restriction) {
      const e = new Error(restriction.code === "ACCOUNT_BANNED" ? "BANNED" : "SUSPENDED");
      e.data = restriction.until ? { until: restriction.until } : {};
      return next(e);
    }
  } catch (err) {
    debug("[socketAuth] account status lookup failed:", err.message);
    return next(new Error("AUTH_ERROR"));
  }

  socket.user = { id };
  next();
};
