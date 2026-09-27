import { useState, useRef } from "react";
import { Upload, X, FileText, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

interface FileUploadProps {
  entityType: string;
  entityId: string;
  maxSizeMB?: number;
}

export function FileUpload({ entityType, entityId, maxSizeMB = 10 }: FileUploadProps) {
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const { data: files = [] } = useQuery({
    queryKey: ["file_attachments", entityType, entityId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("file_attachments")
        .select("*")
        .eq("entity_type", entityType)
        .eq("entity_id", entityId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
    enabled: !!tenant && !!entityId,
  });

  const deleteMutation = useMutation({
    mutationFn: async (file: { id: string; file_path: string }) => {
      await supabase.storage.from("files").remove([file.file_path]);
      await migrateMutation("file_attachments", "delete", {}, { id: file.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["file_attachments", entityType, entityId] });
      toast.success("File removed");
    },
    onError: (e) => toast.error(e.message),
  });

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !tenant || !user) return;

    if (file.size > maxSizeMB * 1024 * 1024) {
      toast.error(`File too large (max ${maxSizeMB}MB)`);
      return;
    }

    setUploading(true);
    try {
      const filePath = `${tenant.id}/${entityType}/${entityId}/${Date.now()}-${file.name}`;
      const { error: uploadErr } = await supabase.storage.from("files").upload(filePath, file);
      if (uploadErr) throw uploadErr;
      await insertMutation("file_attachments", {
        tenant_id: tenant.id,
        entity_type: entityType,
        entity_id: entityId,
        file_name: file.name,
        file_path: filePath,
        file_size: file.size,
        mime_type: file.type,
        uploaded_by: user.id,
      });

      queryClient.invalidateQueries({ queryKey: ["file_attachments", entityType, entityId] });
      toast.success("File uploaded");
    } catch (err: any) {
      toast.error(err.message || "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleDownload = async (filePath: string, fileName: string) => {
    const { data, error } = await supabase.storage.from("files").download(filePath);
    if (error) { toast.error("Download failed"); return; }
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatSize = (bytes: number | null) => {
    if (!bytes) return "";
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <input ref={fileInputRef} type="file" className="hidden" onChange={handleUpload} />
        <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
          {uploading ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Upload className="h-4 w-4 mr-1" />}
          {uploading ? "Uploading…" : "Attach File"}
        </Button>
        <span className="text-xs text-muted-foreground">Max {maxSizeMB}MB</span>
      </div>

      {files.length > 0 && (
        <div className="space-y-1">
          {files.map((f: any) => (
            <div key={f.id} className="flex items-center gap-2 text-sm p-2 rounded-md border border-border bg-muted/30 group">
              <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
              <button
                onClick={() => handleDownload(f.file_path, f.file_name)}
                className="truncate text-left hover:underline text-foreground"
              >
                {f.file_name}
              </button>
              <span className="text-xs text-muted-foreground shrink-0">{formatSize(f.file_size)}</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 ml-auto opacity-0 group-hover:opacity-100 transition-opacity"
                onClick={() => deleteMutation.mutate({ id: f.id, file_path: f.file_path })}
              >
                <X className="h-3 w-3" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
