/**
 * socket/handlers/webrtc.handler.js
 *
 * Signalling relay. A message is forwarded only if the sender's server-side state says
 * (roomId, remoteId) is exactly the room/peer they were matched with, and it is delivered
 * with a direct socket emit (not io.to(id), which any socket that joined a room named like
 * that id would also receive).
 */

import { getState } from "../socket.state.js";
import { debug } from "../utils/debug.js";

const MAX_SDP = 20_000;

const peerFor = (socket, io, roomId, remoteId) => {
  const s = getState(socket.id);
  if (!s?.currentRoom || s.currentRoom !== roomId || s.peerId !== remoteId) return null;
  const remote = io.sockets.sockets.get(remoteId);
  return remote && getState(remoteId)?.currentRoom === roomId ? remote : null;
};

const isSdp = (d) => d && typeof d === "object" && typeof d.sdp === "string" && d.sdp.length <= MAX_SDP;

export const webrtcHandler = (socket, io) => {

  socket.on("offer", ({ offer, roomId, remoteId } = {}) => {
    if (!isSdp(offer)) return;
    const remote = peerFor(socket, io, roomId, remoteId);
    if (!remote) return;
    debug(`[offer] ${socket.id} -> ${remoteId}`);
    remote.emit("offer", { offer, roomId, remoteId: socket.id });
  });

  socket.on("answer", ({ answer, remoteId, roomId } = {}) => {
    if (!isSdp(answer)) return;
    const remote = peerFor(socket, io, roomId, remoteId);
    if (!remote) return;
    debug(`[answer] ${socket.id} -> ${remoteId}`);
    remote.emit("answer", { answer, remoteId: socket.id });
  });

  socket.on("ice-candidate", ({ candidate, remoteId, roomId } = {}) => {
    if (!candidate || typeof candidate !== "object") return;
    const remote = peerFor(socket, io, roomId, remoteId);
    if (!remote) return;
    remote.emit("ice-candidate", { candidate, remoteId: socket.id });
  });
};
