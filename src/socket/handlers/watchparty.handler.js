/**
 socket/handler/watchparty.handler.js
 */

import { joinParty, updateParty, leaveParty } from "../services/watchparty.service.js";
import { validateTime, validatePartyId } from "../utils/validate.js";

const guard = (socket, partyId) => {
  const { ok: idOk, error: idErr } = validatePartyId(partyId);
  if (!idOk) { socket.emit("error", { code: "INVALID_PARTY", message: idErr }); return false; }
  if (!socket.rooms.has(partyId)) { socket.emit("error", { code: "NOT_IN_PARTY", message: "You are not in this party" }); return false; }
  return true;
};

export const watchPartyHandler = (socket, io) => {

  socket.on("join-watch-party", ({ partyId } = {}) => {
    const { ok, error } = validatePartyId(partyId);
    if (!ok) return socket.emit("error", { code: "INVALID_PARTY", message: error });
    joinParty(socket, partyId, io);
  });

  socket.on("leave-watch-party", () => leaveParty(socket, io));

  const control = (event, data) => ({ partyId, time } = {}) => {
    if (!guard(socket, partyId)) return;
    const { ok, error } = validateTime(time);
    if (!ok) return socket.emit("error", { code: "INVALID_TIME", message: error });

    if (updateParty(partyId, data(time), socket)) socket.to(partyId).emit(event, { time });
  };

  socket.on("play",  control("play",  (t) => ({ isPlaying: true,  currentTime: t })));
  socket.on("pause", control("pause", (t) => ({ isPlaying: false, currentTime: t })));
  socket.on("seek",  control("seek",  (t) => ({ currentTime: t })));
};
