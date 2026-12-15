import "./helpers.js";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import cookieParser from "cookie-parser";
import supertest from "supertest";
import jwt from "jsonwebtoken";
import authRouter from "../src/auth/routes/auth.routes.js";
import { errorHandler } from "../src/auth/controllers/auth.controller.js";
import { isAllowedDomain } from "../src/auth/utils/domain.guard.js";
import { signAccessToken, verifyAccessToken } from "../src/auth/utils/jwt.util.js";
import { authConfig } from "../src/auth/config/auth.config.js";

// Same middleware order as src/index.js (no DB needed for anything asserted here)
const app = express();
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());
app.use("/api/auth", authRouter);
app.use(errorHandler);
const api = () => supertest(app);

test("REGRESSION: refresh cookie is actually read (cookie-parser): bad cookie → 401, not 400 'required'", async () => {
  const r = await api().post("/api/auth/refresh").set("Cookie", "refreshToken=short");
  assert.equal(r.status, 401);
  assert.equal(r.body.code, "REFRESH_TOKEN_INVALID");
  assert.match(r.headers["set-cookie"]?.[0] ?? "", /refreshToken=;/, "stale cookie is cleared");
  assert.match(r.headers["set-cookie"][0], /Path=\/api\/auth/);
  const none = await api().post("/api/auth/refresh");
  assert.equal(none.status, 400);
});

test("REGRESSION: Mongo operators / wrong types in auth bodies are rejected before any DB access", async () => {
  const inj = { $ne: null };
  for (const [path, body] of [
    ["register",   { fullName: "x", email: inj, password: "password1" }],
    ["login",      { email: inj, password: "whatever" }],
    ["verify-otp", { email: inj, code: "123456" }],
    ["resend-otp", { email: inj }],
    ["login",      { email: "a@b.co", password: inj }],
    ["verify-otp", { email: "a@b.co", code: { $gt: "" } }],
    ["register",   { fullName: ["x"], email: "a@b.co", password: "password1" }],
  ]) {
    const r = await api().post(`/api/auth/${path}`).send(body);
    assert.equal(r.status, 400, `${path} ${JSON.stringify(body)}`);
    assert.equal(r.body.code, "INVALID_INPUT");
  }
});

test("input rules: email format, password policy (8+, <=72 bytes), 6-digit code", async () => {
  const bad = [
    ["register", { fullName: "x", email: "nope", password: "password1" }],
    ["register", { fullName: "x", email: "a@b.co", password: "short" }],
    ["register", { fullName: "x", email: "a@b.co", password: "é".repeat(40) }],     // 80 bytes
    ["register", { fullName: " ", email: "a@b.co", password: "password1" }],
    ["verify-otp", { email: "a@b.co", code: "12345" }],
    ["verify-otp", { email: "a@b.co", code: "abcdef" }],
  ];
  for (const [p, b] of bad) assert.equal((await api().post(`/api/auth/${p}`).send(b)).status, 400, JSON.stringify(b));
});

test("REGRESSION: unexpected (500) errors never leak their message to the client", () => {
  let out;
  const res = { status(c) { out = { c }; return this; }, json(b) { out.b = b; } };
  const log = console.error; console.error = () => {};
  try { errorHandler(new Error("Operation `users.findOne()` buffering timed out"), {}, res, () => {}); } finally { console.error = log; }
  assert.equal(out.c, 500);
  assert.deepEqual(out.b, { error: "Internal server error", code: "INTERNAL_ERROR" });
  errorHandler(Object.assign(new Error("Too many attempts"), { code: "OTP_LOCKED" }), {}, res, () => {});
  assert.equal(out.c, 429);
});

test("REGRESSION: domain guard enforces ALLOWED_EMAIL_DOMAINS unless DEMO_MODE=true", () => {
  assert.equal(authConfig.demoMode, false);
  assert.equal(isAllowedDomain("someone@gmail.com"), false);
  assert.equal(isAllowedDomain("21ucs001@lnmiit.ac.in"), true);
  assert.equal(isAllowedDomain("x@LNMIIT.AC.IN"), true);
  assert.equal(isAllowedDomain({ $ne: null }), false);
  assert.equal(isAllowedDomain(undefined), false);
});

test("REGRESSION: jwt.util.signAccessToken works (it used a non-existent config path) and round-trips", () => {
  const t = signAccessToken("507f1f77bcf86cd799439011");
  assert.equal(verifyAccessToken(t).sub, "507f1f77bcf86cd799439011");
  assert.equal(jwt.decode(t).exp - jwt.decode(t).iat, 3600, "default access TTL is 1h unless ACCESS_TOKEN_TTL is set");
});

test("cookie settings: httpOnly, path-scoped; SameSite=None implies Secure", () => {
  assert.equal(authConfig.cookie.httpOnly, true);
  assert.equal(authConfig.cookie.path, "/api/auth");
  if (authConfig.cookie.sameSite === "none") assert.equal(authConfig.cookie.secure, true);
});

test("MODERATION: suspended / banned errors are 403 with the `until` time (and nothing internal)", async () => {
  const send = (err) => { let out; const res = { status(c) { out = { c }; return this; }, json(b) { out.b = b; } }; errorHandler(err, {}, res, () => {}); return out; };
  const until = "2031-05-01T10:00:00.000Z";
  const sus = send(Object.assign(new Error("This account is temporarily suspended"), { code: "ACCOUNT_SUSPENDED", data: { until } }));
  assert.equal(sus.c, 403);
  assert.deepEqual(sus.b, { error: "This account is temporarily suspended", code: "ACCOUNT_SUSPENDED", until });
  const ban = send(Object.assign(new Error("This account has been banned"), { code: "ACCOUNT_BANNED", data: {} }));
  assert.equal(ban.c, 403);
  assert.deepEqual(ban.b, { error: "This account has been banned", code: "ACCOUNT_BANNED" });
});
