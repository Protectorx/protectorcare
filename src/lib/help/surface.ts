// Where the floating help assistant appears: every signed-in desktop page of the app, never the
// public website, the sign-in / MFA screens, signing links, or the /m phone app (which has its own
// Help & how-to page under Profile).

const EXACT_HIDDEN = new Set([
  "/", "/landing", "/login", "/signup", "/join", "/pricing", "/forgot-password", "/reset-password",
  "/privacy", "/terms", "/unsubscribe", "/mfa", "/compliance-docs", "/compliance-docs/success",
]);

const PREFIX_HIDDEN = [
  "/m", "/sign", "/accept-invite",
  // Public NDIS marketing site (same list the mobile redirector leaves alone).
  "/about-us", "/our-team", "/our-partners", "/conflict-of-interest", "/services", "/ndis", "/knowledge",
  "/faqs", "/provider-resources", "/provider-invoice", "/participants-hub", "/careers", "/jobs", "/refer",
  "/referrals", "/contact", "/complaints", "/terms-and-conditions", "/events", "/software", "/reimbursement",
  "/bills", "/request-plan-review", "/submit-a-provider", "/feedback", "/privacy-complaints", "/incidents",
  "/plan-review", "/whistleblower",
];

export function helpAssistantVisibleOn(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (EXACT_HIDDEN.has(path)) return false;
  // /knowledge-base and /knowledge-admin are app pages; /knowledge (and /knowledge/...) is the public hub.
  if (path.startsWith("/knowledge-")) return true;
  return !PREFIX_HIDDEN.some((p) => path === p || path.startsWith(p + "/"));
}
