// Portals — Desktop design → Tenant Admin → Portals. One place to see every portal this tenant
// runs and who can reach it: Portal Requests plus the Worker, Client, Family, Support Coordinator,
// Plan Manager and Subcontractor portals. Tabs are query-driven (?tab=) so they deep-link.
import { Link, useSearchParams } from "react-router-dom";
import { QueryError } from "@/components/QueryError";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Helmet } from "react-helmet-async";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { WorkerMobileInviteButton } from "@/components/employees/WorkerMobileInviteButton";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { usePortalUsers } from "@/hooks/use-portal-users";
import { edgeFunctionFailed, edgeFunctionMessage } from "@/lib/edge-function-error";
import { portalStats, type PortalKey, type PortalStatus, type PortalUserRow } from "@/lib/portal-users";
import Requests from "@/pages/Requests";
import { PmOnboardingInbox } from "@/components/portals/PmOnboardingInbox";
import { SubOnboardingInbox } from "@/components/portals/SubOnboardingInbox";
import { cn } from "@/lib/utils";
import { useProviderNavCounts } from "@/hooks/use-provider-workspace";
import { portalAccessError, portalAccessToast, type PortalAccessAction, type PortalAccessKind } from "@/lib/portal-access";

type TabKey = "requests" | PortalKey;

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "requests", label: "Portal Requests" },
  { key: "worker", label: "Worker portal" },
  { key: "client", label: "Client portal" },
  { key: "family", label: "Family portal" },
  { key: "sc", label: "Support Coordinator portal" },
  { key: "pm", label: "Plan Manager portal" },
  { key: "sub", label: "Subcontractor portal" },
];

const META: Record<PortalKey, { title: string; description: string; managedBy: [string, string]; pausedLabel: string }> = {
  worker: {
    title: "Worker portal",
    description: "Shift check-in, geofence validation, notes and timesheet submission. This tenant manages who has access — invite from here; deactivate a worker from their employee record.",
    managedBy: ["Tenant", "this tenant only"], pausedLabel: "deactivated",
  },
  client: {
    title: "Client portal",
    description: "Schedule, budgets and statements, requests and consents for participants and aged-care clients. Access follows the client record; invite a client once they have an email on file.",
    managedBy: ["Tenant", "this tenant only"], pausedLabel: "client inactive",
  },
  family: {
    title: "Family portal",
    description: "Nominated family members and authorised representatives — access exists only where the client has consented, and only to what the consent covers.",
    managedBy: ["Tenant", "managers approve"], pausedLabel: "awaiting consent or suspended",
  },
  sc: {
    title: "Support Coordinator portal",
    description: "In-house coordinators (by caseload) and support-coordination firms engaged with your participants — requests, approvals, caseloads and reports.",
    managedBy: ["Tenant", "in-house + engaged firms"], pausedLabel: "onboarding or paused",
  },
  pm: {
    title: "Plan Manager portal",
    description: "Plan-management firms linked to your participants — invoice approval, claims and remittance. Each firm is independent and claims from the NDIA itself.",
    managedBy: ["Tenant", "engaged firms"], pausedLabel: "onboarding or paused",
  },
  sub: {
    title: "Subcontractor portal",
    description: "Unregistered providers under the PRTCAS umbrella — they invoice PRTCAS only and see only the clients they brought on. Cross-servicing happens only through the job board, with the client's consent.",
    managedBy: ["PRTCAS", "umbrella — only PRTCAS onboards"], pausedLabel: "onboarding or paused",
  },
};

const TONE: Record<PortalStatus, TagTone> = { Active: "accent", Invited: "outline", Pending: "outline", Suspended: "neutral", "No access": "neutral" };

export default function Portals() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab") as TabKey | null;
  const tab: TabKey = TABS.some((t) => t.key === requested) ? requested! : "requests";
  const { data: counts } = useProviderNavCounts(true);
  const pendingRequests = Number(counts?.portals ?? 0);

  return (
    <div className="space-y-5">
      <Helmet><title>Portals — ProtectorCare</title></Helmet>
      <ModuleHeader
        title={tab === "requests" ? "Portal Requests" : `Portals — ${META[tab].title}`}
        description={tab === "requests" ? "Raised from the participant, family and worker portals." : META[tab].description}
        actions={tab === "worker" || tab === "client" ? <InviteDialog portal={tab} /> : undefined}
      />
      <div role="tablist" className="flex flex-wrap gap-0 border-b-2 border-border" data-testid="portal-tabs">
        {TABS.map((t) => {
          const active = t.key === tab;
          return (
            <button
              key={t.key}
              role="tab"
              aria-selected={active}
              type="button"
              onClick={() => setParams(t.key === "requests" ? {} : { tab: t.key })}
              className={cn(
                "-mb-[2px] min-h-[42px] border-2 border-border px-4 text-[13px] font-bold",
                active ? "border-b-background bg-background text-primary" : "bg-sidebar-active text-foreground/60 hover:text-foreground",
              )}
            >
              {t.key === "requests" && pendingRequests > 0 ? `${t.label} (${pendingRequests})` : t.label}
            </button>
          );
        })}
      </div>
      {tab === "requests" ? <Requests embedded /> : <PortalTab portal={tab} />}
    </div>
  );
}

