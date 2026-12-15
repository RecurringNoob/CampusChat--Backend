import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { decideModeration, restrictionOf, assertUserActive, POLICY, HOUR, isSevere, REPORT_REASONS } from "../src/moderation/policy.js";

const NOW = 1_800_000_000_000;
const rep = (reporter, reason = "harassment", ageMs = 1000) => ({ reporter, reason, createdAt: NOW - ageMs });
const user = (extra = {}) => ({ id: "target", suspensionCount: 0, ...extra });
const decide = (reports, u = user()) => decideModeration({ reports, user: u, now: NOW });

test("fewer than 3 distinct reporters: nothing happens", () => {
  assert.equal(decide([rep("a"), rep("b")]).action, "none");
  assert.equal(decide([]).action, "none");
});

test("3 distinct reporters → 24 h suspension (first offence); not flagged for review", () => {
  const d = decide([rep("a"), rep("b"), rep("c")]);
  assert.equal(d.action, "suspend");
  assert.equal(d.hours, 24);
  assert.equal(d.until.getTime(), NOW + 24 * HOUR);
  assert.equal(d.needsReview, false);
});

test("ANTI-SPAM: one person reporting five times counts once", () => {
  assert.equal(decide(Array.from({ length: 5 }, () => rep("a"))).action, "none");
  assert.equal(decide([rep("a"), rep("a"), rep("a"), rep("b")]).action, "none");
});

test("self-reports never count", () => {
  assert.equal(decide([rep("target"), rep("target"), rep("a"), rep("b")]).action, "none");
});

test("SEVERE reasons (nudity, underage): 2 distinct reporters suspend AND flag for admin review", () => {
  const d = decide([rep("a", "nudity"), rep("b", "underage")]);
  assert.equal(d.action, "suspend");
  assert.equal(d.needsReview, true);
  assert.equal(decide([rep("a", "nudity"), rep("b", "spam")]).action, "none", "1 severe + 1 mild is not enough");
  assert.equal(decide([rep("a", "nudity"), rep("a", "nudity")]).action, "none", "same reporter twice");
});

test("window: reports older than 7 days are ignored", () => {
  const old = 8 * 24 * HOUR;
  assert.equal(decide([rep("a"), rep("b"), rep("c", "harassment", old)]).action, "none");
  assert.equal(decide([rep("a"), rep("b"), rep("c", "harassment", POLICY.windowMs - 5000)]).action, "suspend");
});

test("a suspension is a CLEAN SLATE: reports from before it never count again", () => {
  const u = user({ lastSuspendedAt: new Date(NOW - 10 * HOUR), suspendedUntil: new Date(NOW - 5 * HOUR), suspensionCount: 1 });
  const before = [rep("a", "harassment", 11 * HOUR), rep("b", "harassment", 12 * HOUR), rep("c", "harassment", 13 * HOUR)];
  assert.equal(decide(before, u).action, "none");
  assert.equal(decide([...before, rep("d")], u).action, "none", "1 new reporter is not 3");
  assert.equal(decide([rep("d"), rep("e"), rep("f")], u).action, "suspend");
});

test("escalation ladder 24h → 72h → 168h (capped); repeat offenders are flagged from the 3rd suspension", () => {
  const three = [rep("a"), rep("b"), rep("c")];
  assert.deepEqual([0, 1, 2, 3, 9].map((n) => decide(three, user({ suspensionCount: n })).hours), [24, 72, 168, 168, 168]);
  assert.deepEqual([0, 1, 2, 3].map((n) => decide(three, user({ suspensionCount: n })).needsReview), [false, false, true, true]);
});

test("no stacking: an already-suspended or banned account is left alone; an expired suspension is not", () => {
  const three = [rep("a"), rep("b"), rep("c")];
  assert.equal(decide(three, user({ suspendedUntil: new Date(NOW + HOUR) })).action, "none");
  assert.equal(decide(three, user({ banned: true })).action, "none");
  assert.equal(decide(three, user({ suspendedUntil: new Date(NOW - HOUR) })).action, "suspend");
  assert.equal(decideModeration({ reports: three, user: null, now: NOW }).action, "none");
});

test("restrictionOf / assertUserActive", () => {
  assert.equal(restrictionOf(null), null);
  assert.equal(restrictionOf({}), null);
  assert.equal(restrictionOf({ suspendedUntil: new Date(NOW - 1) }, NOW), null, "expired suspension is not a restriction");
  assert.deepEqual(restrictionOf({ suspendedUntil: new Date(NOW + HOUR) }, NOW), { code: "ACCOUNT_SUSPENDED", until: new Date(NOW + HOUR).toISOString() });
  assert.deepEqual(restrictionOf({ banned: true, suspendedUntil: new Date(NOW + HOUR) }, NOW), { code: "ACCOUNT_BANNED" }, "ban wins");
  assert.doesNotThrow(() => assertUserActive({ fullName: "ok" }, NOW));
  assert.throws(() => assertUserActive({ suspendedUntil: new Date(NOW + HOUR) }, NOW), (e) => e.code === "ACCOUNT_SUSPENDED" && e.data.until === new Date(NOW + HOUR).toISOString());
  assert.throws(() => assertUserActive({ banned: true }, NOW), (e) => e.code === "ACCOUNT_BANNED" && Object.keys(e.data).length === 0);
});

test("reason list is what the UI offers; only nudity/underage are severe", () => {
  assert.deepEqual([...REPORT_REASONS].sort(), ["harassment", "hate", "nudity", "other", "spam", "underage"]);
  assert.deepEqual(REPORT_REASONS.filter(isSevere).sort(), ["nudity", "underage"]);
});

test("PRIVACY: a user's own profile never exposes moderation state (ban, suspension history, counts)", async () => {
  const { default: User } = await import("../src/auth/models/user.model.js");
  const u = new User({ email: "a@lnmiit.ac.in", fullName: "A", banned: true, suspendedUntil: new Date(), suspensionCount: 3, lastSuspendedAt: new Date() });
  const json = u.toProfileJSON();
  for (const k of ["banned", "suspendedUntil", "suspensionCount", "lastSuspendedAt", "blockedUsers"]) assert.ok(!(k in json), `${k} must not be in the profile`);
});

test("the User model defaults: a new account is not restricted", async () => {
  const { default: User } = await import("../src/auth/models/user.model.js");
  const u = new User({ email: "b@lnmiit.ac.in", fullName: "B" });
  assert.equal(restrictionOf(u), null);
  assert.equal(u.banned, false);
  assert.equal(u.suspensionCount, 0);
});
