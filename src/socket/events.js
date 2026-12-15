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
import { moderationHandler }                                   from "./handlers/moderation.handler.js";
import { validateMeta, validateRoomId }                        from "./utils/validate.js";
import { debug }                                               from "./utils/debug.js";

export const defaultLoadProfile = async (userId) => {
  const { default: User } = await import("../auth/models/user.model.js");
  return User.findById(userId).select("interests blockedUsers").lean();
};

// Sliding window per socket: at most `max` searches (find-match + next) per `windowMs`.
// Generous enough that hanging up and searching again immediately is never throttled, but
// a script (or a user mashing Next) cannot hammer the matchmaker.
export const DEFAULT_SEARCH_LIMIT = Object.freeze({ max: 5, windowMs: 10_000 });

export const registerSocketEvents = (
  io,
  socket,
  { loadProfile = defaultLoadProfile, searchLimit = DEFAULT_SEARCH_LIMIT, moderation, partnerWindowMs, now } = {},
) => {

  /* ── Search helpers ── */

  // Load the matching profile from the database, then join the queue.
  const startSearch = async () => {
    try {
      const profile = await loadProfile(socket.user?.id);
      if (profile) {
        if (profile.interests?.length) registerMeta(socket.id, { ...getState(socket.id)?.meta, interests: profile.interests });
        setBlocked(socket.id, profile.blockedUsers ?? []);
      }
    } catch (err) {
      debug("[search] profile load failed:", err.message); // match without a profile
    }
    enqueueMatch(socket, io);
  };

  // A user mashing Next must not thrash the matchmaker. The client retries automatically after
  // `retryAfterMs`, so being throttled never leaves it stuck on "Searching…".
  const allowSearch = () => {
    const now = Date.now();
    const recent = (socket.data.searchTimes ?? []).filter((t) => now - t < searchLimit.windowMs);
    if (recent.length >= searchLimit.max) {
      socket.data.searchTimes = recent;
      socket.emit("error", {
        code: "RATE_LIMITED",
        message: "Slow down a little",
        retryAfterMs: searchLimit.windowMs - (now - recent[0]),
      });
      return false;
    }
    recent.push(now);
    socket.data.searchTimes = recent;
    return true;
  };

  /* ── Matchmaking ── */

  socket.on("register-meta", (meta) => {
    const { ok, error } = validateMeta(meta);
    if (!ok) return socket.emit("error", { code: "INVALID_META", message: error });
    registerMeta(socket.id, meta);
  });

  socket.on("find-match", async () => {
    if (!allowSearch()) return;
    await startSearch();
  });

  // "Next": leave the current partner (if any) and search again in ONE atomic step, so the
  // client never has to sequence leave-room + find-match. The rematch cooldown in
  // match.service.js stops two people who both press Next from being paired again.
  socket.on("next", async () => {
    if (!allowSearch()) return;
    cleanupMatch(socket.id);
    leaveRoom(socket, io);
    await startSearch();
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
  moderationHandler(socket, io, { moderation, partnerWindowMs, now });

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
