// What the worker must know about the client before and during the shift: allergies, staff alerts, restrictive
// practices, conditions, needs and the contact preference, most serious first (worker_mobile_get_shift 'alerts').
import type { ClientAlertItem } from "@/lib/contact-preference";

const LEVEL_TEXT: Record<ClientAlertItem["level"], string> = { critical: "Critical", warning: "Warning", info: "Information" };
const TAG_CLASS: Record<ClientAlertItem["level"], string> = { critical: "tag-accent", warning: "tag-outline", info: "tag-neutral" };

export function ShiftAlerts({ alerts, first, compact }: { alerts: ClientAlertItem[] | null | undefined; first?: string | null; compact?: boolean }) {
  const list = alerts ?? [];
  if (!list.length) return null;
  const critical = list.filter((a) => a.level === "critical").length;
  return (
    <section className="card" data-testid="shift-alerts" aria-label={`Alerts for ${first ?? "the client"}`} style={{ padding: "12px 14px" }}>
      <div className="card-kicker">
        Know before you start{critical ? ` · ${critical} critical` : ""}
      </div>
      <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
        {list.map((a, i) => (
          <li key={`${a.kind}-${a.title}-${i}`} data-level={a.level}
            style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: compact ? "6px 0" : "8px 0", borderTop: i ? "1px solid var(--color-neutral-300)" : "none" }}>
            <span className={`tag ${TAG_CLASS[a.level]}`} style={{ flex: "0 0 auto", minWidth: 72, justifyContent: "center" }}>
              <span className="sr-only">{LEVEL_TEXT[a.level]}: </span>{a.label}
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: a.level === "info" ? 500 : 700, lineHeight: 1.35 }}>{a.title}</div>
              {a.detail && <div style={{ fontSize: 13, lineHeight: 1.45, color: "var(--color-neutral-800)", marginTop: 2 }}>{a.detail}</div>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
