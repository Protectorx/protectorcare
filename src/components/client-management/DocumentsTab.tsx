import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { insertMutation } from "@/lib/migrate-mutation";
import { dbRpc } from "@/integrations/supabase/db";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { reportSaveError, reportSaveSuccess } from "@/lib/form-feedback";
import { Upload, Download, FileText, Printer } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { usePrintDocument } from "@/hooks/use-print-document";
import type { Tables } from "@/integrations/supabase/types";

// shared_with_client (set through staff_set_document_shared) is newer than the generated types
type DocumentRow = Tables<"client_documents"> & { shared_with_client?: boolean | null };

export default function DocumentsTab() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  const [clientId, setClientId] = useState("");
  const [docType, setDocType] = useState("general");

  const { data: clients = [] } = useQuery({
    queryKey: ["clients", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: docs = [], isLoading: docsLoading, isError: docsFailed, refetch: refetchDocs } = useQuery({
    queryKey: ["client_documents", tenantId, clientId],
    queryFn: async () => {
      let q = supabase.from("client_documents").select("*").order("created_at", { ascending: false }).limit(50);
      if (clientId) q = q.eq("client_id", clientId);
      const { data, error } = await q;
      if (error) throw error;
      return data as DocumentRow[];
    },
    enabled: !!tenantId,
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (!clientId) throw new Error("Select a client first");
      // The storage key carries the file name made safe, as the other client-docs writers make it
      // (ServiceAgreementsRegister, CoordCase): the raw name went into the request URL as it was, and a "#" or "?" in
      // it ended the URL's path there, so the object landed under a shorter key than the row recorded ("Invoice #12.pdf"
      // was stored as ".../1712-Invoice "), and the storage API refused a "%" or a non-ASCII name outright. The row
      // keeps the name as the user chose it, for display.
      const path = `client-docs/${tenantId}/${clientId}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
      const { error: uploadErr } = await supabase.storage.from("files").upload(path, file);
      // A failed upload used to fall through and record a document row that pointed at nothing.
      if (uploadErr) throw uploadErr;
      await insertMutation("client_documents", {
        tenant_id: tenantId!, client_id: clientId, file_name: file.name,
        file_path: path, file_size: file.size, mime_type: file.type,
        document_type: docType, uploaded_by: user?.id, status: "uploaded",
      }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_documents"] });
      logAuditAction(tenantId, user?.id, "uploaded", "client_document", undefined, null, { client_id: clientId });
      reportSaveSuccess("Document", "uploaded");
    },
    onError: (e) => reportSaveError(e, { entity: "document", verb: "upload" }),
  });

  const requestDoc = useMutation({
    mutationFn: async () => {
      if (!clientId) throw new Error("Select a client first");
      await insertMutation("client_documents", {
        tenant_id: tenantId!, client_id: clientId, file_name: "Pending Upload",
        file_path: "", document_type: docType, status: "requested",
        requested_by: user?.id,
      }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_documents"] });
      reportSaveSuccess("Document", "requested");
    },
    onError: (e) => reportSaveError(e, { entity: "document request", verb: "send" }),
  });

  // Share with the participant (and full-access family) in their app. Managers, admins and the
  // participant's coordinator only; the server audits it and tells them.
  const share = useMutation({
    mutationFn: async ({ id, shared }: { id: string; shared: boolean }) => {
      const { error } = await dbRpc("staff_set_document_shared", { _document_id: id, _shared: shared });
      if (error) {
        const map: Record<string, string> = {
          not_authorised: "Only managers, admins and the participant’s coordinator can share documents.",
          document_not_shareable: "This document has no file to share yet.",
        };
        throw new Error(map[error.message] ?? error.message);
      }
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["client_documents"] });
      toast.success(v.shared ? "Shared — it’s now in the participant’s app" : "No longer shared in the app");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const downloadDoc = async (path: string, name: string) => {
    const { data, error } = await supabase.storage.from("files").download(path);
    if (error) { toast.error("Download failed"); return; }
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) upload.mutate(file);
    e.target.value = "";
  };

  const clientName = (id: string) => clients.find((c) => c.id === id)?.name || "Unknown";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={clientId} onValueChange={setClientId}>
          <SelectTrigger className="w-[200px]"><SelectValue placeholder="Filter by client" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Clients</SelectItem>
            {clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={docType} onValueChange={setDocType}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="general">General</SelectItem>
            <SelectItem value="contract">Contract</SelectItem>
            <SelectItem value="id_document">ID Document</SelectItem>
            <SelectItem value="report">Report</SelectItem>
          </SelectContent>
        </Select>
        <label className="cursor-pointer">
          <Button asChild variant="outline" disabled={!clientId || clientId === "all"}>
            <span><Upload className="h-4 w-4 mr-1" />Upload</span>
          </Button>
          <input type="file" className="hidden" onChange={handleFileChange} disabled={!clientId || clientId === "all"} />
        </label>
        <Button variant="secondary" onClick={() => requestDoc.mutate()} disabled={!clientId || clientId === "all"}>
          Request Document
        </Button>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Client</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Date</TableHead>
              <TableHead title="Visible to the participant (and family with full access) in their app">In client app</TableHead>
              <TableHead className="w-[80px]">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {docsFailed ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8 text-destructive">
                Couldn’t load documents. <Button variant="link" size="sm" onClick={() => refetchDocs()}>Try again</Button>
              </TableCell></TableRow>
            ) : docsLoading ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : docs.length === 0 ? (
              <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">No documents yet</TableCell></TableRow>
            ) : docs.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="font-medium"><FileText className="h-4 w-4 inline mr-1" />{d.file_name}</TableCell>
                <TableCell>{clientName(d.client_id)}</TableCell>
                <TableCell><Badge variant="outline">{d.document_type}</Badge></TableCell>
                <TableCell><Badge variant={d.status === "uploaded" ? "default" : "secondary"}>{d.status}</Badge></TableCell>
                <TableCell className="text-sm text-muted-foreground">{new Date(d.created_at).toLocaleDateString()}</TableCell>
                <TableCell>
                  {d.file_path && d.status !== "requested" ? (
                    <Switch
                      checked={!!d.shared_with_client}
                      disabled={share.isPending}
                      aria-label={`Share ${d.file_name} in the client app`}
                      onCheckedChange={(v) => share.mutate({ id: d.id, shared: v })}
                    />
                  ) : <span className="text-xs text-muted-foreground">—</span>}
                </TableCell>
                <TableCell>
                  {d.file_path && d.status === "uploaded" && (
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={isPrinting}
                        title="Print document (opens in new tab, logs to print_jobs)"
                        onClick={() => print("client_document", d.id)}
                      >
                        <Printer className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => downloadDoc(d.file_path, d.file_name)}>
                        <Download className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
