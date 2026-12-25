// Worker design → "Coordinator caseload": participants sorted by next visit.
import { orgToday } from "@/lib/org-date";
import { useNavigate } from "react-router-dom";
import { useCaseload, useCoordHome } from "@/hooks/use-mobile-portal";
import { dayLabel, longDay, planTag } from "@/lib/mobile-portal";
import { t12bare } from "@/lib/worker-shift";
import { LoadFail, Spinner, h1, muted, rowBtn, sub } from "./ui";

export default function CoordCaseload() {
  const navigate = useNavigate();
  const q = useCaseload();
  const home = useCoordHome();
  const today = home.data?.today ?? orgToday();
  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <LoadFail what="your caseload" retry={() => q.refetch()} />;
  return (
    <div data-screen-label="Coordinator caseload">
      <div style={h1}>Caseload</div>
      <div style={sub}>{q.data.length} {q.data.length === 1 ? "participant" : "participants"} · sorted by next visit</div>
      <div style={{ marginTop: 14 }}>
        {q.data.length === 0 && <div style={muted}>No participants are assigned to you yet.</div>}
        {q.data.map((p) => {
          const meta = p.onboarding && !p.next_date
            ? "Onboarding — service agreement & consents pending"
            : [p.next_date ? `Next: ${dayLabel(p.next_date, today).replace(/^Today$/, "today")} ${t12bare(p.next_start)} · ${p.next_worker ?? "worker being matched"}` : "No visits booked",
               p.plan_end ? `plan review ${longDay(p.plan_end)}` : null].filter(Boolean).join(" · ");
          return (
            <button key={p.id} type="button" onClick={() => navigate(`/m/c/case/${p.id}`)} style={{ ...rowBtn, gap: 10 }}>
              <div style={{ textAlign: "left", minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}><span style={{ fontSize: 14, fontWeight: 700 }}>{p.name}</span>{p.has_update && <span className="tag tag-accent">Update to review</span>}</div>
                <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 3 }}>{meta}</div>
              </div>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flex: "0 0 auto" }}>
                <span className="tag tag-neutral">{planTag(p.segment, p.funding)}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
