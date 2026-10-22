// Phone routing for the back-office: decides whether a visit on a phone is pushed into the worker
// app (/m/*), the responsive worker portal (/worker), or left where it is. Pure, so App.tsx's
// MobileRedirector and its tests share one rule.
//
// Rule (E2E bug #19): only WORKERS are moved. A signed-in admin, plan manager, support coordinator
// or PRTCAS admin stays on the back office at phone width — and nothing is decided while the
// session is still being restored (user = null, roles = [] for a moment on every reload), which
// used to send every reloading staff member to /m/today → /m/login.

/** Paths that are never redirected on a phone (public pages, auth pages, the app shell's own). */
export const NEVER_REDIRECT = new Set([
  "/", "/landing", "/login", "/signup", "/join", "/pricing",
  "/forgot-password", "/reset-password", "/privacy", "/terms",
  "/unsubscribe", "/compliance-docs", "/compliance-docs/success",
]);

// Public / token-based external entry points and portals with their own phone layout.
const PORTAL_PREFIXES = ["/family", "/family-portal", "/client", "/entity", "/auditor", "/auditor-portal", "/provider-portal"];

// The public NDIS marketing site is fully responsive — never hijack it to the worker app.
const PUBLIC_SITE_PREFIXES = [
  "/about-us", "/our-team", "/our-partners", "/conflict-of-interest", "/services", "/ndis", "/knowledge",
  "/faqs", "/provider-resources", "/provider-invoice", "/participants-hub", "/careers", "/jobs", "/refer",
  "/referrals", "/contact", "/complaints", "/terms-and-conditions", "/events", "/software", "/pricing",
  "/reimbursement", "/bills", "/request-plan-review", "/submit-a-provider", "/feedback", "/privacy-complaints",
  "/incidents", "/plan-review", "/whistleblower",
];

const under = (path: string, prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(p + "/"));

export function isWorkerPath(path: string): boolean {
  return path === "/worker" || path.startsWith("/worker/");
}

/** Paths the phone redirect never touches, whoever is visiting. */
export function isExemptPath(path: string): boolean {
  if (path.startsWith("/m/")) return true;
  if (NEVER_REDIRECT.has(path)) return true;
  // E-signature links and invite acceptance are opened on phones by logged-out / token visitors.
  if (path.startsWith("/sign/")) return true;
  if (path.startsWith("/accept-invite")) return true;
  if (under(path, PORTAL_PREFIXES)) return true;
  // The coordinator workspace is responsive and is the only home of a coordinator who has no
  // support-worker record: hijacking it to /worker would bounce straight back (WorkerPortal sends
  // such a user to /coordination) — a redirect loop on phones.
  if (path === "/coordination" || path.startsWith("/coordination/")) return true;
  if (under(path, PUBLIC_SITE_PREFIXES)) return true;
  return false;
}

export interface MobileRedirectInput {
  path: string;
  isMobile: boolean;
  /** ?desktop=1 (sticky for the tab): staff force the back office on a phone. */
  forceDesktop: boolean;
  /** AuthContext.isLoading — the session / profile / roles are still being restored. */
  authLoading: boolean;
  signedIn: boolean;
  roles: readonly string[];
  /** AuthContext.loadError — the roles could not be read, so nobody's role is known. */
  loadError: boolean;
  /** A live worker-app PIN session (pc_worker_session) exists on this device. */
  hasPinSession: boolean;
}

/** Where to send this visit, or null to leave it on the page it asked for. */
export function mobileRedirectTarget(i: MobileRedirectInput): "/m/today" | "/worker" | null {
  if (isExemptPath(i.path)) return null;
  if (i.forceDesktop || !i.isMobile) return null;
  // Never decide on a half-restored session: on a reload user is null and roles are [] until the
  // auth bootstrap finishes, and a staff member would be read as a logged-out worker.
  if (i.authLoading) return null;

  if (i.signedIn) {
    // Roles unreadable: ProtectedRoute shows the load error and a retry — don't guess a destination.
    if (i.loadError) return null;
    // Staff (any non-worker role) and people still onboarding (no role yet) use the back office.
    if (i.roles.length === 0 || i.roles.some((r) => r !== "employee")) return null;
    // Worker with a phone PIN session: the worker app is their home.
    if (i.hasPinSession) return "/m/today";
    // Worker signed in on the browser but without a PIN session: the responsive worker portal (the
    // worker app would bounce them to its PIN login — a dead end for an account that is signed in).
    return isWorkerPath(i.path) ? null : "/worker";
  }

  // Logged out. This device belongs to a worker (live PIN session), or the link is a worker link:
  // the worker app's sign-in is the right front door.
  if (i.hasPinSession || isWorkerPath(i.path)) return "/m/today";
  // Any other back-office link: the visitor's role is unknown, and the worker sign-in turns away
  // providers, plan managers and admins. Leave it to the page's own guard, which sends a logged-out
  // visitor to the staff sign-in (/login) — that one serves every role.
  return null;
}
