// Per-worker billing (pricing v4, 2026-09-23).
//
// One rule, used by stripe-checkout, payments-webhook (invoice.upcoming) and billing-sync-seats:
//   quantity = max(plan.min_seats, tenant_billable_seats(tenant))
// tenant_billable_seats() is the single definition of a billable worker (active, non-deleted,
// non-demo employee). Stripe quantity changes use proration_behavior "none": the NEXT invoice
// bills the current worker count; nothing is charged mid-cycle. Annual plans true-up at renewal.
import type Stripe from "npm:stripe@17.5.0";

// deno-lint-ignore no-explicit-any
type Admin = any;

export const MIN_SEATS_FALLBACK = 5;

export async function countBillableSeats(admin: Admin, tenantId: string): Promise<number> {
  const { data, error } = await admin.rpc("tenant_billable_seats", { _tenant_id: tenantId });
  if (error) throw new Error(`tenant_billable_seats failed: ${error.message}`);
  return Math.max(0, Number(data ?? 0));
}

export function billableQuantity(seats: number, minSeats: number): number {
  return Math.max(1, Math.max(Math.floor(minSeats || 1), Math.floor(seats || 0)));
}

export interface SeatSyncResult {
  seats: number;            // billable workers counted now
  quantity: number;         // what Stripe should bill (min applied)
  previous: number | null;  // Stripe quantity before this sync (null = no Stripe subscription)
  updated: boolean;         // whether Stripe was changed
  billing_unit: "tenant" | "worker";
}

/**
 * Recount the tenant's billable workers and, for a per-worker plan with a live Stripe
 * subscription, push the quantity to Stripe (no proration). Always records the count on the
 * subscriptions row so the settings page can show it, even before a Stripe subscription exists.
 */
export async function syncStripeSeatQuantity(opts: {
  stripe: Stripe;
  admin: Admin;
  tenantId: string;
  reason: string;
}): Promise<SeatSyncResult> {
  const { stripe, admin, tenantId, reason } = opts;

  const { data: subRow } = await admin
    .from("subscriptions")
    .select("id, plan_code, stripe_subscription_id")
    .eq("tenant_id", tenantId)
    .eq("is_platform_billing", true) // the tenant's own plan row, never a customer's contract
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  const { data: plan } = subRow?.plan_code
    ? await admin
        .from("subscription_plans")
        .select("billing_unit, min_seats")
        .eq("code", subRow.plan_code)
        .maybeSingle()
    : { data: null };

  const billingUnit: "tenant" | "worker" = plan?.billing_unit === "worker" ? "worker" : "tenant";
  const minSeats = Number(plan?.min_seats ?? MIN_SEATS_FALLBACK);
  const seats = await countBillableSeats(admin, tenantId);
  const quantity = billableQuantity(seats, minSeats);

  let previous: number | null = null;
  let updated = false;

  if (billingUnit === "worker" && subRow?.stripe_subscription_id) {
    const sub = await stripe.subscriptions.retrieve(subRow.stripe_subscription_id as string);
    const item = sub.items?.data?.[0];
    if (item) {
      previous = item.quantity ?? null;
      if (previous !== quantity && sub.status !== "canceled") {
        await stripe.subscriptionItems.update(item.id, {
          quantity,
          proration_behavior: "none",
          metadata: { seat_sync_reason: reason, seat_sync_at: new Date().toISOString() },
        });
        updated = true;
      }
    }
  }

  if (subRow?.id) {
    await admin
      .from("subscriptions")
      .update({ seats, seats_synced_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", subRow.id);
  }

  return { seats, quantity, previous, updated, billing_unit: billingUnit };
}
