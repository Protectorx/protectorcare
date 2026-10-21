import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface BankTx {
  id: string;
  tenant_id: string;
  transaction_date: string;
  description: string;
  amount: number;
  reference: string | null;
  status: string;
  direction: string;
}

interface Invoice {
  id: string;
  invoice_number: string;
  total: number;
  due_date: string;
  status: string;
  partner_id: string | null;
  invoice_type?: string | null;
  source_type?: string | null;
}

/**
 * A provider's invoice that a plan-management firm received (payable, source pm_intake). It is the
 * firm's to pay, it carries the PROVIDER's own number — unique per provider, not per tenant, since
 * 20261019110200_pm_invoice_numbers_per_provider.sql — and it never appears on the tenant's own bank
 * statement. Matching a bank line to it by reference would link the tenant's money to someone else's bill.
 */
export function isPlanManagerIntakePayable(inv: Pick<Invoice, "invoice_type" | "source_type">): boolean {
  return inv.invoice_type === "payable" && inv.source_type === "pm_intake";
}

interface Payment {
  id: string;
  amount: number;
  paid_at: string;
  reference: string | null;
  invoice_id: string | null;
}

export interface MatchResult {
  bankTransactionId: string;
  type: "invoice" | "payment";
  linkedId: string;
  label: string;
  amount: number;
  date: string;
  confidence: number;
  rule: string;
}

/**
 * Score a bank transaction against an invoice.
 */
function scoreInvoiceMatch(tx: BankTx, inv: Invoice): { score: number; rule: string } | null {
  const absAmt = Math.abs(tx.amount);
  let score = 0;
  const rules: string[] = [];

  // Amount matching
  if (Math.abs(inv.total - absAmt) < 0.01) {
    score += 50;
    rules.push("exact_amount");
  } else if (inv.total > 0 && Math.abs(inv.total - absAmt) / inv.total < 0.02) {
    score += 25;
    rules.push("close_amount");
  } else {
    return null; // No point continuing without reasonable amount match
  }

  // Reference / invoice number match
  const desc = tx.description.toLowerCase();
  const ref = tx.reference?.toLowerCase() || "";
  const invNum = inv.invoice_number?.toLowerCase() || "";
  if (invNum && (desc.includes(invNum) || ref.includes(invNum))) {
    score += 35;
    rules.push("reference_match");
  }

  // Date proximity
  const txDate = new Date(tx.transaction_date).getTime();
  const invDate = new Date(inv.due_date).getTime();
  const daysDiff = Math.abs(txDate - invDate) / 86400000;
  if (daysDiff <= 3) {
    score += 15;
    rules.push("date_proximity_3d");
  } else if (daysDiff <= 7) {
    score += 8;
    rules.push("date_proximity_7d");
  }

  return score > 0 ? { score: Math.min(score, 100), rule: rules.join("+") } : null;
}

/**
 * Score a bank transaction against a payment.
 */
function scorePaymentMatch(tx: BankTx, pmt: Payment): { score: number; rule: string } | null {
  const absAmt = Math.abs(tx.amount);
  let score = 0;
  const rules: string[] = [];

  if (Math.abs(pmt.amount - absAmt) < 0.01) {
    score += 50;
    rules.push("exact_amount");
  } else {
    return null;
  }

  const desc = tx.description.toLowerCase();
  const ref = tx.reference?.toLowerCase() || "";
  const pmtRef = pmt.reference?.toLowerCase() || "";
  if (pmtRef && (desc.includes(pmtRef) || ref.includes(pmtRef))) {
    score += 30;
    rules.push("reference_match");
  }

  const txDate = new Date(tx.transaction_date).getTime();
  const pmtDate = new Date(pmt.paid_at).getTime();
  const daysDiff = Math.abs(txDate - pmtDate) / 86400000;
  if (daysDiff <= 3) {
    score += 20;
    rules.push("date_proximity_3d");
  } else if (daysDiff <= 7) {
    score += 10;
    rules.push("date_proximity_7d");
  }

  return score > 0 ? { score: Math.min(score, 100), rule: rules.join("+") } : null;
}

/**
 * Run the auto-matching engine for all unmatched transactions.
 * Returns all match suggestions grouped by confidence tier.
 */
