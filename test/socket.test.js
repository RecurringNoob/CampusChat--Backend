import { sleep } from "./helpers.js";
import test, { before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";
import { io as connect } from "socket.io-client";
import { initSocket } from "../src/socket/index.js";
import { _resetForTests } from "../src/socket/services/match.service.js";
import { _partyCount } from "../src/socket/services/watchparty.service.js";

// Fake DB profile loader: blocked lists keyed by account id
const profiles = {};
const loadProfile = async (id) => profiles[id] ?? null;

let server, url, clients = [];
before(async () => {
  server = http.createServer();
  initSocket(server, { loadProfile, searchLimit: { max: 1000, windowMs: 1000 } }); // effectively unlimited; the limiter has its own test
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); server.close(); });
beforeEach(() => { _resetForTests(); for (const k of Object.keys(profiles)) delete profiles[k]; });
afterEach(async () => { clients.forEach((c) => c.close()); clients = []; await sleep(30); });

const token = (sub, opts = { expiresIn: "15m" }) => jwt.sign({ sub }, process.env.JWT_SECRET, opts);

function client(account, authToken = token(account), baseUrl = url) {
  const s = connect(baseUrl, { auth: { token: authToken }, transports: ["websocket"], forceNew: true, reconnection: false });
  s.ev = []; s.account = account;
  s.onAny((e, p) => s.ev.push([e, p]));
  s.got = (e) => s.ev.filter(([n]) => n === e).map(([, p]) => p);
  clients.push(s);
  return new Promise((res, rej) => { s.on("connect", () => res(s)); s.on("connect_error", rej); });
}
async function pair(a, b) {
  a.emit("find-match"); await sleep(40); b.emit("find-match"); await sleep(120);
  return b.got("match-found")[0].roomId;
}

test("matching: one room, one initiator, server joined both, unguessable id", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  const room = await pair(a, b);
  assert.match(room, /^room-[0-9a-f-]{36}$/);
  const fa = a.got("match-found")[0], fb = b.got("match-found")[0];
  assert.equal(fa.roomId, fb.roomId);
  assert.equal([fa.initiator, fb.initiator].filter(Boolean).length, 1);
  // join-room is now a harmless confirmation
  a.emit("join-room", { roomId: room }); await sleep(60);
  assert.equal(a.got("error").length, 0);
});

test("REGRESSION: peer gets peer-left when the other side disconnects, and can search again", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  await pair(a, b);
  a.close(); await sleep(120);
  assert.equal(b.got("peer-left").length, 1);
  const c = await client("u3");
  c.emit("find-match"); await sleep(40);
  b.emit("find-match"); await sleep(150);
  assert.equal(b.got("match-found").length, 2, "B matched again without reconnecting");
});

test("REGRESSION: leave-room (hang up) notifies the peer and frees BOTH sides", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  await pair(a, b);
  a.emit("leave-room"); await sleep(100);
  assert.equal(b.got("peer-left").length, 1);
  const [c, d] = [await client("u3"), await client("u4")];
  c.emit("find-match"); await sleep(40); a.emit("find-match"); await sleep(120);   // a re-searches
  assert.equal(a.got("match-found").length, 2);
  d.emit("find-match"); b.emit("find-match"); await sleep(150);                   // b re-searches
  assert.equal(b.got("match-found").length, 2);
});

test("same account in two tabs is never matched with itself", async () => {
  const [t1, t2] = [await client("same"), await client("same")];
  t1.emit("find-match"); await sleep(40); t2.emit("find-match"); await sleep(150);
  assert.equal(t1.got("match-found").length + t2.got("match-found").length, 0);
});

test("blocked users (either direction) are not matched", async () => {
  profiles.u1 = { interests: [], blockedUsers: ["u2"] };
  const [a, b] = [await client("u1"), await client("u2")];
  a.emit("find-match"); await sleep(40); b.emit("find-match"); await sleep(150);
  assert.equal(a.got("match-found").length + b.got("match-found").length, 0);
  const c = await client("u3"); c.emit("find-match"); await sleep(150);
  assert.equal(c.got("match-found").length, 1, "an eligible user still matches the waiting one");
});

test("interests from the DB profile decide between waiting candidates", async () => {
  profiles.w1 = { interests: ["music"], blockedUsers: ["w2"] };    // w1/w2 block each other's pairing
  profiles.w2 = { interests: ["chess", "anime"], blockedUsers: ["w1"] };
  profiles.me = { interests: ["Chess", " anime "], blockedUsers: [] };
  const [w1, w2] = [await client("w1"), await client("w2")];
  w1.emit("find-match"); await sleep(40); w2.emit("find-match"); await sleep(40);
  const me = await client("me"); me.emit("find-match"); await sleep(150);
  assert.equal(me.got("match-found")[0].remoteId, w2.id);
});

