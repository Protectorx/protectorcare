// Apps & modules — Desktop design → Tenant Admin. Plan cards (what each tier includes), a plan's
// full module list, and an upgrade/downgrade confirmation that states the billing change before
// anything happens. Views are query-driven (?plan=code, ?switch=code) so Back works.
// Prices/limits come from subscription_plans; module sets from module-tiers (mirrors the DB);
// the switch itself goes through usePlanSwitch (never a second Stripe subscription).
import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Button } from "@/components/ui/button";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { usePlanSwitch, SALES_MAILTO } from "@/hooks/use-plan-switch";
import { formatAud, type PlanCode, type SubscriptionPlanRow } from "@/lib/plan-schemas";
import { groupedTierModules, newAtTier, quoteSwitch, switchDirection, tierForCode, tierModules } from "@/lib/plan-change";
import { cn } from "@/lib/utils";
import { QueryError } from "@/components/QueryError";

const perUnit = (p: SubscriptionPlanRow, cycle: "monthly" | "annual") =>
  p.billing_unit === "worker" ? (cycle === "annual" ? "/worker/yr" : "/worker/mo") : cycle === "annual" ? "/yr" : "/mo";
const clientsLimit = (p: SubscriptionPlanRow) =>
  p.max_active_clients_per_capability == null ? "Unlimited clients" : `${p.max_active_clients_per_capability} clients per segment`;
const segmentsLimit = (p: SubscriptionPlanRow) =>
  p.max_capabilities == null ? "unlimited care segments" : `${p.max_capabilities} care segment${p.max_capabilities === 1 ? "" : "s"}`;

