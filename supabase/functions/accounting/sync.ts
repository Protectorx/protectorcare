import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { getAdapter } from "../_shared/accounting/registry.ts";
import { ownerColumns, ownerFilter, resolveAccountingOwner } from "../_shared/accounting/owner.ts";
import { getValidAccessToken } from "../_shared/accounting/core.ts";
import { postRemittances, type RemittanceSummary } from "../_shared/accounting/remittances.ts";
import { BILL_INVOICE_TYPES, BILLS_LEFT_OUT_REASON, CREDIT_NOTE_SALES_PUSH_CUTOFF, NON_SALE_INVOICE_TYPES_FILTER, creditNotesSyncedNote, isBillInvoiceType, isCreditNoteInvoiceType } from "../_shared/accounting/sales-only.ts";

// Two-way sync for one accounting provider (staff-only): PUSH unsynced local invoices, PULL status back.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const PUSH_CAP = 25, PULL_CAP = 50;

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // Tenant staff, or (BR-1) the owner/admin of a PRTCAS subcontractor space (no tenant).
    const owner = await resolveAccountingOwner(admin, user.id);
    if ("error" in owner) return json({ error: owner.error }, owner.status);
    const tenantId = owner.kind === "tenant" ? owner.tenantId : null;

    const { provider } = await req.json().catch(() => ({}));
    const adapter = getAdapter(provider);
    if (!adapter) return json({ error: "unknown_provider" }, 400);
    const env = adapter.env();
    if (!env) return json({ error: "not_configured" }, 503);

    const { data: conn } = await ownerFilter(admin.from("accounting_connections").select("*"), owner).eq("provider", adapter.provider).maybeSingle();
    if (!conn || conn.status !== "connected" || !conn.external_org_id) return json({ error: "not_connected" }, 400);

    let accessToken: string;
    try {
      accessToken = await getValidAccessToken(admin, adapter, env, conn);
    } catch {
      await admin.from("accounting_connections").update({ status: "error", last_error: "token refresh failed — reconnect", updated_at: new Date().toISOString() }).eq("id", conn.id);
      return json({ error: "reauth_required" }, 400);
    }

    // ── PUSH ── unsynced local invoices → provider. An OPEN weekly participant invoice (source_type
    // participant_week, still draft) is excluded: it is still collecting the week's shifts and has no
    // real number yet. It is pushed once the week is issued (status approved). A bill (a vendor bill, or a plan
    // manager's payable) is never pushed: pushInvoice creates a sales invoice, and a bill pushed as one is booked as
    // income (Q64). The summary says how many were left out. A credit note is not pushed as a sales invoice
    // either: it goes through pushCreditNote, so it lands in the provider as a credit (Q73).
    // A space has no tenant invoices of its own — only its invoices to PRTCAS (below).
    const { data: toPush, error: toPushErr } = tenantId === null ? { data: [], error: null } : await admin.from("invoices")
      .select("id, invoice_number, invoice_type, reference, issued_date, due_date, partners(name)")
      .eq("tenant_id", tenantId).is("deleted_at", null).is("external_id", null)
      .not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER)
      .in("status", ["draft", "sent", "approved", "overdue"])
      .or("source_type.is.null,source_type.neq.participant_week,status.neq.draft")
      .limit(PUSH_CAP);
    if (toPushErr) throw new Error(`invoice query failed: ${toPushErr.message}`);
    let pushed = 0, pushSkipped = 0;
    const pushErrors: string[] = [];
    const { count: billsLeftOut } = tenantId === null ? { count: 0 } : await admin.from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId).is("deleted_at", null).is("external_id", null)
      .in("invoice_type", [...BILL_INVOICE_TYPES]).in("status", ["draft", "sent", "approved", "overdue"]);
    // Credit notes already in the provider: any whose external_id was set before CREDIT_NOTE_SALES_PUSH_CUTOFF
    // were pushed by the pre-fix code, as sales invoices (the bug this fixes) — the owner voids and rebooks
    // them in the provider; the summary lists them. Pushed after the fix (a provider credit) they are never listed.
    const { data: syncedCreditNotes } = tenantId === null ? { data: [] as any[] } : await admin.from("invoices")
      .select("invoice_number").eq("tenant_id", tenantId).eq("invoice_type", "credit_note").eq("external_provider", adapter.provider)
      .is("deleted_at", null).not("external_id", "is", null).lt("updated_at", CREDIT_NOTE_SALES_PUSH_CUTOFF).limit(50);
    for (const inv of (toPush ?? []) as any[]) {
      if (isBillInvoiceType(inv.invoice_type)) continue; // (the query leaves them out; never pushed as a sale)
      const creditNote = isCreditNoteInvoiceType(inv.invoice_type);
      const contactName = inv.partners?.name;
      if (!contactName) { pushSkipped++; continue; }
      // invoice_line_items has no account_code column (selecting it failed the query, so every invoice
      // was skipped as "no lines"); the adapters fall back to their default sales account.
      const { data: lines, error: linesErr } = await admin.from("invoice_line_items")
        .select("description, quantity, unit_price, gst_treatment").eq("invoice_id", inv.id).order("sort_order");
      if (linesErr) { pushSkipped++; pushErrors.push(`${inv.invoice_number}: ${linesErr.message}`); continue; }
      if (!lines || !lines.length) { pushSkipped++; continue; }
      let extId: string | null = null;
      try {
        const input = {
          invoice_number: inv.invoice_number, reference: inv.reference, issued_date: inv.issued_date, due_date: inv.due_date,
          contact_name: contactName, lines: lines as any[],
        };
        extId = creditNote
          ? await adapter.pushCreditNote(env, accessToken, conn, input)
          : await adapter.pushInvoice(env, accessToken, conn, input);
      } catch { extId = null; }
      if (extId) { await admin.from("invoices").update({ external_id: extId, external_provider: adapter.provider, updated_at: new Date().toISOString() }).eq("id", inv.id); pushed++; }
      else pushSkipped++;
    }

    // ── PUSH (subcontractor) ── a PRTCAS subcontractor bills only PRTCAS: its invoices to PRTCAS
    // post as draft sales invoices once PRTCAS has priced every visit on them (none for other tenants).
    const { data: subInvoices, error: subInvErr } = await admin.rpc("accounting_subcontractor_invoices_to_push", { _tenant_id: owner.ownerId, _limit: PUSH_CAP });
    if (subInvErr) pushErrors.push(`subcontractor invoice queue: ${subInvErr.message}`);
    for (const inv of (subInvoices ?? []) as any[]) {
      let extId: string | null = null;
      try {
        extId = await adapter.pushInvoice(env, accessToken, conn, {
          invoice_number: inv.invoice_number, reference: "Invoice to PRTCAS", issued_date: inv.issued_date, due_date: inv.due_date,
          contact_name: inv.contact_name, lines: inv.lines ?? [],
        });
      } catch { extId = null; }
      if (extId) {
        const { error: markErr } = await admin.rpc("mark_subcontractor_invoice_synced", { _invoice_id: inv.id, _external_id: extId, _provider: adapter.provider });
        if (markErr) { pushErrors.push(`${inv.invoice_number}: posted but not recorded (${markErr.message})`); pushSkipped++; } else pushed++;
      } else {
        pushSkipped++;
        pushErrors.push(`${inv.invoice_number}: ${adapter.label} did not accept the invoice`);
        await admin.rpc("record_subcontractor_invoice_sync_error", { _invoice_id: inv.id, _error: `${adapter.label} did not accept the invoice` });
      }
    }

    // ── POST (subcontractor remittances) ── each paid PRTCAS remittance whose invoice is in this
    // provider: the paid amount as a payment, the 18% retention as a credit to the mapped expense
    // account. One idempotency key per remittance; each outcome is recorded per item.
    let remittances: RemittanceSummary = { posted: 0, failed: 0, needsMapping: 0, needsManual: 0, errors: [] };
    const { data: remRows, error: remErr } = await admin.rpc("accounting_subcontractor_remittances_to_post", { _tenant_id: owner.ownerId, _provider: adapter.provider, _limit: PUSH_CAP });
    if (remErr) pushErrors.push(`remittance queue: ${remErr.message}`);
    else if ((remRows ?? []).length) {
      const { data: mapRows, error: mapErr } = await admin.rpc("accounting_owner_mapping", { _owner: owner.ownerId, _provider: adapter.provider });
      const mapping = ((mapRows ?? []) as any[])[0] ?? null;
      if (mapErr) pushErrors.push(`account mapping: ${mapErr.message}`);
      else {
        remittances = await postRemittances(adapter, env, accessToken, conn, remRows as any[], mapping, async (a) => {
          const { error } = await admin.rpc("record_subcontractor_remittance_sync", {
            _tenant_id: owner.ownerId, _remittance_id: a.remittance_id, _provider: adapter.provider, _status: a.status,
            _payment_external_id: a.payment_external_id ?? null, _retention_external_id: a.retention_external_id ?? null,
            _retention_applied: a.retention_applied ?? null, _error: a.error ?? null,
          });
          if (error) throw new Error(`could not record remittance outcome: ${error.message}`);
        });
        pushErrors.push(...remittances.errors);
      }
    }

    // ── PULL ── status for already-synced invoices from this provider. Not a bill pushed as a sales invoice before
    // Q64: its "paid" would record a payment on the bill for a sale that never happened (the owner corrects those).
    // Not a credit note either (Q73): it was pushed as a provider credit, which the provider's invoice-status
    // endpoints do not report on (and a MYOB negative sale settled at zero must not record a payment here).
    const { data: synced } = tenantId === null ? { data: [] as any[] } : await admin.from("invoices")
      .select("id, external_id, status").eq("tenant_id", tenantId).eq("external_provider", adapter.provider)
      .is("deleted_at", null).not("external_id", "is", null).not("invoice_type", "in", NON_SALE_INVOICE_TYPES_FILTER).limit(PULL_CAP);
    let pulled = 0;
    if (synced && synced.length) {
      let statuses: Record<string, string> = {};
      try { statuses = await adapter.pullStatuses(env, accessToken, conn, (synced as any[]).map((i) => i.external_id)); } catch { statuses = {}; }
      // What the accounting system says is applied the way the database allows it
      // (20261224220400_invoices_payments_server.sql): an invoice is paid only by a recorded payment, so
      // PAID records one for what is still owed here (the paid trigger then settles it); a status never
      // pulls an issued or paid invoice back; and an invoice with payments is not cancelled.
      const OPEN = ["sent", "approved", "overdue", "disputed", "hold"];
      for (const inv of synced as any[]) {
        const mapped = statuses[inv.external_id];
        if (!mapped || mapped === inv.status) continue;
        if (mapped === "paid") {
          if (!OPEN.includes(inv.status)) continue;
          const { data: owed, error: owedErr } = await admin.rpc("invoice_outstanding", { _invoice_id: inv.id });
          if (owedErr || !(Number(owed) > 0)) continue;
          const { error: payErr } = await admin.from("payments").insert({
            tenant_id: tenantId, invoice_id: inv.id, amount: Number(owed), method: "other",
            reference: `Paid in ${adapter.provider}`, paid_at: new Date().toISOString(),
            idempotency_key: `accounting-paid:${adapter.provider}:${inv.external_id}`,
          });
          if (!payErr) pulled++;
        } else if (mapped === "sent") {
          if (inv.status !== "draft") continue;
          await admin.from("invoices").update({ status: "sent", updated_at: new Date().toISOString() }).eq("id", inv.id);
          pulled++;
        } else if (mapped === "cancelled") {
          const { count } = await admin.from("payments").select("id", { count: "exact", head: true }).eq("invoice_id", inv.id);
          if ((count ?? 0) > 0) continue;
          await admin.from("invoices").update({ status: "cancelled", updated_at: new Date().toISOString() }).eq("id", inv.id);
          pulled++;
        }
      }
    }

    const summary = {
      provider: adapter.provider, pushed, pushSkipped, pushErrors, pulled,
      billsLeftOut: billsLeftOut ?? 0, ...(billsLeftOut ? { billsLeftOutReason: BILLS_LEFT_OUT_REASON } : {}),
      creditNotesSynced: (syncedCreditNotes ?? []).map((i) => i.invoice_number),
      ...(syncedCreditNotes?.length ? { creditNotesSyncedNote: creditNotesSyncedNote(adapter.provider) } : {}),
      remittancesPosted: remittances.posted, remittancesFailed: remittances.failed,
      remittancesNeedMapping: remittances.needsMapping, remittancesNeedManual: remittances.needsManual,
      at: new Date().toISOString(),
    };
    await admin.from("accounting_connections").update({ last_sync_at: new Date().toISOString(), last_sync_summary: summary, status: "connected", last_error: pushErrors.length ? pushErrors.slice(0, 5).join("; ") : null, updated_at: new Date().toISOString() }).eq("id", conn.id);
    return json({ ok: true, ...summary });
  } catch (err) {
    console.error("accounting-sync error:", err);
    return json({ error: "internal_error" }, 500);
  }
}
