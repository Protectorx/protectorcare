import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { updateMutation } from "@/lib/migrate-mutation";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState } from "@/components/EmptyState";
import { QueryError } from "@/components/QueryError";
import { Inbox, Check, X, Loader2, Clock, UserPlus, FileText } from "lucide-react";
import { toast } from "sonner";
import { REQUEST_TYPE_LABELS, REQUEST_STATUS_LABELS, isDocumentRequest, requestStatusLabel, statementProblem } from "@/lib/portal-requests";
import { ModuleHeader } from "@/components/ModuleHeader";
import { SendToJobBoardDialog, type ConvertibleRequest } from "@/components/job-board/SendToJobBoardDialog";
import { grantUserRole, RoleChangeError, ROLE_CHANGE_ERRORS } from "@/lib/user-roles";

const statusColors: Record<string, string> = {
  pending: "bg-warning/10 text-warning-emphasis",
  approved: "bg-success/10 text-success",
  rejected: "bg-destructive/10 text-destructive",
  actioned: "bg-info/10 text-info",
};

/** approval_requests row raised by WorkerPortal's "Request Access" button. */
interface WorkerAccessRequest {
  id: string;
  title: string;
  description: string | null;
  status: string;
  requested_by: string | null;
  entity_id: string | null;
  created_at: string;
}

interface EmployeeOption {
  id: string;
  full_name: string | null;
  email: string | null;
  position: string | null;
}

/** One screen row, whichever table it came from. */
interface UnifiedRow {
  id: string;
  kind: "portal" | "worker_access";
  created_at: string;
  status: string;
  from: string;
  client: string;
  type: string;
  detail: string;
  message: string;
  portal?: any;
  worker?: WorkerAccessRequest;
}

// The submitting user's email only survives in the free-text description
// ("User x@y.z is requesting…") — profiles carries no email column.
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const requesterEmail = (r: WorkerAccessRequest) => r.description?.match(EMAIL_RE)?.[0] ?? null;

