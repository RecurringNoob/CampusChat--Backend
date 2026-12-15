# CampusChat — Backend

A Node.js/Express + Socket.IO backend for a real-time peer-to-peer video chat platform gated behind university email verification. Two subsystems run on a single HTTP server: a REST API for authentication and a Socket.IO server for matchmaking, WebRTC signaling, and watch-party sync.

---

## System Architecture

```
Client (Browser)
     │
     ├─── HTTP  ──► Express REST API  ──► MongoDB (Mongoose)
     │
     └─── WS   ──► Socket.IO Server
                        │
                        └── shared JWT verification (jwt.util.js)
```

The REST and Socket subsystems share JWT infrastructure — the same `verifyAccessToken()` function from `jwt.util.js` is used by both the Passport JWT strategy and the Socket.IO auth middleware.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js (ESM modules) |
| HTTP framework | Express |
| Real-time | Socket.IO |
| Database | MongoDB via Mongoose |
| Auth | JWT (jsonwebtoken) + Passport.js |
| OAuth | Google OAuth 2.0 (passport-google-oauth20) |
| Password hashing | bcrypt |
| Email | SMTP via nodemailer (`config/mailer.js`). `config/resend.js` exists but is not wired in |
| Rate limiting | express-rate-limit |

---

## Getting Started

### Prerequisites

- Node.js 22+ (the test runner uses glob support)
- MongoDB instance (local or Atlas)
- An SMTP account (e.g. Gmail app password) for OTP emails
- Google OAuth credentials (for social login)

### Installation

```bash
git clone https://github.com/your-org/campuschat-backend.git
cd campuschat-backend
npm install
```

### Environment Variables

Create a `.env` file in the project root. The server will crash immediately on startup if any required variable is missing.

```env
# Required
JWT_SECRET=your_jwt_secret
JWT_REFRESH_SECRET=your_refresh_secret
MONGO_URI=mongodb://localhost:27017/campuschat
SMTP_MAIL=you@gmail.com
SMTP_PASS=app-password
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_CALLBACK_URL=http://localhost:5000/api/auth/google/callback
FRONTEND_URL=http://localhost:3000

# Optional
ALLOWED_EMAIL_DOMAINS=lnmiit.ac.in    # comma-separated; defaults to lnmiit.ac.in
ALLOWED_ORIGINS=http://localhost:3000  # Socket.IO CORS; defaults to * (lock down in prod)
APP_NAME=CampusChat                    # email sender name
PORT=5000
NODE_ENV=development
```

### Running

```bash
# Development
npm run dev

# Production
npm start
```

---

## Directory Structure

```
index.js                          ← entry point
src/
  models/
    User.js                       ← Mongoose user schema
  auth/
    auth.routes.js                ← Express router
    auth.controller.js            ← HTTP handlers + global error handler
    config/
      auth.config.js              ← JWT secrets, OTP TTL, allowed domains, OAuth creds
      passport.js                 ← JWT strategy + Google OAuth strategy
      resend.js                   ← Resend client (currently unused)
    middlewares/
      auth.middleware.js          ← protect / optionalAuth route guards
      rate-limit.middleware.js    ← authLimiter + otpLimiter
    models/
      otp.model.js                ← OTP document (TTL-indexed, auto-expires)
      token.model.js              ← Refresh token store (SHA-256 hashed, session "family", reuse detection)
    services/
      auth.service.js             ← register, login, verifyEmail, oauthLogin, logout, resendOtp
      otp.service.js              ← sendOtp, verifyOtp
      token.service.js            ← signAccessToken, issueRefreshToken, rotateRefreshToken
    utils/
      domain.guard.js             ← isAllowedDomain (email whitelist check)
      hash.util.js                ← hashPassword, verifyPassword, hashToken, verifyToken
      jwt.util.js                 ← signAccessToken, verifyAccessToken (shared with Socket.IO)
      otp.util.js                 ← generateOtp (crypto.randomInt)
socket/
  index.js                        ← creates Socket.IO server, applies auth middleware
  events.js                       ← registers all socket event listeners per connection
  socket.state.js                 ← in-memory per-socket state Map
  middlewares/
    auth.middleware.js            ← socketAuth (verifies JWT from handshake)
  handlers/
    webrtc.handler.js             ← offer / answer / ice-candidate relay
    chat.handler.js               ← chat-message broadcast
    watchparty.handler.js         ← join-watch-party / play / pause / seek
  services/
    match.service.js              ← enqueueMatch, cleanupMatch, registerMeta
    room.service.js               ← joinRoom, leaveRoom, isRoomOwner, pruneRoom
    watchparty.service.js         ← joinParty, updateParty, cleanupParty
  utils/
    validate.js                   ← runtime payload validators ({ ok, error })
```

