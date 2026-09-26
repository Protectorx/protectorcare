import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { DocRow, type Onboarding } from "@/components/entities/OnboardingForm";
import { dbRpc } from "@/integrations/supabase/db";
import { docHealth } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

export default function SubCompliance() {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [docType, setDocType] = useState<string>("");
  // Same source as onboarding: the entity, its required document types and what's on file.
  const onboarding = useQuery({
    queryKey: ["my_onboarding"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Onboarding | null>("get_my_onboarding");
      if (error) throw new Error(error.message);
      return data ?? null;
    },
  });
  const ob = onboarding.data;
  const reqs = [...(ob?.requirements ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  const docFor = (t: string) => ob?.documents.find((d) => d.doc_type === t);
  const selected = reqs.find((r) => r.doc_type === docType);

  const startUpload = () => {
    // Default to the document most in need of renewal.
    const due = reqs.find((r) => docHealth(docFor(r.doc_type)).tone === "accent") ?? reqs[0];
    setDocType(due?.doc_type ?? "");
    setUploading(true);
  };

  return (
    <SubcontractorShell
      title="Compliance documents"
      description="Kept current for the PRTCAS agreement — reminders at 90, 30 and 7 days before expiry."
      actions={<Button className="min-h-[42px]" disabled={!ob || reqs.length === 0} onClick={startUpload}>+ Upload renewal</Button>}
    >
      <SectionState
        loading={onboarding.isLoading}
        error={onboarding.error}
        empty={!ob ? "No subcontractor agreement found for your account." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Document</TableHead>
              <TableHead>Detail</TableHead>
              <TableHead>Expiry</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reqs.map((r) => {
              const doc = docFor(r.doc_type);
              const h = docHealth(doc);
              return (
                <TableRow key={r.doc_type}>
                  <TableCell className="text-[13px] font-semibold">{r.label}{!r.is_required && <span className="font-normal text-muted-foreground"> · optional</span>}</TableCell>
                  <TableCell className="text-[13px]">{doc?.reference_no ?? "—"}</TableCell>
                  <TableCell className="text-[13px]">
                    {doc?.expires_at ? new Date(`${doc.expires_at}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—"}
                  </TableCell>
                  <TableCell><Tag tone={h.tone}>{h.label}</Tag></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>

      <Dialog open={uploading} onOpenChange={setUploading}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Upload renewal</DialogTitle>
            <DialogDescription>The new document is filed against your PRTCAS agreement and checked by PRTCAS before it counts as current.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-1.5">
              <Label>Document</Label>
              <Select value={docType} onValueChange={setDocType}>
                <SelectTrigger aria-label="Document"><SelectValue placeholder="Choose a document" /></SelectTrigger>
                <SelectContent>{reqs.map((r) => <SelectItem key={r.doc_type} value={r.doc_type}>{r.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {ob && selected && (
              <DocRow
                key={selected.doc_type}
                entityId={ob.entity.id}
                req={selected}
                doc={docFor(selected.doc_type)}
                readOnly={false}
                onDone={() => { setUploading(false); qc.invalidateQueries({ queryKey: ["my_onboarding"] }); }}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </SubcontractorShell>
  );
}
