/**
 * socket/index.js
 */

import { Server } from "socket.io";
import { socketAuth }           from "./middlewares/auth.middleware.js";
import { registerSocketEvents } from "./events.js";
import { initSocketState }      from "./socket.state.js";
import { authConfig }           from "../auth/config/auth.config.js";
import { debug }                from "./utils/debug.js";

export const initSocket = (server, deps = {}) => {
  const io = new Server(server, {
    cors: {
      // Allowlist from ALLOWED_ORIGINS / FRONTEND_URL (comma separated). Never "*".
      origin: authConfig.allowedOrigins,
      credentials: true,
    },
    maxHttpBufferSize: 1e5, // 100 KB: plenty for SDP + chat, small enough to blunt abuse
  });

  io.use(socketAuth);

  io.on("connection", (socket) => {
    debug("[Socket] connected:", socket.id, "user:", socket.user?.id);
    initSocketState(socket);
    registerSocketEvents(io, socket, deps);
  });

  return io;
};
