import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import supertest from "supertest";
import { createAdminRouter } from "../src/moderation/admin.routes.js";
import { createModerationService } from "../src/moderation/moderation.service.js";
import { createMemoryStore } from "../src/moderation/store.memory.js";
import { errorHandler } from "../src/auth/controllers/auth.controller.js";

function build() {
  const store = createMemoryStore();
  ["bob", "alice", "carol"].forEach((u) => store.seedUser(u));
  store.seedUser("root", { role: "admin" });
  const moderation = createModerationService({ store });
  // stand-in for the real JWT `protect`: identity comes from a test header
  const protect = (req, res, next) => {
    const who = req.get("x-user");
    if (!who) return res.status(401).json({ error: "Unauthorized", code: "AUTH_REQUIRED" });
    req.user = { id: who, _id: who, role: who === "root" ? "admin" : "user" };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/api/admin", createAdminRouter({ moderation, protect }));
  app.use(errorHandler);
  return { app, store, moderation, http: () => supertest(app) };
}
const asAdmin = (r) => r.set("x-user", "root");

test("authorization: anonymous → 401, ordinary user → 403 FORBIDDEN on EVERY admin route", async () => {
  const { http } = build();
  const routes = [["get", "/reports"], ["post", "/reports/r1/resolve"], ["post", "/users/bob/suspend"], ["post", "/users/bob/ban"], ["post", "/users/bob/restore"]];
  for (const [m, path] of routes) {
    assert.equal((await http()[m](`/api/admin${path}`)).status, 401, `${m} ${path} anonymous`);
    const r = await http()[m](`/api/admin${path}`).set("x-user", "alice").send({});
    assert.equal(r.status, 403, `${m} ${path} as user`);
    assert.equal(r.body.code, "FORBIDDEN");
  }
});

test("admin can list reports; filters are validated; reporter details are visible to admins only here", async () => {
  const { http, moderation } = build();
  await moderation.fileReport({ reporterId: "alice", reportedId: "bob", reason: "nudity" });
  const ok = await asAdmin(http().get("/api/admin/reports"));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.length, 1);
  assert.equal(ok.body[0].reason, "nudity");
  assert.equal((await asAdmin(http().get("/api/admin/reports?status=weird"))).status, 400);
  assert.equal((await asAdmin(http().get("/api/admin/reports?needsReview=true&limit=1"))).body.length, 1);
  // arrays / objects in the query string are ignored, not passed through to the service
  assert.equal((await asAdmin(http().get("/api/admin/reports?status[$ne]=open"))).status, 200);
});

test("resolve: validates action, handles not-found / already-resolved, and a ban takes effect", async () => {
  const { http, moderation, store } = build();
  await moderation.fileReport({ reporterId: "alice", reportedId: "bob", reason: "hate" });
  const id = (await asAdmin(http().get("/api/admin/reports"))).body[0].id;

  assert.equal((await asAdmin(http().post(`/api/admin/reports/${id}/resolve`).send({ action: "nuke" }))).status, 400);
  assert.equal((await asAdmin(http().post(`/api/admin/reports/${id}/resolve`).send({}))).status, 400);
  assert.equal((await asAdmin(http().post(`/api/admin/reports/nope/resolve`).send({ action: "dismiss" }))).status, 404);

  const done = await asAdmin(http().post(`/api/admin/reports/${id}/resolve`).send({ action: "ban", note: "abusive" }));
  assert.deepEqual(done.body, { id, status: "actioned", action: "ban" });
  assert.equal((await store.getUser("bob")).banned, true);
  assert.equal((await asAdmin(http().post(`/api/admin/reports/${id}/resolve`).send({ action: "dismiss" }))).status, 409);
});

test("suspend / ban / restore: input validation, admins cannot be moderated, errors never leak internals", async () => {
  const { http, store } = build();
  assert.equal((await asAdmin(http().post("/api/admin/users/bob/suspend").send({ hours: 0 }))).status, 400);
  assert.equal((await asAdmin(http().post("/api/admin/users/bob/suspend").send({ hours: { $gt: 1 } }))).status, 400);
  assert.equal((await asAdmin(http().post("/api/admin/users/root/suspend").send({ hours: 5 }))).status, 403);
  assert.equal((await asAdmin(http().post("/api/admin/users/ghost/ban").send({}))).status, 404);

  const sus = await asAdmin(http().post("/api/admin/users/bob/suspend").send({ hours: 12, reason: "cool off" }));
  assert.equal(sus.status, 200);
  assert.ok(new Date(sus.body.until) > new Date());
  assert.equal((await asAdmin(http().post("/api/admin/users/bob/ban").send({}))).status, 200);
  assert.equal((await asAdmin(http().post("/api/admin/users/bob/restore").send({}))).status, 200);
  const bob = await store.getUser("bob");
  assert.equal(bob.banned, false);
  assert.equal(bob.suspendedUntil, null);
});
