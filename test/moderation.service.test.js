import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createModerationService } from "../src/moderation/moderation.service.js";
import { createMemoryStore } from "../src/moderation/store.memory.js";
import { POLICY, HOUR } from "../src/moderation/policy.js";

function setup(users = ["bob", "alice", "carol", "dave", "erin"]) {
  const store = createMemoryStore();
  users.forEach((u) => store.seedUser(u));
  store.seedUser("root", { role: "admin" });
  const clock = { t: 1_800_000_000_000 };
  const service = createModerationService({ store, now: () => clock.t });
  const restricted = [], revoked = [];
  service.setHooks({ onRestrict: (p) => restricted.push(p), revokeSessions: async (id) => revoked.push(id) });
  const report = (by, over = {}) => service.fileReport({ reporterId: by, reportedId: "bob", reason: "harassment", ...over });
  return { store, clock, service, restricted, revoked, report };
}
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code, `expected ${code}`);

test("validation: reason enum, self-report, ids", async () => {
  const { report, service } = setup();
  await rejects(report("alice", { reason: "boring" }), "INVALID_REASON");
  await rejects(report("alice", { reason: undefined }), "INVALID_REASON");
  await rejects(service.fileReport({ reporterId: "bob", reportedId: "bob", reason: "spam" }), "INVALID_TARGET");
  await rejects(service.fileReport({ reporterId: "", reportedId: "bob", reason: "spam" }), "INVALID_INPUT");
  await rejects(service.blockUser("bob", "bob"), "INVALID_TARGET");
});

test("a report stores trimmed details and at most 20 transcript lines, labelled", async () => {
  const { report, store } = setup();
  const transcript = Array.from({ length: 30 }, (_, i) => ({ who: i % 2 ? "reporter" : "reported", text: `m${i}`, at: i }));
  await report("alice", { details: "  " + "x".repeat(900) + "  ", transcript, roomId: "room-1" });
  const [r] = store._reports;
  assert.equal(r.details.length, POLICY.detailsMax);
  assert.equal(r.transcript.length, 20);
  assert.equal(r.transcript[0].text, "m10");
  assert.equal(r.transcript.at(-1).text, "m29");
  assert.ok(r.transcript.every((m) => m.who === "reporter" || m.who === "reported"));
  assert.equal(r.status, "open");
});

test("duplicate: reporting the same person again within 24 h is a no-op, after 24 h it counts again", async () => {
  const { report, store, clock } = setup();
  assert.equal((await report("alice")).status, "created");
  assert.equal((await report("alice")).status, "duplicate");
  assert.equal(store._reports.length, 1);
  clock.t += 25 * HOUR;
  assert.equal((await report("alice")).status, "created");
});

test("rate limit: 10 reports per hour per reporter, then RATE_LIMITED; allowed again an hour later", async () => {
  const { service, store, clock } = setup();
  for (let i = 0; i < 12; i++) store.seedUser(`t${i}`);
  for (let i = 0; i < 10; i++) await service.fileReport({ reporterId: "alice", reportedId: `t${i}`, reason: "spam" });
  await rejects(service.fileReport({ reporterId: "alice", reportedId: "t10", reason: "spam" }), "RATE_LIMITED");
  clock.t += HOUR + 1000;
  assert.equal((await service.fileReport({ reporterId: "alice", reportedId: "t10", reason: "spam" })).status, "created");
});

test("3 distinct reporters suspend for 24 h: the hook fires once, the user record is updated", async () => {
  const { report, store, restricted, clock } = setup();
  assert.equal((await report("alice")).suspension, null);
  assert.equal((await report("carol")).suspension, null);
  const r = await report("dave");
  assert.equal(r.suspension.hours, 24);
  assert.equal(r.suspension.until, new Date(clock.t + 24 * HOUR).toISOString());
  assert.equal(restricted.length, 1);
  assert.deepEqual(restricted[0], { userId: "bob", code: "ACCOUNT_SUSPENDED", until: r.suspension.until });
  const bob = await store.getUser("bob");
  assert.equal(bob.suspensionCount, 1);
  assert.equal(new Date(bob.suspendedUntil).getTime(), clock.t + 24 * HOUR);
});

test("RACE: two reports arriving together can only suspend once (conditional update)", async () => {
  const { report, store, restricted } = setup();
  await report("alice"); await report("carol");
  const results = await Promise.all([report("dave"), report("erin")]);
  assert.equal(results.filter((r) => r.suspension).length, 1);
  assert.equal(restricted.length, 1);
  assert.equal((await store.getUser("bob")).suspensionCount, 1);
});

test("after a suspension: a single new report does not re-suspend; three new ones escalate to 72 h", async () => {
  const { report, service, store, clock } = setup(["bob", "alice", "carol", "dave", "erin", "fay", "gus"]);
  await report("alice"); await report("carol"); await report("dave");              // → suspended 24 h
  clock.t += 25 * HOUR;                                                            // suspension over
  assert.equal((await report("erin")).suspension, null);                           // only 1 NEW reporter
  assert.equal((await report("fay")).suspension, null);
  const third = await report("gus");
  assert.equal(third.suspension.hours, 72);
  assert.equal((await store.getUser("bob")).suspensionCount, 2);
  assert.equal(await service.getAccountStatus("bob").then((s) => s.code), "ACCOUNT_SUSPENDED");
});

