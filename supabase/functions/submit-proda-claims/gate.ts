// submit-proda-claims: may this caller send its organisation's claims to the NDIA? (PRODA1)
//
// The decision is made in the database by public.svc_proda_submit_gate(user), in this order:
// signed in, part of an organisation, not an auditor, a company admin, manager or platform admin,
// the organisation's "Send claims to NDIA from the app" setting is on, and the organisation is
// verified as registered for the NDIS. This module only turns that answer into the HTTP answer, and
// refuses on anything but an explicit yes (an error, no row, an unknown reason).
//
// No Deno or URL imports, so the vitest suite imports it (src/test/proda-submit-gate.test.ts).

export type GateRow = { allowed?: unknown; reason?: unknown; tenant_id?: unknown } | null | undefined;

export type GateAnswer =
  | { ok: true; tenantId: string }
  | { ok: false; status: number; body: { error: string; message: string } };

// Live lodgement is not wired: it needs Services Australia software-vendor registration and the NDIA bulk
// payment request (task X07). Until then submit-proda-claims answers VENDOR_REGISTRATION_REQUIRED straight
// after the gate, before it reads a credential, decrypts an NDIS number or calls PRODA. When X07 wires it,
// check the gate again at the point of sending, so a switch turned off during a run stops it.
export const LIVE_LODGEMENT_WIRED = false;

export const VENDOR_REGISTRATION_REQUIRED = {
  error: "vendor_registration_required",
  message:
    "Direct lodgement with the NDIA isn't available yet: it needs Services Australia software-vendor registration. Nothing was sent. Lodge these claims with the Bulk Claim CSV in myplace.",
} as const;

export const NDIA_CLAIMING_OFF_MESSAGE =
  "Sending claims to the NDIA from the app is turned off for your organisation. A company admin can turn it on in Settings, under Company.";

const REFUSALS: Record<string, { status: number; message: string }> = {
  unauthenticated: { status: 401, message: "Sign in again to send claims to the NDIA." },
  no_tenant: { status: 403, message: "Your login is not part of an organisation, so it cannot send claims." },
  // Same body as _shared/auditor-guard.ts AUDITOR_READ_ONLY_ERROR (the test compares them).
  auditor_read_only: { status: 403, message: "Tier 1 auditor access is read-only — this action cannot be performed." },
  not_permitted: { status: 403, message: "Your role cannot send claims to the NDIA: company admins, managers and platform admins can." },
  ndia_claiming_off: { status: 403, message: NDIA_CLAIMING_OFF_MESSAGE },
  not_registered: {
    status: 403,
    message:
      "Your organisation is not verified as registered for the NDIS, so it cannot claim from the NDIA directly. Its claims go through its umbrella provider.",
  },
};

export function gateAnswer(row: GateRow, error: { message?: string } | null | undefined): GateAnswer {
  if (error) {
    return {
      ok: false,
      status: 500,
      body: {
        error: "gate_check_failed",
        message: "Could not check whether your organisation sends claims to the NDIA, so nothing was sent.",
      },
    };
  }
  if (row && row.allowed === true) {
    if (typeof row.tenant_id === "string" && row.tenant_id !== "") return { ok: true, tenantId: row.tenant_id };
    // a yes without the organisation is the gate's fault, not the caller's
    return {
      ok: false,
      status: 500,
      body: { error: "gate_check_failed", message: "Could not check whether your organisation sends claims to the NDIA, so nothing was sent." },
    };
  }
  const reason = row && typeof row.reason === "string" ? row.reason : "";
  const known = Object.prototype.hasOwnProperty.call(REFUSALS, reason) ? REFUSALS[reason] : null;
  if (known) return { ok: false, status: known.status, body: { error: reason, message: known.message } };
  return { ok: false, status: 403, body: { error: "not_permitted", message: REFUSALS.not_permitted.message } };
}
