/**
 * moderation/moderation.service.js: report / block / suspend / admin actions.
 *
 * All persistence goes through `store` (see store.mongo.js / store.memory.js), and all rules
 * come from policy.js, so this file is plain logic and is unit-tested without a database.
 *
 * Hooks (set once at startup):
 *   onRestrict({ userId, code, until })  → the socket layer disconnects that user's live sockets
 *   revokeSessions(userId)               → bans also revoke every refresh token
 */
import { POLICY, HOUR, REPORT_REASONS, isSevere, decideModeration, restrictionOf } from "./policy.js";

const err = (message, code, data) => Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const STATUSES = ["open", "dismissed", "actioned"];
const ACTIONS  = ["dismiss", "actioned", "suspend", "ban"];

export function createModerationService({ store, now = () => Date.now(), policy = POLICY } = {}) {
  const hooks = { onRestrict: () => {}, revokeSessions: async () => {} };
  // Only functions replace a hook: a stray `undefined` must never silently disable enforcement.
  const setHooks = (h = {}) => { for (const [k, v] of Object.entries(h)) if (typeof v === "function") hooks[k] = v; };
  const restrict = (payload) => { try { hooks.onRestrict(payload); } catch (e) { console.error("[moderation] onRestrict failed:", e.message); } };

  const validId = (id, name) => {
    if (!store.isValidId(String(id))) throw err(`${name} is not a valid id`, "INVALID_INPUT");
  };

  /* ── user-facing actions ─────────────────────────────────────────────── */

  async function fileReport({ reporterId, reportedId, reason, details, roomId, transcript = [] }) {
    if (!REPORT_REASONS.includes(reason)) throw err("Unknown report reason", "INVALID_REASON");
    validId(reporterId, "reporter"); validId(reportedId, "reported");
    if (String(reporterId) === String(reportedId)) throw err("You cannot report yourself", "INVALID_TARGET");

    const t = now();
    // Reporting the same person again within 24 h is a harmless no-op (and is not counted twice).
    if (await store.findRecentReport(reporterId, reportedId, t - policy.duplicateWindowMs)) {
      return { status: "duplicate", suspension: null };
    }
    if ((await store.countReportsBy(reporterId, t - HOUR)) >= policy.reportsPerHour) {
      throw err("Too many reports. Please try again later.", "RATE_LIMITED");
    }

    const { id } = await store.createReport({
      reporter: String(reporterId),
      reported: String(reportedId),
      reason,
      details: clean(details, policy.detailsMax),
      roomId: roomId ? String(roomId).slice(0, 80) : undefined,
      transcript: transcript.slice(-policy.transcriptMax).map((m) => ({
        who: m.who === "reporter" ? "reporter" : "reported",
        text: clean(m.text, policy.detailsMax),
        at: m.at,
      })),
      needsReview: isSevere(reason),
      createdAt: t,
      expireAt: t + policy.retentionMaxMs,
    });

    return { status: "created", reportId: id, suspension: await enforce(reportedId, id, t) };
  }

  /** Apply the automatic policy to `userId` after a new report. */
  async function enforce(userId, reportId, t) {
    const user = await store.getUser(userId);
    if (!user) return null;
    const reports = await store.recentReportsAbout(userId, t - policy.windowMs);
    const decision = decideModeration({ reports, user, now: t, policy });
    if (decision.action !== "suspend") return null;

    // Conditional update: if two reports race, only ONE of them actually suspends (and counts).
    if (!(await store.applySuspension(userId, { until: decision.until, now: t }))) return null;
    if (decision.needsReview) await store.markNeedsReview(reportId);

    const until = decision.until.toISOString();
    restrict({ userId: String(userId), code: "ACCOUNT_SUSPENDED", until });
    return { until, hours: decision.hours, needsReview: decision.needsReview };
  }

  async function blockUser(blockerId, blockedId) {
    validId(blockerId, "blocker"); validId(blockedId, "blocked");
    if (String(blockerId) === String(blockedId)) throw err("You cannot block yourself", "INVALID_TARGET");
    await store.addBlock(blockerId, blockedId);
  }

  /** → { code, until? } | null.  Used by socket auth. */
  async function getAccountStatus(userId) {
    if (!store.isValidId(String(userId))) return null;
    return restrictionOf(await store.getUser(userId), now());
  }

  /* ── admin actions ───────────────────────────────────────────────────── */

  async function assertModeratable(userId) {
    validId(userId, "user id");
    const user = await store.getUser(userId);
    if (!user) throw err("User not found", "NOT_FOUND");
    if (user.role === "admin") throw err("Admins cannot be moderated here", "FORBIDDEN");
    return user;
  }

  async function listReports({ status = "open", needsReview, limit = 50 } = {}) {
    if (!STATUSES.includes(status)) throw err("Unknown status", "INVALID_INPUT");
    const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    return store.listReports({ status, needsReview: needsReview === true || needsReview === "true" ? true : undefined, limit: n });
  }

  async function suspendUser({ userId, hours, adminId, reason }) {
    await assertModeratable(userId);
    const h = Number(hours);
    if (!Number.isFinite(h) || h < 1 || h > 720) throw err("hours must be between 1 and 720", "INVALID_INPUT");
    const t = now();
    const until = new Date(t + h * HOUR);
    await store.applySuspension(userId, { until, now: t, force: true });
    restrict({ userId: String(userId), code: "ACCOUNT_SUSPENDED", until: until.toISOString() });
    return { userId: String(userId), until: until.toISOString(), by: adminId, reason: clean(reason, 200) };
  }

  async function banUser({ userId, adminId, reason }) {
    await assertModeratable(userId);
    await store.setBan(userId, true);
    await hooks.revokeSessions(String(userId));
    restrict({ userId: String(userId), code: "ACCOUNT_BANNED" });
    return { userId: String(userId), banned: true, by: adminId, reason: clean(reason, 200) };
  }

  /** Lift a ban and/or suspension. Older reports will not re-trigger it (clean slate). */
  async function restoreUser({ userId }) {
    validId(userId, "user id");
    if (!(await store.getUser(userId))) throw err("User not found", "NOT_FOUND");
    await store.restoreUser(userId, { now: now() });
    return { userId: String(userId), restored: true };
  }

  async function resolveReport({ id, action, hours, adminId, note }) {
    validId(id, "report id");
    if (!ACTIONS.includes(action)) throw err("Unknown action", "INVALID_INPUT");
    const report = await store.getReport(id);
    if (!report) throw err("Report not found", "NOT_FOUND");
    if (report.status !== "open") throw err("Report is already resolved", "ALREADY_RESOLVED");

    if (action === "suspend") await suspendUser({ userId: report.reported, hours: hours ?? 24, adminId, reason: note });
    if (action === "ban")     await banUser({ userId: report.reported, adminId, reason: note });

    const t = now();
    const status = action === "dismiss" ? "dismissed" : "actioned";
    await store.resolveReport(id, {
      status, resolvedBy: adminId, resolvedAt: t,
      resolution: clean(note || action, 200),
      expireAt: t + policy.retentionAfterResolveMs,
    });
    return { id: String(id), status, action };
  }

  return { fileReport, blockUser, getAccountStatus, listReports, resolveReport, suspendUser, banUser, restoreUser, setHooks, policy };
}
