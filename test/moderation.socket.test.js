import { sleep } from "./helpers.js";
import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";
import { io as connect } from "socket.io-client";
import { initSocket } from "../src/socket/index.js";
import { _resetForTests } from "../src/socket/services/match.service.js";
import { _reset as resetCallLog } from "../src/moderation/callLog.js";
import { createModerationService } from "../src/moderation/moderation.service.js";
import { createMemoryStore } from "../src/moderation/store.memory.js";
import { HOUR } from "../src/moderation/policy.js";

let env, clients;
const NAMES = ["alice", "bob", "carol", "dave", "erin", "sue", "root"];

beforeEach(async () => {
  _resetForTests(); resetCallLog(); clients = [];
  const store = createMemoryStore();
  NAMES.forEach((n) => store.seedUser(n));
  store._users.get("root").role = "admin";
  const moderation = createModerationService({ store });
  const revoked = [];
  moderation.setHooks({ revokeSessions: async (id) => revoked.push(id) });
  const server = http.createServer();
  // initSocket installs the onRestrict hook that disconnects restricted users' live sockets
  initSocket(server, { moderation, loadProfile: async (id) => store.getProfile(id), searchLimit: { max: 1000, windowMs: 1000 }, partnerWindowMs: 400 });
  await new Promise((r) => server.listen(0, r));
  env = { store, moderation, revoked, server, url: `http://localhost:${server.address().port}` };
});
afterEach(async () => {
  clients.forEach((c) => c.close()); await sleep(30);
  env.server.closeAllConnections?.(); env.server.close();
});

const tokenFor = (sub) => jwt.sign({ sub }, process.env.JWT_SECRET, { expiresIn: "15m" });
function client(account) {
  const s = connect(env.url, { auth: { token: tokenFor(account) }, transports: ["websocket"], forceNew: true, reconnection: false });
  s.account = account; s.ev = [];
  s.onAny((e, p) => s.ev.push([e, p]));
  s.got = (e) => s.ev.filter(([n]) => n === e).map(([, p]) => p);
  clients.push(s);
  return new Promise((res, rej) => { s.on("connect", () => res(s)); s.on("connect_error", rej); });
}
const ack = (s, event, payload) => new Promise((res) => s.timeout(3000).emit(event, payload, (err, r) => res(err ? { timeout: true } : r)));
async function callBetween(a, b) {                       // a waits, b arrives → matched
  a.emit("find-match"); await sleep(40); b.emit("find-match"); await sleep(120);
}
test("report during a call: acknowledged, the reporter leaves the call, the partner is told only that they left", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  const r = await ack(alice, "report-peer", { reason: "harassment", details: "rude" });
  assert.deepEqual(r, { ok: true, duplicate: false, blocked: false, leftCall: true });
  await sleep(80);
  assert.equal(bob.got("peer-left").length, 1);
  assert.equal(env.store._reports.length, 1);
  assert.equal(env.store._reports[0].reporter, "alice");
  assert.equal(env.store._reports[0].reported, "bob");
  assert.ok(!JSON.stringify(bob.ev).includes("alice"), "the reported user never learns who reported them");
});

test("SECURITY: the client cannot choose who to report (extra fields are ignored; no partner → NO_PARTNER)", async () => {
  const [alice, bob, carol] = [await client("alice"), await client("bob"), await client("carol")];
  assert.deepEqual(await ack(carol, "report-peer", { reason: "spam", reportedId: "bob" }), { ok: false, code: "NO_PARTNER" });
  await callBetween(alice, bob);
  await ack(alice, "report-peer", { reason: "spam", reportedId: "carol", reported: "carol", userId: "carol", target: "carol" });
  assert.equal(env.store._reports.length, 1);
  assert.equal(env.store._reports[0].reported, "bob", "resolved from the server's own call state");
  assert.equal(env.store._reports.filter((r) => r.reported === "carol").length, 0);
});

