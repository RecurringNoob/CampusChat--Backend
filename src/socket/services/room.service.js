/**
 * socket/services/room.service.js
 *
 * 1:1 call rooms. The server decides who is in which room (see match.service.js); state is
 * tracked in socket.state.js instead of reading socket.rooms.
 *
 * IMPORTANT: leaveRoom must run on the "disconnecting" event. By the time "disconnect"
 * fires, Socket.IO has already removed the socket from all its rooms, so the old
 * `[...socket.rooms]` loop saw nothing and the peer was never told (no "peer-left").
 */

import { getState, setState } from "../socket.state.js";
import { endCall } from "../../moderation/callLog.js";

const IDLE = { searching: false, matched: false };

/* ─── join (client confirms the room the server assigned) ─── */
export const joinRoom = (socket, io, roomId) => {
  const state = getState(socket.id);

  // Only the room the server assigned during matching. (Previously an unmatched socket,
  // with currentRoom === null, could join any "room-*" string.)
  if (!state?.currentRoom || state.currentRoom !== roomId) {
    return socket.emit("error", { code: "ROOM_MISMATCH", message: "Room ID does not match your assigned room" });
  }
  if (socket.rooms.has(roomId)) return; // server already joined us at match time

  const room = io.sockets.adapter.rooms.get(roomId);
  if (room && room.size >= 2) {
    return socket.emit("error", { code: "ROOM_FULL", message: "Room is full" });
  }
  socket.join(roomId);
};

/* ─── leave: hang up / next / disconnect ─── */
export const leaveRoom = (socket, io) => {
  const state = getState(socket.id);
  const roomId = state?.currentRoom;
  if (!roomId) return;

  // Tell the peer first (while they are still in the room)…
  socket.to(roomId).emit("peer-left", { remoteId: socket.id });

  // Each side can still report/block the other for a short while after the call ends
  // (people hit Next and THEN realise they want to report). Kept in memory only.
  const ended = endCall(roomId);
  const endedAt = Date.now();
  const myUser = state.userId ?? null;
  const partnerUser = ended?.users.find((u) => u != null && u !== myUser) ?? null;
  const lastPartnerFor = (otherUserId) =>
    otherUserId ? { userId: otherUserId, roomId, endedAt, transcript: ended?.messages ?? [] } : null;

  // …then free BOTH sides so each can start a new search without reconnecting.
  const peerId = state.peerId;
  const peer = peerId ? io.sockets.sockets.get(peerId) : null;
  if (peer && getState(peerId)?.currentRoom === roomId) {
    peer.leave(roomId);
    setState(peerId, { currentRoom: null, peerId: null, matchState: IDLE, lastPartner: lastPartnerFor(myUser) });
  }

  socket.leave(roomId);
  setState(socket.id, { currentRoom: null, peerId: null, matchState: IDLE, lastPartner: lastPartnerFor(partnerUser) });
};
