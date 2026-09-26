// Worker design → Work hub: Offers, Board, Roster, Timesheets, Unavailability, Leave, Pay slips,
// Expenses — a sideways tab strip over one scrolling panel. ?tab= opens a tab directly.
import { useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { Offers } from "./work/Offers";
import { Board } from "./work/Board";
import { Roster } from "./work/Roster";
import { Timesheets } from "./work/Timesheets";
import { Unavailability } from "./work/Unavailability";
import { Leave } from "./work/Leave";
import { PaySlips } from "./work/PaySlips";
import { Expenses } from "./work/Expenses";

const TABS = [["offers", "Offers"], ["board", "Board"], ["roster", "Roster"], ["timesheets", "Timesheets"], ["unav", "Unavailability"], ["leave", "Leave"], ["pay", "Pay slips"], ["expenses", "Expenses"]] as const;
type WorkTab = (typeof TABS)[number][0];

const wtBase: React.CSSProperties = { padding: "10px 14px", minHeight: 42, background: "none", border: 0, borderBottom: "3px solid transparent", fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, cursor: "pointer", color: "var(--color-neutral-600)", whiteSpace: "nowrap", flex: "0 0 auto" };
const wtOn: React.CSSProperties = { ...wtBase, color: "var(--color-accent-700)", borderBottomColor: "var(--color-accent)" };

export default function Work() {
  const [params, setParams] = useSearchParams();
  const tab: WorkTab = (TABS.find(([k]) => k === params.get("tab"))?.[0] ?? "offers");
  const strip = useRef<HTMLDivElement>(null);

  // Keep the chosen tab in view in the strip.
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [tab]);

  return (
    <div data-screen-label="Work hub" style={{ display: "flex", flexDirection: "column", flex: 1, margin: -20, padding: 20, minHeight: 0 }}>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700 }}>Work</div>
      <div ref={strip} role="tablist" style={{ display: "flex", gap: 2, overflowX: "auto", scrollbarWidth: "none", borderBottom: "2px solid var(--color-divider)", marginTop: 12, flex: "0 0 auto" }}>
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })} style={tab === k ? wtOn : wtBase}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" style={{ flex: 1, overflow: "auto", paddingTop: 16 }}>
        {tab === "offers" ? <Offers /> : tab === "board" ? <Board /> : tab === "roster" ? <Roster /> : tab === "timesheets" ? <Timesheets />
          : tab === "unav" ? <Unavailability /> : tab === "leave" ? <Leave /> : tab === "pay" ? <PaySlips /> : <Expenses />}
      </div>
    </div>
  );
}
