// The participant's (or a full-access family member's) coming video calls (P11): visits and appointments with a telehealth link in
// the next fortnight, from mportal_telehealth_links. Shows nothing when there are none.
import { useQuery } from "@tanstack/react-query";
import { mcall } from "@/hooks/use-mobile-portal";
import { isTelehealthUrl, telehealthHost } from "@/lib/calendar-feed";

export type TelehealthLink = { kind: "visit" | "appointment"; id: string; starts_at: string; ends_at: string; url: string; with: string | null };

const at = (iso: string) =>
  new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function TelehealthLinks() {
  const { data = [] } = useQuery({
    queryKey: ["mp-telehealth"],
    queryFn: () => mcall<TelehealthLink[]>("mportal_telehealth_links"),
    refetchInterval: 60_000,
  });
  const links = data.filter((l) => isTelehealthUrl(l.url));
  if (links.length === 0) return null;
  return (
    <section aria-label="Video calls" className="card" style={{ marginTop: 14, padding: 14 }}>
      <div className="card-kicker">Video calls</div>
      <ul style={{ listStyle: "none", padding: 0, margin: "6px 0 0" }}>
        {links.map((l) => (
          <li key={`${l.kind}-${l.id}`} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 0" }}>
            <span>
              {at(l.starts_at)}
              {l.with ? ` · ${l.kind === "visit" ? "with " : ""}${l.with}` : ""}
            </span>
            <a href={l.url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
              Join <span style={{ fontWeight: 400, fontSize: 12 }}>({telehealthHost(l.url)})</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
