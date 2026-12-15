/**
 * socket/events.js
 *
 * Lifecycle:
 *   connect → find-match → match-found (server already put both in the room)
 *           → [join-room: optional confirmation] → offer / answer / ice-candidate
 *           → chat-message → leave-room (hang up / next) | disconnecting
 *
 * The matching profile (interests, blocked users) is loaded from the database on
 * "find-match"; client-sent "register-meta" interests are only a fallback.
 */

import { enqueueMatch, cleanupMatch, registerMeta, setBlocked } from "./services/match.service.js";
import { joinRoom, leaveRoom }                                 from "./services/room.service.js";
import { leaveParty }                                          from "./services/watchparty.service.js";
import { deleteState, getState }                               from "./socket.state.js";
import { webrtcHandler }                                       from "./handlers/webrtc.handler.js";
import { chatHandler }                                         from "./handlers/chat.handler.js";
import { watchPartyHandler }                                   from "./handlers/watchparty.handler.js";
import { validateMeta, validateRoomId }                        from "./utils/validate.js";
import { debug }                                               from "./utils/debug.js";

export const defaultLoadProfile = async (userId) => {
  const { default: User } = await import("../auth/models/user.model.js");
  return User.findById(userId).select("interests blockedUsers").lean();
};

export const registerSocketEvents = (io, socket, { loadProfile = defaultLoadProfile } = {}) => {

  /* ── Matchmaking ── */

  socket.on("register-meta", (meta) => {
    const { ok, error } = validateMeta(meta);
    if (!ok) return socket.emit("error", { code: "INVALID_META", message: error });
    registerMeta(socket.id, meta);
  });

  socket.on("find-match", async () => {
    try {
      const profile = await loadProfile(socket.user?.id);
      if (profile) {
        if (profile.interests?.length) registerMeta(socket.id, { ...getState(socket.id)?.meta, interests: profile.interests });
        setBlocked(socket.id, profile.blockedUsers ?? []);
      }
    } catch (err) {
      debug("[find-match] profile load failed:", err.message); // match without a profile
    }
    enqueueMatch(socket, io);
  });

  socket.on("cancel-match", () => cleanupMatch(socket.id));

  /* ── Room ── */

  socket.on("join-room", ({ roomId } = {}) => {
    const { ok, error } = validateRoomId(roomId);
    if (!ok) return socket.emit("error", { code: "INVALID_ROOM", message: error });
    joinRoom(socket, io, roomId);
  });

  // Hang up / "next": frees this socket AND its peer to search again without reconnecting.
  socket.on("leave-room", () => {
    cleanupMatch(socket.id);
    leaveRoom(socket, io);
  });

  webrtcHandler(socket, io);
  chatHandler(socket, io);
  watchPartyHandler(socket, io);

  /* ── Teardown ──
   * "disconnecting" fires while the socket is still in its rooms; "disconnect" fires after
   * Socket.IO has removed it from all of them (so peers can no longer be notified there). */

  socket.on("disconnecting", () => {
    leaveRoom(socket, io);
    leaveParty(socket, io);
  });

  socket.on("disconnect", () => {
    cleanupMatch(socket.id);
    deleteState(socket.id);
  });
};