test("severe reasons: 2 reporters suspend and flag the report for admin review", async () => {
  const { report, store } = setup();
  await report("alice", { reason: "nudity" });
  const r = await report("carol", { reason: "underage" });
  assert.equal(r.suspension.needsReview, true);
  assert.ok(store._reports.every((x) => x.needsReview === true));
});

test("getAccountStatus: suspended / expired / banned / unknown", async () => {
  const { service, store, clock } = setup();
  assert.equal(await service.getAccountStatus("bob"), null);
  assert.equal(await service.getAccountStatus("nobody"), null);
  await service.suspendUser({ userId: "bob", hours: 2, adminId: "root" });
  assert.equal((await service.getAccountStatus("bob")).code, "ACCOUNT_SUSPENDED");
  clock.t += 3 * HOUR;
  assert.equal(await service.getAccountStatus("bob"), null);
  await store.setBan("bob", true);
  assert.deepEqual(await service.getAccountStatus("bob"), { code: "ACCOUNT_BANNED" });
});

test("block is idempotent and stored on the blocker", async () => {
  const { service, store } = setup();
  await service.blockUser("alice", "bob"); await service.blockUser("alice", "bob");
  assert.deepEqual(store.getProfile("alice").blockedUsers, ["bob"]);
});

/* ───────── admin actions ───────── */

test("admin: suspend clamps hours, refuses admins, notifies; ban revokes sessions; restore lifts both", async () => {
  const { service, restricted, revoked, store } = setup();
  await rejects(service.suspendUser({ userId: "bob", hours: 0, adminId: "root" }), "INVALID_INPUT");
  await rejects(service.suspendUser({ userId: "bob", hours: 721, adminId: "root" }), "INVALID_INPUT");
  await rejects(service.suspendUser({ userId: "bob", hours: "abc", adminId: "root" }), "INVALID_INPUT");
  await rejects(service.suspendUser({ userId: "root", hours: 5, adminId: "root" }), "FORBIDDEN");
  await rejects(service.banUser({ userId: "root", adminId: "root" }), "FORBIDDEN");
  await rejects(service.banUser({ userId: "ghost", adminId: "root" }), "NOT_FOUND");

  await service.suspendUser({ userId: "bob", hours: 5, adminId: "root" });
  assert.equal(restricted.at(-1).code, "ACCOUNT_SUSPENDED");
  await service.banUser({ userId: "bob", adminId: "root", reason: "abuse" });
  assert.deepEqual(revoked, ["bob"]);
  assert.equal(restricted.at(-1).code, "ACCOUNT_BANNED");
  assert.equal((await store.getUser("bob")).banned, true);

  await service.restoreUser({ userId: "bob" });
  const bob = await store.getUser("bob");
  assert.equal(bob.banned, false);
  assert.equal(await service.getAccountStatus("bob"), null);
});

test("admin: list reports (status filter, review first, limit clamped) and resolve", async () => {
  const { service, report, store } = setup();
  await report("alice");
  await report("carol", { reason: "nudity" });
  const open = await service.listReports({});
  assert.equal(open.length, 2);
  assert.equal(open[0].needsReview, true, "reports needing review come first");
  assert.equal((await service.listReports({ needsReview: "true" })).length, 1);
  assert.equal((await service.listReports({ limit: "0" })).length >= 1, true, "limit is clamped to at least 1");
  await rejects(service.listReports({ status: "weird" }), "INVALID_INPUT");

  const id = open[1].id;
  await rejects(service.resolveReport({ id, action: "explode", adminId: "root" }), "INVALID_INPUT");
  assert.deepEqual(await service.resolveReport({ id, action: "dismiss", adminId: "root", note: "false report" }), { id, status: "dismissed", action: "dismiss" });
  await rejects(service.resolveReport({ id, action: "dismiss", adminId: "root" }), "ALREADY_RESOLVED");
  await rejects(service.resolveReport({ id: "nope", action: "dismiss", adminId: "root" }), "NOT_FOUND");
  assert.equal((await service.listReports({})).length, 1);
  assert.ok(store._reports.find((r) => r.id === id).expireAt > Date.now() - 1, "resolved reports get a retention deadline");

  const other = open[0].id;
  await service.resolveReport({ id: other, action: "ban", adminId: "root" });
  assert.equal((await store.getUser("bob")).banned, true);
});

test("hooks: setHooks ignores undefined/non-functions, so enforcement cannot be silently disabled", async () => {
  const { service, report, restricted } = setup();
  service.setHooks({ onRestrict: undefined });
  service.setHooks({ onRestrict: "nope" });
  service.setHooks();
  await report("alice"); await report("carol"); await report("dave");
  assert.equal(restricted.length, 1, "the original hook is still installed");
});
