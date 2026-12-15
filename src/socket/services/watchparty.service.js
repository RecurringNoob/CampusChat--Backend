/**
 services/watchparty.service.js
 *
 *  - Tracks members, so a host disconnect really ends the party ("party-ended") and the
 *    party object is deleted (before: roomOwners was never set for parties and rooms were
 *    already empty at "disconnect", so parties leaked and orphaned guests).
 *  - Playback position is computed from server time, so late joiners start in the right
 *    place instead of at the last seek point.
 */

const parties = new Map(); // partyId → { hostId, members:Set, state:{isPlaying,currentTime,updatedAt} }

const positionAt = (state, now = Date.now()) =>
  state.isPlaying ? state.currentTime + Math.max(0, now - state.updatedAt) / 1000 : state.currentTime;

/* ─── join ─── */
export const joinParty = (socket, partyId, io) => {
  if (socket.data.partyId && socket.data.partyId !== partyId) leaveParty(socket, io); // one party at a time

  socket.join(partyId);
  socket.data.partyId = partyId;

  let party = parties.get(partyId);
  if (!party) {
    party = { hostId: socket.id, members: new Set(), state: { isPlaying: false, currentTime: 0, updatedAt: Date.now() } };
    parties.set(partyId, party);
  }
  party.members.add(socket.id);

  socket.emit("sync-state", {
    hostId: party.hostId,
    isHost: party.hostId === socket.id,
    state: { isPlaying: party.state.isPlaying, currentTime: positionAt(party.state) },
  });
};

/* ─── update ─── */
// Returns true if update was applied (caller is host), false otherwise.
export const updateParty = (partyId, data, socket) => {
  const party = parties.get(partyId);
  if (!party || party.hostId !== socket.id) return false;

  party.state = {
    isPlaying:   data.isPlaying ?? party.state.isPlaying,
    currentTime: data.currentTime,
    updatedAt:   Date.now(),
  };
  return true;
};

/* ─── leave (explicit leave or "disconnecting") ─── */
export const leaveParty = (socket, io) => {
  const partyId = socket.data.partyId;
  if (!partyId) return;
  socket.data.partyId = undefined;

  const party = parties.get(partyId);
  socket.leave(partyId);
  if (!party) return;

  party.members.delete(socket.id);

  if (party.hostId === socket.id) {
    // Host left: end the party for everyone (matches the frontend's "party-ended" handling).
    io.to(partyId).emit("party-ended");
    for (const memberId of party.members) {
      const m = io.sockets.sockets.get(memberId);
      if (m) { m.leave(partyId); m.data.partyId = undefined; }
    }
    parties.delete(partyId);
  } else if (party.members.size === 0) {
    parties.delete(partyId);
  }
};

export const cleanupParty = (partyId) => parties.delete(partyId);
export const _partyCount = () => parties.size;
