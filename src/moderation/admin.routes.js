/**
 * moderation/admin.routes.js: admin-only moderation API (mounted at /api/admin).
 *
 *   GET  /reports?status=open&needsReview=true&limit=50
 *   POST /reports/:id/resolve   { action: "dismiss"|"actioned"|"suspend"|"ban", hours?, note? }
 *   POST /users/:id/suspend     { hours, reason? }
 *   POST /users/:id/ban         { reason? }
 *   POST /users/:id/restore     (lifts a ban and/or suspension)
 *
 * Every route requires a valid access token AND role === "admin". Ids come from the URL
 * (always strings) and are validated by the service before any query.
 */
import { Router } from "express";

const forbidden = () => Object.assign(new Error("Admin access required"), { code: "FORBIDDEN" });

export const requireAdmin = (req, _res, next) =>
  req.user?.role === "admin" ? next() : next(forbidden());

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((r) => res.json(r)).catch(next);
const str = (v) => (typeof v === "string" ? v : undefined);

export function createAdminRouter({ moderation, protect, requireRole = requireAdmin }) {
  const router = Router();
  router.use(protect, requireRole);

  router.get("/reports", wrap((req) =>
    moderation.listReports({ status: str(req.query.status) ?? "open", needsReview: str(req.query.needsReview), limit: str(req.query.limit) })));

  router.post("/reports/:id/resolve", wrap((req) =>
    moderation.resolveReport({ id: req.params.id, action: str(req.body?.action), hours: req.body?.hours, note: str(req.body?.note), adminId: String(req.user._id ?? req.user.id) })));

  router.post("/users/:id/suspend", wrap((req) =>
    moderation.suspendUser({ userId: req.params.id, hours: req.body?.hours, reason: str(req.body?.reason), adminId: String(req.user._id ?? req.user.id) })));

  router.post("/users/:id/ban", wrap((req) =>
    moderation.banUser({ userId: req.params.id, reason: str(req.body?.reason), adminId: String(req.user._id ?? req.user.id) })));

  router.post("/users/:id/restore", wrap((req) => moderation.restoreUser({ userId: req.params.id })));

  return router;
}
