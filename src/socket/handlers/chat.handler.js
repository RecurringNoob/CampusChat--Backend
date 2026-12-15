/**
 socket/handler/chat.handler.js
 *
 *  - Authorises against the server-assigned room (state.currentRoom), not just socket.rooms.
 *  - Relays to the PEER only (socket.to). It used io.to(room), which echoed your own message
 *    back, so every message you sent rendered twice (same React key).
 *  - Forwards only whitelisted message fields, and no identity: the peer never learns your
 *    account id/name (the old payload sent the raw JWT payload as `user`).
 */

import { getState } from "../socket.state.js";
import { validateMessage } from "../utils/validate.js";
import { recordMessage } from "../../moderation/callLog.js";

export const chatHandler = (socket) => {
  socket.on("chat-message", ({ roomId, message } = {}) => {
    const state = getState(socket.id);
    if (!roomId || state?.currentRoom !== roomId || !socket.rooms.has(roomId)) {
      return socket.emit("error", { code: "NOT_IN_ROOM", message: "You are not in this room" });
    }

    const { ok, error } = validateMessage(message);
    if (!ok) return socket.emit("error", { code: "INVALID_MESSAGE", message: error });

    recordMessage(roomId, state.userId, message.text);   // evidence, kept only while the call is live

    socket.to(roomId).emit("chat-message", {
      message: {
        id:   String(message.id ?? "").slice(0, 64),
        text: message.text,
        time: String(message.time ?? "").slice(0, 16),
      },
    });
  });
};
