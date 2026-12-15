/**
 * moderation/store.memory.js: in-memory store with the same semantics as store.mongo.js.
 * Used by the unit/socket/e2e tests and handy for local development without MongoDB.
 */
export function createMemoryStore({ autoSeed = false } = {}) {   // autoSeed: unknown accounts are created on first sight (e2e/dev)
  const users = new Map();    // id -> { id, role, banned, suspendedUntil, lastSuspendedAt, suspensionCount, blockedUsers, interests }
  const reports = [];
  let seq = 0;
  const T = (v) => (v instanceof Date ? v.getTime() : Number(v));
  const ensure = (id) => { const k = String(id); if (!users.has(k) && autoSeed) store.seedUser(k); return users.get(k); };

  const store = {
    seedUser(id, props = {}) {
      users.set(String(id), { id: String(id), role: "user", banned: false, suspendedUntil: null, lastSuspendedAt: null, suspensionCount: 0, blockedUsers: [], interests: [], ...props });
      return users.get(String(id));
    },
    _users: users,
    _reports: reports,

    isValidId: (id) => typeof id === "string" && id.length > 0,

    async countReportsBy(reporterId, since) {
      return reports.filter((r) => r.reporter === String(reporterId) && r.createdAt >= since).length;
    },
    async findRecentReport(reporterId, reportedId, since) {
      return reports.find((r) => r.reporter === String(reporterId) && r.reported === String(reportedId) && r.createdAt >= since) ?? null;
    },
    async createReport(d) {
      const id = `r${++seq}`;
      reports.push({ ...d, id, status: "open" });
      return { id };
    },
    async markNeedsReview(id) { const r = reports.find((x) => x.id === id); if (r) r.needsReview = true; },
    async recentReportsAbout(reportedId, since) {
      return reports.filter((r) => r.reported === String(reportedId) && r.createdAt >= since)
        .map(({ reporter, reason, createdAt }) => ({ reporter, reason, createdAt }));
    },

    async getUser(id) { const u = ensure(id); return u ? { ...u } : null; },

    async applySuspension(id, { until, now, force = false }) {
      const u = ensure(id);
      if (!u || u.banned) return false;
      if (!force && u.suspendedUntil && T(u.suspendedUntil) > now) return false;
      u.suspendedUntil = until; u.lastSuspendedAt = now; u.suspensionCount += 1;
      return true;
    },
    async setBan(id, banned) { const u = ensure(id); if (u) u.banned = banned; return !!u; },
    async restoreUser(id, { now }) {
      const u = ensure(id); if (!u) return false;
      u.banned = false; u.suspendedUntil = null; u.lastSuspendedAt = now; return true;
    },
    async addBlock(blockerId, blockedId) {
      const u = ensure(blockerId);
      if (u && !u.blockedUsers.includes(String(blockedId))) u.blockedUsers.push(String(blockedId));
    },
    /** What the matchmaker loads on every search (mirrors the real User fields). */
    getProfile(id) { const u = ensure(id); return u ? { interests: u.interests, blockedUsers: [...u.blockedUsers] } : null; },

    async listReports({ status, needsReview, limit }) {
      return reports
        .filter((r) => r.status === status && (needsReview === undefined || r.needsReview === needsReview))
        .sort((a, b) => Number(!!b.needsReview) - Number(!!a.needsReview) || b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async getReport(id) { const r = reports.find((x) => x.id === id); return r ? { ...r } : null; },
    async resolveReport(id, patch) { const r = reports.find((x) => x.id === id); if (r) Object.assign(r, patch); return !!r; },
  };
  return store;
}
