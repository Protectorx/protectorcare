// Expiry of unverified tenant email-domain claims (owner decision, PR #48): a claim that has not
// verified within 7 days of being added is removed. Pure orchestration — the SES client, the status
// re-check and the database call are injected (tenant-email-domain's refresh_pending in Deno, stubs in
// vitest).
//
// Order matters and is the whole point of this file:
//   1. re-check SES once more — a claim that has verified since the last check is kept;
//   2. delete the SES identity, then the configuration set (both idempotent: "absent" counts as done);
//   3. only then mark the row expired in the database.
// Any failure leaves the claim active, so the next cron run retries it, and is reported as a failure —
// never as expired.

export interface ExpiryCandidate {
  id: string;
  domain: string;
  configuration_set: string | null;
}

export interface ExpiryDeps<R extends ExpiryCandidate> {
  /** Re-check SES and record the result; resolves to the recorded status ('verified', 'pending', 'failed'). */
  recheck(row: R): Promise<string | null | undefined>;
  deleteIdentity(domain: string): Promise<unknown>;
  deleteConfigurationSet(name: string): Promise<unknown>;
  /** expire_tenant_email_domain — must throw when the database did not mark the claim expired. */
  markExpired(id: string): Promise<void>;
  describeError(e: unknown): string;
}

export interface ExpiryResult {
  expired: string[];
  /** Verified at the final re-check, so not expired. */
  kept: string[];
  failures: string[];
}

export async function expireDueClaims<R extends ExpiryCandidate>(rows: R[], deps: ExpiryDeps<R>): Promise<ExpiryResult> {
  const out: ExpiryResult = { expired: [], kept: [], failures: [] };
  for (const row of rows) {
    let status: string | null | undefined;
    try {
      status = await deps.recheck(row);
    } catch (e) {
      out.failures.push(`${row.domain}: final status check failed, not expired (${deps.describeError(e)})`);
      continue;
    }
    if (status === "verified") { out.kept.push(row.domain); continue; }
    try {
      await deps.deleteIdentity(row.domain);
    } catch (e) {
      out.failures.push(`${row.domain}: Amazon SES did not delete the identity, not expired (${deps.describeError(e)})`);
      continue;
    }
    if (row.configuration_set) {
      try {
        await deps.deleteConfigurationSet(row.configuration_set);
      } catch (e) {
        out.failures.push(`${row.domain}: Amazon SES did not delete configuration set ${row.configuration_set}, not expired (${deps.describeError(e)})`);
        continue;
      }
    }
    try {
      await deps.markExpired(row.id);
    } catch (e) {
      out.failures.push(`${row.domain}: deleted from Amazon SES but could not be marked expired (${deps.describeError(e)})`);
      continue;
    }
    out.expired.push(row.domain);
  }
  return out;
}

/** "Expires in 3 days (8 Oct 2026, 10:00)" — for the Email domain pages. Null when the claim never expires. */
export function claimExpiryText(expiresAt: string | null | undefined, now: Date = new Date()): string | null {
  if (!expiresAt) return null;
  const at = new Date(expiresAt);
  if (Number.isNaN(at.getTime())) return null;
  const ms = at.getTime() - now.getTime();
  const date = at.toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" });
  if (ms <= 0) return `Expired ${date} — being removed`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return `Expires in ${hours < 1 ? "under an hour" : `${hours} hour${hours === 1 ? "" : "s"}`} (${date})`;
  const days = Math.floor(hours / 24);
  return `Expires in ${days} day${days === 1 ? "" : "s"} (${date})`;
}
