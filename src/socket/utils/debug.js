// Verbose socket logging is opt-in (DEBUG_SOCKET=true). Signalling payloads contain IP
// addresses (ICE candidates) and user ids, so they must not be logged in production.
export const debug = (...args) => {
  if (process.env.DEBUG_SOCKET === "true") console.log(...args);
};