test("REGRESSION: chat reaches only the peer, with no identity and only whitelisted fields", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  const room = await pair(a, b);
  a.emit("chat-message", { roomId: room, message: { id: "m1", text: "hi", time: "10:00", sender: "admin", evil: { x: 1 } } });
  await sleep(100);
  const got = b.got("chat-message")[0];
  assert.deepEqual(got, { message: { id: "m1", text: "hi", time: "10:00" } });
  assert.equal(a.got("chat-message").length, 0, "no echo to the sender");
  assert.ok(!JSON.stringify(got).includes("u1"), "peer must not learn the sender's account id");
});

test("REGRESSION: unmatched socket cannot join or chat in an arbitrary room", async () => {
  const lone = await client("u1");
  lone.emit("join-room", { roomId: "room-aaaaaaaa-bbbb" }); await sleep(60);
  assert.equal(lone.got("error")[0]?.code, "ROOM_MISMATCH");
  lone.emit("chat-message", { roomId: "room-aaaaaaaa-bbbb", message: { text: "x" } }); await sleep(60);
  assert.equal(lone.got("error").at(-1)?.code, "NOT_IN_ROOM");
});

test("signalling: offer is relayed to the matched peer only, never to a third party", async () => {
  const [a, b, evil] = [await client("u1"), await client("u2"), await client("u3")];
  const room = await pair(a, b);
  const sdp = { type: "offer", sdp: "v=0 hello" };
  a.emit("offer", { offer: sdp, roomId: room, remoteId: b.id }); await sleep(80);
  assert.equal(b.got("offer").length, 1);
  assert.equal(b.got("offer")[0].remoteId, a.id);
  evil.emit("offer", { offer: sdp, roomId: room, remoteId: b.id }); await sleep(80);
  assert.equal(b.got("offer").length, 1, "third party cannot inject into the call");
  a.emit("offer", { offer: sdp, roomId: room, remoteId: evil.id }); await sleep(80);
  assert.equal(evil.got("offer").length, 0, "cannot target a socket you are not matched with");
});

test("REGRESSION: a socket id is not an acceptable partyId (cannot eavesdrop a private room)", async () => {
  const [v1, v2, evil] = [await client("u1"), await client("u2"), await client("u3")];
  const room = await pair(v1, v2);
  evil.emit("join-watch-party", { partyId: v1.id }); await sleep(60);
  assert.equal(evil.got("error")[0]?.code, "INVALID_PARTY");
  v2.emit("offer", { offer: { sdp: "SECRET" }, roomId: room, remoteId: v1.id }); await sleep(80);
  assert.equal(evil.got("offer").length, 0);
});

test("REGRESSION: watch party ends for guests when the host disconnects; party is freed", async () => {
  const [host, guest] = [await client("h"), await client("g")];
  host.emit("join-watch-party", { partyId: "party-test1" }); await sleep(60);
  guest.emit("join-watch-party", { partyId: "party-test1" }); await sleep(60);
  assert.equal(guest.got("sync-state")[0].hostId, host.id);
  assert.equal(guest.got("sync-state")[0].isHost, false);
  host.close(); await sleep(120);
  assert.equal(guest.got("party-ended").length, 1);
  assert.equal(_partyCount(), 0);
});

test("watch party: only the host controls playback; guests get play/seek, late joiners get position", async () => {
  const [host, guest] = [await client("h"), await client("g")];
  host.emit("join-watch-party", { partyId: "party-test2" }); await sleep(50);
  guest.emit("join-watch-party", { partyId: "party-test2" }); await sleep(50);
  guest.emit("play", { partyId: "party-test2", time: 99 }); await sleep(60);
  assert.equal(host.got("play").length, 0, "guest cannot control playback");
  host.emit("play", { partyId: "party-test2", time: 10 }); await sleep(60);
  assert.deepEqual(guest.got("play"), [{ time: 10 }]);
  host.emit("play", { partyId: "party-test2", time: -5 }); await sleep(60);
  assert.equal(host.got("error").at(-1)?.code, "INVALID_TIME");
  await sleep(1100);
  const late = await client("l");
  late.emit("join-watch-party", { partyId: "party-test2" }); await sleep(60);
  const t = late.got("sync-state")[0].state;
  assert.equal(t.isPlaying, true);
  assert.ok(t.currentTime >= 11 && t.currentTime < 13, `late joiner position ${t.currentTime}`);
  host.close(); guest.close(); late.close(); await sleep(80);
});