test("report AFTER the call ended works for a short window; later it is NO_PARTNER", async () => {
  const [alice, bob, carol, dave] = [await client("alice"), await client("bob"), await client("carol"), await client("dave")];
  await callBetween(alice, bob);
  alice.emit("next"); await sleep(120);                               // alice moved on…
  const late = await ack(alice, "report-peer", { reason: "hate" });   // …then decides to report Bob
  assert.deepEqual(late, { ok: true, duplicate: false, blocked: false, leftCall: false });
  assert.equal(env.store._reports[0].reported, "bob");

  await callBetween(carol, dave);
  carol.emit("leave-room"); await sleep(600);                         // window is 400 ms in this test
  assert.deepEqual(await ack(carol, "report-peer", { reason: "hate" }), { ok: false, code: "NO_PARTNER" });
});

test("the partner who is LEFT can report too (disconnect right after misbehaving)", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  alice.close(); await sleep(150);                                    // alice vanishes
  assert.equal((await ack(bob, "report-peer", { reason: "nudity" })).ok, true);
  assert.equal(env.store._reports[0].reported, "alice");
});

test("validation and robustness: bad reason, missing ack, garbage payload", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  assert.deepEqual(await ack(alice, "report-peer", { reason: "boring" }), { ok: false, code: "INVALID_REASON" });
  assert.deepEqual(await ack(alice, "report-peer", null), { ok: false, code: "INVALID_REASON" });
  assert.deepEqual(await ack(alice, "report-peer", "garbage"), { ok: false, code: "INVALID_REASON" });
  alice.emit("report-peer", { reason: "spam" });                      // no ack callback: must not crash the server
  await sleep(100);
  const carol = await client("carol");                                // server still healthy and answering other users
  assert.deepEqual(await ack(carol, "report-peer", { reason: "spam" }), { ok: false, code: "NO_PARTNER" });
});

test("evidence: the last 20 chat lines are attached, labelled from the reporter's point of view", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  const room = alice.got("match-found")[0].roomId;
  for (let i = 0; i < 25; i++) {
    (i % 2 ? bob : alice).emit("chat-message", { roomId: room, message: { id: `m${i}`, text: `line ${i}`, time: "10:00" } });
    await sleep(8);
  }
  await sleep(100);
  await ack(alice, "report-peer", { reason: "harassment" });
  const t = env.store._reports[0].transcript;
  assert.equal(t.length, 20);
  assert.equal(t[0].text, "line 5");
  assert.equal(t.at(-1).text, "line 24");
  assert.equal(t.at(-1).who, "reporter", "line 24 was alice's own line");
  assert.equal(t.at(-2).who, "reported");
});

test("duplicate: reporting the same person again (after the call) is acknowledged but not counted twice", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  await ack(alice, "report-peer", { reason: "spam" });
  const again = await ack(alice, "report-peer", { reason: "spam" });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(env.store._reports.length, 1);
});

test("THREE distinct reporters: the user is kicked from their live socket and cannot reconnect", async () => {
  const bob = await client("bob");
  for (const name of ["alice", "carol", "dave"]) {
    const x = await client(name);
    x.emit("find-match"); await sleep(40);
    bob.emit("find-match"); await sleep(120);
    assert.equal((await ack(x, "report-peer", { reason: "harassment" })).ok, true, `${name} report`);
    await sleep(80);
  }
  const kicked = bob.got("error").find((e) => e.code === "SUSPENDED");
  assert.ok(kicked, "bob was told why");
  assert.ok(new Date(kicked.until).getTime() > Date.now() + 23 * HOUR);
  await sleep(100);
  assert.equal(bob.connected, false);
  assert.equal((await env.store.getUser("bob")).suspensionCount, 1);

  await assert.rejects(client("bob"), (e) => e.message === "SUSPENDED" && e.data?.until === kicked.until);
  assert.ok(await client("erin"), "innocent users are unaffected");
});

