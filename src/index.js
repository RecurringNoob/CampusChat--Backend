/**
 * index.js
 *
 *  - Fail fast on missing env (auth.config.js validates on import)
 *  - Connect to MongoDB before starting the server
 *  - helmet, CORS allowlist (credentials), cookie-parser, small JSON body limit
 *  - Graceful shutdown on SIGTERM/SIGINT
 */

import express        from "express";
import http           from "http";
import mongoose       from "mongoose";
import cors           from "cors";
import helmet         from "helmet";
import cookieParser   from "cookie-parser";
import passport       from "./auth/config/passport.js";
import authRouter     from "./auth/routes/auth.routes.js";
import { errorHandler } from "./auth/controllers/auth.controller.js";
import { authConfig as config } from "./auth/config/auth.config.js";
import { initSocket } from "./socket/index.js";
import { authLimiter } from "./auth/middleware/rate.limit.middleware.js";
import { protect } from "./auth/middleware/auth.middleware.js";
import { moderation } from "./moderation/instance.js";
import { createAdminRouter } from "./moderation/admin.routes.js";

if (config.isProd && config.demoMode) {
  console.warn("\n⚠️  DEMO_MODE=true in production: email-domain restriction is DISABLED.\n");
}

const app    = express();
const server = http.createServer(app);

// Behind Render's reverse proxy: needed so rate limiting sees real client IPs.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());

// The refresh endpoint is cookie-authenticated, so this allowlist is also what stops other
// sites from reading its response. Never combine credentials with origin "*".
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || config.allowedOrigins.includes(origin)),
    credentials: true,
  })
);

/* ── Middleware ── */
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());
app.use(passport.initialize());

/* ── Routes ── */
app.use("/api/auth", authLimiter, authRouter);
app.use("/api/admin", authLimiter, createAdminRouter({ moderation, protect }));   // admin role required
app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));

/* ── Error handler (must be last) ── */
app.use(errorHandler);

/* ── Socket.IO ── */
initSocket(server);

/* ── Start ── */
const PORT     = config.port ?? 5000;
const MONGO_URI = config.mongoUri;

mongoose
  .connect(MONGO_URI)
  .then(() => {
    server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error("MongoDB connection failed:", err);
    process.exit(1);
  });

/* ── Graceful shutdown ── */
const shutdown = async (signal) => {
  console.log(`\n${signal} received — shutting down gracefully`);
  server.close(async () => {
    await mongoose.connection.close();
    process.exit(0);
  });
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));