---

## Boot Sequence

1. `auth.config.js` validates required env vars on import — crashes immediately if any is missing
2. Express app + HTTP server created
3. Middleware attached: `express.json()`, `passport.initialize()`
4. `authLimiter` + auth router mounted at `/api/auth`
5. Global error handler registered (must be last Express middleware)
6. Socket.IO initialized on the same HTTP server
7. MongoDB connects → `server.listen()` called
8. `SIGTERM`/`SIGINT` handlers registered for graceful shutdown

---

## Authentication

### Email/Password Registration

```
POST /api/auth/register
  → validate email domain against whitelist
  → reject duplicate emails
  → hash password (bcrypt, 12 rounds)
  → create User (isVerified: false)
  → generate 6-digit OTP (crypto.randomInt)
  → hash OTP and store with TTL
  → send plain OTP via SMTP email

POST /api/auth/verify-otp          [rate limited: 5 req / 10 min]
  → find OTP document by email
  → check expiry
  → bcrypt.compare (constant-time)
  → delete OTP (single-use)
  → mark user isVerified: true
  → issue access token (JWT, `ACCESS_TOKEN_TTL`, default 1h) + refresh token (opaque, hashed)
  ← { accessToken } in body + refreshToken in httpOnly cookie
```

### Login

```
POST /api/auth/login
  → find user by email (with passwordHash)
  → reject if authProvider !== "local" (blocks Google-only accounts)
  → bcrypt.compare password
  → resend OTP if not yet verified
  ← { accessToken } + refreshToken cookie
```

### Token Refresh

```
POST /api/auth/refresh
  → read refreshToken from httpOnly cookie
  → SHA-256 the token, atomically claim it (used:false → true)
  → if it was already used (past a 10s grace window) → revoke the whole session family
  → delete old token (rotation — old token immediately invalidated)
  → issue new access token + refresh token
  ← { accessToken } + new cookie
```

### Google OAuth

```
GET /api/auth/google
  → redirect to Google consent screen

GET /api/auth/google/callback
  → validate email domain
  → find or create user (authProvider: "google", isVerified: true)
  → issue token pair
  → refreshToken → httpOnly cookie
  → accessToken → redirect to FRONTEND_URL/auth/callback#accessToken=...
```

### JWT Architecture

- **Access token** — short-lived JWT (`ACCESS_TOKEN_TTL`, default 1h; use 15m once refresh is verified in production). Sent as `Authorization: Bearer <token>` on REST calls and as `socket.handshake.auth.token` for WebSocket auth.
- **Refresh token** — opaque 128-hex-char random string. Only its SHA-256 hash is stored (512-bit random tokens do not need a slow hash). Each login is a *family*; rotated tokens are kept until expiry so a replay can be detected and the family revoked.
- **Shared verification** — both REST (Passport JWT strategy) and Socket.IO (socket auth middleware) call the same `verifyAccessToken()` from `jwt.util.js`.

---

## Socket.IO

### Connection Lifecycle

```
Client connects with JWT in handshake.auth.token
  → socketAuth middleware verifies token
  → initSocketState(socket)
  → registerSocketEvents(io, socket)

On disconnect:
  → cleanupMatch → leaveRoom → deleteState
```

### Matchmaking

```
Client emits "register-meta" → stores interests/age/country

Client emits "find-match"
  → added to queue with 30s timeout
  → scans connected sockets for candidates
  → scores by shared interests
  → two-phase claim:
      1. check candidate is still searching
      2. clear both timeouts (atomic claim)
      3. re-verify both states (race condition guard)
      4. mark both matched
  → emit "match-found" to both: { roomId, remoteId, initiator }

The server already joined both sockets to the room; "join-room" is an optional confirmation
  → socket.join(roomId)

Initiator creates RTCPeerConnection and begins signaling
```

### Room Security

Every WebRTC and chat event validates:
1. The sending socket is in the room (`socket.rooms.has(roomId)`)
2. The target socket is also in the room (`io.sockets.sockets.get(remoteId)?.rooms.has(roomId)`)

This prevents a socket from relaying messages to rooms it hasn't joined or peers it wasn't matched with.

### In-Memory State

All socket state lives in a single Map in `socket.state.js`. No other module maintains its own state Map.

```javascript
// Shape per socket
{
  id: "abc123",
  user: { id, name },
  meta: { interests, age, country },
  matchState: { searching: false, matched: false },
  currentRoom: "room-abc-def",
  peerId: "def456",
  matchTimeout: TimeoutObject | null,
}
```

---

## REST API Reference

