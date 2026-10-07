// Queue an email whose delivery status staff can see (payslips, family-portal access).
//
// Every request writes a 'pending' email_send_log row BEFORE it is enqueued, carrying what it is for
// in metadata ({ref_type, ref_id, tenant_id, resend}). process-email-queue writes its own rows
// (sent / failed / dlq / suppressed / duplicate) under the same message_id, so the newest row for the
// message is the truthful status; public.email_delivery_status() reads it back.
//
// Idempotency (#37): the automatic send uses the base key, so a retried webhook or a double click
// cannot deliver twice. A manual Resend is a deliberate new email: its key carries a fresh nonce, so
// the queue's "already sent" guard does not swallow it.

export type TrackedRefType = "payroll_entry" | "family_portal_user" | "portal_request";

/** The idempotency key for one email: the base key, plus a resend nonce for a deliberate re-send. */
export function trackedEmailKey(baseKey: string, resendNonce?: string | null): string {
  if (!baseKey) throw new Error("trackedEmailKey: base key required");
  return resendNonce ? `${baseKey}:resend:${resendNonce}` : baseKey;
}

/** Outbound mail only leaves once process-email-queue has SES credentials. */
type Env = { get(k: string): string | undefined };
export function emailDeliveryConfigured(env?: Env): boolean {
  const e = env ?? (globalThis as unknown as { Deno?: { env: Env } }).Deno?.env;
  return !!(e?.get("SES_AWS_ACCESS_KEY_ID") && e?.get("SES_AWS_SECRET_ACCESS_KEY"));
}

// Minimal client shape (supabase-js) so this module stays free of the npm import and vitest can load it.
type DbResult = PromiseLike<{ data?: unknown; error: { message: string } | null }>;
// deno-lint-ignore no-explicit-any
type Db = { from(table: string): any; rpc(fn: string, args: Record<string, unknown>): DbResult };

export interface TrackedEmail {
  to: string;
  from: string;
  senderDomain: string;
  subject: string;
  html: string;
  text: string;
  label: string;
  idempotencyKey: string;
  ref: { type: TrackedRefType; id: string; tenantId: string; resend: boolean; requestedBy: string; extra?: Record<string, unknown> };
}

export type TrackedEmailResult =
  | { ok: true; status: "queued"; messageId: string }
  | { ok: true; status: "already_sent" | "already_queued"; messageId: string | null }
  | { ok: false; error: string };

export interface LogRow { message_id: string | null; status: string; created_at: string }

/** Statuses after which the queue will still try to deliver the message. */
const STILL_IN_FLIGHT = new Set(["pending", "failed", "rate_limited"]);

/**
 * What already happened to an email key, from its email_send_log rows (append-only: one row per
 * state change, all under the message_id). 'sent' wins; otherwise a message still in flight means
 * it is already queued; anything else (dlq, suppressed, duplicate, bounced) means nothing is on its way.
 */
export function priorOutcome(rows: LogRow[]): { status: "sent" | "in_flight" | null; messageId: string | null } {
  const sent = rows.find((r) => r.status === "sent");
  if (sent) return { status: "sent", messageId: sent.message_id };
  const latest = new Map<string, LogRow>();
  for (const r of rows) {
    if (!r.message_id) continue;
    const cur = latest.get(r.message_id);
    // Newest row per message; on a timestamp tie the non-pending row is the later state.
    if (!cur || r.created_at > cur.created_at || (r.created_at === cur.created_at && cur.status === "pending")) {
      latest.set(r.message_id, r);
    }
  }
  for (const r of latest.values()) {
    if (STILL_IN_FLIGHT.has(r.status)) return { status: "in_flight", messageId: r.message_id };
  }
  return { status: null, messageId: null };
}

/**
 * Has an email with this key already been sent, or is one still in the queue? The automatic path
 * answers truthfully instead of enqueueing a copy the queue would only drop as a duplicate.
 */
