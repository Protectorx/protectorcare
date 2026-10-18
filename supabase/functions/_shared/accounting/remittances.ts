// G6 — post a subcontractor's paid PRTCAS remittances to its accounting system: the paid amount as a
// payment against the invoice, the retention as a credit coded to the mapped expense account.
// Pure orchestration (no DB / env access) so it is unit-tested with stub adapters; accounting/sync
// supplies the queue rows, the account mapping and the recorder that writes each outcome.
// deno-lint-ignore-file no-explicit-any
import type { AccountingAdapter, AccountingEnv, RemittanceInput } from "./core.ts";

export interface RemittanceRow {
  remittance_id: string; idempotency_key: string; invoice_number: string; invoice_external_id: string;
  contact_name: string; paid_on: string; gross_amount: number | string; paid_amount: number | string; retention_amount: number | string;
  payment_external_id: string | null; retention_external_id: string | null; retention_applied: boolean; adjusted: boolean;
}
export interface AccountMapping { bank_account: string | null; retention_account: string | null }
export interface RecordArgs {
  remittance_id: string; status: "pending" | "posted" | "failed" | "needs_mapping" | "needs_manual";
  payment_external_id?: string | null; retention_external_id?: string | null; retention_applied?: boolean | null; error?: string | null;
}
export interface RemittanceSummary { posted: number; failed: number; needsMapping: number; needsManual: number; errors: string[] }

export async function postRemittances(
  adapter: AccountingAdapter, env: AccountingEnv, accessToken: string, conn: any,
  rows: RemittanceRow[], mapping: AccountMapping | null, record: (a: RecordArgs) => Promise<void>,
): Promise<RemittanceSummary> {
  const out: RemittanceSummary = { posted: 0, failed: 0, needsMapping: 0, needsManual: 0, errors: [] };
  const bank = mapping?.bank_account?.trim() || null, retention = mapping?.retention_account?.trim() || null;
  for (const row of rows) {
    if (row.adjusted) {
      await record({ remittance_id: row.remittance_id, status: "needs_manual", error: "visit adjusted after payment" });
      out.needsManual++; continue;
    }
    const retentionAmt = Number(row.retention_amount) || 0;
    if (!bank || (retentionAmt > 0 && !retention)) {
      await record({ remittance_id: row.remittance_id, status: "needs_mapping" });
      out.needsMapping++; continue;
    }
    const input: RemittanceInput = {
      idempotency_key: row.idempotency_key, invoice_external_id: row.invoice_external_id, invoice_number: row.invoice_number,
      contact_name: row.contact_name, date: row.paid_on, paid_amount: Number(row.paid_amount) || 0,
      retention_amount: retentionAmt, bank_account: bank, retention_account: retention ?? "",
    };
    let paymentId = row.payment_external_id;
    let error: string | undefined;
    try {
      if (!paymentId && input.paid_amount > 0) {
        const p = await adapter.postRemittancePayment(env, accessToken, conn, input);
        if (!p.ok || !p.id) error = p.error ?? "payment not accepted";
        else paymentId = p.id;
      }
      if (!error && !paymentId && input.paid_amount <= 0) error = "nothing was paid on this remittance";
      let creditId = row.retention_external_id, applied = row.retention_applied;
      if (!error && retentionAmt > 0 && !applied) {
        const r = await adapter.postRemittanceRetention(env, accessToken, conn, input, creditId);
        if (r.id) creditId = r.id;
        if (!r.ok) error = r.error ?? "retention not accepted"; else applied = true;
      }
      if (error) {
        await record({ remittance_id: row.remittance_id, status: "failed", payment_external_id: paymentId, retention_external_id: creditId, retention_applied: applied, error });
        out.failed++; out.errors.push(`${row.invoice_number}: ${error}`);
      } else {
        await record({ remittance_id: row.remittance_id, status: "posted", payment_external_id: paymentId, retention_external_id: creditId, retention_applied: applied || retentionAmt <= 0 });
        out.posted++;
      }
    } catch (e) {
      const msg = `provider unreachable (${e instanceof Error ? e.message : "error"})`;
      await record({ remittance_id: row.remittance_id, status: "failed", payment_external_id: paymentId, error: msg });
      out.failed++; out.errors.push(`${row.invoice_number}: ${msg}`);
    }
  }
  return out;
}
