import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, FileText, Upload, Download, Trash2 } from "lucide-react";
import { toast } from "sonner";

type Doc = { name: string; path: string; size: number | null; updated_at: string | null };

const MAX_BYTES = 15 * 1024 * 1024; // 15 MB
const prettySize = (b: number | null) => b == null ? "" : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
const fmt = (iso: string | null) => iso ? new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
// stored name is "{timestamp}-{original}"; strip the prefix for display
const displayName = (name: string) => name.replace(/^\d+-/, "");

/** Worker "Other documents" — upload personal files (certificates, forms) to the private files bucket
 *  under {tenant}/employee-docs/{employee}/…. Storage RLS scopes this subtree to the worker: only they
 *  (and tenant staff) can read, upload, or delete their own documents. */
export default function WorkerDocumentsTab({ employeeId, tenantId }: { employeeId?: string; tenantId?: string | null }) {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const folder = employeeId && tenantId ? `${tenantId}/employee-docs/${employeeId}` : null;

  const { data: docs = [], isLoading } = useQuery({
    queryKey: ["my_documents", employeeId],
    queryFn: async (): Promise<Doc[]> => {
      if (!folder) return [];
      const { data, error } = await supabase.storage.from("files").list(folder, { limit: 100, sortBy: { column: "updated_at", order: "desc" } });
      if (error) throw error;
      return (data ?? []).filter((o: any) => o.id !== null).map((o: any) => ({
        name: o.name, path: `${folder}/${o.name}`, size: o.metadata?.size ?? null, updated_at: o.updated_at ?? o.created_at ?? null,
      }));
    },
    enabled: !!folder,
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (!folder) throw new Error("Missing account details");
      if (file.size > MAX_BYTES) throw new Error("File is larger than 15 MB.");
      const path = `${folder}/${Date.now()}-${file.name.replace(/[^\w.-]/g, "_")}`;
      const { error } = await supabase.storage.from("files").upload(path, file);
      if (error) throw new Error("Couldn't upload the file — try again.");
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my_documents", employeeId] }); toast.success("Document uploaded."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: async (path: string) => {
      const { error } = await supabase.storage.from("files").remove([path]);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my_documents", employeeId] }); toast.success("Document deleted."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const download = async (path: string) => {
    const { data, error } = await supabase.storage.from("files").createSignedUrl(path, 60);
    if (error || !data?.signedUrl) { toast.error("Couldn't open the document."); return; }
    window.open(data.signedUrl, "_blank", "noopener");
  };

  const onSelect = (file: File | null) => {
    if (!file) return;
    setUploading(true);
    upload.mutate(file, { onSettled: () => setUploading(false) });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2"><FileText className="h-4 w-4" /> My documents</CardTitle>
          <CardDescription>Upload personal documents (certificates, signed forms, ID). Only you and your administrators can see them.</CardDescription>
        </CardHeader>
        <CardContent>
          <label className="inline-flex items-center gap-2 h-9 px-3 rounded-md border text-sm cursor-pointer hover:bg-accent">
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Upload document
            <input type="file" accept="image/*,application/pdf,.doc,.docx" className="hidden" disabled={uploading}
              onChange={(e) => { onSelect(e.target.files?.[0] ?? null); e.currentTarget.value = ""; }} />
          </label>
          <p className="text-[11px] text-muted-foreground mt-1">PDF, image or Word document, up to 15 MB.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Uploaded documents</CardTitle></CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : docs.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No documents yet.</p>
          : docs.map((doc) => (
            <div key={doc.path} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{displayName(doc.name)}</p>
                <p className="text-[11px] text-muted-foreground">{fmt(doc.updated_at)}{doc.size != null ? ` · ${prettySize(doc.size)}` : ""}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Download" onClick={() => download(doc.path)}><Download className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" aria-label="Delete" disabled={remove.isPending} onClick={() => remove.mutate(doc.path)}><Trash2 className="h-4 w-4" /></Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
