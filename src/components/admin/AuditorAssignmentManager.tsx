import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Trash2, ShieldCheck, Loader2, RotateCcw } from "lucide-react";
import { dbUntyped } from "@/integrations/supabase/db";

export function AuditorAssignmentManager() {
  const { tenant, user, hasRole } = useAuth();
  const isPrtcas = hasRole("platform_admin");
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState("");
  const [expiresAt, setExpiresAt] = useState("");

  // Get all assignments for this tenant
  const { data: assignments = [], isLoading, error } = useQuery({
    queryKey: ["auditor_assignments", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped
        .from("auditor_assignments")
        .select("*, profiles:auditor_user_id(full_name, avatar_url)")
        .eq("tenant_id", tenant!.id)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenant?.id,
  });

  // Get users within THIS tenant only — prevents cross-tenant leakage
  const { data: availableUsers = [] } = useQuery({
    queryKey: ["available_auditors", tenant?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id, full_name")
        .eq("tenant_id", tenant!.id)
        .order("full_name");
      return data || [];
    },
    enabled: !!tenant?.id,
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!selectedUser || !tenant?.id || !user?.id) throw new Error("Missing required fields");
      // Verify user belongs to same tenant
      const userInTenant = availableUsers.some((u: any) => u.id === selectedUser);
      if (!userInTenant) throw new Error("Selected user does not belong to this tenant");
      // Tenant admins may only RAISE A REQUEST (status 'requested'). PRTCAS
      // (platform_admin) approves it to 'active' — enforced by RLS.
      const { error } = await dbUntyped
        .from("auditor_assignments")
        .insert({
          auditor_user_id: selectedUser,
          tenant_id: tenant.id,
          assigned_by: user.id,
          status: "requested",
          expires_at: expiresAt || null,
        });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auditor_assignments"] });
      toast.success("Audit request raised — pending PRTCAS approval");
      setOpen(false);
      setSelectedUser("");
      setExpiresAt("");
    },
    onError: (e: any) => toast.error(e.message),
  });

  // PRTCAS-only: approve a raised request → 'active'.
  const approveMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped
        .from("auditor_assignments")
        .update({ status: "active", approved_by: user?.id, approved_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auditor_assignments"] });
      toast.success("Audit access approved");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped
        .from("auditor_assignments")
        .update({ status: "revoked" })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auditor_assignments"] });
      toast.success("Assignment revoked");
    },
    onError: (e: any) => toast.error(e.message),
  });

  // PRTCAS-only: restart the 48h-from-first-sign-in read-only window. Re-activates the assignment
  // and clears first_signed_in_at so auditor_begin_session() opens a fresh window on the auditor's
  // NEXT sign-in. (Re-approving alone can't do this — the old first_signed_in_at would keep the
  // window in the past.) Any operator-set absolute expires_at still caps it.
  const resetWindowMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbUntyped
        .from("auditor_assignments")
        .update({ status: "active", first_signed_in_at: null, approved_by: user?.id, approved_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["auditor_assignments"] });
      toast.success("Audit window reset — 48h restarts on the auditor's next sign-in");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const statusColors: Record<string, string> = {
    requested: "bg-warning/10 text-warning border-warning/20",
    active: "bg-success/10 text-success border-success/20",
    completed: "bg-info/10 text-info border-info/20",
    revoked: "bg-destructive/10 text-destructive border-destructive/20",
    expired: "bg-muted text-muted-foreground",
  };

  // Mark expired assignments
  const now = new Date();
  const enrichedAssignments = assignments.map((a: any) => {
    if (a.status === "active" && a.expires_at && new Date(a.expires_at) < now) {
      return { ...a, status: "expired" };
    }
    return a;
  });

  const requestedAssignments = enrichedAssignments.filter((a: any) => a.status === "requested");
  const activeAssignments = enrichedAssignments.filter((a: any) => a.status === "active");
  const pastAssignments = enrichedAssignments.filter((a: any) => a.status !== "active" && a.status !== "requested");

  // Filter out users already assigned (active or pending request).
  const takenAuditorIds = new Set(
    [...activeAssignments, ...requestedAssignments].map((a: any) => a.auditor_user_id),
  );
  const filteredUsers = availableUsers.filter((u: any) => !takenAuditorIds.has(u.id));

  const renderTable = (items: any[]) => (
    items.length === 0 ? (
      <p className="text-center text-sm text-muted-foreground py-8">No assignments found.</p>
    ) : (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Auditor</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Assigned</TableHead>
            <TableHead>Expires</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((a: any) => (
            <TableRow key={a.id}>
              <TableCell className="font-medium">
                {a.profiles?.full_name || a.auditor_user_id.slice(0, 8)}
              </TableCell>
              <TableCell>
                <Badge variant="outline" className={statusColors[a.status] || ""}>
                  {a.status}
                </Badge>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {new Date(a.assigned_at || a.created_at).toLocaleDateString("en-AU")}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {a.expires_at ? new Date(a.expires_at).toLocaleDateString("en-AU") : "—"}
              </TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                {a.status === "requested" && isPrtcas && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-success hover:text-success"
                    onClick={() => approveMutation.mutate(a.id)}
                    disabled={approveMutation.isPending}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 mr-1" /> Approve
                  </Button>
                )}
                {a.status === "requested" && !isPrtcas && (
                  <span className="text-xs text-muted-foreground">Pending PRTCAS approval</span>
                )}
                {(a.status === "active" || a.status === "expired") && isPrtcas && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => resetWindowMutation.mutate(a.id)}
                    disabled={resetWindowMutation.isPending}
                    title="Restart the 48h read-only window on the auditor's next sign-in"
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset window
                  </Button>
                )}
                {a.status === "active" && isPrtcas && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => revokeMutation.mutate(a.id)}
                    disabled={revokeMutation.isPending}
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1" /> Revoke
                  </Button>
                )}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    )
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" /> Auditor Assignments
          </CardTitle>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm" className="gap-1.5">
                <Plus className="h-3.5 w-3.5" /> Raise Audit Request
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Request External Auditor</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 pt-2">
                <div className="space-y-2">
                  <Label htmlFor="auditor-user">Select User</Label>
                  <Select value={selectedUser} onValueChange={setSelectedUser}>
                    <SelectTrigger id="auditor-user" aria-label="Select user">
                      <SelectValue placeholder="Choose a user..." />
                    </SelectTrigger>
                    <SelectContent>
                      {filteredUsers.map((u: any) => (
                        <SelectItem key={u.id} value={u.id}>{u.full_name || u.id.slice(0, 8)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="auditor-expires">Expires At (optional)</Label>
                  <Input
                    id="auditor-expires"
                    type="datetime-local"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">Leave blank for no expiry. Requests require PRTCAS approval before access is granted; access then auto-expires 48h after the auditor's first sign-in.</p>
                </div>
                <Button
                  className="w-full"
                  onClick={() => createMutation.mutate()}
                  disabled={!selectedUser || createMutation.isPending}
                >
                  {createMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Raise Audit Request
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <p className="text-center text-sm text-destructive py-8">Couldn't load auditor assignments. Please refresh and try again.</p>
        ) : (
          <Tabs defaultValue={requestedAssignments.length > 0 ? "requested" : "active"}>
            <TabsList>
              <TabsTrigger value="requested">Requested ({requestedAssignments.length})</TabsTrigger>
              <TabsTrigger value="active">Active ({activeAssignments.length})</TabsTrigger>
              <TabsTrigger value="past">Completed / Expired ({pastAssignments.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="requested">{renderTable(requestedAssignments)}</TabsContent>
            <TabsContent value="active">{renderTable(activeAssignments)}</TabsContent>
            <TabsContent value="past">{renderTable(pastAssignments)}</TabsContent>
          </Tabs>
        )}
      </CardContent>
    </Card>
  );
}
