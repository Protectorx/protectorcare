// PRODA1: submit-proda-claims refuses unless the database's gate (svc_proda_submit_gate) says yes, and asks it before
// it reads a PRODA credential, decrypts an NDIS number, reads the queue or calls PRODA.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gateAnswer, LIVE_LODGEMENT_WIRED, NDIA_CLAIMING_OFF_MESSAGE, VENDOR_REGISTRATION_REQUIRED, type GateAnswer } from "../../supabase/functions/submit-proda-claims/gate";
import { AUDITOR_READ_ONLY_ERROR } from "../../supabase/functions/_shared/auditor-guard";

const T = "11111111-2222-3333-4444-555555555555";

// (the app's tsconfig is not strict, so `ok` does not narrow the union by itself)
type Refusal = Extract<GateAnswer, { ok: false }>;
const refused = (a: GateAnswer): Refusal | null => (a.ok ? null : (a as Refusal));

describe("the submit gate's answer", () => {
  it("lets the claims through only on an explicit yes with the organisation", () => {
    expect(gateAnswer({ allowed: true, reason: null, tenant_id: T }, null)).toEqual({ ok: true, tenantId: T });
    for (const row of [
      { allowed: "true", tenant_id: T },
      { allowed: 1, tenant_id: T },
      { allowed: true },
      { allowed: true, tenant_id: "" },
      { allowed: true, tenant_id: 42 },
      { allowed: false, reason: null, tenant_id: T },
      {},
      null,
      undefined,
    ]) {
      const a = gateAnswer(row as never, null);
      expect(a.ok).toBe(false);
    }
  });

  it("refuses when the setting is off, with a clear reason", () => {
    const a = gateAnswer({ allowed: false, reason: "ndia_claiming_off", tenant_id: T }, null);
    expect(a).toEqual({ ok: false, status: 403, body: { error: "ndia_claiming_off", message: NDIA_CLAIMING_OFF_MESSAGE } });
    expect(NDIA_CLAIMING_OFF_MESSAGE).toMatch(/turned off for your organisation/);
    expect(NDIA_CLAIMING_OFF_MESSAGE).toMatch(/company admin can turn it on in Settings/);
  });

  it("names every other refusal", () => {
    const status = (reason: string) => {
      const a = refused(gateAnswer({ allowed: false, reason }, null));
      return a ? `${a.status} ${a.body.error}` : "allowed";
    };
    expect(status("unauthenticated")).toBe("401 unauthenticated");
    expect(status("no_tenant")).toBe("403 no_tenant");
    expect(status("auditor_read_only")).toBe("403 auditor_read_only");
    expect(status("not_permitted")).toBe("403 not_permitted");
    expect(status("not_registered")).toBe("403 not_registered");
    // an unknown answer, or a name that is a property of every object, is a plain refusal
    expect(status("something_new")).toBe("403 not_permitted");
    expect(status("constructor")).toBe("403 not_permitted");
    expect(status("toString")).toBe("403 not_permitted");
    expect(status("")).toBe("403 not_permitted");
  });

  it("tells an auditor exactly what the other functions tell them", () => {
    const a = refused(gateAnswer({ allowed: false, reason: "auditor_read_only" }, null));
    expect(a?.body).toEqual(AUDITOR_READ_ONLY_ERROR);
  });

  it("treats a yes without the organisation as the gate's fault", () => {
    for (const tenant_id of [undefined, "", 42, null]) {
      const a = refused(gateAnswer({ allowed: true, tenant_id } as never, null));
      expect([a?.status, a?.body.error]).toEqual([500, "gate_check_failed"]);
    }
  });

  it("refuses when the gate cannot be asked, even with a yes beside the error", () => {
    const a = gateAnswer({ allowed: true, tenant_id: T }, { message: "permission denied for function svc_proda_submit_gate" });
    expect(a).toEqual({
      ok: false,
      status: 500,
      body: { error: "gate_check_failed", message: "Could not check whether your organisation sends claims to the NDIA, so nothing was sent." },
    });
  });
});

describe("submit-proda-claims asks the gate first", () => {
  const src = readFileSync("supabase/functions/submit-proda-claims/index.ts", "utf8");
  const handler = src.slice(src.indexOf("serveWithSentry(\"submit-proda-claims\""), src.indexOf("// ── Token cache + mint"));

  it("asks it once, as the service role, for the signed-in user, and stops on anything but yes", () => {
    expect(handler.match(/svc_proda_submit_gate/g)?.length).toBe(1);
    expect(handler).toMatch(/adminClient\.rpc\("svc_proda_submit_gate", \{\s*_user_id: userId,\s*\}\)/);
    expect(handler).toMatch(/const gate = gateAnswer\(gateRow, gateErr\);\s*if \(!gate\.ok\) return jsonResponse\(gate\.body, gate\.status\);\s*const tenantId = gate\.tenantId;/);
  });

  it("then answers that direct lodgement is not available, before anything else, while it is not wired (X07)", () => {
    expect(LIVE_LODGEMENT_WIRED).toBe(false);
    expect(VENDOR_REGISTRATION_REQUIRED.error).toBe("vendor_registration_required");
    expect(VENDOR_REGISTRATION_REQUIRED.message).toMatch(/Nothing was sent\. Lodge these claims with the Bulk Claim CSV in myplace\.$/);
    const gateAt = handler.indexOf("if (!gate.ok) return");
    const notWiredAt = handler.indexOf("if (!LIVE_LODGEMENT_WIRED) {");
    expect(notWiredAt).toBeGreaterThan(gateAt);
    const block = handler.slice(notWiredAt, handler.indexOf("\n  }\n", notWiredAt));
    expect(block).toMatch(/return jsonResponse\(\s*\{ ok: false, \.\.\.VENDOR_REGISTRATION_REQUIRED, integration_status_key: "proda", submitted_count: 0 \},\s*412,\s*\);/);
    for (const later of ["tenant_proda_credentials", "proda_claim_queue", "svc_proda_claim_ndis", "getAccessToken(", "proda_audit_log", "system_events"]) {
      expect(handler.indexOf(later), later).toBeGreaterThan(notWiredAt);
    }
    // it writes nothing either
    expect(block).not.toMatch(/\.insert\(|\.update\(|\.upsert\(|\.rpc\(/);
    // the old answer that promised a manual submission is gone
    expect(src).not.toMatch(/submitted manually/);
  });

  it("before it reads a credential, the queue or an NDIS number, or calls PRODA", () => {
    const gateAt = handler.indexOf("if (!gate.ok) return");
    expect(gateAt).toBeGreaterThan(0);
    for (const later of ["tenant_proda_credentials", "proda_claim_queue", "svc_proda_claim_ndis", "getAccessToken(", "proda_audit_log", "system_events"]) {
      const at = handler.indexOf(later);
      expect(at, later).toBeGreaterThan(gateAt);
    }
    // the user is identified first, and the organisation comes only from the gate
    expect(handler.indexOf("auth.getUser()")).toBeLessThan(gateAt);
    expect(handler).not.toMatch(/get_user_tenant_id/);
    expect(handler.match(/const tenantId\b/g)?.length).toBe(1);
  });
});
