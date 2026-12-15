/**
 * moderation/policy.js: the moderation RULES, as pure functions (no database, no sockets).
 *
 * Design notes (also see docs/MODERATION.md):
 *  - Calls are peer-to-peer, so the server never sees video. Evidence is limited to the
 *    text chat of the call, attached only when the reporter files a report.
 *  - Automatic action is always a TEMPORARY SUSPENSION, never a ban. Bans need an admin.
 *  - Only DISTINCT reporters count, so one person cannot suspend someone by spamming reports.
 *  - Reports older than the user's last suspension don't count again (a suspension is a
 *    clean slate; otherwise the same three reports would suspend them twice).
 */

export const REPORT_REASONS = Object.freeze(['nudity', 'harassment', 'hate', 'underage', 'spam', 'other']);
export const SEVERE_REASONS = Object.freeze(['nudity', 'underage']);
export const isSevere = (reason) => SEVERE_REASONS.includes(reason);

export const HOUR = 3_600_000;
export const POLICY = Object.freeze({
  windowMs:           7 * 24 * HOUR,     // reports older than this are ignored
  reportThreshold:    3,                 // distinct reporters, any reason  → suspend
  severeThreshold:    2,                 // distinct reporters, severe reason → suspend + admin review
  suspensionHours:    [24, 72, 168],     // 1st, 2nd, 3rd+ suspension
  repeatReviewAt:     3,                 // from the 3rd suspension on, flag for admin review
  reportsPerHour:     10,                // per reporting account
  duplicateWindowMs:  24 * HOUR,         // re-reporting the same person within this window is a no-op
  partnerWindowMs:    60_000,            // how long after a call ends you can still report/block
  transcriptMax:      20,                // chat lines attached to a report
  detailsMax:         500,
  retentionAfterResolveMs: 90 * 24 * HOUR,
  retentionMaxMs:         180 * 24 * HOUR,
});

const NONE = Object.freeze({ action: 'none' });
const ms = (d) => (d ? new Date(d).getTime() : 0);

/**
 * @param reports [{ reporter, reason, createdAt }]  recent reports about the user
 * @param user    { id, banned?, suspendedUntil?, lastSuspendedAt?, suspensionCount? }
 */
export function decideModeration({ reports, user, now = Date.now(), policy = POLICY }) {
  if (!user || user.banned) return NONE;
  if (ms(user.suspendedUntil) > now) return NONE;                    // already suspended: don't stack

  const since = Math.max(now - policy.windowMs, ms(user.lastSuspendedAt));
  const anyReporters = new Set();
  const severeReporters = new Set();
  for (const r of reports ?? []) {
    if (!(ms(r.createdAt) > since)) continue;                        // too old / before last suspension
    const reporter = String(r.reporter);
    if (reporter === String(user.id)) continue;                      // ignore self-reports
    anyReporters.add(reporter);
    if (isSevere(r.reason)) severeReporters.add(reporter);
  }

  const severe = severeReporters.size >= policy.severeThreshold;
  if (!severe && anyReporters.size < policy.reportThreshold) return NONE;

  const prior = user.suspensionCount ?? 0;
  const hours = policy.suspensionHours[Math.min(prior, policy.suspensionHours.length - 1)];
  return {
    action: 'suspend',
    hours,
    until: new Date(now + hours * HOUR),
    needsReview: severe || prior + 1 >= policy.repeatReviewAt,
    reporters: anyReporters.size,
    severeReporters: severeReporters.size,
  };
}

/** Is this account currently restricted? → { code, until? } | null.  Works on a User doc or lean object. */
export function restrictionOf(user, now = Date.now()) {
  if (!user) return null;
  if (user.banned) return { code: 'ACCOUNT_BANNED' };
  if (ms(user.suspendedUntil) > now) return { code: 'ACCOUNT_SUSPENDED', until: new Date(user.suspendedUntil).toISOString() };
  return null;
}

/** Throws a coded error (HTTP 403) if the account is restricted. */
export function assertUserActive(user, now = Date.now()) {
  const r = restrictionOf(user, now);
  if (!r) return;
  const e = new Error(r.code === 'ACCOUNT_BANNED' ? 'This account has been banned' : 'This account is temporarily suspended');
  e.code = r.code;
  e.data = r.until ? { until: r.until } : {};
  throw e;
}
