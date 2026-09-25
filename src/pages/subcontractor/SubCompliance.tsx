import { Fragment, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { DocRow, type Onboarding } from "@/components/entities/OnboardingForm";
import { dbRpc } from "@/integrations/supabase/db";
import { docHealth } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

export default function SubCompliance() {
  const qc = useQueryClient();
  const [renewing, setRenewing] = useState<string | null>(null);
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

  return (
    <SubcontractorShell
      title="Compliance documents"
      description="Kept current for the PRTCAS agreement — reminders at 90, 30 and 7 days before expiry. Renewals are scanned and verified by PRTCAS."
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
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {reqs.map((r) => {
              const doc = ob!.documents.find((d) => d.doc_type === r.doc_type);
              const h = docHealth(doc);
              const open = renewing === r.doc_type;
              return (
                <Fragment key={r.doc_type}>
                  <TableRow>
                    <TableCell className="text-[13px] font-semibold">{r.label}{!r.is_required && <span className="font-normal text-muted-foreground"> · optional</span>}</TableCell>
                    <TableCell className="text-[13px]">{doc?.reference_no ?? "—"}</TableCell>
                    <TableCell className="text-[13px]">
                      {doc?.expires_at ? new Date(`${doc.expires_at}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—"}
                    </TableCell>
                    <TableCell><Tag tone={h.tone}>{h.label}</Tag></TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" className="h-[34px] px-2.5 text-xs" onClick={() => setRenewing(open ? null : r.doc_type)}>
                        {open ? "Close" : doc?.file_path ? "Upload renewal" : "Upload"}
                      </Button>
                    </TableCell>
                  </TableRow>
                  {open && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={5} className="bg-card p-0">
                        <DocRow
                          entityId={ob!.entity.id}
                          req={r}
                          doc={doc}
                          readOnly={false}
                          onDone={() => { setRenewing(null); qc.invalidateQueries({ queryKey: ["my_onboarding"] }); }}
                        />
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
