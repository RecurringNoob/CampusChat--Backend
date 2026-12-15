/** Disconnect every live socket of an account, telling it why first (SUSPENDED / BANNED). */
export const disconnectUser = (io, userId, payload) => {
  for (const s of io.sockets.sockets.values()) {
    if (s.user?.id === String(userId)) {
      s.emit("error", payload);
      s.disconnect(true);
    }
  }
};
