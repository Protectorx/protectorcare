// Worker design → the participant ("ptabs"), family ("ftabs") and coordinator ("ctabs") shells: the
// provider header with the role tag, the scrolling body and the four-tab bar. These users sign in
// with their Supabase login (not the worker PIN session); the server decides who they are.
import { useEffect } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useOutletContext } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePortalContext, useCoordApprovals, usePortalNotifications } from "@/hooks/use-mobile-portal";
import { unreadCount } from "@/lib/portal-plan";
import { brandVars as brandStyle, rememberBrand } from "@/lib/worker-auth";
import { portalHomePath, type PortalContext } from "@/lib/mobile-portal";
import { ProviderLogo } from "./auth-kit";
import { CoordPlus } from "@/pages/mobile/portal/CoordPlus";
import "./worker-ds.css";

export const usePortal = () => useOutletContext<PortalContext>();

const ROLE_PREFIX = { participant: "/m/p", family: "/m/f", coordinator: "/m/c" } as const;
const ROLE_TAG = { participant: "Participant", family: "Family", coordinator: "Coordinator" } as const;

const I = {
  home: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.182V22h18V10.182L12 2z" /><path d="M9 22V12h6v10" /></svg>,
  notes: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M15 2v5h5" /><path d="M10 13h4" /><path d="M10 17h4" /></svg>,
  budget: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" x2="12" y1="2" y2="22" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" /></svg>,
  msgs: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></svg>,
  people: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg>,
  check: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>,
};

const tabBase: React.CSSProperties = { position: "relative", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "10px 0 12px", background: "none", border: 0, borderTop: "3px solid transparent", cursor: "pointer", color: "var(--color-neutral-600)", fontFamily: "var(--font-body)", minHeight: 44, textDecoration: "none" };
const tabOn: React.CSSProperties = { ...tabBase, color: "var(--color-accent-700)", borderTopColor: "var(--color-accent)", fontWeight: 600 };

function Tab({ to, icon, label, active, dot }: { to: string; icon: React.ReactNode; label: string; active: boolean; dot?: boolean }) {
  return (
    <Link to={to} aria-current={active ? "page" : undefined} style={active ? tabOn : tabBase}>
      {icon}<span style={{ fontSize: 11 }}>{label}</span>
      {dot && <span aria-label="Needs attention" style={{ position: "absolute", top: 6, right: "18%", width: 8, height: 8, background: "var(--color-accent)" }} />}
    </Link>
  );
}

function CoordApprovalsTab({ active }: { active: boolean }) {
  const { data } = useCoordApprovals();
  const pending = !!data && (data.reviews.length + data.requests.length + data.invoices.length + data.leave.length) > 0;
  return <Tab to="/m/c/approvals" icon={I.check} label="Approvals" active={active} dot={pending} />;
}

