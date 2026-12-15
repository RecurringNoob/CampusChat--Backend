/**
 * socket/middlewares/auth.middleware.js
 *
 *  - Distinguishes AUTH_EXPIRED (client should refresh + reconnect) from INVALID_TOKEN.
 *  - The dev bypass now needs BOTH NODE_ENV=development AND SOCKET_DEV_BYPASS=true.
 *    (Previously NODE_ENV=development alone disabled authentication, and .env.example
 *    ships NODE_ENV=development.)
 *  - socket.user is { id } only: never the raw JWT payload (it used to be broadcast to
 *    chat peers, leaking the account id and token timestamps).
 */

import { verifyAccessToken } from "../../auth/utils/jwt.util.js";
import { debug } from "../utils/debug.js";

const devBypass = () =>
  process.env.NODE_ENV === "development" && process.env.SOCKET_DEV_BYPASS === "true";

export const socketAuth = (socket, next) => {
  if (devBypass()) {
    debug("[socketAuth] DEV BYPASS for socket:", socket.id);
    socket.user = { id: socket.id };
    return next();
  }

  const token = socket.handshake.auth?.token;
  if (typeof token !== "string" || !token) return next(new Error("AUTH_REQUIRED"));

  try {
    const payload = verifyAccessToken(token); // throws on invalid/expired
    socket.user = { id: String(payload.sub) };
    next();
  } catch (err) {
    next(new Error(err.name === "TokenExpiredError" ? "AUTH_EXPIRED" : "INVALID_TOKEN"));
  }
};