All protected routes require `Authorization: Bearer <accessToken>`.

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | No | Register with `{ fullName, email, password }` |
| POST | `/api/auth/verify-otp` | No | Verify email with `{ email, code }` |
| POST | `/api/auth/login` | No | Login with `{ email, password }` |
| POST | `/api/auth/refresh` | No | Refresh access token (reads httpOnly cookie) |
| POST | `/api/auth/resend-otp` | No | Resend OTP to `{ email }` |
| POST | `/api/auth/logout` | Yes | Revoke refresh token + clear cookie |
| GET | `/api/auth/me` | Yes | Get authenticated user's profile |
| GET | `/api/auth/google` | No | Redirect to Google consent screen |
| GET | `/api/auth/google/callback` | No | OAuth callback → redirect with `#accessToken=...` |

### Error Response Shape

```json
{ "error": "Human readable message", "code": "MACHINE_READABLE_CODE" }
```

Common codes: `DOMAIN_NOT_ALLOWED`, `EMAIL_EXISTS`, `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`, `USE_OAUTH`, `OTP_INVALID`, `OTP_EXPIRED`, `RATE_LIMITED`, `AUTH_REQUIRED`

---

## Socket.IO Event Reference

### Client → Server

| Event | Payload | Description |
|---|---|---|
| `register-meta` | `{ interests: string[], age?, country? }` | Set matchmaking preferences before queuing |
| `find-match` | — | Enter matchmaking queue |
| `join-room` | `{ roomId }` | Optional confirmation (server joins both sockets at match time) |
| `leave-room` | — | Hang up: notifies the peer and frees both sides to search again |
| `next` | — | Leave the current partner (if any) and search again, atomically. Same cooldown rules as `find-match` |
| `report-peer` | `{ reason, details?, block? }` (ack) | Report the current partner, or the one from the call that ended < 60 s ago. **The client never names the target.** Ends a live call. Ack: `{ ok, duplicate, blocked, leftCall }` or `{ ok:false, code }` |
| `block-peer` | — (ack) | Block the current/last partner. Ack: `{ ok, leftCall }` |
| `cancel-match` | — | Leave the matchmaking queue |
| `leave-watch-party` | — | Leave the current party (host leaving ends it) |
| `offer` | `{ offer, roomId, remoteId }` | WebRTC offer (initiator only) |
| `answer` | `{ answer, remoteId, roomId }` | WebRTC answer |
| `ice-candidate` | `{ candidate, remoteId, roomId }` | ICE candidate |
| `chat-message` | `{ roomId, message: { text } }` | In-call text message (max 500 chars) |
| `join-watch-party` | `{ partyId }` | Join or create a watch party |
| `play` | `{ partyId, time }` | Host only: play at timestamp |
| `pause` | `{ partyId, time }` | Host only: pause at timestamp |
| `seek` | `{ partyId, time }` | Host only: seek to timestamp |

### Server → Client

| Event | Payload | Description |
|---|---|---|
| `match-found` | `{ roomId, remoteId, initiator: boolean }` | Match found; both sockets are already in the room |
| `match-timeout` | — | No match found within 30 seconds |
| `offer` | `{ offer, roomId, remoteId }` | Relayed WebRTC offer |
| `answer` | `{ answer, remoteId }` | Relayed WebRTC answer |
| `ice-candidate` | `{ candidate, remoteId }` | Relayed ICE candidate |
| `chat-message` | `{ message: { text }, user }` | Broadcast chat message |
| `peer-left` | `{ remoteId }` | Peer disconnected |
| `sync-state` | `{ hostId, isHost, state: { isPlaying, currentTime } }` | Watch party initial sync |
| `play` / `pause` / `seek` | `{ time }` | Watch party playback change (host → guests) |
| `party-ended` | — | Host left; party terminated |
| `error` | `{ code, message }` | Validation or room error |

---

## Data Models

### `User`

| Field | Type | Notes |
|---|---|---|
| `email` | String | unique, lowercase |
| `username` | String | unique, sparse |
| `passwordHash` | String | `select: false`; absent for OAuth users |
| `authProvider` | `"local"` \| `"google"` | required |
| `fullName` | String | required |
| `avatar` | String | defaults to `"default-avatar.png"` |
| `university`, `major`, `graduationYear`, `bio` | String/Number | profile fields |
| `interests` | `[String]` | used for matchmaking scoring |
| `isVerified` | Boolean | false until OTP confirmed |
| `friends`, `friendRequests`, `blockedUsers` | ObjectId refs | social graph |
| `hostingPoints` | Number | gamification |
| `role` | `"user"` \| `"admin"` | |
| `lastActive` | Date | |
| `settings` | Object | mic/camera prefs, theme |

