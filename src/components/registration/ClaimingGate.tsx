import { Link } from "react-router-dom";
import { AlertTriangle, Building2, Loader2 } from "lucide-react";
import { useClaimingContext, ProgramKey, PROGRAM_LABEL } from "@/lib/registration";

/** True when the current tenant may build/submit its own claims for the program (registered directly). */
export function useCanClaimDirectly(program: ProgramKey) {
  const { data, isLoading } = useClaimingContext(program);
  return { isLoading, canClaim: !!data?.can_claim_directly, ctx: data ?? null };
}

/**
 * Registration gate for a claiming program. Renders nothing when the tenant is registered (can claim
 * directly). When unregistered → explains claims go through the umbrella; when undeclared → prompts to
 * declare registration. Pair with `useCanClaimDirectly` to disable the build/submit action.
 */
export function ClaimingGateBanner({ program }: { program: ProgramKey }) {
  const { data, isLoading } = useClaimingContext(program);
  if (isLoading) {
    return <div className="flex items-center gap-2 text-xs text-muted-foreground py-1"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking registration…</div>;
  }
  if (!data || data.can_claim_directly) return null;

  const label = PROGRAM_LABEL[program] || program;
  return (
    <div className="rounded-md border border-warning/30 bg-warning/10 p-3 text-sm flex items-start gap-2">
      <AlertTriangle className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" />
      <div className="space-y-1">
        {(data as any).verification_pending ? (
          <>
            <p className="font-medium">Your {label} registration is pending Protector &amp; Care verification.</p>
            <p className="text-muted-foreground flex items-center gap-1">
              <Building2 className="h-3.5 w-3.5" />
              Until it's verified you can't claim {label} directly — services are claimed through your umbrella
              provider{data.umbrella_name ? <span className="font-medium">, {data.umbrella_name}</span> : null}.
            </p>
          </>
        ) : data.declared && data.status === "unregistered" ? (
          <>
            <p className="font-medium">Your organisation isn't {label}-registered — you can't claim {label} directly.</p>
            <p className="text-muted-foreground flex items-center gap-1">
              <Building2 className="h-3.5 w-3.5" />
              Delivered {label} services are claimed through your umbrella provider
              {data.umbrella_name ? <span className="font-medium">, {data.umbrella_name}</span> : null}. Complete shifts as
              usual — they're staged to your umbrella to review and remit.
            </p>
          </>
        ) : (
          <>
            <p className="font-medium">Registration not declared for {label}.</p>
            <p className="text-muted-foreground">
              Declare whether you're a registered {label} provider (or operate under an umbrella) in{" "}
              <Link to="/admin?tab=registration" className="underline font-medium">Admin → Registration</Link> before
              building claims.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