function PortalTab({ portal }: { portal: PortalKey }) {
  const meta = META[portal];
  const { data: rows = [], isLoading, error } = usePortalUsers(portal);
  const stats = portalStats(rows);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 border-2 border-border lg:grid-cols-4 [&>*]:border-border [&>*:nth-child(odd)]:border-r-2 lg:[&>*:not(:last-child)]:border-r-2 [&>*:nth-child(-n+2)]:border-b-2 lg:[&>*]:border-b-0">
        <Stat k="Active" v={stats.active} sub="have portal access" />
        <Stat k="Invited" v={stats.invited} sub="not yet accepted" />
        <Stat k="Paused / pending" v={stats.paused} sub={meta.pausedLabel} />
        <Stat k="Managed by" v={meta.managedBy[0]} sub={meta.managedBy[1]} />
      </div>

      {portal === "pm" && <PmOnboardingInbox />}
      {portal === "sub" && <SubOnboardingInbox />}

      {portal !== "sub" && (
        <div className="border-2 border-border bg-card p-4">
          <div className="flex items-baseline justify-between gap-2.5">
            <span className="text-[10px] uppercase tracking-[0.1em] text-primary">Automatic portal-user creation</span>
            <Tag>On onboarding</Tag>
          </div>
          <div className="mt-1.5 text-[17px] font-bold">Portal users are created at client onboarding</div>
          <div className="mt-0.5 text-[12px] leading-normal text-foreground/60">
            When a client’s care plan is approved, portal accounts are created for the client and any consented family member with an email on file — each gets an email with a link to confirm and open the portal, and the client also gets a text when a mobile number is on file. Workers get their app invite from a manager.
          </div>
        </div>
      )}

      {portal === "client" || portal === "family" ? (
        <p className="border-l-2 border-primary pl-3 text-xs text-foreground/60">
          Portal access for a client and their consented family is set up from the client record (Client Management → the client → Family Portal).
        </p>
      ) : null}

      {error ? <p className="text-sm text-destructive">Couldn't load portal users: {(error as Error).message}</p>
        : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
        : rows.length === 0 ? <p className="border-2 border-dashed border-border p-6 text-center text-sm text-muted-foreground">No one has access to this portal yet.</p>
        : <PortalTable portal={portal} rows={rows} />}
    </div>
  );
}

function Stat({ k, v, sub }: { k: string; v: number | string; sub: string }) {
  return (
    <div className="bg-card px-4 py-3">
      <div className="text-[10px] uppercase tracking-[0.1em] text-primary">{k}</div>
      <div className="mt-1 text-[24px] font-bold leading-none">{v}</div>
      <div className="mt-1 text-[11px] text-foreground/50">{sub}</div>
    </div>
  );
}

