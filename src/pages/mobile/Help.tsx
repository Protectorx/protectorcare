// Worker app → Profile → Help & how-to. The same curated guide library as the desktop help
// assistant, filtered to the phone app's own guides. Search is local (no AI, no network): the worker
// app signs in with a PIN session, not a Supabase login, so it has no AI or feedback channel.
import { useState } from "react";
import { Link } from "react-router-dom";
import { guidesFor, searchGuides } from "@/lib/help/search";
import type { HelpGuide } from "@/lib/help/guides";
import { smallCaps, emptyText } from "@/components/mobile/ds";

const MOBILE_GUIDES = guidesFor({ roles: ["employee"], enabledModules: [], surface: "mobile" });

export default function MobileHelp() {
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const list: HelpGuide[] = q.trim() ? searchGuides(q, MOBILE_GUIDES, 10).map((m) => m.guide) : MOBILE_GUIDES;

  return (
    <div data-screen-label="Help">
      <Link to="/m/profile" className="btn btn-ghost" style={{ minHeight: 40, marginBottom: 10, display: "inline-flex", alignItems: "center" }}>← Profile</Link>
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 24, fontWeight: 700 }}>Help & how-to</div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 }}>Step-by-step guides for the worker app.</div>
      <div className="field" style={{ marginTop: 14 }}>
        <label htmlFor="m-help-q">Search the guides</label>
        <input id="m-help-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. change bank details" autoComplete="off" />
      </div>
      <div style={{ ...smallCaps, margin: "16px 0 4px" }}>{q.trim() ? "Matching guides" : "All guides"}</div>
      {list.length === 0 && <div style={emptyText}>No guide matches those words. Try different words, or ask your manager.</div>}
      {list.map((g) => {
        const open = openId === g.id;
        return (
          <div key={g.id} style={{ borderBottom: "1px solid var(--color-neutral-300)" }}>
            <button type="button" onClick={() => setOpenId(open ? null : g.id)} aria-expanded={open}
              style={{ display: "block", width: "100%", textAlign: "left", padding: "12px 0", minHeight: 44, background: "none", border: 0, cursor: "pointer", fontFamily: "var(--font-body)", color: "var(--color-text)" }}>
              <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{g.title}</span>
              <span style={{ display: "block", fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{g.summary}</span>
            </button>
            {open && (
              <div style={{ paddingBottom: 12 }}>
                <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.55 }}>
                  {g.steps.map((s, i) => (
                    <li key={i} style={{ marginBottom: 6 }}>
                      {s.text}
                      {s.route && <> <Link to={s.route} style={{ fontWeight: 600, whiteSpace: "nowrap" }}>Take me there</Link></>}
                    </li>
                  ))}
                </ol>
                {g.notes?.map((n, i) => <div key={i} style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 6, lineHeight: 1.5 }}>{n}</div>)}
                <Link to={g.route} className="btn btn-secondary btn-block" style={{ marginTop: 10, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center" }}>Take me there</Link>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
