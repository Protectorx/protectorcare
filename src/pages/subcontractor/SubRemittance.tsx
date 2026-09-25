import { useQuery } from "@tanstack/react-query";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";
import { AUD } from "./format";

interface Remittance {
  id: string;
  gross_amount: number;
  platform_fee_amount: number;
  platform_fee_pct: number;
  remittance_amount: number;
  status: string;
  created_at: string;
}

export default function SubRemittance() {
  const { user, tenant } = useAuth();
  // Same source as the /provider-portal overview (shared cache key).
  const portal = useQuery({
    queryKey: ["provider-portal", user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("provider-portal", { body: {} });
      if (error) throw error;
      return data as { remittances?: Remittance[] };
    },
  });
  const rows = portal.data?.remittances ?? [];

  return (
    <SubcontractorShell
      title="Remittance"
      description={`Payments from PRTCAS to ${tenant?.name ?? "you"}. You pay your own workers and expenses.`}
    >
      <SectionState
        loading={portal.isLoading}
        error={portal.error}
        empty={rows.length === 0 ? "No remittances yet. When PRTCAS bills visits you’ve delivered, your share appears here." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Invoice value</TableHead>
              <TableHead>Retained</TableHead>
              <TableHead>Paid to you</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-[13px]">{new Date(r.created_at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}</TableCell>
                <TableCell className="text-[13px] tabular-nums">{AUD(r.gross_amount)}</TableCell>
                <TableCell className="text-[13px] tabular-nums">{AUD(r.platform_fee_amount)} ({Number(r.platform_fee_pct)}%)</TableCell>
                <TableCell className="text-[13px] tabular-nums font-semibold">{AUD(r.remittance_amount)}</TableCell>
                <TableCell><Tag tone={r.status === "paid" ? "neutral" : "outline"}>{r.status === "paid" ? "Paid" : r.status}</Tag></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
