import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Loader2 } from "lucide-react";
import { AppLayout } from "@/components/AppLayout";
import { ModuleHeader } from "@/components/ModuleHeader";
import { useAuth } from "@/contexts/AuthContext";

interface Props {
  title: string;
  description: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

/** Frame for the subcontractor workspace sections. These run on the subcontractor's OWN tenant,
 *  which exists only after PRTCAS approval — a tenant-less (pre-approval) provider is sent back to
 *  the standalone /provider-portal. */
export function SubcontractorShell({ title, description, actions, children }: Props) {
  const { user, tenant, roles, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login?next=/provider-portal" replace />;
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
