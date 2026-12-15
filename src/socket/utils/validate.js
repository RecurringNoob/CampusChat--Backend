/**
 socket/utils/validate.js
 *
 * Lightweight runtime validation for socket payloads.
 * Returns { ok, error } — no throwing.
 */

const ROOM_ID_RE  = /^room-[A-Za-z0-9-]{8,64}$/;
const PARTY_ID_RE = /^party-[A-Za-z0-9_-]{4,64}$/;

export const validateMeta = (meta) => {
  if (!meta || typeof meta !== "object") return fail("meta must be an object");
  if (meta.age !== undefined && meta.age !== null && (typeof meta.age !== "number" || meta.age < 0 || meta.age > 120))
    return fail("age must be a number between 0 and 120");
  if (meta.interests !== undefined) {
    if (!Array.isArray(meta.interests)) return fail("interests must be an array");
    if (meta.interests.length > 20) return fail("too many interests (max 20)");
    if (meta.interests.some((i) => typeof i !== "string" || i.length > 50))
      return fail("each interest must be a string under 50 chars");
  }
  if (meta.country !== undefined && meta.country !== null && typeof meta.country !== "string")
    return fail("country must be a string");
  return ok();
};

export const validateTime = (time) => {
  if (typeof time !== "number" || !Number.isFinite(time) || time < 0 || time > 86_400)
    return fail("time must be a finite number between 0 and 86400");
  return ok();
};

export const validateMessage = (message) => {
  if (!message || typeof message !== "object") return fail("message must be an object");
  if (typeof message.text !== "string") return fail("message.text must be a string");
  if (message.text.length === 0) return fail("message cannot be empty");
  if (message.text.length > 500) return fail("message exceeds 500 char limit");
  return ok();
};

// Room ids are server-generated (room-<uuid>); party ids must carry the "party-" prefix so a
// client can never name a Socket.IO room that collides with another socket's private room.
export const validateRoomId = (roomId) =>
  typeof roomId === "string" && ROOM_ID_RE.test(roomId) ? ok() : fail("invalid roomId");

export const validatePartyId = (partyId) =>
  typeof partyId === "string" && PARTY_ID_RE.test(partyId) ? ok() : fail("invalid partyId");

/* ─── helpers ─── */
const ok    = ()      => ({ ok: true,  error: null });
const fail  = (msg)   => ({ ok: false, error: msg });
