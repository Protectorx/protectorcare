// The clearance and credentials of the worker on a visit, and how each was checked (s 13D(6)(d)-(f)), for the
// participant, their family, their coordinator and office staff. Status, dates and the checker's name only.
import { useQuery } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { credentialLine, credentialSummary, HOW_CREDENTIALS_ARE_CHECKED, type CredentialRow } from "@/lib/credentials";

export default function WorkerCredentials({ shiftId }: { shiftId: string }) {
  const q = useQuery({
    queryKey: ["worker_credentials", shiftId],
    enabled: !!shiftId,
    queryFn: async () => {
      const { data, error } = await dbRpc<CredentialRow[]>("worker_credentials", { _shift: shiftId });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    retry: false,
  });
  if (q.isError) return <p style={{ marginTop: 8, fontSize: 12, color: "var(--color-neutral-600)" }}>Credentials could not be loaded.</p>;
  if (!q.data || q.data.length === 0) return null;
  const s = credentialSummary(q.data);
  const colour = s.tone === "ok" ? "var(--color-success-700, #1f7a3a)" : s.tone === "warn" ? "var(--color-warning-700, #8a5a00)" : "var(--color-danger-700, #a11a1a)";
  return (
    <details style={{ marginTop: 8, fontSize: 12, lineHeight: 1.5 }}>
      <summary style={{ cursor: "pointer", color: colour }}>Clearance and credentials: {s.text}</summary>
      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
        {q.data.map((r) => <li key={`${r.kind}:${r.code}`}>{credentialLine(r)}</li>)}
      </ul>
      <details style={{ marginTop: 6 }}>
        <summary style={{ cursor: "pointer" }}>How Protector &amp; Care checks credentials</summary>
        <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
          {HOW_CREDENTIALS_ARE_CHECKED.map((t) => <li key={t}>{t}</li>)}
        </ul>
      </details>
    </details>
  );
}
