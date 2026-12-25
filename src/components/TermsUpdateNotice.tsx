// The in-app notice of the 24 December 2026 change to the Terms of Service (board task LEG1). Section 11 of the
// terms promises existing customers at least 30 days' notice of a material change, by email or in-app notification:
// a login that accepted an earlier version (or none, such as an invited member) sees this until they dismiss it.
// A new sign-up accepted the new version and never sees it.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FileText, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { TERMS_VERSION, TERMS_V2_EFFECTIVE_LABEL } from "@/lib/terms";

const keyFor = (uid: string) => `terms_${TERMS_VERSION}_notice_dismissed:${uid}`;

export function TermsUpdateNotice() {
  const { user } = useAuth();
  const accepted = (user?.user_metadata as { terms_version?: string } | undefined)?.terms_version;
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    if (!user) return;
    try { setDismissed(localStorage.getItem(keyFor(user.id)) === "1"); } catch { setDismissed(false); }
  }, [user]);

  if (!user || accepted === TERMS_VERSION || dismissed) return null;

  const dismiss = () => {
    try { localStorage.setItem(keyFor(user.id), "1"); } catch { /* private mode: dismissed for this visit */ }
    setDismissed(true);
  };

  return (
    <div role="status" className="flex items-center gap-2 px-4 py-2 bg-primary/10 border-b border-primary/15 text-xs text-foreground" data-testid="terms-update-notice">
      <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="flex-1">
        We have updated our Terms of Service: a new section 6 on intellectual property, copying and scraping. It
        applies to your organisation from {TERMS_V2_EFFECTIVE_LABEL}.{" "}
        <Link to="/terms#intellectual-property" className="underline font-medium">Read the change</Link>
      </span>
      <button type="button" onClick={dismiss} aria-label="Dismiss the terms notice" className="hover:bg-primary/15 rounded p-0.5">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
