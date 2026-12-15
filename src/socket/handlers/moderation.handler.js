/**
 * socket/handlers/moderation.handler.js: report-peer / block-peer.
 *
 * Security properties:
 *  - The client NEVER says who to report. The server resolves the target from its own call
 *    state: the current partner, or the partner of the call that ended < partnerWindowMs ago.
 *    (Anything else in the payload is ignored, so reports cannot be forged against a third party.)
 *  - The reporter's identity is never sent to anyone but admins.
 *  - Every event is acknowledged: { ok: true, ... } | { ok: false, code }.
 */

import { getState } from "../socket.state.js";
import { leaveRoom } from "../services/room.service.js";
import { snapshot } from "../../moderation/callLog.js";
import { POLICY } from "../../moderation/policy.js";
import { debug } from "../utils/debug.js";

export const moderationHandler = (socket, io, { moderation, partnerWindowMs = POLICY.partnerWindowMs, now = Date.now } = {}) => {
  const safeAck = (ack) => (typeof ack === "function" ? ack : () => {});
  // socket.emit("event", callback) arrives as (callback, undefined): normalise to (payload, ack)
  const args = (payload, ack) => (typeof payload === "function" ? [undefined, payload] : [payload, ack]);

  /** → { userId, roomId, transcript, live } | null */
  const resolveTarget = () => {
    const state = getState(socket.id);
    if (!state) return null;

    if (state.currentRoom && state.peerId) {
      const peer = getState(state.peerId);
      if (peer?.userId && peer.currentRoom === state.currentRoom) {
        return { userId: peer.userId, roomId: state.currentRoom, transcript: snapshot(state.currentRoom), live: true };
      }
    }
    const last = state.lastPartner;
    if (last && now() - last.endedAt <= partnerWindowMs) {
      return { userId: last.userId, roomId: last.roomId, transcript: last.transcript, live: false };
    }
    return null;
  };

  const fail = (done, e) => {
    if (!e.code) console.error("[moderation] unexpected error:", e);
    done({ ok: false, code: e.code ?? "MODERATION_FAILED" });
  };

  socket.on("report-peer", async (...raw) => {
    const [payload, ack] = args(...raw);
    const done = safeAck(ack);
    try {
      const reporterId = getState(socket.id)?.userId;
      if (!reporterId) return done({ ok: false, code: "NO_ACCOUNT" });

      const body = payload && typeof payload === "object" ? payload : {};
      const target = resolveTarget();
      if (!target) return done({ ok: false, code: "NO_PARTNER" });

      const result = await moderation.fileReport({
        reporterId,
        reportedId: target.userId,
        reason: typeof body.reason === "string" ? body.reason : undefined,
        details: typeof body.details === "string" ? body.details : "",
        roomId: target.roomId,
        // label each line from the REPORTER's point of view
        transcript: target.transcript.map((m) => ({ who: m.from === String(reporterId) ? "reporter" : "reported", text: m.text, at: m.at })),
      });

      if (body.block === true) await moderation.blockUser(reporterId, target.userId);
      if (target.live) leaveRoom(socket, io);   // the reporter is separated from the partner immediately

      debug(`[report] ${result.status} against ${target.userId}${result.suspension ? " → suspended" : ""}`);
      done({ ok: true, duplicate: result.status === "duplicate", blocked: body.block === true, leftCall: target.live });
    } catch (e) { fail(done, e); }
  });

  socket.on("block-peer", async (...raw) => {
    const [, ack] = args(...raw);
    const done = safeAck(ack);
    try {
      const state = getState(socket.id);
      if (!state?.userId) return done({ ok: false, code: "NO_ACCOUNT" });
      const target = resolveTarget();
      if (!target) return done({ ok: false, code: "NO_PARTNER" });

      await moderation.blockUser(state.userId, target.userId);
      state.blocked?.add(String(target.userId));   // effective for this session's next search immediately
      if (target.live) leaveRoom(socket, io);
      done({ ok: true, leftCall: target.live });
    } catch (e) { fail(done, e); }
  });
};
