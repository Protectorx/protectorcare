import { useMemo, useState, useEffect } from "react";
import { Loader2, FileText, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import {
  ALL_QUALIFICATION_TYPES,
  QUALIFICATION_LABELS,
  QualificationType,
  EmployeeQualification,
  useAddEmployeeQualification,
  useQualificationTypeSegments,
} from "@/hooks/use-employee-qualifications";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";
import { dbRpc } from "@/integrations/supabase/db";

const STATE_REQUIRED_TYPES = new Set<QualificationType>([
  "wwcc_nsw","wwvp_act","blue_card_qld","wwcc_vic","wwcc_sa","wwcc_tas","wwcc_nt","wwcc_wa","police_check",
]);
const AU_STATES = ["NSW","VIC","QLD","WA","SA","TAS","ACT","NT"];
const ALLOWED_MIME = ["application/pdf","image/jpeg","image/png","image/heic","image/heif"];
const MAX_FILE = 10 * 1024 * 1024;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  employeeId: string;
  initial?: EmployeeQualification | null;
}

export function QualificationDialog({ open, onOpenChange, employeeId, initial }: Props) {
  const caps = useTenantCapabilities();
  const { tenant } = useAuth();
  const { data: typeSegmentMap = [] } = useQualificationTypeSegments();
  const add = useAddEmployeeQualification(employeeId);

  const [showAll, setShowAll] = useState(false);
  const [type, setType] = useState<QualificationType | "">("");
  const [number, setNumber] = useState("");
  const [state, setState] = useState("");
  const [issueDate, setIssueDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [existingDocPath, setExistingDocPath] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (open) {
      setType(initial?.qualification_type ?? "");
      setNumber(initial?.qualification_number ?? "");
      setState(initial?.issuing_state ?? "");
      setIssueDate(initial?.issue_date ?? "");
      setExpiryDate(initial?.expiry_date ?? "");
      setNotes(initial?.notes ?? "");
      setFile(null);
      setExistingDocPath(initial?.document_url ?? null);
      setPreviewUrl(null);
      if (initial?.document_url) {
        supabase.storage
          .from("qualification-documents")
          .createSignedUrl(initial.document_url, 900)
          .then(({ data }) => setPreviewUrl(data?.signedUrl ?? null));
      }
    }
  }, [open, initial]);

  const tenantSegments = useMemo(() => {
    const segs: string[] = [];
    if (caps.ndis) segs.push("ndis");
    if (caps.agedCare) segs.push("aged_care");
    if (caps.childcare) segs.push("childcare");
    return segs;
  }, [caps]);

  const availableTypes = useMemo<QualificationType[]>(() => {
    if (showAll || typeSegmentMap.length === 0) return ALL_QUALIFICATION_TYPES;
    return ALL_QUALIFICATION_TYPES.filter((t) =>
      typeSegmentMap.some((m) =>
        m.qualification_type === t && (m.segment === "all" || tenantSegments.includes(m.segment))
      )
    );
  }, [showAll, typeSegmentMap, tenantSegments]);

  const stateRequired = type && STATE_REQUIRED_TYPES.has(type as QualificationType);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_FILE) { toast.error("File too large — max 10MB"); return; }
    if (!ALLOWED_MIME.includes(f.type)) { toast.error("Use PDF, JPG, PNG or HEIC"); return; }
    setFile(f);
  };

  const handleSave = async () => {
    if (!type || !expiryDate || !tenant) return;
    if (stateRequired && !state) return;

    try {
      setUploading(true);
      const qualId = await add.mutateAsync({
        qualification_type: type as QualificationType,
        qualification_number: number || null,
        issuing_state: state || null,
        issue_date: issueDate || null,
        expiry_date: expiryDate,
        notes: notes || null,
      });

      // Existing file removed via the trash button
      if (initial?.document_url && !existingDocPath && !file) {
        await supabase.storage.from("qualification-documents").remove([initial.document_url]);
        await dbRpc("set_qualification_document_url", {
          _qualification_id: qualId, _document_url: null,
        });
      }

      // New file selected → upload
      if (file && qualId) {
        const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
        const path = `${tenant.id}/${employeeId}/${qualId}/${Date.now()}-${safeName}`;
        const { error } = await supabase.storage
          .from("qualification-documents")
          .upload(path, file, { contentType: file.type, upsert: false });
        if (error) {
          console.error(error);
          toast.error("Qualification saved, but the document upload failed. Try editing to retry.");
        } else {
          // Remove old file if present
          if (initial?.document_url && initial.document_url !== path) {
            await supabase.storage.from("qualification-documents").remove([initial.document_url]);
          }
          await dbRpc("set_qualification_document_url", {
            _qualification_id: qualId, _document_url: path,
          });
        }
      }

      onOpenChange(false);
    } finally {
      setUploading(false);
    }
  };

  const showExisting = !!existingDocPath && !file;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit qualification" : "Add qualification"}</DialogTitle>
          <DialogDescription>
            Saving replaces any existing qualification of the same type for this employee.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Qualification type</Label>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={showAll} onCheckedChange={setShowAll} id="show-all" />
                <Label htmlFor="show-all" className="text-xs cursor-pointer">Show all types</Label>
              </div>
            </div>
            <Select value={type} onValueChange={(v) => setType(v as QualificationType)}>
              <SelectTrigger><SelectValue placeholder="Select a qualification" /></SelectTrigger>
              <SelectContent>
                {availableTypes.map((t) => (
                  <SelectItem key={t} value={t}>{QUALIFICATION_LABELS[t]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Qualification number</Label>
              <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Optional" />
            </div>
            <div className="space-y-2">
              <Label>Issuing state{stateRequired && " *"}</Label>
              <Select value={state} onValueChange={setState}>
                <SelectTrigger><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  {AU_STATES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Issue date</Label>
              <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Expiry date *</Label>
              <Input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} required />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Notes</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" rows={2} />
          </div>

          <div className="space-y-2">
            <Label>Document (PDF, JPG, PNG, HEIC — max 10MB)</Label>
            {showExisting ? (
              <div className="flex items-center justify-between border rounded-md p-3 bg-muted/30">
                <div className="flex items-center gap-2 text-sm">
                  <FileText className="h-4 w-4" />
                  <span>Existing document attached</span>
                </div>
                <div className="flex gap-2">
                  {previewUrl && (
                    <Button variant="ghost" size="sm" asChild>
                      <a href={previewUrl} target="_blank" rel="noopener noreferrer">View</a>
                    </Button>
                  )}
                  <Button
                    variant="ghost" size="sm"
                    onClick={() => { setExistingDocPath(null); setPreviewUrl(null); }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ) : null}
            <Input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/heic,image/heif"
              onChange={handleFile}
            />
            {file && (
              <p className="text-xs text-muted-foreground">
                Selected: {file.name} ({(file.size / 1024).toFixed(0)} KB)
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleSave} disabled={!type || !expiryDate || (stateRequired && !state) || uploading || add.isPending}>
            {(uploading || add.isPending) && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
