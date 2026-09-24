import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { reportSaveError, reportSaveSuccess } from "@/lib/form-feedback";
import { Plus, Folder, FileText, Upload, FileSignature } from "lucide-react";
import { Link } from "react-router-dom";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

export default function Documents() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const { data: folders = [] } = useQuery({
    queryKey: ["document_folders", tenantId, currentFolder],
    queryFn: async () => {
      let q = supabase.from("document_folders").select("*").order("name");
      if (currentFolder) q = q.eq("parent_id", currentFolder);
      else q = q.is("parent_id", null);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const { data: files = [] } = useQuery({
    queryKey: ["file_attachments_docs", tenantId, currentFolder],
    queryFn: async () => {
      // file_attachments.entity_id is a uuid. At the root level there is no
      // folder id to filter by, and the old "root" sentinel was an invalid
      // uuid that made the query error -> data was null -> files.map crashed.
      // Root has folders only; files live inside a folder.
      if (!currentFolder) return [];
      const { data, error } = await supabase
        .from("file_attachments")
        .select("*")
        .eq("entity_type", "document")
        .eq("entity_id", currentFolder)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!tenantId,
  });

  const createFolder = useMutation({
    mutationFn: async () => {
      if (!folderName.trim()) throw new Error("Folder name is required");
      await insertMutation("document_folders", { name: folderName.trim(), tenant_id: tenantId!, parent_id: currentFolder, created_by: user?.id });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["document_folders"] }); setFolderOpen(false); setFolderName(""); reportSaveSuccess("Folder", "created"); },
    onError: (e) => reportSaveError(e, { entity: "folder", verb: "create" }),
  });

  // Upload a file into the open folder (files live inside a folder). Without this,
  // a folder was a dead-end — you could create it but never add anything.
  const handleUpload = async (file: File) => {
    if (!currentFolder || !tenantId) return;
    setUploading(true);
    try {
      const path = `${tenantId}/documents/${currentFolder}/${Date.now()}-${file.name}`;
      const { error: upErr } = await supabase.storage.from("files").upload(path, file, { upsert: false });
      if (upErr) throw upErr;
      await insertMutation("file_attachments", {
        tenant_id: tenantId,
        entity_type: "document",
        entity_id: currentFolder,
        file_name: file.name,
        file_path: path,
        file_size: file.size,
        mime_type: file.type || null,
        uploaded_by: user?.id ?? null,
      });
      qc.invalidateQueries({ queryKey: ["file_attachments_docs"] });
      reportSaveSuccess("File", "uploaded");
    } catch (e) {
      reportSaveError(e, { entity: "file", verb: "upload" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="documents"
        title="Documents"
        description="Organize & manage your files"
        actions={<>
          <Button variant="outline" asChild><Link to="/esign"><FileSignature className="h-4 w-4 mr-2" />E-Signatures</Link></Button>
          {currentFolder && <Button variant="outline" onClick={() => setCurrentFolder(null)}>← Back</Button>}
          {currentFolder && (
            <Button variant="outline" asChild disabled={uploading}>
              <label className="cursor-pointer">
                <Upload className="h-4 w-4 mr-2" />{uploading ? "Uploading…" : "Upload File"}
                <input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); e.currentTarget.value = ""; }} />
              </label>
            </Button>
          )}
          <Dialog open={folderOpen} onOpenChange={setFolderOpen}>
            <DialogTrigger asChild><Button variant="outline"><Folder className="h-4 w-4 mr-2" />New Folder</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Create Folder</DialogTitle></DialogHeader>
              <div className="space-y-4">
                <Input placeholder="Folder name" aria-label="Folder name" value={folderName} onChange={e => setFolderName(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && folderName.trim()) createFolder.mutate(); }} />
                <Button onClick={() => createFolder.mutate()} disabled={!folderName.trim() || createFolder.isPending} className="w-full">{createFolder.isPending ? "Creating…" : "Create"}</Button>
              </div>
            </DialogContent>
          </Dialog>
        </>}
      />
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Type</TableHead><TableHead>Created</TableHead></TableRow></TableHeader>
          <TableBody>
            {folders.map((f: any) => (
              <TableRow key={f.id} className="cursor-pointer" onClick={() => setCurrentFolder(f.id)}>
                <TableCell className="font-medium"><Folder className="h-4 w-4 inline mr-2 text-primary" />{f.name}</TableCell>
                <TableCell>Folder</TableCell>
                <TableCell>{new Date(f.created_at).toLocaleDateString()}</TableCell>
              </TableRow>
            ))}
            {files.map((f: any) => (
              <TableRow key={f.id}>
                <TableCell className="font-medium"><FileText className="h-4 w-4 inline mr-2" />{f.file_name}</TableCell>
                <TableCell>{f.mime_type || "File"}</TableCell>
                <TableCell>{new Date(f.created_at).toLocaleDateString()}</TableCell>
              </TableRow>
            ))}
            {folders.length === 0 && files.length === 0 && (
              <TableRow><TableCell colSpan={3} className="text-center py-8 text-muted-foreground">No documents yet</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