function PortalTable({ portal, rows }: { portal: PortalKey; rows: PortalUserRow[] }) {
  return (
    <div className="overflow-x-auto border-2 border-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b-2 border-border text-left text-[11px] uppercase tracking-[0.08em] text-foreground/50">
            <th className="px-3 py-2">User</th>
            <th className="px-3 py-2">Relationship / role</th>
            <th className="px-3 py-2">Access</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-border last:border-0">
              <td className="px-3 py-2 font-bold">{r.name}</td>
              <td className="px-3 py-2 text-foreground/70">{r.role}</td>
              <td className="px-3 py-2 text-[12px] text-foreground/60">{r.access}</td>
              <td className="px-3 py-2"><Tag tone={TONE[r.status]}>{r.status}</Tag></td>
              <td className="px-3 py-2 text-right"><RowAction portal={portal} row={r} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RowAction({ portal, row }: { portal: PortalKey; row: PortalUserRow }) {
  const qc = useQueryClient();
  const { hasRole, isReadOnly } = useAuth();
  const isManager = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");

  const inviteClient = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("portal-invite", { body: { kind: "client", record_id: row.refId } });
      if (edgeFunctionFailed(error, data)) throw new Error(await edgeFunctionMessage(error, data, "The portal invite could not be sent"));
    },
    onSuccess: () => { toast.success(`Portal invite sent to ${row.name}`); qc.invalidateQueries({ queryKey: ["portal-users", "client"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setFamilyActive = useMutation({
    mutationFn: async (active: boolean) => {
      const { error } = await dbUntyped.from("family_portal_users").update({ is_active: active, updated_at: new Date().toISOString() }).eq("id", row.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, active) => { toast.success(active ? `${row.name} can use the family portal again` : `${row.name}'s access suspended`); qc.invalidateQueries({ queryKey: ["portal-users"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  // Worker app / client portal access can be suspended or removed without touching the record (G18).
  const accessKind: PortalAccessKind | null = portal === "worker" ? "worker_app" : portal === "client" ? "client_portal" : null;
  if (accessKind && isManager && !isReadOnly && row.portalSuspended) {
    return <AccessActions kind={accessKind} row={row} actions={["reactivate", "remove"]} />;
  }
  if (portal === "worker" && row.status !== "Suspended") {
    if (row.status === "Active" && isManager && !isReadOnly && row.appSetUp) return <AccessActions kind="worker_app" row={row} actions={["suspend", "remove"]} />;
    if (row.status === "Active" && isManager && !isReadOnly && row.appSetUp === false) return <WorkerMobileInviteButton employeeId={row.refId} size="sm" />;
    if (row.status === "Active" || !isManager) return null;
    if (row.access.startsWith("No email")) return <Link to="/hr" className="text-xs underline">Add an email</Link>;
    return <WorkerMobileInviteButton employeeId={row.refId} size="sm" />;
  }
  if (portal === "client") {
    if (row.status === "No access" && isManager && !row.access.startsWith("No email")) {
      return <Button size="sm" variant="outline" disabled={inviteClient.isPending} onClick={() => inviteClient.mutate()}>Invite</Button>;
    }
    if (row.status === "Active" && isManager && !isReadOnly) return <AccessActions kind="client_portal" row={row} actions={["suspend", "remove"]} />;
    return <Link to="/client-management" className="text-xs underline">Client records</Link>;
  }
  if (portal === "family" && isManager && !row.access.startsWith("Revoked")) {
    return row.status === "Suspended"
      ? <Button size="sm" variant="outline" disabled={setFamilyActive.isPending} onClick={() => setFamilyActive.mutate(true)}>Reactivate</Button>
      : row.status === "Active" || row.status === "Invited"
      ? <Button size="sm" variant="outline" disabled={setFamilyActive.isPending} onClick={() => setFamilyActive.mutate(false)}>Suspend</Button>
      : <Link to="/client-management" className="text-xs underline">Review in client record</Link>;
  }
  return null;
}

const REMOVE_COPY: Record<PortalAccessKind, string> = {
  worker_app: "Signs the worker out of the app on every phone and deletes their PIN. Their employee record, shifts and pay stay as they are. To give access back, send a new app invite.",
  client_portal: "Unlinks the client’s portal login. The client record, plan and services stay as they are. To give access back, send a new portal invite.",
};

function AccessActions({ kind, row, actions }: { kind: PortalAccessKind; row: PortalUserRow; actions: PortalAccessAction[] }) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: async (action: PortalAccessAction) => {
      const { data, error } = await supabase.rpc("set_portal_access" as never, { _kind: kind, _subject_id: row.refId, _action: action } as never);
      if (error) throw new Error(error.message);
      return String(data ?? "");
    },
    onSuccess: (result) => {
      const t = portalAccessToast(kind, row.name, result);
      if (t.ok) toast.success(t.text); else toast.info(t.text);
      qc.invalidateQueries({ queryKey: ["portal-users"] });
    },
    onError: (e: Error) => toast.error(portalAccessError(e.message)),
  });
  return (
    <div className="flex justify-end gap-1.5">
      {actions.includes("reactivate") && (
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate("reactivate")}>Reactivate</Button>
      )}
      {actions.includes("suspend") && (
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate("suspend")}>Suspend</Button>
      )}
      {actions.includes("remove") && (
        <AlertDialog>
          <AlertDialogTrigger asChild><Button size="sm" variant="outline" disabled={run.isPending}>Remove</Button></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {row.name}’s {kind === "worker_app" ? "worker app" : "portal"} access?</AlertDialogTitle>
              <AlertDialogDescription>{REMOVE_COPY[kind]}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => run.mutate("remove")}>Remove access</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/** The design's "+ Invite to <portal>" head action: everyone on this portal who can be invited now,
 *  each with the same invite the row carries (worker app invite / client portal invite). */
function InviteDialog({ portal }: { portal: "worker" | "client" }) {
  const { hasRole, isReadOnly } = useAuth();
  const isManager = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");
  const { data: rows = [], isLoading, error } = usePortalUsers(portal);
  const invitable = rows.filter((r) => r.status === "No access" || r.status === "Invited");
  if (!isManager || isReadOnly) return null;
  const label = META[portal].title.toLowerCase();
  return (
    <Dialog>
      <DialogTrigger asChild><Button className="min-h-[42px]">+ Invite to {label}</Button></DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Invite to {label}</DialogTitle>
          <DialogDescription>
            {portal === "worker"
              ? "Each worker gets an email with a link to download the app and finish onboarding. A new worker is added in Employees first."
              : "The client gets an email with a link to confirm and open the portal. Clients need an email on file."}
          </DialogDescription>
        </DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
          : error ? <QueryError compact what="who can be invited" error={error} />
          : invitable.length === 0 ? <p className="text-sm text-muted-foreground">Everyone here already has access.</p>
          : (
            <div className="max-h-[50vh] overflow-y-auto border-2 border-border">
              {invitable.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold">{r.name}</div>
                    <div className="truncate text-[12px] text-foreground/60">{r.access}</div>
                  </div>
                  <RowAction portal={portal} row={r} />
                </div>
              ))}
            </div>
          )}
        {portal === "worker" && <Link to="/hr" className="text-xs underline">Add a new worker in Employees</Link>}
      </DialogContent>
    </Dialog>
  );
}
