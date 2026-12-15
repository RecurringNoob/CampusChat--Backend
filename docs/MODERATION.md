# Moderation

CampusChat is random video chat for verified students. This document explains how abuse is handled,
why it is designed this way, and what it deliberately does *not* do.

## The constraint that shapes everything

Calls are **peer to peer** (WebRTC). The server only relays signalling, so it **never sees the video or
audio**. That means:

* the server cannot scan, record or prove what was shown on camera;
* prevention has to rely on **accountability** (every user is a verified student account, so a ban sticks)
  plus **fast, low-friction reporting**;
* the only evidence the server has is the **text chat** it relays. It keeps the last 20 lines of a live call in
  memory and attaches them to a report *only when the reporter files one*. Video frames are never stored
  (privacy and legal risk, especially for content involving minors).

Real prevention (moderating video before it is shown) would need an SFU or client-side ML. That is out of
scope and listed under "Known gaps".

## What users can do

| Action | Effect |
|---|---|
| **Next** | Skip. Not a report. |
| **Block** | Permanent and silent. The blocked user is never told. The matcher excludes the pair in both directions. |
| **Report** | Reason (nudity, underage, harassment, hate, spam, other) + optional text + optional "also block". Ends the call immediately. |

Reports and blocks work during a call **and for 60 seconds after it ends** (people hit Next and *then*
realise they want to report). After that the server answers `NO_PARTNER`.

## How a report flows

```mermaid
sequenceDiagram
  participant R as Reporter (browser)
  participant S as Socket server
  participant M as Moderation service
  participant D as Database
  R->>S: report-peer { reason, details, block? }   (no target id!)
  S->>S: resolve target from server-side call state (current partner, or last partner < 60 s)
  S->>M: fileReport(reporter, target, reason, details, transcript)
  M->>D: duplicate? (same pair < 24 h) · rate limit? (10 / hour)
  M->>D: create report (transcript labelled from reporter's point of view)
  M->>D: recent reports about target → decideModeration()
  alt threshold reached
    M->>D: conditional suspend (only if not already suspended)
    M-->>S: onRestrict hook → kick the target's live sockets (SUSPENDED + until)
  end
  S-->>R: ack { ok, duplicate, blocked, leftCall }
  S->>S: if the call is live: leave the room (partner just sees "partner left")
```

## Policy (pure functions in `src/moderation/policy.js`)

| Rule | Value |
|---|---|
| Automatic action | **Temporary suspension only**. Bans require an admin |
| Threshold | **3 distinct reporters** within 7 days |
| Severe reasons (`nudity`, `underage`) | **2 distinct reporters**, and the report is flagged for admin review |
| Escalation | 24 h → 72 h → 168 h (7 days); flagged for review from the 3rd suspension |
| Clean slate | Reports older than the last suspension never count again |
| No stacking | A user who is already suspended or banned is left alone |
| Duplicate | Reporting the same person again within 24 h is a no-op |
| Rate limit | 10 reports / hour / reporting account |
| Self-reports | Ignored |

The thresholds are plain constants (`POLICY`), tested exhaustively, and were mutation-tested: breaking the
distinct-reporter rule, the clean-slate rule or the no-stacking rule each makes tests fail.

## Where restrictions are enforced

A suspension that only blocked sockets would be trivial to bypass with an old token, so every entry point
checks it:

| Entry point | Behaviour |
|---|---|
| Socket connect | rejected: `SUSPENDED` / `BANNED` with `err.data.until` (fails closed if the lookup errors) |
| Live socket | the server emits `{ code: SUSPENDED, until }` then disconnects it; the call partner is released |
| `protect` (every authenticated REST route) | 403 `ACCOUNT_SUSPENDED` (+ `until`) / `ACCOUNT_BANNED` |
| Login | 403 after the password is verified (so statuses are not revealed to strangers) |
| Token refresh | 403 and the whole session is revoked |
| Google sign-in | redirected to `/suspended?code=…&until=…` |
| Ban | also revokes every refresh token |

## Admin API (`/api/admin`, role `admin` required)

```
GET  /reports?status=open&needsReview=true&limit=50
POST /reports/:id/resolve   { action: "dismiss" | "actioned" | "suspend" | "ban", hours?, note? }
POST /users/:id/suspend     { hours (1–720), reason? }
POST /users/:id/ban         { reason? }
POST /users/:id/restore     lifts a ban and/or suspension (clean slate)
```

Admins cannot be suspended or banned through this API. There is no admin UI yet.
Make an admin by hand: `db.users.updateOne({ email: "…" }, { $set: { role: "admin" } })`.

## Data and privacy

* A report stores: reporter, reported, reason, details (≤ 500 chars), room id, ≤ 20 chat lines, status.
* **The reported user never learns who reported them.** The only thing they see is "partner left".
* Retention: a report expires 90 days after it is resolved, and in any case 180 days after it was filed (TTL index).
* A user's own profile (`/auth/me`) never exposes ban state or suspension history (test-enforced).
* The chat lines are recorded by the **server** as it relays them, so a reporter cannot fabricate evidence.

## Threat model

| Threat | Mitigation | Residual risk |
|---|---|---|
| Forging a report against someone you never met | The client never sends a target; the server resolves it from its own call state | none known |
| One person spamming reports to get someone suspended | Only distinct reporters count; duplicates are no-ops; 10 reports/hour | **Brigading:** three friends can still suspend a victim. Mitigated by reversibility (24 h), admin review for repeats, and no automatic bans |
| Report spam as denial of service | Per-account rate limit | low |
| Suspended user keeps using an old token | Enforced at REST, socket connect, refresh, and live kick | none for REST (`protect` re-reads the account on **every** request, so an old token stops working at once); sockets re-check at connect and are kicked live |
| Ban evasion | Accounts need a verified university email (OTP) | a student with several university addresses; no device fingerprinting |
| Retaliation against a reporter | Reporter identity is never sent to the reported user | none client-side; admins can see it |
| Operator-injection / malformed payloads | Strict type validation on REST, enumerated reasons, ack-only responses | none known |
| Abusive content that is *visual only* | Report + suspension + ban after the fact | **The server cannot see it.** No prevention, only response |

## Known gaps (honest list)

1. No video moderation (peer-to-peer by design). An SFU with moderation or client-side ML would be needed.
2. No admin UI or appeal flow: moderation is by API and a documented process.
3. Brigading is mitigated, not solved (see threat model).
4. No unblock screen yet (blocks are permanent until edited in the database).
5. In-memory call state: a server restart drops the 60-second "last partner" window.
6. The MongoDB store (`store.mongo.js`) is thin and is covered by the database-backed CI run;
   all rules are unit-tested against an in-memory store with identical semantics.
