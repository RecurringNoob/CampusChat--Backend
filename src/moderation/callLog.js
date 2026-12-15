/**
 * moderation/callLog.js: in-memory log of the text chat of ACTIVE calls.
 *
 * Purpose: evidence for a report. Messages are kept only while the call is live (capped at
 * POLICY.transcriptMax lines); when the call ends the log moves into each participant's
 * short-lived `lastPartner` record (60 s) so they can still report. Nothing is persisted
 * unless a reporter files a report.
 */
import { POLICY } from './policy.js';

const calls = new Map(); // roomId -> { users: [accountIdA, accountIdB], messages: [{ from, text, at }] }

export const startCall = (roomId, userA, userB) => {
  calls.set(roomId, { users: [userA ?? null, userB ?? null], messages: [] });
};

export const recordMessage = (roomId, fromUserId, text, now = Date.now(), max = POLICY.transcriptMax) => {
  const call = calls.get(roomId);
  if (!call) return;
  call.messages.push({ from: fromUserId == null ? null : String(fromUserId), text: String(text).slice(0, POLICY.detailsMax), at: now });
  while (call.messages.length > max) call.messages.shift();
};

export const snapshot = (roomId) => (calls.get(roomId)?.messages ?? []).map((m) => ({ ...m }));

/** Remove and return { users, messages } (or null if unknown). */
export const endCall = (roomId) => {
  const call = calls.get(roomId);
  calls.delete(roomId);
  return call ? { users: call.users, messages: call.messages } : null;
};

export const _size = () => calls.size;
export const _reset = () => calls.clear();
