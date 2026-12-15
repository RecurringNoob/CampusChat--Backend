// Import this FIRST in every test file: auth.config.js reads env at import time.
process.env.NODE_ENV = "test";
Object.assign(process.env, {
  JWT_SECRET: "test-access-secret", JWT_REFRESH_SECRET: "test-refresh-secret", MONGO_URI: "mongodb://localhost/unused",
  SMTP_MAIL: "a@b.c", SMTP_PASS: "x", GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x",
  GOOGLE_CALLBACK_URL: "http://localhost/cb", FRONTEND_URL: "http://localhost:3000",
  ALLOWED_EMAIL_DOMAINS: "lnmiit.ac.in",
});
delete process.env.DEMO_MODE;
delete process.env.SOCKET_DEV_BYPASS;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
