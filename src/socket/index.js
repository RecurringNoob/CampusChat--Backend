/**
 * socket/index.js
 */

import { Server } from "socket.io";
import { createSocketAuth }     from "./middlewares/auth.middleware.js";
import { registerSocketEvents } from "./events.js";
import { initSocketState }      from "./socket.state.js";
import { authConfig }           from "../auth/config/auth.config.js";
import { debug }                from "./utils/debug.js";
import { disconnectUser }       from "./utils/disconnect.js";
import { moderation as defaultModeration } from "../moderation/instance.js";

export const initSocket = (server, deps = {}) => {
  const moderation = deps.moderation ?? defaultModeration;

  const io = new Server(server, {
    cors: {
      // Allowlist from ALLOWED_ORIGINS / FRONTEND_URL (comma separated). Never "*".
      origin: authConfig.allowedOrigins,
      credentials: true,
    },
    maxHttpBufferSize: 1e5, // 100 KB: plenty for SDP + chat, small enough to blunt abuse
  });

  // Suspended/banned accounts cannot connect, and are kicked immediately when restricted.
  io.use(createSocketAuth({ getAccountStatus: (id) => moderation.getAccountStatus(id) }));
  moderation.setHooks({
    onRestrict: ({ userId, code, until }) =>
      disconnectUser(io, userId, { code: code === "ACCOUNT_BANNED" ? "BANNED" : "SUSPENDED", ...(until ? { until } : {}) }),
  });

  io.on("connection", (socket) => {
    debug("[Socket] connected:", socket.id, "user:", socket.user?.id);
    initSocketState(socket);
    registerSocketEvents(io, socket, { ...deps, moderation });
  });

  return io;
};