/** `embedded`: rendered inside the Portals page, which supplies the heading. */
export default function Requests({ embedded = false }: { embedded?: boolean } = {}) {
  const [toJobBoard, setToJobBoard] = useState<ConvertibleRequest | null>(null);
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>("pending");
  const [linking, setLinking] = useState<WorkerAccessRequest | null>(null);
  const [linkEmployeeId, setLinkEmployeeId] = useState<string>("");

  const [shareFor, setShareFor] = useState<any | null>(null);
  const [closing, setClosing] = useState<{ request: any; outcome: "actioned" | "rejected" } | null>(null);
  const { data: requests = [], isLoading, error: requestsError, refetch: refetchRequests } = useQuery({
    queryKey: ["portal_requests", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("portal_requests")
        .select("*, clients(name)")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  // Worker-portal access requests live in approval_requests, not portal_requests — which is why
  // they surfaced in no admin queue at all. Pull them in alongside the portal requests.
  const { data: workerRequests = [], isLoading: loadingWorker, error: workerError, refetch: refetchWorker } = useQuery({
    queryKey: ["worker_access_requests", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("approval_requests")
        .select("id, title, description, status, requested_by, entity_id, created_at")
        .eq("request_type", "worker_access")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as WorkerAccessRequest[];
    },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  // Candidate records to link to — an employee is "unlinked" while employees.user_id is null.
  const { data: unlinkedEmployees = [], isLoading: loadingEmployees, error: employeesError } = useQuery({
    queryKey: ["unlinked_employees", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("employees")
        .select("id, full_name, email, position")
        .eq("tenant_id", tenant!.id)
        .is("user_id", null)
        .eq("is_active", true)
        .is("deleted_at", null)
        .order("full_name");
      if (error) throw error;
      return (data ?? []) as unknown as EmployeeOption[];
    },
    enabled: !!tenant && !!linking,
  });

  const actionMutation = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "approved" | "rejected" | "actioned" }) => {
      const { error } = await dbUntyped
        .from("portal_requests")
        .update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_requests"] });
      toast.success("Request updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * Approving a worker-access request has to actually GRANT access, not just flip a status:
   *   1. employees.user_id = the requesting auth user — WorkerPortal resolves the signed-in
   *      user through that column, so the link IS the access.
   *   2. the /worker route is role-gated, so make sure they hold employee (or admin) in user_roles —
   *      through grant_user_role (audited; signed-in users can't write user_roles directly).
   *   3. close the approval_requests row.
   * An auditor login is read-only for good and can hold no other role, so it is never linked: refused
   * before anything changes when its role says so, and the link is undone if the server refuses the grant.
   */
  const grantAccess = useMutation({
    mutationFn: async ({ request, employeeId }: { request: WorkerAccessRequest; employeeId: string }) => {
      const targetUserId = request.requested_by ?? request.entity_id;
      if (!targetUserId) throw new Error("This request records no requesting user, so it can't be linked automatically.");

      // Read the requester's roles first, so a refusal we can see coming changes nothing.
      const { data: existingRoles, error: roleReadError } = await dbUntyped
        .from("user_roles")
        .select("role")
        .eq("user_id", targetUserId);
      if (roleReadError) throw new Error(`Couldn't check the requester's current roles: ${roleReadError.message}`);
      const roles = ((existingRoles ?? []) as { role: string }[]).map((r) => r.role);
      if (roles.includes("auditor")) {
        throw new Error(`${ROLE_CHANGE_ERRORS.auditor_login_cannot_hold_role} Nothing was changed — decline this request.`);
      }

      await updateMutation(
        "employees",
        employeeId,
        { user_id: targetUserId, updated_at: new Date().toISOString() },
        { tenantId: tenant!.id, userId: user?.id },
      );

      if (!roles.some((r) => r === "employee" || r === "company_admin" || r === "platform_admin")) {
        try {
          await grantUserRole(targetUserId, "employee", `Worker portal access request ${request.id}`);
        } catch (e) {
          const said = e instanceof Error ? e.message : String(e);
          const reason = /[.!?]$/.test(said) ? said : `${said}.`;
          if (e instanceof RoleChangeError && e.code === "auditor_login_cannot_hold_role") {
            // Never leave an employee record linked to an auditor login: undo the link.
            try {
              await updateMutation(
                "employees",
                employeeId,
                { user_id: null, updated_at: new Date().toISOString() },
                { tenantId: tenant!.id, userId: user?.id },
              );
            } catch (undoErr) {
              throw new Error(
                `${reason} The employee record is still linked to this login — undoing the link failed (${undoErr instanceof Error ? undoErr.message : String(undoErr)}). It needs to be unlinked by hand.`,
              );
            }
            throw new Error(`${reason} The link to the employee record was undone — decline this request.`);
          }
          // Granting a role is company_admin/platform_admin-only. The employee link above already
          // succeeded, so say exactly that and leave the request pending rather than closing it on a
          // half-applied grant.
          throw new Error(
            `Linked to the employee record, but the employee role could not be granted: ${reason} A company admin needs to add it before this request is approved.`,
          );
        }
      }

      await updateMutation(
        "approval_requests",
        request.id,
        { status: "approved", approved_by: user?.id ?? null, approved_at: new Date().toISOString() },
        { tenantId: tenant!.id, userId: user?.id },
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_access_requests"] });
      qc.invalidateQueries({ queryKey: ["unlinked_employees"] });
      setLinking(null);
      setLinkEmployeeId("");
      toast.success("Access granted — the worker is now linked to that employee record");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const declineAccess = useMutation({
    mutationFn: async (id: string) => {
      await updateMutation(
        "approval_requests",
        id,
        { status: "rejected", approved_by: user?.id ?? null, approved_at: null },
        { tenantId: tenant!.id, userId: user?.id },
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["worker_access_requests"] });
      toast.success("Access request declined");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const renderPayload = (r: any) => {
    const p = r.payload || {};
    if (r.request_type === "additional_hours" && p.hours) return `${p.hours} hrs/week`;
    if (r.request_type === "service" && p.service) return String(p.service);
    if (r.request_type === "update_details" && p.fields) return `Fields: ${Object.keys(p.fields).join(", ")}`;
    if (r.request_type === "document_copy") return [documentKindLabel(p.document_kind), p.note].filter(Boolean).join(" — ");
    if (r.request_type === "statement_resend") return statementProblem(p) ?? (p.month ? `Month of ${String(p.month).slice(0, 7)}` : "—");
    return r.message ? "" : "—";
  };

  const rows: UnifiedRow[] = useMemo(() => {
    const portalRows: UnifiedRow[] = (requests as any[]).map((r) => ({
      id: r.id,
      kind: "portal",
      created_at: r.created_at,
      status: r.status,
      from: r.requester_role,
      client: r.clients?.name || "—",
      type: REQUEST_TYPE_LABELS[r.request_type as keyof typeof REQUEST_TYPE_LABELS] || r.request_type,
      detail: renderPayload(r),
      message: r.message || "—",
      portal: r,
    }));
    const workerRows: UnifiedRow[] = workerRequests.map((r) => ({
      id: r.id,
      kind: "worker_access",
      created_at: r.created_at,
      status: r.status,
      from: "worker",
      client: "—",
      type: "Worker portal access",
      detail: requesterEmail(r) ?? "—",
      message: r.description || "—",
      worker: r,
    }));
    return [...portalRows, ...workerRows].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }, [requests, workerRequests]);

  const filtered = rows.filter((r) => statusFilter === "all" || r.status === statusFilter);
  const pendingCount = rows.filter((r) => r.status === "pending").length;

  const openLinkDialog = (r: WorkerAccessRequest) => {
    setLinking(r);
    setLinkEmployeeId("");
  };

  // Pre-select the employee whose email matches the requester, once the candidates land.
  const suggestedEmployeeId = useMemo(() => {
    if (!linking) return "";
    const email = requesterEmail(linking)?.toLowerCase();
    if (!email) return "";
    return unlinkedEmployees.find((e) => e.email?.toLowerCase() === email)?.id ?? "";
  }, [linking, unlinkedEmployees]);
  const selectedEmployeeId = linkEmployeeId || suggestedEmployeeId;

  return (
    <div className="space-y-6">
      {!embedded && <ModuleHeader
        icon={Inbox}
        title="Portal Requests"
        description={<>
          Detail updates, service and additional-hours requests, document copies and statement
          re-sends from families and clients, plus worker-portal access requests.
          {pendingCount > 0 && <span className="ml-1 font-medium text-warning-emphasis">{pendingCount} pending.</span>}
        </>}
      />}

      <Tabs value={statusFilter} onValueChange={setStatusFilter}>
        <TabsList>
          <TabsTrigger value="pending">Pending</TabsTrigger>
          <TabsTrigger value="approved">Approved</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
          <TabsTrigger value="actioned">Actioned</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading || loadingWorker ? (
        <div className="flex items-center justify-center h-40"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : requestsError || workerError ? (
        <QueryError what="portal requests" error={requestsError ?? workerError} onRetry={() => { void refetchRequests(); void refetchWorker(); }} />
      ) : filtered.length === 0 ? (
        <EmptyState icon={Inbox} title="No requests" description="Requests submitted from the family, client and worker portals will appear here." />
      ) : (
        <Card className="overflow-x-auto">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>From</TableHead>
                  <TableHead>Client</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Detail</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r) => (
                  <TableRow key={`${r.kind}-${r.id}`}>
                    <TableCell><Badge variant="outline" className="capitalize">{r.from}</Badge></TableCell>
                    <TableCell className="font-medium">{r.client}</TableCell>
                    <TableCell>{r.type}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[200px] truncate">{r.detail}</TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-[220px] truncate">{r.message}</TableCell>
                    <TableCell><Badge className={statusColors[r.status] || ""}>{r.portal ? requestStatusLabel(r.portal) : (REQUEST_STATUS_LABELS[r.status] || r.status)}</Badge></TableCell>
                    <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                      <Clock className="h-3 w-3 inline mr-1" />{new Date(r.created_at).toLocaleDateString()}
                    </TableCell>
                    <TableCell className="text-right">
                      {r.kind === "worker_access" ? (
                        r.status === "pending" ? (
                          <div className="flex items-center justify-end gap-1">
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-success" disabled={grantAccess.isPending || declineAccess.isPending}
                              onClick={() => openLinkDialog(r.worker!)}>
                              <UserPlus className="h-3 w-3 mr-1" /> Link &amp; approve
                            </Button>
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" disabled={grantAccess.isPending || declineAccess.isPending}
                              onClick={() => declineAccess.mutate(r.id)}>
                              <X className="h-3 w-3 mr-1" /> Decline
                            </Button>
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-xs">—</span>
                        )
                      ) : isDocumentRequest(r.portal?.request_type) ? (
                        r.status === "pending" ? (
                          <div className="flex items-center justify-end gap-1">
                            {r.portal.request_type === "document_copy" ? (
                              <Button size="sm" variant="ghost" className="h-7 text-xs text-success" onClick={() => setShareFor(r.portal)}>
                                <FileText className="h-3 w-3 mr-1" /> Share a document
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" className="h-7 text-xs text-success" onClick={() => setClosing({ request: r.portal, outcome: "actioned" })}>
                                <Check className="h-3 w-3 mr-1" /> Mark sent
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" onClick={() => setClosing({ request: r.portal, outcome: "rejected" })}>
                              <X className="h-3 w-3 mr-1" /> Decline
                            </Button>
                          </div>
                        ) : (
                          <span className="text-muted-foreground text-xs">{r.portal.review_notes || "—"}</span>
                        )
                      ) : r.status === "pending" ? (
                        <div className="flex items-center justify-end gap-1">
                          {isServiceRequest(r.portal) && (
                            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setToJobBoard(toConvertible(r))}>
                              Job board
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-success" disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({ id: r.id, status: "approved" })}>
                            <Check className="h-3 w-3 mr-1" /> Approve
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({ id: r.id, status: "rejected" })}>
                            <X className="h-3 w-3 mr-1" /> Reject
                          </Button>
                        </div>
                      ) : r.status === "approved" ? (
                        <div className="flex items-center justify-end gap-1">
                          {isServiceRequest(r.portal) && (
                            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setToJobBoard(toConvertible(r))}>
                              Job board
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" className="h-7 text-xs text-info" disabled={actionMutation.isPending}
                            onClick={() => actionMutation.mutate({ id: r.id, status: "actioned" })}>
                            Mark actioned
                          </Button>
                        </div>
                      ) : (
                        <span className="text-muted-foreground text-xs">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Approving worker-portal access means choosing WHICH employee record the requesting
          user becomes. There is nothing to infer it from when no email matched, so the reviewer
          picks it explicitly. */}
      <Dialog open={!!linking} onOpenChange={(o) => { if (!o) { setLinking(null); setLinkEmployeeId(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Grant worker portal access</DialogTitle>
            <DialogDescription>
              {linking ? (requesterEmail(linking) ?? "This user") : "This user"} will be linked to the employee
              record you choose, and given the employee role if they don't already have one.
            </DialogDescription>
          </DialogHeader>

          {loadingEmployees ? (
            <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          ) : employeesError ? (
            <QueryError compact what="employee records" error={employeesError} />
          ) : unlinkedEmployees.length === 0 ? (
            <p className="text-sm text-muted-foreground py-2">
              No unlinked employee records available. Create the employee in HR first, then approve this request.
            </p>
          ) : (
            <div className="space-y-2">
              <Label>Employee record</Label>
              <Select value={selectedEmployeeId} onValueChange={setLinkEmployeeId}>
                <SelectTrigger><SelectValue placeholder="Choose an employee record" /></SelectTrigger>
                <SelectContent>
                  {unlinkedEmployees.map((e) => (
                    <SelectItem key={e.id} value={e.id}>
                      {e.full_name || "Unnamed worker"}{e.email ? ` · ${e.email}` : ""}{e.position ? ` · ${e.position}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {suggestedEmployeeId && !linkEmployeeId && (
                <p className="text-xs text-muted-foreground">Pre-selected: the email on this record matches the requester.</p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={() => { setLinking(null); setLinkEmployeeId(""); }}>Cancel</Button>
            <Button
              disabled={!selectedEmployeeId || grantAccess.isPending}
              onClick={() => linking && grantAccess.mutate({ request: linking, employeeId: selectedEmployeeId })}
            >
              {grantAccess.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Link &amp; approve
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {toJobBoard && <SendToJobBoardDialog request={toJobBoard} onClose={() => setToJobBoard(null)} />}
      {shareFor && <ShareDocumentDialog request={shareFor} onClose={() => setShareFor(null)} />}
      {closing && <CloseRequestDialog request={closing.request} outcome={closing.outcome} onClose={() => setClosing(null)} />}
    </div>
  );
}

// Service and extra-hours requests from clients/family can become job-board listings.
function isServiceRequest(p: unknown): boolean {
  const r = p as { request_type?: string; client_id?: string | null } | undefined;
  return !!r && !!r.client_id && (r.request_type === "service" || r.request_type === "additional_hours");
}

function toConvertible(r: { id: string; client: string; portal?: unknown }): ConvertibleRequest {
  const p = (r.portal ?? {}) as { request_type: string; payload: Record<string, unknown> | null; message: string | null };
  return { id: r.id, request_type: p.request_type, payload: p.payload, message: p.message, clientName: r.client };
}

const DOCUMENT_KIND_LABELS: Record<string, string> = {
  ndis_plan: "NDIS plan copy", service_agreement: "Service agreement copy", care_plan: "Care plan copy", other: "Other document",
};
function documentKindLabel(k: unknown): string | null {
  return typeof k === "string" ? DOCUMENT_KIND_LABELS[k] ?? k : null;
}

interface ClientDoc { id: string; file_name: string; status: string | null; file_path: string | null; document_type: string | null; created_at: string; shared_with_client: boolean }

/** Fulfil "request a copy": share one of the participant's filed documents with them. */
function ShareDocumentDialog({ request, onClose }: { request: any; onClose: () => void }) {
  const qc = useQueryClient();
  const [docId, setDocId] = useState("");
  const [note, setNote] = useState("");
  const docs = useQuery({
    queryKey: ["request-share-docs", request.client_id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_documents")
        .select("id, file_name, status, file_path, document_type, created_at, shared_with_client")
        .eq("client_id", request.client_id).order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      // Placeholders ("please upload") have no file to give.
      return ((data ?? []) as ClientDoc[]).filter((d) => d.status !== "requested" && !!d.file_path);
    },
  });
  const share = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("staff_fulfil_document_request", { _request_id: request.id, _document_id: docId, _note: note.trim() || null });
      if (error) throw new Error(shareError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_requests"] });
      qc.invalidateQueries({ queryKey: ["client_documents"] });
      toast.success("Shared — the requester has been told it’s in their app");
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share a document</DialogTitle>
          <DialogDescription>{request.message} · {request.clients?.name ?? "participant"}. The document appears in their app under Documents.</DialogDescription>
        </DialogHeader>
        {docs.isLoading ? (
          <div className="flex items-center justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : docs.isError ? (
          <div className="text-sm text-destructive py-2">Couldn’t load this participant’s documents. <Button size="sm" variant="link" onClick={() => docs.refetch()}>Try again</Button></div>
        ) : (docs.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">No documents are filed for this participant. Upload it under Client Management → Documents first, then share it here.</p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-2">
              <Label>Document</Label>
              <Select value={docId} onValueChange={setDocId}>
                <SelectTrigger><SelectValue placeholder="Choose a document" /></SelectTrigger>
                <SelectContent>
                  {(docs.data ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.file_name} · {new Date(d.created_at).toLocaleDateString()}{d.shared_with_client ? " · already shared" : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="share-note">Note to the requester (optional)</Label>
              <Textarea id="share-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!docId || share.isPending} onClick={() => share.mutate()}>
            {share.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Share
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Decline a document/statement request, or mark a statement as sent another way. A note is required. */
function CloseRequestDialog({ request, outcome, onClose }: { request: any; outcome: "actioned" | "rejected"; onClose: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const close = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("staff_close_portal_request", { _request_id: request.id, _outcome: outcome, _note: note.trim() });
      if (error) throw new Error(shareError(error.message));
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["portal_requests"] });
      toast.success(outcome === "rejected" ? "Declined — the requester has been told why" : "Marked sent — the requester has been told");
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{outcome === "rejected" ? "Decline request" : "Mark as sent"}</DialogTitle>
          <DialogDescription>{request.message} · {request.clients?.name ?? "participant"}. The requester sees this note in their app.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="close-note">{outcome === "rejected" ? "Reason" : "How it was sent"}</Label>
          <Textarea id="close-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={outcome === "rejected" ? "e.g. We don’t hold a copy — the NDIA can send one" : "e.g. Posted a printed copy on 3 Oct"} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!note.trim() || close.isPending} onClick={() => close.mutate()}>
            {close.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} {outcome === "rejected" ? "Decline" : "Mark sent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function shareError(code: string): string {
  const map: Record<string, string> = {
    not_authorised: "Only managers, admins and the participant’s coordinator can share documents.",
    request_closed: "This request has already been dealt with.",
    document_not_shareable: "That document has no file to share yet.",
    document_not_found: "That document isn’t on this participant’s record.",
    note_required: "Add a note so the requester knows what happened.",
    request_not_found: "That request no longer exists.",
  };
  return map[code] ?? code;
}
