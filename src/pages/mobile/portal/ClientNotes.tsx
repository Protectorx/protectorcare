// Worker design → "Participant care notes" / "Family care notes": each visit's note from the care team.
import { orgToday } from "@/lib/org-date";
import { usePortal } from "@/components/mobile/PortalLayout";
import { usePortalNotes, usePortalHome } from "@/hooks/use-mobile-portal";
import { dayLabel } from "@/lib/mobile-portal";
import { clock12, rangeBare } from "@/lib/worker-shift";
import { LoadFail, Spinner, h1, muted, sub } from "./ui";

export default function ClientNotes() {
  const ctx = usePortal();
  const family = ctx.role === "family";
  const q = usePortalNotes();
  const home = usePortalHome();
  const today = home.data?.today ?? orgToday();
  return (
    <div data-screen-label={family ? "Family care notes" : "Participant care notes"}>
      <div style={h1}>Care notes</div>
      <div style={sub}>{family ? `Every visit note for ${ctx.client?.first_name ?? "them"}, as their nominated family contact.` : "What happened at each visit, written by your care team."}</div>
      {q.isLoading && <Spinner />}
      {q.isError && <LoadFail what="care notes" retry={() => q.refetch()} />}
      <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
        {q.data?.length === 0 && <div style={muted}>{family && !ctx.notes_shared
          ? `Care notes are shared once ${ctx.client?.first_name ?? "they"} has chosen what to share with you.`
          : "No visit notes yet — they appear here after each visit."}</div>}
        {q.data?.map((n) => {
          const times = n.checked_in_at && n.checked_out_at ? `${clock12(n.checked_in_at).replace(/ [AP]M$/, "")} – ${clock12(n.checked_out_at).replace(/ [AP]M$/, "")}` : rangeBare(n.start, n.end);
          const when = [n.date ? dayLabel(n.date, today) : null, times, n.service].filter(Boolean).join(" · ");
          const isNew = Date.now() - new Date(n.created_at).getTime() < 48 * 3600_000;
          return (
            <div key={n.id} className="card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
                <span className="card-kicker">{when}</span>
                {isNew && <span className="tag tag-accent">New</span>}
              </div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>{n.worker ?? "Your care team"}</div>
              <div style={{ fontSize: 13, lineHeight: 1.55, marginTop: 6, color: "var(--color-neutral-800)", whiteSpace: "pre-wrap" }}>{n.text}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
