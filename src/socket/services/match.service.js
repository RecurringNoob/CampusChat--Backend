/**
 * socket/services/match.service.js
 *
 * Changes vs. the previous version:
 *  - Never pairs an account with itself (two tabs), blocked users (either direction), or
 *    the same partner again within REMATCH_COOLDOWN_MS.
 *  - Room ids are unguessable (room-<uuid>) instead of derived from the two socket ids.
 *  - The server joins BOTH sockets to the room at match time; the client's "join-room"
 *    becomes a harmless no-op, which removes the "offer arrives before peer joined" race.
 *  - Interests are normalised (trim/lowercase/limit) before scoring.
 *
 * Pick + claim is fully synchronous (no await between them), so on Node's single thread it
 * is already atomic. If you ever add an await inside _tryMatch, re-introduce a claim step.
 */

import crypto from "crypto";
import { getState, setState, getAllSearching } from "../socket.state.js";
import { startCall } from "../../moderation/callLog.js";

export const MATCH_TIMEOUT_MS    = 30_000;
export const REMATCH_COOLDOWN_MS = 2 * 60_000;

const recentPairs = new Map(); // "idA|idB" -> expiry (ms)
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/* ─── enqueue ─── */
export const enqueueMatch = (socket, io) => {
  const state = getState(socket.id);
  if (!state) return;
  if (state.matchState.searching || state.matchState.matched) return;

  setState(socket.id, { matchState: { searching: true, matched: false } });

  const timeout = setTimeout(() => {
    const current = getState(socket.id);
    if (current?.matchState.searching) {
      setState(socket.id, { matchState: { searching: false, matched: false }, matchTimeout: null });
      io.to(socket.id).emit("match-timeout");
    }
  }, MATCH_TIMEOUT_MS);
  timeout.unref?.();

  setState(socket.id, { matchTimeout: timeout });
  _tryMatch(socket, io);
};

/* ─── core matching ─── */
const _eligible = (me, cand, io, now) => {
  if (cand.id === me.id) return false;
  if (!io.sockets.sockets.has(cand.id)) return false;                       // stale entry
  if (me.userId && cand.userId && me.userId === cand.userId) return false;   // same account
  if (me.blocked.has(cand.userId) || cand.blocked.has(me.userId)) return false;
  const exp = recentPairs.get(pairKey(me.userId ?? me.id, cand.userId ?? cand.id));
  if (exp && exp > now) return false;                                        // just talked
  return true;
};

const _tryMatch = (socket, io) => {
  const me = getState(socket.id);
  if (!me?.matchState.searching) return;

  const now = Date.now();
  const candidates = getAllSearching().filter((c) => _eligible(me, c, io, now));
  if (candidates.length === 0) return;

  // Highest shared-interest score wins; ties go to whoever has waited longest
  // (Map insertion order + stable sort).
  const best = candidates
    .map((candidate) => ({ candidate, score: _interestScore(me.meta, candidate.meta) }))
    .sort((a, b) => b.score - a.score)[0].candidate;

  const mine  = io.sockets.sockets.get(socket.id);
  const theirs = io.sockets.sockets.get(best.id);
  if (!mine || !theirs) return;

  _clearMatchTimeout(socket.id);
  _clearMatchTimeout(best.id);

  const roomId = `room-${crypto.randomUUID()}`;
  recentPairs.set(pairKey(me.userId ?? me.id, best.userId ?? best.id), now + REMATCH_COOLDOWN_MS);
  if (recentPairs.size > 1000) for (const [k, exp] of recentPairs) if (exp <= now) recentPairs.delete(k);

  mine.join(roomId);
  theirs.join(roomId);
  startCall(roomId, me.userId, best.userId);   // who is in this call (for reports)

  setState(socket.id, { matchState: { searching: false, matched: true }, currentRoom: roomId, peerId: best.id });
  setState(best.id,   { matchState: { searching: false, matched: true }, currentRoom: roomId, peerId: socket.id });

  io.to(socket.id).emit("match-found", { roomId, remoteId: best.id, initiator: true  });
  io.to(best.id).emit("match-found",   { roomId, remoteId: socket.id, initiator: false });
};

/* ─── cleanup (disconnect, cancel, leave) ─── */
export const cleanupMatch = (socketId) => {
  const state = getState(socketId);
  if (!state) return;
  _clearMatchTimeout(socketId);
  setState(socketId, { matchState: { searching: false, matched: state.matchState.matched }, matchTimeout: null });
};

/* ─── profile (loaded server-side from the DB; client meta is only a fallback) ─── */
export const registerMeta = (socketId, meta) => {
  const interests = Array.isArray(meta?.interests)
    ? [...new Set(meta.interests.filter((i) => typeof i === "string")
        .map((i) => i.trim().toLowerCase().slice(0, 30)).filter(Boolean))].slice(0, 10)
    : [];
  setState(socketId, { meta: { ...meta, interests } });
};

export const setBlocked = (socketId, ids = []) =>
  setState(socketId, { blocked: new Set(ids.map(String)) });

/* ─── helpers ─── */
const _clearMatchTimeout = (socketId) => {
  const state = getState(socketId);
  if (state?.matchTimeout) {
    clearTimeout(state.matchTimeout);
    setState(socketId, { matchTimeout: null });
  }
};

const _interestScore = (a, b) => {
  if (!a?.interests?.length || !b?.interests?.length) return 0;
  const setB = new Set(b.interests);
  return a.interests.filter((i) => setB.has(i)).length;
};

export const _resetForTests = () => recentPairs.clear();
