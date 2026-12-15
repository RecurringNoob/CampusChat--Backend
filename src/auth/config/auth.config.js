// src/config/env.js
import dotenv from "dotenv";

// Load .env in development only (production uses system env)
if (process.env.NODE_ENV !== "production") {
  dotenv.config();
}

const REQUIRED = [
  "JWT_SECRET",
  "JWT_REFRESH_SECRET",
  "MONGO_URI",
  "SMTP_MAIL",
  "SMTP_PASS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_CALLBACK_URL",
  "FRONTEND_URL",
];

const missing = REQUIRED.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`❌ Missing required env variables:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}

const isProd = process.env.NODE_ENV === "production";

// Optional with defaults
const ALLOWED_EMAIL_DOMAINS = (process.env.ALLOWED_EMAIL_DOMAINS ?? "lnmiit.ac.in")
  .split(",")
  .map((d) => d.trim().toLowerCase());

// Cross-site deployments (netlify.app -> onrender.com) need SameSite=None for the refresh
// cookie to be sent at all. If frontend and API share one registrable domain
// (app.example.com + api.example.com) set COOKIE_SAMESITE=lax.
const COOKIE_SAMESITE = (process.env.COOKIE_SAMESITE ?? (isProd ? "none" : "lax")).toLowerCase();

// Browsers may call us from several origins (comma separated). Falls back to FRONTEND_URL.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? process.env.FRONTEND_URL)
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);

export const authConfig = {
  isProd,
  // DEMO_MODE=true disables the email-domain restriction (open registration).
  // Default is OFF so that production is restricted to ALLOWED_EMAIL_DOMAINS.
  demoMode: process.env.DEMO_MODE === "true",
  allowedOrigins: ALLOWED_ORIGINS,

  cookie: {
    httpOnly: true,
    sameSite: COOKIE_SAMESITE,
    secure: isProd || COOKIE_SAMESITE === "none", // SameSite=None requires Secure
    path: "/api/auth",                             // only sent to auth routes
  },

  // Server
  port: process.env.PORT ?? 5000,
  frontendUrl: process.env.FRONTEND_URL,

  // MongoDB
  mongoUri: process.env.MONGO_URI,

  // JWT
  jwt: {
    accessSecret: process.env.JWT_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    // Keep short once silent refresh is verified in production (e.g. 15m).
    accessExpiresIn: process.env.ACCESS_TOKEN_TTL ?? "1h",
    refreshExpiresIn: "7d",
  },

  // OTP
  otp: {
    expiresInMinutes: 10,
  },

  // Domain restriction
  allowedEmailDomains: ALLOWED_EMAIL_DOMAINS,

  // Google OAuth
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackUrl: process.env.GOOGLE_CALLBACK_URL,
  },

  // Resend (email)
  mail: process.env.SMTP_MAIL,
  pass:process.env.SMTP_PASS,
  mailport:process.env.SMTP_PORT,
  host:process.env.SMTP_HOST
};