`toProfileJSON()` returns a safe public subset (no `passwordHash`).

### `Otp`

| Field | Notes |
|---|---|
| `email` | lookup key |
| `code` | bcrypt hash of the plain OTP (never stored plaintext) |
| `expiresAt` | TTL index — MongoDB auto-deletes on expiry |

### `Token` (Refresh tokens)

| Field | Notes |
|---|---|
| `userId` | ref to User |
| `tokenHash` | SHA-256 of the raw refresh token (unique) |
| `family` | session id shared by every rotation of one login |
| `used` / `usedAt` | set on rotation; a later replay revokes the family |
| `expiresAt` | TTL index — MongoDB auto-deletes expired tokens |

---

## Key Design Decisions

- **Refresh-token families + reuse detection** — tokens are one-time-use and hashed with SHA-256; replaying a rotated token revokes the whole session.
- **OTP hashed at rest** — OTPs are hashed with bcrypt before storage. Verification uses `bcrypt.compare` for constant-time comparison. OTPs are deleted immediately after successful verification (single-use).
- **Single shared JWT utility** — `jwt.util.js` is the only file shared across REST and Socket subsystems. All other logic is fully isolated to its domain.
- **Single state source** — `socket.state.js` is the only module that owns in-memory socket state. No handler or service maintains its own Map.
- **Two-phase matchmaking claim** — after selecting a candidate, the match service clears both timeouts and then re-verifies both sides are still searching before marking them matched. This eliminates the race condition window between selection and commitment.
- **Fail-fast env validation** — `auth.config.js` exits at import time if a required variable is missing.

---

## License

MIT

---

## Security model & operational notes

- **Input validation** — every auth route validates *types* before touching the database
  (`middleware/validate.middleware.js`), so `{"email": {"$ne": null}}` style bodies are rejected.
- **Rate limits** — per-IP limits are generous because a whole campus shares one public IP (NAT);
  the tight limits (login, register, OTP verify/resend) are keyed by the target **email**.
- **OTP** — attempts are counted atomically; the code is burned after 5 tries.
- **Registration domain** — restricted to `ALLOWED_EMAIL_DOMAINS` unless `DEMO_MODE=true`.
- **Sockets** — JWT checked on every connection (`AUTH_EXPIRED` vs `INVALID_TOKEN`); the dev bypass needs
  `NODE_ENV=development` **and** `SOCKET_DEV_BYPASS=true`; signalling and chat are authorised against the
  server-assigned room/peer; chat never reveals the sender's identity; `leaveRoom` runs on `disconnecting`
  (rooms are already empty by `disconnect`).
- **Cookie** — httpOnly, path-scoped to `/api/auth`, `SameSite=None; Secure` in production (cross-site
  deployments). Safari/ITP may still block third-party cookies; a shared parent domain
  (`app.example.com` + `api.example.com`, `COOKIE_SAMESITE=lax`) is the robust fix.

## Tests

```bash
npm test      # node:test; no database needed
```

Covers token rotation + reuse detection, OTP lockout, input validation, cookie handling, and the real
Socket.IO layer (matching, peer-left, chat privacy, room authorisation, watch party, auth). Token/OTP
tests use in-memory stand-ins for the Mongoose models, so MongoDB's own atomicity is not exercised.

## Search throttling

`find-match` and `next` share a per-socket sliding window (5 per 10 s). Over the limit the server answers
`error { code: "RATE_LIMITED", retryAfterMs }` and the client retries after that delay. Two people who both
press Next are not paired with each other again for 2 minutes (rematch cooldown, keyed by account).

## Moderation

Report / block / automatic suspension / admin API, enforced on REST **and** sockets. Design, policy table,
threat model and known gaps: [`docs/MODERATION.md`](docs/MODERATION.md).

* Socket errors you may receive: `SUSPENDED` / `BANNED` (`until`), `RATE_LIMITED` (`retryAfterMs`)
* REST: `403 ACCOUNT_SUSPENDED` (`until`) / `403 ACCOUNT_BANNED`
* Admin: `GET/POST /api/admin/...` (role `admin`). Make an admin by hand: `db.users.updateOne({ email }, { $set: { role: "admin" } })`

## Known limitations

- Matchmaking, rooms and watch-party state are in memory: single instance only (scaling out needs Redis +
  `@socket.io/redis-adapter`).
- A dropped socket mid-call ends the call (the socket id changes on reconnect).
- No video moderation (peer-to-peer by design) and no admin UI yet: see `docs/MODERATION.md`.
- TURN credentials are static env values; prefer short-lived credentials from your TURN provider.
