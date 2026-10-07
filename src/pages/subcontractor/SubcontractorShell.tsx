import type { ReactNode } from "react";
import { Link, NavLink, Navigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Loader2, LogOut } from "lucide-react";
import { AppLayout } from "@/components/AppLayout";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useSubContext } from "@/hooks/use-subcontractor-workspace";
import { cn } from "@/lib/utils";

interface Props {
  title: string;
  description: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

/** The workspace sections, in sidebar order (the same list AppSidebar shows a legacy workspace). */
const SPACE_NAV: ReadonlyArray<{ to: string; label: string }> = [
  { to: "/provider-portal/clients", label: "My clients" },
  { to: "/provider-portal/shifts", label: "Shifts & schedule" },
  { to: "/provider-portal/care-notes", label: "Care notes" },
  { to: "/provider-portal/jobs", label: "Job board" },
  { to: "/provider-portal/compliance", label: "Compliance" },
  { to: "/provider-portal/invoices", label: "Invoices to PRTCAS" },
  { to: "/provider-portal/remittance", label: "Remittance" },
  { to: "/provider-portal/accounting", label: "Accounting" },
  { to: "/provider-portal/messages", label: "Messages" },
  { to: "/provider-portal/workers", label: "My workers" },
  { to: "/provider-portal/portals", label: "My portals" },
  { to: "/provider-portal/coordination", label: "Coordination" },
];

/** Frame for the subcontractor workspace sections.
 *  - Legacy subcontractors run their own tenant: the full app shell, for its owner/managers.
 *  - BR-1 (owner decision 2): an approved subcontractor works in a PRTCAS-managed space and has NO tenant, so it
 *    gets a slim space frame; every read and write goes through functions scoped to its own subcontractor.
 *  A pre-approval provider (neither) is sent back to the standalone /provider-portal. */
export function SubcontractorShell({ title, description, actions, children }: Props) {
  const { user, tenant, roles, isLoading, signOut } = useAuth();
  const ctx = useSubContext();
  if (isLoading || (user && ctx.isLoading)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login?next=/provider-portal" replace />;

  if (ctx.data?.mode === "space") {
    return (
      <div className="min-h-screen bg-background">
        <Helmet><title>{title} | ProtectorCare</title></Helmet>
        <header className="border-b bg-card">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3">
            <Link to="/provider-portal" className="font-semibold">{ctx.data.name} <span className="text-xs font-normal text-muted-foreground">· PRTCAS space</span></Link>
            <Button variant="outline" size="sm" onClick={() => signOut()}><LogOut className="mr-1 h-4 w-4" /> Sign out</Button>
          </div>
          <nav aria-label="Workspace" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pb-2 text-sm">
            {SPACE_NAV.map((n) => (
              <NavLink key={n.to} to={n.to}
                className={({ isActive }) => cn("whitespace-nowrap rounded-md px-2.5 py-1.5", isActive ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:text-foreground")}>
                {n.label}
              </NavLink>
            ))}
          </nav>
        </header>
        <main className="mx-auto max-w-6xl space-y-5 p-4 sm:px-7 sm:py-6">
          <ModuleHeader title={title} description={description} actions={actions} />
          {children}
        </main>
      </div>
    );
  }

  // Workspace management is for the subcontractor's owner/admins; its field workers use the
  // worker app and the read-only portal overview.
  const isManager = roles.some((r) => r === "company_admin" || r === "manager" || r === "platform_admin");
  if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;

  return (
    <AppLayout>
      <Helmet><title>{title} | ProtectorCare</title></Helmet>
      <div className="space-y-5">
        <ModuleHeader title={title} description={description} actions={actions} />
        {children}
      </div>
    </AppLayout>
  );
}

export function SectionState({ loading, error, empty, children }: { loading: boolean; error: unknown; empty: string | null; children: ReactNode }) {
  if (loading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (error) return <p className="py-10 text-center text-sm text-destructive">Couldn't load this section. Please try again shortly.</p>;
  if (empty) return <p className="py-10 text-center text-sm text-muted-foreground">{empty}</p>;
  return <>{children}</>;
}
