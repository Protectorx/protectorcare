// Worker design → the coordinator header's "+" (Onboard or import): onboard a participant onto the
// caseload, import participants from another system's CSV export, export the caseload.
// Onboarding and importing also ASSIGN the new participants to the caller, and assignments are a
// manager's decision — so a designated (employee) coordinator only gets "Export caseload data"; the
// server refuses the other two for them as well (onboarding_staff_only).
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { usePortalAction, mcall, type CaseRow } from "@/hooks/use-mobile-portal";
import { caseloadImportRows, downloadText, planTag, portalError, toCsv } from "@/lib/mobile-portal";
import { segStyle } from "./ui";

const FUNDING = ["NDIS", "Support at Home", "CHSP"] as const;
const sheetRow: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "12px 4px", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, color: "var(--color-text)", minHeight: 44 };

export function CoordPlus() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { hasRole } = useAuth();
  // Same rule as is_tenant_staff() on the server.
  const canOnboard = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(false);
  const [name, setName] = useState("");
  const [plan, setPlan] = useState<(typeof FUNDING)[number] | null>(null);
  const onboard = usePortalAction<{ _name: string; _funding: string }, string>("mportal_coord_onboard", {
    onDone: (id) => { setOpen(false); setForm(false); setName(""); setPlan(null); toast("Participant onboarded — added to your caseload"); navigate(`/m/c/case/${id}`); },
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const importRun = async (file: File | undefined) => {
    if (!file) return;
    setOpen(false);
    const parsed = caseloadImportRows(await file.text());
    if (parsed.error) { toast.error(parsed.error); return; }
    setImporting(true);
    try {
      const r = await mcall<{ added: number; skipped: Array<{ name: string; reason: string }> }>("mportal_coord_import", { _rows: parsed.rows });
      const dup = r.skipped.filter((x) => x.reason === "already_exists").length;
      toast(`Import complete — ${r.added} ${r.added === 1 ? "participant" : "participants"} added to your caseload`
        + (r.skipped.length ? ` · ${r.skipped.length} skipped${dup ? ` (${dup} already on record)` : ""}` : ""));
      qc.invalidateQueries({ queryKey: ["mc-caseload"] }); qc.invalidateQueries({ queryKey: ["mc-home"] });
      if (r.added > 0) navigate("/m/c/caseload");
    } catch (e) { toast.error(portalError(e)); } finally { setImporting(false); }
  };
  const exportCaseload = async () => {
    setOpen(false);
    try {
      const rows = await mcall<CaseRow[]>("mportal_coord_caseload");
      downloadText("caseload.csv", toCsv(["Participant", "Plan", "Next visit", "Worker", "Plan ends", "Onboarding"],
        rows.map((r) => [r.name, planTag(r.segment, r.funding), [r.next_date, r.next_start?.slice(0, 5)].filter(Boolean).join(" "), r.next_worker, r.plan_end, r.onboarding ? "pending" : "done"])));
      toast("Caseload exported (CSV)");
    } catch (e) { toast.error(portalError(e)); }
  };
  return (
    <>
      <input ref={fileRef} type="file" accept=".csv,text/csv" hidden aria-label="Participants file (CSV)"
        onChange={(e) => { importRun(e.target.files?.[0]); e.target.value = ""; }} />
      <button type="button" onClick={() => { setOpen(!open); setForm(false); }}
        title={canOnboard ? "Onboard or import" : "Caseload options"} aria-label={canOnboard ? "Onboard or import" : "Caseload options"} aria-expanded={open}
        style={{ background: "none", border: "2px solid var(--color-divider)", color: "var(--color-text)", width: 36, height: 36, display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M12 5v14" /><path d="M5 12h14" /></svg>
      </button>
      {open && (
        <div className="card elev-md" style={{ position: "absolute", top: 52, right: 14, zIndex: 50, width: 280, padding: 14 }}>
          <div className="card-kicker">{canOnboard ? "New" : "Caseload"}</div>
          {form && canOnboard ? (
            <>
              <div className="field" style={{ marginTop: 10 }}><label htmlFor="mc-ob-name">Participant name</label>
                <input id="mc-ob-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" /></div>
              <div style={{ fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)", margin: "10px 0 6px" }}>Funding</div>
              <div role="radiogroup" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {FUNDING.map((f) => <button key={f} type="button" role="radio" aria-checked={plan === f} onClick={() => setPlan(f)} style={segStyle(plan === f)}>{f}</button>)}
              </div>
              <button type="button" className="btn btn-primary btn-block" disabled={onboard.isPending}
                onClick={() => { if (!name.trim()) { toast.error("Enter the participant’s name"); return; } onboard.mutate({ _name: name.trim(), _funding: plan ?? "NDIS" }); }}
                style={{ marginTop: 12, minHeight: 44 }}>{onboard.isPending ? "Onboarding…" : "Onboard participant"}</button>
            </>
          ) : (
            <>
              {canOnboard && <button type="button" onClick={() => setForm(true)} style={sheetRow}>Onboard a new participant</button>}
              {canOnboard && <button type="button" disabled={importing} onClick={() => fileRef.current?.click()} style={sheetRow}>Import from another system</button>}
              <button type="button" onClick={exportCaseload} style={sheetRow}>Export caseload data</button>
              {!canOnboard && (
                <div style={{ fontSize: 12, color: "var(--color-neutral-600)", lineHeight: 1.5, paddingTop: 10 }}>
                  New participants are added to your caseload by a manager.
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
