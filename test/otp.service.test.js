import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createOtpService, MAX_OTP_ATTEMPTS } from "../src/auth/services/otp.service.js";

function fakeOtp() {
  const docs = []; let n = 0;
  return {
    docs,
    async deleteMany(f) { for (let i = docs.length - 1; i >= 0; i--) if (docs[i].email === f.email) docs.splice(i, 1); },
    async create(d) { docs.push({ _id: ++n, ...d }); },
    async findOneAndUpdate(f, u) { const d = docs.find((x) => x.email === f.email); if (!d) return null; d.attempts += u.$inc.attempts; return { ...d }; },
    async deleteOne(f) { const i = docs.findIndex((x) => x._id === f._id); if (i >= 0) docs.splice(i, 1); },
  };
}
function setup() {
  const Otp = fakeOtp(), sent = [], clock = { t: 1_700_000_000_000 };
  const svc = createOtpService({ Otp, sendEmail: async (m) => sent.push(m), hashRounds: 4, now: () => clock.t, expiresInMinutes: 10 });
  return { Otp, sent, clock, ...svc };
}

test("valid code verifies once; second use fails; code is stored hashed", async () => {
  const { Otp, sent, sendOtp, verifyOtp } = setup();
  await sendOtp("a@b.co");
  const code = sent[0].code;
  assert.match(code, /^\d{6}$/);
  assert.notEqual(Otp.docs[0].code, code);
  await verifyOtp("a@b.co", code);
  await assert.rejects(verifyOtp("a@b.co", code), { code: "OTP_NOT_FOUND" });
});

test("REGRESSION: brute force is capped: after MAX attempts even the CORRECT code is refused", async () => {
  const { sent, sendOtp, verifyOtp } = setup();
  await sendOtp("a@b.co");
  const real = sent[0].code, wrong = real === "000000" ? "111111" : "000000";
  for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) await assert.rejects(verifyOtp("a@b.co", wrong), { code: "OTP_INVALID" });
  await assert.rejects(verifyOtp("a@b.co", real), { code: "OTP_LOCKED" });
  await assert.rejects(verifyOtp("a@b.co", real), { code: "OTP_NOT_FOUND" }, "locked code is burned");
});

test("50 parallel guesses get at most MAX attempts in total", async () => {
  const { Otp, sent, sendOtp, verifyOtp } = setup();
  await sendOtp("a@b.co");
  const wrong = sent[0].code === "000000" ? "111111" : "000000";
  const res = await Promise.allSettled(Array.from({ length: 50 }, () => verifyOtp("a@b.co", wrong)));
  assert.equal(res.filter((r) => r.reason?.code === "OTP_INVALID").length, MAX_OTP_ATTEMPTS);
  assert.ok(Otp.docs.length === 0 || Otp.docs[0].attempts > MAX_OTP_ATTEMPTS);
});

test("resending invalidates the previous code; expiry is enforced", async () => {
  const { sent, clock, sendOtp, verifyOtp } = setup();
  await sendOtp("a@b.co"); const first = sent[0].code;
  await sendOtp("a@b.co"); const second = sent[1].code;
  if (first !== second) await assert.rejects(verifyOtp("a@b.co", first), { code: "OTP_INVALID" });
  clock.t += 11 * 60_000;
  await assert.rejects(verifyOtp("a@b.co", second), { code: "OTP_EXPIRED" });
});