export async function priorTrackedEmail(db: Db, idempotencyKey: string):
  Promise<{ error: string } | { status: "sent" | "in_flight" | null; messageId: string | null }> {
  const { data: keyed, error } = await db.from("email_send_log")
    .select("message_id, status, created_at")
    .eq("idempotency_key", idempotencyKey)
    .limit(50);
  if (error) return { error: error.message };
  const ids = Array.from(new Set(((keyed ?? []) as LogRow[]).map((r) => r.message_id).filter(Boolean))) as string[];
  if (ids.length === 0) return { status: null, messageId: null };
  // The queue's failed / dlq rows do not all carry the key; they do carry the message_id.
  const { data: rows, error: rowsErr } = await db.from("email_send_log")
    .select("message_id, status, created_at")
    .in("message_id", ids)
    .limit(500);
  if (rowsErr) return { error: rowsErr.message };
  return priorOutcome((rows ?? []) as LogRow[]);
}

/**
 * A manual re-send made moments after another request for the same record (a double click, two tabs,
 * a retrying client) is not a new decision to email again. Within `windowSeconds` of an earlier
 * request that is still queued or already sent, the caller reports that request instead of queueing
 * another copy. Older requests, or ones that ended in failure, never block a re-send.
 */
export async function recentTrackedRequest(
  db: Db, refType: TrackedRefType, refId: string, tenantId: string, windowSeconds = 60,
): Promise<{ error: string } | { status: "sent" | "in_flight" | null; messageId: string | null }> {
  const since = new Date(Date.now() - windowSeconds * 1000).toISOString();
  const { data: reqs, error } = await db.from("email_send_log")
    .select("message_id, status, created_at")
    .eq("status", "pending")
    .eq("metadata->>ref_type", refType)
    .eq("metadata->>ref_id", refId)
    .eq("metadata->>tenant_id", tenantId)
    .gte("created_at", since)
    .limit(20);
  if (error) return { error: error.message };
  const ids = Array.from(new Set(((reqs ?? []) as LogRow[]).map((r) => r.message_id).filter(Boolean))) as string[];
  if (ids.length === 0) return { status: null, messageId: null };
  const { data: rows, error: rowsErr } = await db.from("email_send_log")
    .select("message_id, status, created_at")
    .in("message_id", ids)
    .limit(200);
  if (rowsErr) return { error: rowsErr.message };
  return priorOutcome((rows ?? []) as LogRow[]);
}

export async function enqueueTrackedEmail(db: Db, e: TrackedEmail): Promise<TrackedEmailResult> {
  const messageId = crypto.randomUUID();
  const metadata = {
    ref_type: e.ref.type,
    ref_id: e.ref.id,
    tenant_id: e.ref.tenantId,
    resend: e.ref.resend,
    requested_by: e.ref.requestedBy,
    ...(e.ref.extra ?? {}),
  };
  // Pending row first: the request is on record even if the enqueue fails.
  const { error: logErr } = await db.from("email_send_log").insert({
    message_id: messageId,
    template_name: e.label,
    recipient_email: e.to,
    status: "pending",
    idempotency_key: e.idempotencyKey,
    metadata,
  });
  if (logErr) return { ok: false, error: `could not record the email request: ${logErr.message}` };

  const { error: enqErr } = await db.rpc("enqueue_email", {
    queue_name: "transactional_emails",
    payload: {
      message_id: messageId,
      to: e.to,
      from: e.from,
      sender_domain: e.senderDomain,
      subject: e.subject,
      html: e.html,
      text: e.text,
      purpose: "transactional",
      label: e.label,
      idempotency_key: e.idempotencyKey,
      queued_at: new Date().toISOString(),
      // Tenant one-to-one mail: sent from the tenant's verified domain when it has one
      // (process-email-queue → resolve_email_sender), otherwise from the platform sender.
      tenant_id: e.ref.tenantId,
      email_category: "transactional",
    },
  });
  if (enqErr) {
    const { error: failLogErr } = await db.from("email_send_log").insert({
      message_id: messageId,
      template_name: e.label,
      recipient_email: e.to,
      // Terminal: nothing was queued, so nothing will retry it.
      status: "dlq",
      error_message: `could not enqueue: ${enqErr.message}`.slice(0, 1000),
      idempotency_key: e.idempotencyKey,
      metadata,
    });
    if (failLogErr) console.error("tracked email: enqueue failure not logged", failLogErr.message);
    return { ok: false, error: `could not enqueue: ${enqErr.message}` };
  }
  return { ok: true, status: "queued", messageId };
}