// Participant / family: the updates inbox (request decisions, cancellations, incident alerts).
function InboxBell({ active }: { active: boolean }) {
  const { data } = usePortalNotifications();
  const n = unreadCount(data);
  return (
    <Link to="/m/inbox" aria-label={n > 0 ? `Updates — ${n} new` : "Updates"} aria-current={active ? "page" : undefined}
      style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", width: 44, height: 44, color: active ? "var(--color-accent-700)" : "var(--color-text)" }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
      {n > 0 && <span aria-hidden style={{ position: "absolute", top: 8, right: 8, width: 8, height: 8, background: "var(--color-accent)" }} />}
    </Link>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="wds" style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>{children}</div>;
}

export function PortalLayout() {
  const { user, isLoading, signOut } = useAuth();
  const ctxQ = usePortalContext();
  const ctx = ctxQ.data;
  const location = useLocation();
  const navigate = useNavigate();
  const path = location.pathname;

  useEffect(() => {
    document.body.classList.add("wds-body");
    return () => document.body.classList.remove("wds-body");
  }, []);
  useEffect(() => { if (ctx?.brand) rememberBrand(ctx.brand); }, [ctx?.brand]);

  if (isLoading || (user && ctxQ.isLoading)) {
    return <Centered><Loader2 className="h-6 w-6 animate-spin" style={{ color: "var(--color-neutral-600)" }} /></Centered>;
  }
  if (!user) return <Navigate to="/m/login" replace state={{ from: path }} />;
  const out = async () => { await signOut(); navigate("/m/login", { replace: true }); };
  if (ctxQ.isError || !ctx?.role) {
    return (
      <Centered>
        <div className="card" style={{ padding: 16, maxWidth: 420 }}>
          <div className="card-title">{ctxQ.isError ? "Couldn’t load your app" : "Nothing to show for this login"}</div>
          <div className="card-meta" style={{ marginTop: 4, lineHeight: 1.5 }}>
            {ctxQ.isError ? "Check your connection and try again." : "This login isn’t linked to a participant, family contact or caseload. Coordinators without a caseload, providers, plan managers and admins use the browser workspace."}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            {ctxQ.isError && <button type="button" className="btn btn-secondary" onClick={() => ctxQ.refetch()} style={{ minHeight: 44 }}>Try again</button>}
            <button type="button" className="btn btn-ghost" onClick={out} style={{ minHeight: 44 }}>Sign out</button>
          </div>
        </div>
      </Centered>
    );
  }

  const role = ctx.role;
  const home = portalHomePath(ctx)!;
  const inRole = path.startsWith(ROLE_PREFIX[role]) || path === "/m/me" || (role === "participant" && path === "/m/consent")
    || (role !== "coordinator" && path === "/m/inbox");
  if (!inRole) return <Navigate to={home} replace />;
  // The first-sign-in sharing choice comes first — but never stands between a participant and
  // raising a concern (or signing out).
  if (role === "participant" && home === "/m/consent" && !["/m/consent", "/m/me", "/m/p/speak", "/m/inbox"].includes(path)) return <Navigate to="/m/consent" replace />;

  const vars = brandStyle(ctx.brand?.brand_color);
  const fullScreen = path === "/m/consent";
  const on = (p: string, exact = false) => exact ? path === p : path === p || path.startsWith(p + "/");
  const full = role !== "family" || ctx.scope === "full";
  const budgetLabel = ctx.funding === "aged_care" ? "Statements" : "Budget";

  return (
    <div className="wds" style={{ position: "relative", height: "100dvh", display: "flex", flexDirection: "column", overflow: "hidden", ...vars }}>
      {!fullScreen && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 20px 10px", paddingTop: "calc(12px + env(safe-area-inset-top))", borderBottom: "2px solid var(--color-divider)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <ProviderLogo url={ctx.brand?.logo_url} size={24} />
            <span style={{ fontFamily: "var(--font-heading)", fontSize: 13, letterSpacing: ".14em", textTransform: "uppercase", color: "var(--color-accent-700)", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {ctx.brand?.provider_name ?? "ProtectorCare"}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {role === "coordinator" && <CoordPlus />}
            {role !== "coordinator" && <InboxBell active={path === "/m/inbox"} />}
            <Link to="/m/me" className="tag tag-outline" style={{ textDecoration: "none" }} title="Settings">{ROLE_TAG[role]}</Link>
          </div>
        </div>
      )}

      <div style={fullScreen ? { flex: 1, overflow: "auto", display: "flex", flexDirection: "column" } : { flex: 1, overflow: "auto", padding: 20, display: "flex", flexDirection: "column" }}>
        <Outlet context={ctx} />
      </div>

      {!fullScreen && role === "participant" && (
        <nav style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", borderTop: "2px solid var(--color-divider)", background: "var(--color-bg)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          <Tab to="/m/p" icon={I.home} label="Home" active={on("/m/p", true)} />
          <Tab to="/m/p/notes" icon={I.notes} label="Notes" active={on("/m/p/notes")} />
          <Tab to="/m/p/budget" icon={I.budget} label={budgetLabel} active={on("/m/p/budget")} />
          <Tab to="/m/p/messages" icon={I.msgs} label="Messages" active={on("/m/p/messages")} />
        </nav>
      )}
      {!fullScreen && role === "family" && (
        <nav style={{ display: "grid", gridTemplateColumns: `repeat(${full ? 4 : 3},1fr)`, borderTop: "2px solid var(--color-divider)", background: "var(--color-bg)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          <Tab to="/m/f" icon={I.home} label="Home" active={on("/m/f", true)} />
          <Tab to="/m/f/notes" icon={I.notes} label="Notes" active={on("/m/f/notes")} />
          {full && <Tab to="/m/f/budget" icon={I.budget} label={budgetLabel} active={on("/m/f/budget")} />}
          <Tab to="/m/f/messages" icon={I.msgs} label="Messages" active={on("/m/f/messages")} />
        </nav>
      )}
      {!fullScreen && role === "coordinator" && (
        <nav style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", borderTop: "2px solid var(--color-divider)", background: "var(--color-bg)", paddingBottom: "env(safe-area-inset-bottom)" }}>
          <Tab to="/m/c" icon={I.home} label="Home" active={on("/m/c", true)} />
          <Tab to="/m/c/caseload" icon={I.people} label="Caseload" active={on("/m/c/caseload") || on("/m/c/case")} />
          <CoordApprovalsTab active={on("/m/c/approvals")} />
          <Tab to="/m/c/messages" icon={I.msgs} label="Messages" active={on("/m/c/messages")} />
        </nav>
      )}
    </div>
  );
}