test("SEVERE reasons: two reporters are enough, and the report is flagged for admin review", async () => {
  const bob = await client("bob");
  for (const name of ["alice", "carol"]) {
    const x = await client(name);
    x.emit("find-match"); await sleep(40); bob.emit("find-match"); await sleep(120);
    await ack(x, "report-peer", { reason: "nudity" }); await sleep(80);
  }
  assert.ok(bob.got("error").some((e) => e.code === "SUSPENDED"));
  assert.ok(env.store._reports.every((r) => r.needsReview));
});

test("block: ends the call, is stored, and the two are never matched again; others still match", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  assert.deepEqual(await ack(alice, "block-peer"), { ok: true, leftCall: true });
  await sleep(80);
  assert.equal(bob.got("peer-left").length, 1);
  assert.deepEqual(env.store.getProfile("alice").blockedUsers, ["bob"]);

  bob.emit("find-match"); await sleep(40); alice.emit("find-match"); await sleep(300);
  assert.equal(alice.got("match-found").length, 1, "alice and bob are not paired again (one-way block works both ways)");
  assert.equal(bob.got("match-found").length, 1);
  const carol = await client("carol");
  carol.emit("find-match"); await sleep(150);
  assert.equal(carol.got("match-found").length, 1, "a newcomer still matches one of them");
});

test("block after the call ended works; report with block:true does both", async () => {
  const [alice, bob, carol, dave] = [await client("alice"), await client("bob"), await client("carol"), await client("dave")];
  await callBetween(alice, bob);
  alice.emit("leave-room"); await sleep(100);
  assert.deepEqual(await ack(alice, "block-peer"), { ok: true, leftCall: false });
  assert.ok(env.store.getProfile("alice").blockedUsers.includes("bob"));

  await callBetween(carol, dave);
  const r = await ack(carol, "report-peer", { reason: "spam", block: true });
  assert.equal(r.blocked, true);
  assert.ok(env.store.getProfile("carol").blockedUsers.includes("dave"));
  assert.equal(env.store._reports.filter((x) => x.reporter === "carol").length, 1);
});

test("restricted accounts cannot connect: suspended → SUSPENDED (+until), banned → BANNED, restored → fine", async () => {
  const until = new Date(Date.now() + 5 * HOUR);
  env.store._users.get("sue").suspendedUntil = until;
  await assert.rejects(client("sue"), (e) => e.message === "SUSPENDED" && e.data.until === until.toISOString());
  env.store._users.get("sue").banned = true;
  await assert.rejects(client("sue"), (e) => e.message === "BANNED");
  await env.moderation.restoreUser({ userId: "sue" });
  assert.ok((await client("sue")).connected);
});

test("admin actions disconnect the user's live sockets at once; a ban also revokes sessions; the call partner is told", async () => {
  const [alice, bob, erin] = [await client("alice"), await client("bob"), await client("erin")];
  await callBetween(alice, bob);
  await env.moderation.suspendUser({ userId: "bob", hours: 2, adminId: "root" });
  await sleep(150);
  assert.ok(bob.got("error").some((e) => e.code === "SUSPENDED" && e.until));
  assert.equal(bob.connected, false);
  assert.equal(alice.got("peer-left").length, 1, "the person in a call with them is released");

  await env.moderation.banUser({ userId: "erin", adminId: "root" });
  await sleep(100);
  assert.ok(erin.got("error").some((e) => e.code === "BANNED"));
  assert.equal(erin.connected, false);
  assert.deepEqual(env.revoked, ["erin"]);
});

test("a bare emit(event, callback) (no payload) still gets its acknowledgement", async () => {
  const [alice, bob] = [await client("alice"), await client("bob")];
  await callBetween(alice, bob);
  const res = await new Promise((resolve) => alice.timeout(2000).emit("block-peer", (err, r) => resolve(err ? { timeout: true } : r)));
  assert.deepEqual(res, { ok: true, leftCall: true });
});
