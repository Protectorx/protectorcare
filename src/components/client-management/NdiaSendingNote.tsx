// PRODA1: the NDIS claims screen says whether the organisation sends claims to the NDIA from the app, and why not.
// There is no "Submit to NDIA" action while direct lodgement needs vendor registration (submit-proda-claims refuses
// while the setting is off, and answers vendor_registration_required while it is on).
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { DIRECT_LODGEMENT_NOT_AVAILABLE, ndiaClaimingOn } from "@/lib/ndia-claiming";

export function NdiaSendingNote() {
  const { tenant, roles } = useAuth();
  const on = ndiaClaimingOn(tenant);
  const isCompanyAdmin = (roles ?? []).includes("company_admin");
  return (
    <p data-testid="ndia-sending-note" className="text-xs text-muted-foreground self-center max-w-[24rem]">
      {on ? (
        <>Sending claims to the NDIA from the app is on. {DIRECT_LODGEMENT_NOT_AVAILABLE}</>
      ) : (
        <>
          Sending claims to the NDIA from the app is off for your organisation
          {isCompanyAdmin ? (
            <>: you can turn it on in <Link to="/settings?tab=company" className="font-medium text-primary hover:underline">Settings, Company</Link>.</>
          ) : (
            <>; a company admin can turn it on in Settings.</>
          )}{" "}
          Lodge claims with the Bulk Claim CSV in myplace.
        </>
      )}
    </p>
  );
}
