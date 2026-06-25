import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, FileCheck, ChevronLeft, FileText, Upload } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { QUALIFICATION_LABELS, QualificationType } from "@/hooks/use-employee-qualifications";
import { QualificationStatusBadge } from "@/components/employees/QualificationStatusBadge";
import { dbRpc } from "@/integrations/supabase/db";

interface QRow {
  id: string;
  qualification_type: QualificationType;
  expiry_date: string;
  document_url: string | null;
  is_expired: boolean;
}

const ALLOWED_MIME = ["application/pdf","image/jpeg","image/png","image/heic","image/heif"];
const MAX_FILE = 10 * 1024 * 1024;

export default function MyQualifications() {
  const { session } = useWorkerSession();
  const qc = useQueryClient();
  const [uploadingId, setUploadingId] = useState<string | null>(null);

  const { data: quals, isLoading } = useQuery({
    queryKey: ["worker-mobile-qualifications", session?.token],
    enabled: !!session,
    queryFn: async (): Promise<QRow[]> => {
      const { data, error } = await dbRpc("worker_mobile_list_qualifications",
        { _session_token: session!.token },
      );
      if (error) throw error;
      return (data ?? []) as unknown as QRow[];
    },
  });

  const upload = useMutation({
    mutationFn: async ({ qualId, file }: { qualId: string; file: File }) => {
      if (!session) throw new Error("Not signed in");
      const form = new FormData();
      form.append("session_token", session.token);
      form.append("qualification_id", qualId);
      form.append("file", file);
      const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-qualification-upload`;
      const res = await fetch(url, {
        method: "POST",
        headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string },
        body: form,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Upload failed");
      }
    },
    onSuccess: () => {
      toast.success("Document uploaded");
      qc.invalidateQueries({ queryKey: ["worker-mobile-qualifications"] });
    },
    onError: (e: any) => toast.error(e?.message || "Upload failed"),
    onSettled: () => setUploadingId(null),
  });

  const handleFile = (qualId: string) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE) { toast.error("File too large — max 10MB"); return; }
    if (!ALLOWED_MIME.includes(file.type)) { toast.error("Use PDF, JPG, PNG or HEIC"); return; }
    setUploadingId(qualId);
    upload.mutate({ qualId, file });
  };

  const viewDocument = async (qualId: string) => {
    if (!session) return;
    const url = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-qualification-signed-url`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string,
      },
      body: JSON.stringify({ session_token: session.token, qualification_id: qualId }),
    });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.signed_url) window.open(j.signed_url, "_blank", "noopener");
    else toast.error(j.error || "Could not open document");
  };

  return (
    <div className="p-4 max-w-md mx-auto w-full">
      <header className="py-4 mb-2 flex items-center gap-2">
        <Button variant="ghost" size="icon" asChild className="h-9 w-9">
          <Link to="/m/profile"><ChevronLeft className="h-5 w-5" /></Link>
        </Button>
        <h1 className="text-2xl font-semibold">My qualifications</h1>
      </header>

      {isLoading && (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      )}

      {!isLoading && (quals?.length ?? 0) === 0 && (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          <FileCheck className="h-8 w-8 mx-auto mb-2 opacity-60" />
          No qualifications recorded yet. Your manager will add them, then you can attach documents here.
        </Card>
      )}

      <div className="space-y-3">
        {quals?.map((q) => {
          const isUploading = uploadingId === q.id;
          return (
            <Card key={q.id} className="p-4">
              <div className="flex items-start justify-between mb-3 gap-2">
                <div className="min-w-0">
                  <p className="font-medium truncate">{QUALIFICATION_LABELS[q.qualification_type] ?? q.qualification_type}</p>
                  <p className="text-xs text-muted-foreground">
                    Expires {new Date(q.expiry_date).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" })}
                  </p>
                </div>
                <QualificationStatusBadge expiryDate={q.expiry_date} />
              </div>

              <div className="flex gap-2">
                {q.document_url ? (
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => viewDocument(q.id)}>
                    <FileText className="h-4 w-4 mr-1" /> View
                  </Button>
                ) : null}
                <label className="flex-1">
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/heic,image/heif"
                    capture="environment"
                    className="hidden"
                    onChange={handleFile(q.id)}
                    disabled={isUploading}
                  />
                  <Button asChild size="sm" className="w-full" disabled={isUploading}>
                    <span>
                      {isUploading ? (
                        <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> Uploading…</>
                      ) : (
                        <><Upload className="h-4 w-4 mr-1" /> {q.document_url ? "Replace" : "Upload"}</>
                      )}
                    </span>
                  </Button>
                </label>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