test("auth: expired token is reported as AUTH_EXPIRED, garbage as INVALID_TOKEN, none as AUTH_REQUIRED", async () => {
  const expired = jwt.sign({ sub: "x", iat: Math.floor(Date.now() / 1000) - 600 }, process.env.JWT_SECRET, { expiresIn: 60 });
  await assert.rejects(client("x", expired), { message: "AUTH_EXPIRED" });
  await assert.rejects(client("x", "garbage"), { message: "INVALID_TOKEN" });
  await assert.rejects(client("x", ""), { message: "AUTH_REQUIRED" });
});

test("REGRESSION: NODE_ENV=development alone does NOT bypass socket auth (needs SOCKET_DEV_BYPASS=true too)", async () => {
  const prev = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "development";
    await assert.rejects(client("x", "garbage"), { message: "INVALID_TOKEN" });
    process.env.SOCKET_DEV_BYPASS = "true";
    const s = await client("x", "garbage");
    assert.ok(s.connected, "explicit opt-in still works for local development");
  } finally { process.env.NODE_ENV = prev; delete process.env.SOCKET_DEV_BYPASS; }
});

/* ───────────── "Next" ───────────── */

test("next: old partner is told, caller is re-queued atomically and matches the waiting third user", async () => {
  const [a, b, c] = [await client("u1"), await client("u2"), await client("u3")];
  await pair(a, b);
  c.emit("find-match"); await sleep(60);                  // c is waiting
  a.emit("next"); await sleep(200);
  assert.equal(b.got("peer-left").length, 1, "old partner is notified");
  assert.equal(a.got("match-found").length, 2, "a got a second match");
  assert.equal(a.got("match-found")[1].remoteId, c.id);
  assert.equal(c.got("match-found")[0].remoteId, a.id);
});

test("next works from any state: idle behaves like find-match; searching restarts the search", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  a.emit("next"); await sleep(60);                        // idle -> searching
  b.emit("next"); await sleep(150);
  assert.equal(a.got("match-found").length, 1);
  assert.equal(b.got("match-found").length, 1);
  const c = await client("u3");
  c.emit("find-match"); await sleep(40);
  c.emit("next"); await sleep(60);                        // already searching: restart, no crash, no error
  assert.equal(c.got("error").length, 0);
});

test("two people who both press Next are NOT paired again (cooldown), and still match someone else", async () => {
  const [a, b] = [await client("u1"), await client("u2")];
  await pair(a, b);
  a.emit("next"); b.emit("next"); await sleep(300);
  assert.equal(a.got("match-found").length, 1, "a was not re-paired with b");
  assert.equal(b.got("match-found").length, 1, "b was not re-paired with a");
  const c = await client("u3");
  c.emit("find-match"); await sleep(200);
  assert.equal(c.got("match-found").length, 1, "a newcomer pairs with whoever waited longest");
});

test("search rate limit: a burst is throttled with RATE_LIMITED + retryAfterMs; normal re-searching is not", async () => {
  const limited = http.createServer();
  initSocket(limited, { loadProfile, searchLimit: { max: 2, windowMs: 500 } });
  await new Promise((r) => limited.listen(0, r));
  const u = `http://localhost:${limited.address().port}`;
  try {
    const a = await client("rl1", token("rl1"), u);
    a.emit("next"); a.emit("find-match"); a.emit("next"); a.emit("next"); await sleep(120);
    const errs = a.got("error").filter((e) => e.code === "RATE_LIMITED");
    assert.equal(errs.length, 2, "3rd and 4th request in the window are refused");
    assert.ok(errs[0].retryAfterMs > 0 && errs[0].retryAfterMs <= 500, `retryAfterMs=${errs[0].retryAfterMs}`);
    await sleep(errs[0].retryAfterMs + 50);                       // exactly what the client does
    a.emit("next"); await sleep(100);
    assert.equal(a.got("error").filter((e) => e.code === "RATE_LIMITED").length, 2, "allowed again after retryAfterMs");
  } finally { clients.forEach((c) => c.close()); clients = []; limited.closeAllConnections?.(); limited.close(); }
});

test("with the DEFAULT limits, hang up and search again straight away is never throttled", async () => {
  const dflt = http.createServer();
  initSocket(dflt, { loadProfile });                             // real defaults: 5 searches / 10 s
  await new Promise((r) => dflt.listen(0, r));
  const u = `http://localhost:${dflt.address().port}`;
  try {
    const [a, b] = [await client("d1", token("d1"), u), await client("d2", token("d2"), u)];
    a.emit("find-match"); await sleep(30); b.emit("find-match"); await sleep(100);
    a.emit("leave-room"); await sleep(30);
    a.emit("find-match"); a.emit("next"); await sleep(100);       // 3 searches in well under a second
    assert.equal(a.got("error").length, 0);
  } finally { clients.forEach((c) => c.close()); clients = []; dflt.closeAllConnections?.(); dflt.close(); }
});