export function computeMatches(
  transactions: BankTx[],
  invoices: Invoice[],
  payments: Payment[]
): MatchResult[] {
  const unmatched = transactions.filter((t) => t.status === "unmatched");
  // The tenant's own invoices only: a plan manager's received provider invoice may share a number with one
  // of the tenant's (numbers are checked per provider), and it is never paid into this account.
  const openInvoices = invoices.filter((i) => ["sent", "draft", "overdue"].includes(i.status) && !isPlanManagerIntakePayable(i));
  const results: MatchResult[] = [];

  for (const tx of unmatched) {
    // Credits → match to invoices
    if (tx.amount > 0) {
      for (const inv of openInvoices) {
        const m = scoreInvoiceMatch(tx, inv);
        if (m) {
          results.push({
            bankTransactionId: tx.id,
            type: "invoice",
            linkedId: inv.id,
            label: `${inv.invoice_number} — $${inv.total.toFixed(2)}`,
            amount: inv.total,
            date: inv.due_date,
            confidence: m.score,
            rule: m.rule,
          });
        }
      }
    }

    // Match to existing payments
    for (const pmt of payments) {
      const m = scorePaymentMatch(tx, pmt);
      if (m) {
        results.push({
          bankTransactionId: tx.id,
          type: "payment",
          linkedId: pmt.id,
          label: `Payment $${pmt.amount.toFixed(2)}`,
          amount: pmt.amount,
          date: pmt.paid_at,
          confidence: m.score,
          rule: m.rule,
        });
      }
    }
  }

  // Sort by confidence desc, keep best per tx
  return results.sort((a, b) => b.confidence - a.confidence);
}

/**
 * Apply a match: create reconciliation record, update bank_transaction status,
 * and optionally mark invoice as paid for high-confidence matches.
 */
export async function applyMatch(
  tenantId: string,
  userId: string,
  match: MatchResult,
  matchedBy: "system" | "user" = "user"
) {
  // Create reconciliation record
  await insertMutation("reconciliations", {
    tenant_id: tenantId,
    bank_transaction_id: match.bankTransactionId,
    linked_invoice_id: match.type === "invoice" ? match.linkedId : null,
    linked_payment_id: match.type === "payment" ? match.linkedId : null,
    match_confidence_score: match.confidence,
    matched_by: matchedBy,
    match_rule: match.rule,
    created_by: userId,
  });

  // Update bank transaction status
  const update: any = { status: "matched" };
  if (match.type === "invoice") update.matched_invoice_id = match.linkedId;
  if (match.type === "payment") update.matched_payment_id = match.linkedId;
  const { error: txErr } = await supabase
    .from("bank_transactions")
    .update(update)
    .eq("id", match.bankTransactionId);
  // Audit log
  logAuditAction(tenantId, userId, "reconciliation_matched", "bank_transaction", match.bankTransactionId, null, {
    match_type: match.type,
    linked_id: match.linkedId,
    confidence: match.confidence,
    rule: match.rule,
    matched_by: matchedBy,
  });
}

/**
 * Run auto-matching: apply all high-confidence (>=90) matches automatically.
 * Returns count of auto-matched transactions.
 */
export async function runAutoMatch(
  tenantId: string,
  userId: string,
  transactions: BankTx[],
  invoices: Invoice[],
  payments: Payment[]
): Promise<{ autoMatched: number; suggested: number }> {
  const allMatches = computeMatches(transactions, invoices, payments);

  // Group by transaction, take best match per tx
  const bestByTx = new Map<string, MatchResult>();
  for (const m of allMatches) {
    if (!bestByTx.has(m.bankTransactionId) || m.confidence > bestByTx.get(m.bankTransactionId)!.confidence) {
      bestByTx.set(m.bankTransactionId, m);
    }
  }

  let autoMatched = 0;
  let suggested = 0;

  for (const [, match] of bestByTx) {
    if (match.confidence >= 90) {
      try {
        await applyMatch(tenantId, userId, match, "system");
        autoMatched++;
      } catch {
        // Skip failures, will show as unmatched
      }
    } else if (match.confidence >= 50) {
      suggested++;
    }
  }

  return { autoMatched, suggested };
}
