// USIGN signer-auth helpers, shared by the anon signing routes (the `usign-public` edge function).
// External signers are not auth.uid() users; they present a single-use link token
// (sha256-hashed at rest, mirroring family_portal_user_from_token) plus an optional
// out-of-band access code (PBKDF2, mirroring compliance-verify-email).

// deno-lint-ignore no-explicit-any
type Any = any;

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function genAccessCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return n.toString().padStart(6, "0");
}

// PBKDF2-SHA256, 200k iterations, per-recipient salt.
export async function hashAccessCode(code: string, recipientId: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(`pc-usign-code-v1:${recipientId}`), iterations: 200000, hash: "SHA-256" },
    keyMaterial,
    256,
  );
  return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ResolveResult {
  error?: "invalid_token" | "expired";
  recipient?: Any;
  envelope?: Any;
}

// Resolve a signer by their link token → recipient + envelope. Checks token expiry.
// Callers additionally enforce routing turn / status / access code.
export async function resolveRecipient(admin: Any, token: string): Promise<ResolveResult> {
  if (!token) return { error: "invalid_token" };
  const hash = await sha256Hex(token);
  const { data: recipient } = await admin
    .from("usign_recipients")
    .select("*")
    .eq("access_token_hash", hash)
    .maybeSingle();
  if (!recipient) return { error: "invalid_token" };
  if (recipient.token_expires_at && new Date(recipient.token_expires_at) < new Date()) return { error: "expired" };
  const { data: envelope } = await admin
    .from("usign_envelopes")
    .select("*")
    .eq("id", recipient.envelope_id)
    .maybeSingle();
  if (!envelope) return { error: "invalid_token" };
  return { recipient, envelope };
}

const SENDER_DOMAIN = "notify.prtcas.com.au";
const FROM = `ProtectorCare <noreply@${SENDER_DOMAIN}>`;

// Mint a fresh link token for a recipient, mark them 'sent', and enqueue their
// magic-link invite email. Used by usign/send (first signer) and usign-public/sign (next
// signer on routing advance). Returns the plaintext token.
export async function mintAndInvite(
  admin: Any,
  envelope: Any,
  recipient: Any,
  origin: string,
  ttlDays = 30,
): Promise<string> {
  // The signing link needs the app's own origin (board task CFG2): never mint a token whose link would be relative.
  if (!/^https?:\/\/[^/]+$/.test(origin)) throw new Error("mintAndInvite: no app origin for the signing link");
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ttlDays * 86400_000).toISOString();
  await admin.from("usign_recipients").update({
    access_token_hash: await sha256Hex(token), token_expires_at: expiresAt, status: "sent",
  }).eq("id", recipient.id);

  const signUrl = `${origin}/sign/${token}`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:auto">
    <h2>Signature requested</h2>
    <p>Hi ${recipient.name}, you've been asked to sign <strong>${envelope.title}</strong>.</p>
    <p><a href="${signUrl}" style="display:inline-block;background:#ec3013;color:#fff;padding:12px 22px;border-radius:0;text-decoration:none">Review &amp; sign</a></p>
    <p style="color:#64748b;font-size:13px">Or paste this link: ${signUrl}</p>
    ${recipient.auth_method === "access_code" ? `<p style="color:#64748b;font-size:13px">You'll also need the access code provided to you separately.</p>` : ""}
  </div>`;

  await admin.rpc("enqueue_email", {
    queue_name: "transactional_emails",
    payload: {
      message_id: crypto.randomUUID(),
      to: recipient.email, from: FROM, sender_domain: SENDER_DOMAIN,
      subject: `${envelope.title} — signature requested`,
      html, text: `Review & sign ${envelope.title}: ${signUrl}`,
      purpose: "transactional", label: "usign-invite",
      idempotency_key: `usign-invite:${recipient.id}:${(await sha256Hex(token)).slice(0, 8)}`,
      queued_at: new Date().toISOString(),
    },
  });
  return token;
}

// Constant-time-ish access-code check with a per-recipient failed-attempt guard.
// Returns "ok" | "needs_code" | "bad_code" | "locked".
export async function checkAccessCode(
  admin: Any,
  recipient: Any,
  code: string | undefined,
): Promise<"ok" | "needs_code" | "bad_code" | "locked"> {
  if (recipient.auth_method !== "access_code") return "ok";
  if (!recipient.access_code_hash) return "ok"; // no code set → email-link only
  // Lockout after repeated failures (tracked in detail via audit; simple ceiling here).
  const { count } = await admin
    .from("usign_audit_events")
    .select("id", { count: "exact", head: true })
    .eq("recipient_id", recipient.id)
    .eq("event_type", "authenticated")
    .contains("detail", { code_failed: true });
  if ((count ?? 0) >= 5) return "locked";
  if (!code) return "needs_code";
  const hash = await hashAccessCode(code, recipient.id);
  return hash === recipient.access_code_hash ? "ok" : "bad_code";
}