export default function AppsModules() {
  const { tenant, hasRole } = useAuth();
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const [params, setParams] = useSearchParams();
  const ps = usePlanSwitch();
  const { enabledModuleIds } = useTenantModules();
  const cycle = ps.sub?.billing_cycle === "annual" ? "annual" : "monthly";
  const publicPlans = ps.plans.filter((p) => p.is_public);
  // Managers (Provider Operations) can't read the billing subscription; the tenant's entitlement
  // tier names the same plan for them.
  const currentCode = (ps.sub?.plan_code ?? (!isAdmin && tenant?.plan && tenant.plan !== "free" ? tenant.plan : null)) as PlanCode | null;
  const current = ps.plans.find((p) => p.code === currentCode);
  const tenantName = tenant?.name ?? "Your organisation";
  // Registered-provider wording only when the registration is actually verified.
  const { data: brand } = useQuery({
    queryKey: ["tenant_branding", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ verified: boolean }>("get_tenant_branding");
      if (error) throw new Error(error.message);
      return data;
    },
    enabled: !!tenant?.id,
  });
  // Connect your API/MCP add-on — the tenant's real connection state.
  const { data: ai, error: aiError } = useQuery({
    queryKey: ["ai-connection-status"],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ connected: boolean }>("ai_connection_status");
      if (error) throw new Error(error.message);
      return data ?? { connected: false };
    },
    enabled: !!tenant?.id,
  });

  const go = (next: Record<string, string> | null) => setParams(next ?? {}, { replace: false });
  const planView = publicPlans.find((p) => p.code === params.get("plan"));
  const switchTo = params.get("switch");
  // A switch to the plan already in place is no switch: after a switch goes through (the page reloads on the same
  // address) or from a stale link, go back to the plans, which show it as the current one.
  // A scheduled change (a downgrade at the end of the cycle) is done too: the plans show it as scheduled. Nothing is
  // decided until the subscription has loaded, so the confirm view never shows a wrong "from" plan.
  const pendingCode = ps.sub?.pending_plan_code ?? null;
  const switchDone = !!switchTo && !ps.subLoading && ((!!currentCode && switchTo === currentCode) || switchTo === pendingCode);
  useEffect(() => {
    if (switchDone) setParams({}, { replace: true });
  }, [switchDone, setParams]);
  const switchView = ps.subLoading || switchDone
    ? undefined
    : publicPlans.find((p) => p.code === switchTo && p.code !== "enterprise" && p.code !== currentCode);

  const choose = (p: SubscriptionPlanRow) => {
    if (p.code === "enterprise") { window.location.href = SALES_MAILTO; return; }
    go({ switch: p.code });
  };
  const actionLabel = (p: SubscriptionPlanRow) => {
    const d = switchDirection(currentCode, p.code);
    if (d === "sales") return "Contact sales";
    if (p.code === ps.sub?.pending_plan_code) return "Scheduled";
    if (!currentCode) return "Choose";
    return d === "upgrade" ? "Upgrade" : "Downgrade";
  };

  if (switchView) return <SwitchConfirm plan={switchView} ps={ps} current={current} cycle={cycle} canConfirm={isAdmin} onBack={() => go(null)} />;

  if (planView) {
    const tier = tierForCode(planView.code);
    const isCurrent = planView.code === currentCode;
    const d = switchDirection(currentCode, planView.code);
    return (
      <div className="space-y-5">
        <Helmet><title>{planView.display_name} plan — ProtectorCare</title></Helmet>
        <ModuleHeader
          title={`${planView.display_name} plan`}
          description={`${planView.monthly_price_cents == null ? "Contact sales · custom agreement" : `${formatAud(planView.monthly_price_cents)}${perUnit(planView, "monthly")}${planView.annual_price_cents != null ? ` · ${formatAud(planView.annual_price_cents)}${perUnit(planView, "annual")}` : ""}${planView.billing_unit === "worker" ? ` · min ${planView.min_seats} workers` : ""}`} — ${clientsLimit(planView)} · ${segmentsLimit(planView)}`}
        />
        <WorkspaceCard
          className="border-2 border-border"
          kicker={isCurrent ? "Your current plan" : !currentCode ? "Available plan" : d === "upgrade" ? `Upgrade from ${current?.display_name ?? currentCode}` : d === "sales" ? "Tailored agreement" : `Downgrade from ${current?.display_name ?? currentCode}`}
          title={`${tierModules(tier).length} modules included`}
          meta={tier === "enterprise"
            ? "Everything in Business plus the premium add-ons — payroll, auditor portal, AI agents, field service and more — under a tailored agreement."
            : "Every plan also includes the platform: dashboard, settings, reporting, branding and Apps & modules."}
          tag={isCurrent ? "Active" : planView.display_name}
          tone={isCurrent ? "accent" : "outline"}
          actions={<>
            {!isCurrent && planView.code !== ps.sub?.pending_plan_code && (
              <Button size="sm" onClick={() => choose(planView)}>
                {d === "sales" ? "Contact sales" : d === "upgrade" || !currentCode ? `Upgrade to ${planView.display_name}` : `Switch to ${planView.display_name}`}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => go(null)}>Back to Apps & modules</Button>
          </>}
        />
        <ModuleGrid tier={tier} enabled={enabledModuleIds} showState={isCurrent} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <Helmet><title>Apps & modules — ProtectorCare</title></Helmet>
      <ModuleHeader
        title={`Apps & modules — ${tenantName}`}
        description={`${brand?.verified ? `${tenantName} is a registered provider with its own tenancy — modules` : "Modules"} follow the plan ${brand?.verified ? "it" : tenantName} pays for, same tiers as the ProtectorCare pricing page. Click a plan card to see what’s included.`}
      />

      {ps.sub?.pending_plan_code && (
        <div className="border-2 border-primary px-4 py-3 text-sm">
          Moving to <b>{ps.plans.find((p) => p.code === ps.sub?.pending_plan_code)?.display_name ?? ps.sub.pending_plan_code}</b>
          {ps.sub.pending_plan_effective_at ? ` on ${new Date(ps.sub.pending_plan_effective_at).toLocaleDateString("en-AU")}` : " at the end of this cycle"}.
          {" "}You keep {current?.display_name ?? "your current plan"} until then.{" "}
          <button type="button" className="font-bold underline" disabled={ps.switching} onClick={() => currentCode && ps.switchPlan(currentCode)}>
            Keep {current?.display_name ?? "current plan"}
          </button>
        </div>
      )}

      {(ps.plansError || ps.subError) && <QueryError compact what="plans and your subscription" error={ps.plansError ?? ps.subError} onRetry={ps.retry} />}
      <div className="grid grid-cols-1 border-2 border-border sm:grid-cols-2 xl:grid-cols-4" data-testid="plan-cards">
        {ps.plansLoading && <div className="p-4 text-sm text-muted-foreground">Loading plans…</div>}
        {publicPlans.map((p, i) => {
          const tier = tierForCode(p.code);
          const isCurrent = p.code === currentCode;
          const d = switchDirection(currentCode, p.code);
          const plus = newAtTier(tier);
          return (
            <div
              key={p.code}
              role="button"
              tabIndex={0}
              onClick={() => go({ plan: p.code })}
              onKeyDown={(e) => { if (e.key === "Enter") go({ plan: p.code }); }}
              className={cn(
                "relative flex cursor-pointer flex-col bg-card px-4 pb-4 pt-3.5 border-border",
                i < publicPlans.length - 1 && "border-b-2 sm:border-b-0 xl:border-r-2",
                i % 2 === 0 && "sm:border-r-2",
                isCurrent && "z-[1] outline outline-[3px] -outline-offset-[3px] outline-primary",
              )}
              data-testid={`plan-card-${p.code}`}
            >
              {isCurrent && (
                <div className="absolute -left-[2px] -top-[2px] bg-primary px-2 py-1 text-[9px] font-extrabold uppercase tracking-[0.12em] text-primary-foreground">Current plan</div>
              )}
              <div className="mt-3 flex items-baseline justify-between">
                <span className="text-base font-extrabold">{p.display_name}</span>
                {!isCurrent && p.code === ps.sub?.pending_plan_code && <Tag tone="outline">Scheduled</Tag>}
              </div>
              <div className="mt-1 text-[26px] font-bold leading-none">
                {p.monthly_price_cents == null ? "Contact sales" : formatAud(p.monthly_price_cents)}
                {p.monthly_price_cents != null && <span className="ml-1 text-xs font-normal text-foreground/50">{perUnit(p, "monthly")}</span>}
              </div>
              <div className="mt-2.5 flex flex-col gap-1 text-[11px]">
                <div className="flex justify-between"><span className="text-foreground/70">Modules</span><b>{tierModules(tier).length}</b></div>
                <div className="flex justify-between"><span className="text-foreground/70">Clients</span><b>{p.max_active_clients_per_capability == null ? "Unlimited" : p.max_active_clients_per_capability}</b></div>
                <div className="flex justify-between"><span className="text-foreground/70">AI onboarding</span><b>{tier === "enterprise" ? "Included" : "Fair-use"}</b></div>
                {p.billing_unit === "worker" && <div className="flex justify-between"><span className="text-foreground/70">Minimum</span><b>{p.min_seats} workers</b></div>}
              </div>
              <div className="mt-2.5 flex-1 border-t border-border pt-2">
                <div className="text-[9px] uppercase tracking-[0.1em] text-foreground/60">{i === 0 ? "Includes:" : `Everything in ${publicPlans[i - 1].display_name}, plus:`}</div>
                <div className="mt-1 text-[10.5px] leading-relaxed text-foreground/70">
                  {tier === "enterprise" ? "premium add-ons, SSO, IP allowlists and a tailored agreement" : plus.join(" · ") || "higher limits"}
                </div>
              </div>
              {!isCurrent && (
                <Button
                  size="sm"
                  variant={d === "upgrade" || d === "sales" || !currentCode ? "default" : "outline"}
                  className="mt-3 w-full justify-start"
                  disabled={p.code === ps.sub?.pending_plan_code}
                  onClick={(e) => { e.stopPropagation(); choose(p); }}
                  data-testid={`plan-action-${p.code}`}
                >
                  {actionLabel(p)}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-5 border-2 border-l-4 border-border border-l-primary bg-card px-[18px] py-4">
        <div className="min-w-[280px] flex-1">
          <div className="text-[10px] uppercase tracking-[0.1em] text-primary">Add-on</div>
          <div className="mt-0.5 text-base font-extrabold">Connect your API/MCP — free</div>
          <p className="mt-1 text-xs leading-relaxed text-foreground/70">
            Bring your own AI: connect Claude or ChatGPT through MCP endpoints or your API keys. AI-assisted onboarding (care-plan and
            medical-summary parse, every field human-confirmed) then runs through your connection beyond the fair-use allowance; without it,
            onboarding runs the full manual flow once the allowance is used.
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-1.5">
          <Tag tone={ai?.connected ? "accent" : aiError ? "outline" : "neutral"}>{aiError ? "Status couldn't load" : ai?.connected ? "Connected — runs on your keys" : "Not connected"}</Tag>
          <Button size="sm" variant="outline" asChild>
            <Link to="/settings/ai-connection">{ai?.connected ? "Manage connection" : "Connect API/MCP — free"}</Link>
          </Button>
        </div>
      </div>
      <p className="max-w-[860px] border-t-2 border-border pt-3 text-xs leading-relaxed text-foreground/60">
        Every plan includes the Platform — dashboard, settings, reporting, white-label branding and Apps & modules. Billed per active worker
        (never below the plan minimum); see <Link to="/settings/subscription" className="underline">Subscription</Link> for invoices and payment details.
        The same applies to any new provider signing up to a plan.
      </p>

      <div>
        <h2 className="mb-2 text-[11px] uppercase tracking-[0.1em] text-primary">On your plan{current ? ` — ${current.display_name}` : ""}</h2>
        <ModuleGrid tier={tierForCode(currentCode)} enabled={enabledModuleIds} showState />
        <p className="mt-2 text-xs text-foreground/60">
          Switch individual modules on or off in the <Link to="/app-store" className="underline">App Store</Link> — only modules your plan includes can be enabled.
        </p>
      </div>
    </div>
  );
}

function ModuleGrid({ tier, enabled, showState }: { tier: ReturnType<typeof tierForCode>; enabled: string[]; showState: boolean }) {
  const groups = groupedTierModules(tier);
  if (groups.length === 0) return <p className="text-sm text-muted-foreground">No billable modules on this plan.</p>;
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.category}>
          <h3 className="mb-1.5 text-[13px] font-bold">{g.category}</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {g.modules.map((m) => {
              const on = enabled.includes(m.id);
              return (
                <div key={m.id} className={cn("flex flex-col border-2 border-border bg-card px-3 py-2.5", m.status === "coming_soon" && "opacity-60")}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[13px] font-bold">{m.name}</span>
                    {m.status === "coming_soon" ? <Tag tone="outline">Soon</Tag>
                      : showState ? <Tag tone={on ? "accent" : "neutral"}>{on ? "Enabled" : "Off"}</Tag>
                      : <Tag>Included</Tag>}
                  </div>
                  <span className="mt-0.5 text-[11px] leading-normal text-foreground/55">{m.description}</span>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function SwitchConfirm({ plan, ps, current, cycle, canConfirm, onBack }: {
  plan: SubscriptionPlanRow;
  ps: ReturnType<typeof usePlanSwitch>;
  current: SubscriptionPlanRow | undefined;
  cycle: "monthly" | "annual";
  /** Plan changes are billing decisions: tenant admins confirm (the billing functions enforce it). */
  canConfirm: boolean;
  onBack: () => void;
}) {
  const q = quoteSwitch(current, plan, ps.workers, cycle);
  const up = q.direction === "upgrade" || !current;
  const fromName = current?.display_name ?? "Free";
  const unit = perUnit(plan, cycle);
  const periodEnd = ps.sub?.current_period_end ?? ps.sub?.next_invoice_date;
  const endLabel = periodEnd ? new Date(periodEnd).toLocaleDateString("en-AU") : "the end of this billing cycle";
  const trialEnds = ps.trial?.endsAt ? ps.trial.endsAt.toLocaleDateString("en-AU") : null;

  // What actually happens depends on where the tenant is in the billing lifecycle.
  const how = ps.hasLiveStripe
    ? up
      ? `Applies immediately. Stripe invoices the pro-rata difference for the rest of this cycle today, then ${formatAud(q.toUnitCents)}${unit} from the next invoice. If the charge is declined, nothing changes.`
      : `Takes effect on ${endLabel} — you keep ${fromName} until then. From the next invoice you pay ${formatAud(q.toUnitCents)}${unit}. No refund for the current cycle.`
    : ps.inTrial
      ? `Free during your trial${trialEnds ? ` (ends ${trialEnds})` : ""} — the switch is instant and no card is needed. After the trial you pay ${formatAud(q.toUnitCents)}${unit}.`
      : `You'll add payment details in Stripe Checkout. Billing starts at ${formatAud(q.toUnitCents)}${unit}.`;

  const confirmLabel = ps.hasLiveStripe
    ? up ? "Confirm upgrade — pay pro-rata today" : "Confirm downgrade — change next cycle"
    : ps.inTrial ? `Switch to ${plan.display_name} — free during trial` : `Continue to checkout`;

  const lostOnDowngrade = !up && q.diff.lost.length > 0;

  return (
    <div className="space-y-5">
      <Helmet><title>Confirm plan change — ProtectorCare</title></Helmet>
      <ModuleHeader
        title={`${up ? "Confirm upgrade" : "Confirm downgrade"} — ${fromName} → ${plan.display_name}`}
        description="Review the billing change before it takes effect. Nothing changes until you confirm."
      />
      <div className="grid grid-cols-1 gap-0 border-2 border-border lg:grid-cols-3 [&>*]:border-border [&>*:not(:last-child)]:border-b-2 lg:[&>*:not(:last-child)]:border-b-0 lg:[&>*:not(:last-child)]:border-r-2">
        <WorkspaceCard
          kicker={`Billing change — ${plan.billing_unit === "worker" ? "per active worker" : "per organisation"}`}
          title={`${q.fromUnitCents == null ? "A$0" : formatAud(q.fromUnitCents)} → ${formatAud(q.toUnitCents)}${unit}`}
          meta={<>{how}{plan.billing_unit === "worker" && q.toBillCents != null && (
            <> At your current {ps.workers} active worker{ps.workers === 1 ? "" : "s"}: {q.fromBillCents != null ? `${formatAud(q.fromBillCents)} → ` : ""}{formatAud(q.toBillCents)} per {cycle === "annual" ? "year" : "month"}.</>
          )}</>}
          tag={ps.hasLiveStripe ? (up ? "Charged today (pro-rata)" : "Effective next cycle") : ps.inTrial ? "Free in trial" : "Checkout"}
          tone={up ? "accent" : "outline"}
        />
        <WorkspaceCard
          kicker={up ? `Modules added (${q.diff.gained.length})` : `Modules removed (${q.diff.lost.length})`}
          title={up ? `${plan.display_name} unlocks` : `Access you lose on ${plan.display_name}`}
          meta={(up ? q.diff.gained : q.diff.lost).join(" · ") || "No module changes"}
          tag={up ? `+${q.diff.gained.length}` : `−${q.diff.lost.length}`}
          tone={up ? "accent" : "outline"}
        />
        <WorkspaceCard
          kicker={`Limits on ${plan.display_name}`}
          title={`${clientsLimit(plan)} · ${segmentsLimit(plan)}${plan.billing_unit === "worker" ? ` · min ${plan.min_seats} workers` : ""}`}
          meta={`${lostOnDowngrade ? "Records in removed modules are kept, not deleted — they come back if you upgrade again. " : ""}Fair-use AI onboarding allowance applies; a connected API/MCP carries over unchanged.`}
          tag="Per tenant"
          actions={<>
            <Button size="sm" disabled={ps.switching || !canConfirm} onClick={() => ps.switchPlan(plan.code)} data-testid="confirm-plan-switch">
              {ps.switching ? "Working…" : confirmLabel}
            </Button>
            {!canConfirm && <span className="self-center text-xs text-foreground/60">Your tenant admin confirms plan changes.</span>}
            <Button size="sm" variant="outline" onClick={onBack}>Cancel — keep {fromName}</Button>
          </>}
        />
      </div>
    </div>
  );
}
