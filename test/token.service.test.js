import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createTokenService } from "../src/auth/services/token.service.js";

// In-memory stand-in implementing only what the service calls. NOTE: it models MongoDB's
// atomic findOneAndUpdate; the real atomicity comes from MongoDB itself in production.
function fakeModel() {
  const docs = [];
  return {
    docs,
    async create(d) { docs.push({ used: false, ...d }); },
    async findOneAndUpdate(f, u) {
      const d = docs.find((x) => x.tokenHash === f.tokenHash && x.used === f.used && x.expiresAt > f.expiresAt.$gt);
      if (!d) return null;
      const before = { ...d }; Object.assign(d, u.$set); return before;
    },
    async findOne(f) { return docs.find((x) => x.tokenHash === f.tokenHash) ?? null; },
    async deleteMany(f) {
      for (let i = docs.length - 1; i >= 0; i--) {
        const d = docs[i];
        if ((f.family && d.family === f.family) || (f.userId && d.userId === f.userId)) docs.splice(i, 1);
      }
    },
  };
}
function setup() {
  const TokenModel = fakeModel(), clock = { t: 1_700_000_000_000 };
  const account = { restricted: null };   // set to an error to simulate a suspended/banned account
  const assertActive = async () => { if (account.restricted) throw account.restricted; };
  return { TokenModel, clock, account, ...createTokenService({ TokenModel, now: () => clock.t, sign: (id) => `access-${id}`, assertActive }) };
}
const invalid = (p) => assert.rejects(p, { code: "REFRESH_TOKEN_INVALID" });

test("rotation issues a new pair for the same user; raw tokens are never stored", async () => {
  const { TokenModel, issueRefreshToken, rotateRefreshToken } = setup();
  const r1 = await issueRefreshToken("u1");
  const out = await rotateRefreshToken(r1);
  assert.equal(out.accessToken, "access-u1");
  assert.notEqual(out.refreshToken, r1);
  assert.equal(out.refreshToken.length, 128);
  assert.ok(TokenModel.docs.every((d) => !JSON.stringify(d).includes(r1)));
  assert.match(TokenModel.docs[0].tokenHash, /^[0-9a-f]{64}$/);
});

test("REUSE DETECTION: replaying a rotated token revokes the whole session (thief and victim)", async () => {
  const { clock, issueRefreshToken, rotateRefreshToken } = setup();
  const r1 = await issueRefreshToken("u1");
  const { refreshToken: r2 } = await rotateRefreshToken(r1);
  clock.t += 60_000;
  await invalid(rotateRefreshToken(r1));
  await invalid(rotateRefreshToken(r2));
});

test("two tabs refreshing within the grace window do not kill the session", async () => {
  const { clock, issueRefreshToken, rotateRefreshToken } = setup();
  const r1 = await issueRefreshToken("u1");
  const { refreshToken: r2 } = await rotateRefreshToken(r1);
  clock.t += 2_000;
  await invalid(rotateRefreshToken(r1));
  assert.ok((await rotateRefreshToken(r2)).refreshToken);
});

test("concurrent rotation of one token: exactly one winner", async () => {
  const { issueRefreshToken, rotateRefreshToken } = setup();
  const r = await issueRefreshToken("u1");
  const res = await Promise.allSettled([rotateRefreshToken(r), rotateRefreshToken(r), rotateRefreshToken(r)]);
  assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
});

test("expired and malformed tokens are rejected", async () => {
  const { clock, issueRefreshToken, rotateRefreshToken } = setup();
  const r = await issueRefreshToken("u1");
  clock.t += 8 * 864e5;
  await invalid(rotateRefreshToken(r));
  for (const bad of [undefined, null, "", "short", 5, {}, { $ne: 1 }]) await invalid(rotateRefreshToken(bad));
});

test("logout revokes only this session; revokeAllTokens revokes every device", async () => {
  const { issueRefreshToken, rotateRefreshToken, revokeSession, revokeAllTokens } = setup();
  const phone = await issueRefreshToken("u1"), laptop = await issueRefreshToken("u1");
  assert.equal(await revokeSession(phone), true);
  await invalid(rotateRefreshToken(phone));
  const { refreshToken: laptop2 } = await rotateRefreshToken(laptop);
  await revokeAllTokens("u1");
  await invalid(rotateRefreshToken(laptop2));
  assert.equal(await revokeSession(undefined), false);
});

test("MODERATION: a suspended account cannot refresh, and its whole session is revoked", async () => {
  const { account, issueRefreshToken, rotateRefreshToken, TokenModel } = setup();
  const r1 = await issueRefreshToken("u1");
  account.restricted = Object.assign(new Error("suspended"), { code: "ACCOUNT_SUSPENDED", data: { until: "2030-01-01T00:00:00.000Z" } });
  await assert.rejects(rotateRefreshToken(r1), (e) => e.code === "ACCOUNT_SUSPENDED" && e.data.until === "2030-01-01T00:00:00.000Z");
  assert.equal(TokenModel.docs.length, 0, "family deleted: no token survives the restriction");
  account.restricted = null;                                       // even after the suspension ends the OLD session is gone
  await invalid(rotateRefreshToken(r1));
});

test("MODERATION: an account that is not restricted refreshes normally", async () => {
  const { issueRefreshToken, rotateRefreshToken } = setup();
  const out = await rotateRefreshToken(await issueRefreshToken("u1"));
  assert.equal(out.accessToken, "access-u1");
});
