// Whether a banning order is in force against the worker on a visit, under each of the three Acts (s 13D(5)-(6)),
// for the participant, their family, their coordinator and office staff. Status and dates only.
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { banningCheckLine, banningSummary, type BanningCheckRow } from "@/lib/banning-orders";

export default function WorkerBanningChecks({ shiftId }: { shiftId: string }) {
  const q = useQuery({
    queryKey: ["worker_banning_order_checks", shiftId],
    enabled: !!shiftId,
    queryFn: async () => {
      const { data, error } = await dbRpc<BanningCheckRow[]>("worker_banning_order_checks", { _shift: shiftId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    retry: false,
  });
  if (q.isError) return <p style={{ marginTop: 8, fontSize: 12, color: "var(--color-neutral-600)" }}>Banning order checks could not be loaded.</p>;
  if (!q.data || q.data.length === 0) return null;
  const s = banningSummary(q.data);
  const colour = s.tone === "ok" ? "var(--color-success-700, #1f7a3a)" : s.tone === "warn" ? "var(--color-warning-700, #8a5a00)" : "var(--color-danger-700, #a11a1a)";
  return (
    <details style={{ marginTop: 8, fontSize: 12, lineHeight: 1.5 }}>
      <summary style={{ cursor: "pointer", color: colour }}>Banning orders: {s.text}</summary>
      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
        {q.data.map((r) => <li key={r.register}>{banningCheckLine(r)}</li>)}
      </ul>
    </details>
  );
}
