// Worker design → Profile: the employee file (details, payment summaries, bank & super, emergency
// contacts, qualifications with upload, other documents) and security (PIN, fingerprint, sign out).
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { usePaySettings, useSetVoluntarySuper } from "@/hooks/use-worker-mobile";
import { usePaymentSummaries, useWorkerProfile, type ProfileQual } from "@/hooks/use-worker-profile";
import { biometricEnrolled, disableBiometric, enrolBiometric, platformAuthenticatorAvailable } from "@/lib/biometric-unlock";
import { complianceSummary, employmentLabel, fyLabel, qualLabel, qualRow, suburbOf } from "@/lib/worker-profile";
import { money } from "@/lib/worker-work";
import { SUPER_OPTIONS } from "@/lib/worker-mobile";
import { BankForm, SuperForm } from "@/components/mobile/BankSuperForms";
import { smallCaps, LoadError } from "@/components/mobile/ds";

type Section = "details" | "summaries" | "bank" | "emergency" | "quals" | "docs";
const MENU: Array<[Section, string]> = [["details", "My details"], ["summaries", "Payment summaries"], ["bank", "Bank & super"], ["emergency", "Emergency contacts"], ["quals", "Qualifications"], ["docs", "Other documents"]];
const TITLES: Record<Section, string> = { details: "My details", summaries: "Payment summaries", bank: "Bank & super", emergency: "Emergency contacts", quals: "Qualifications", docs: "Other documents" };
const NOTES: Partial<Record<Section, string>> = {
  details: "To change legal name or bank-verified details, contact People & Culture.",
  summaries: "Income statements are finalised through the ATO — this is a read-only summary.",
  bank: "Changes to bank or super details go to your manager for approval and take effect from the next pay run.",
  quals: "Upload renewals from your phone — your coordinator is notified automatically.",
};
const ALLOWED = ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/heif", "image/webp"];

const rowBtn: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", padding: "13px 0", background: "none", border: 0, borderBottom: "1px solid var(--color-neutral-300)", cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)" };
const Chevron = ({ style }: { style?: React.CSSProperties }) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={style}><path d="m9 18 6-6-6-6" /></svg>;
const dmy = (iso: string | null | undefined) => (iso ? format(parseISO(iso), "d MMM yyyy") : "—");

type Row = { k: string; v: string; tag?: string; cls?: string };

export default function Profile() {
  const { session, signOut } = useWorkerSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: p, isLoading, isError, refetch, isFetching } = useWorkerProfile();
  const [params] = useSearchParams();
  const [sec, setSec] = useState<Section | null>(() => (MENU.find(([k]) => k === params.get("sec"))?.[0] ?? null));
  const summaries = usePaymentSummaries(sec === "summaries");
  const pay = usePaySettings();
  const setSuper = useSetVoluntarySuper();
  const [watchOpen, setWatchOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<"bank" | "super" | null>(null);
  const [bioOk, setBioOk] = useState<boolean | null>(null);
  const [bioOn, setBioOn] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<string | null>(null);

  useEffect(() => { void platformAuthenticatorAvailable().then(setBioOk); }, []);
  useEffect(() => { if (session) setBioOn(biometricEnrolled(session.employee_id)); }, [session]);

  const upload = useMutation({
    mutationFn: async ({ qualId, f }: { qualId: string; f: File }) => {
      const form = new FormData();
      form.append("session_token", session!.token);
      form.append("qualification_id", qualId);
      form.append("file", f);
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/worker-mobile-qualification-upload`, {
        // The function is JWT-verified at the gateway: the anon key goes as the bearer; the worker session token is in the form.
        method: "POST", headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string, authorization: `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string}` }, body: form,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Upload failed");
      return j as { ai_read: { expiry_date?: string | null } | null };
    },
    onMutate: () => { toast("Uploading and reading the document…"); },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["wm-profile"] });
      qc.invalidateQueries({ queryKey: ["wm-alerts"] });
      toast(r.ai_read?.expiry_date
        ? `Filed to your record — read expiry ${dmy(r.ai_read.expiry_date)}. Your manager ticks it off.`
        : "Filed to your record — your manager checks the details.");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (isError) return <LoadError what="your profile" onRetry={() => refetch()} busy={isFetching} />;
  if (isLoading || !p) return <div style={{ display: "flex", justifyContent: "center", padding: 32 }}><Loader2 className="h-6 w-6 animate-spin" /></div>;

  const comp = complianceSummary(p.qualifications);

  const startUpload = (q?: ProfileQual) => {
    if (!q && p.qualifications.length > 1) { setPicking(true); return; }
    const pick = q ?? p.qualifications[0];
    if (!pick) { toast("Your manager adds the qualifications you need — none are on your file yet."); return; }
    target.current = pick.id; setPicking(false); file.current?.click();
  };
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f || !target.current) return;
    if (f.size > 10 * 1024 * 1024) { toast.error("File too large — max 10MB"); return; }
    if (!ALLOWED.includes(f.type)) { toast.error("Use a PDF or a photo (JPG, PNG, HEIC)"); return; }
    upload.mutate({ qualId: target.current, f });
  };

  const pending = new Set(pay.data?.pending_changes ?? []);
  const rows: Row[] = sec === "details" ? [
    { k: "Full name", v: p.full_name ?? "—" }, { k: "Date of birth", v: dmy(p.date_of_birth) }, { k: "Phone", v: p.phone ?? "—" },
    { k: "Email", v: p.email ?? "—" }, { k: "Address", v: p.address ?? "—" }, { k: "Employment", v: employmentLabel(p) },
  ] : sec === "summaries" ? (summaries.data ?? []).map((s) => ({
    k: s.current_year ? `YTD (${fyLabel(s.fy_start)})` : `${fyLabel(s.fy_start)} income statement`,
    v: s.runs ? `${money(s.gross)} gross · ${money(s.tax)} tax` : "No pay in this year",
  })) : sec === "bank" ? [
    { k: "Account", v: p.bank_bsb || p.bank_mask ? `BSB ${p.bank_bsb ?? "—"} · ${p.bank_mask ?? "—"}` : "Not on file", ...(pending.has("bank") ? { tag: "Change pending", cls: "tag-outline" } : {}) },
    { k: "Split", v: "100% of net pay" },
    { k: "Super fund", v: p.super_fund ?? "Employer’s default fund", ...(pending.has("super") ? { tag: "Change pending", cls: "tag-outline" } : {}) },
    { k: "USI", v: p.super_usi_mask ?? "—" }, { k: "Member no.", v: p.super_member_mask ?? "—" },
    { k: "Employer contribution", v: `${(p.employer_super * 100).toFixed(1)}%` },
  ] : sec === "emergency" ? (p.emergency.name
    ? [{ k: p.emergency.name, v: [p.emergency.relationship, p.emergency.phone].filter(Boolean).join(" · ") || "—" }]
    : [{ k: "No emergency contact", v: "Ask your manager to add one" }])
    : sec === "quals" ? p.qualifications.flatMap((q) => {
      const r = qualRow(q);
      const out: Row[] = [{ k: qualLabel(q.type), v: r.v, tag: r.tag, cls: r.cls }];
      if (q.ai_read) out.push({ k: "↳ AI read from upload", v: q.ai_read.expiry_date ? `expires ${dmy(q.ai_read.expiry_date)}` : "no expiry found", tag: q.verified ? "Verified" : "Awaiting manager check", cls: q.verified ? "tag-neutral" : "tag-outline" });
      return out;
    })
    : sec === "docs" ? p.documents.map((d) => ({ k: d.name, v: d.expiry_date ? `to ${dmy(d.expiry_date)}` : d.issued_date ? `issued ${dmy(d.issued_date)}` : d.status ?? "On file" }))
    : [];

  if (sec) {
    const canUpload = sec === "quals";
    return (
      <div data-screen-label="Profile">
        <button type="button" className="btn btn-ghost" onClick={() => { setSec(null); setEditing(null); setPicking(false); }} style={{ minHeight: 40, marginBottom: 10 }}>← Employee file</button>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, fontWeight: 700 }}>{TITLES[sec]}</div>
          {canUpload && (
            <button type="button" className="btn btn-secondary" disabled={upload.isPending} onClick={() => startUpload()} style={{ minHeight: 40, flex: "0 0 auto", display: "inline-flex", gap: 6, alignItems: "center" }}>
              {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14" /><path d="M5 12h14" /></svg>}Upload
            </button>
          )}
        </div>
        <input ref={file} type="file" accept={ALLOWED.join(",")} onChange={onFile} style={{ display: "none" }} />
        {canUpload && (
          <>
            <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 4 }}>Upload renewals for expiring or expired documents — AI reads the dates and files them to your employee record. Your manager ticks off the details.</div>
            <div style={{ border: "2px solid var(--color-divider)", background: "var(--color-neutral-100)", marginTop: 10 }}>
              <button type="button" onClick={() => setWatchOpen(!watchOpen)} aria-expanded={watchOpen} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, width: "100%", padding: "10px 12px", background: "none", border: 0, cursor: "pointer", minHeight: 44, fontFamily: "var(--font-body)", color: "var(--color-text)", textAlign: "left" }}>
                <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "0 0 auto" }}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></svg>
                  <strong style={{ fontSize: 12 }}>AI document watch is on.</strong>
                </span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "0 0 auto", transform: watchOpen ? "rotate(180deg)" : "none", transition: "transform .2s", color: "var(--color-neutral-600)" }}><path d="m6 9 6 6 6-6" /></svg>
              </button>
              {watchOpen && <div style={{ fontSize: 12, lineHeight: 1.5, color: "var(--color-neutral-700)", padding: "0 12px 10px 38px" }}>Each upload is read for its dates and filed to your record. Reminders come at 90, 30 and 7 days before expiry. For audit purposes, a manager ticks off the details for correctness.</div>}
            </div>
            {picking && (
              <div className="card" style={{ padding: 14, marginTop: 12 }}>
                <div className="card-kicker">Which document is this?</div>
                {p.qualifications.map((q) => {
                  const r = qualRow(q);
                  return (
                    <button key={q.id} type="button" onClick={() => startUpload(q)} style={rowBtn}>
                      <span style={{ fontSize: 14, fontWeight: 600 }}>{qualLabel(q.type)}</span><span className={`tag ${r.cls}`}>{r.tag}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
        <div style={{ marginTop: 12 }}>
          {sec === "summaries" && summaries.isLoading && <div style={{ display: "flex", justifyContent: "center", padding: 16 }}><Loader2 className="h-5 w-5 animate-spin" /></div>}
          {rows.length === 0 && !summaries.isLoading && <div style={{ fontSize: 13, color: "var(--color-neutral-600)", padding: "11px 0" }}>Nothing on file yet.</div>}
          {rows.map((r, i) => (
            <div key={`${r.k}-${i}`} style={{ display: "flex", justifyContent: "space-between", gap: 16, padding: "11px 0", borderBottom: "1px solid var(--color-neutral-300)", fontSize: 13 }}>
              <span style={{ color: "var(--color-neutral-600)" }}>{r.k}</span>
              <span style={{ textAlign: "right", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 8, justifyContent: "flex-end", flexWrap: "wrap", minWidth: 0, flex: "0 1 auto" }}>{r.v}{r.tag && <span className={`tag ${r.cls}`}>{r.tag}</span>}</span>
            </div>
          ))}
        </div>
        {sec === "bank" && (
          <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 16, paddingTop: 12 }}>
            <div style={{ ...smallCaps, marginBottom: 4 }}>Extra super contribution</div>
            <div style={{ fontSize: 12, color: "var(--color-neutral-700)", lineHeight: 1.5, marginBottom: 10 }}>Contribute extra from your pay, on top of the {(p.employer_super * 100).toFixed(0)}% employer contribution. Payroll picks it up automatically from the next payable run.</div>
            <div role="radiogroup" style={{ display: "flex", gap: 6 }}>
              {SUPER_OPTIONS.map((pct) => {
                const on = (pay.data?.voluntary_super_pct ?? p.voluntary_super_pct) === pct;
                return (
                  <button key={pct} type="button" role="radio" aria-checked={on} disabled={setSuper.isPending} onClick={() => setSuper.mutate(pct)}
                    style={{ padding: "10px 12px", minHeight: 44, border: `2px solid ${on ? "var(--color-text)" : "var(--color-divider)"}`, background: on ? "var(--color-text)" : "var(--color-bg)", fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, cursor: "pointer", color: on ? "var(--color-neutral-100)" : "var(--color-text)", flex: 1, textAlign: "left" }}>
                    {pct ? `+${pct}%` : "None"}
                  </button>
                );
              })}
            </div>
            {(pay.data?.voluntary_super_pct ?? p.voluntary_super_pct) > 0 && (
              <div style={{ marginTop: 10 }}><span className="tag tag-accent">+{pay.data?.voluntary_super_pct ?? p.voluntary_super_pct}% of gross{p.super_fund ? ` to ${p.super_fund}` : ""}</span><span style={{ fontSize: 11, color: "var(--color-neutral-600)", marginLeft: 8 }}>Applies from the next payroll run</span></div>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(editing === "bank" ? null : "bank")} style={{ minHeight: 40, flex: 1 }}>{editing === "bank" ? "Close" : "Change bank"}</button>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(editing === "super" ? null : "super")} style={{ minHeight: 40, flex: 1 }}>{editing === "super" ? "Close" : "Change super"}</button>
            </div>
            {editing === "bank" && <div style={{ marginTop: 12 }}><BankForm onDone={() => setEditing(null)} /></div>}
            {editing === "super" && <div style={{ marginTop: 12 }}><SuperForm onDone={() => setEditing(null)} /></div>}
          </div>
        )}
        {NOTES[sec] && <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 12, lineHeight: 1.5 }}>{NOTES[sec]}</div>}
      </div>
    );
  }

  const toggleBio = async () => {
    if (!session) return;
    if (bioOn) { disableBiometric(); setBioOn(false); toast("Fingerprint unlock turned off"); return; }
    try { await enrolBiometric(session.employee_id, p.full_name ?? "Worker"); setBioOn(true); toast("Fingerprint unlock enabled"); }
    catch { toast.error("Fingerprint setup didn’t finish."); }
  };
  const sub = [p.job_position ?? "Support Worker", suburbOf(p.address)].filter(Boolean).join(" · ");

  return (
    <div data-screen-label="Profile">
      <div style={{ fontFamily: "var(--font-heading)", fontSize: 28, fontWeight: 700 }}>{p.full_name ?? "Your profile"}</div>
      <div style={{ fontSize: 13, color: "var(--color-neutral-700)", marginTop: 4 }}>{sub}</div>
      {(p.programs.length > 0 || p.schads) && (
        <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
          {p.programs.map((g) => <span key={g} className="tag tag-neutral">{g}</span>)}
          {p.schads && <span className="tag tag-outline">{p.schads}</span>}
        </div>
      )}
      <button type="button" onClick={() => setSec("quals")} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, width: "100%", marginTop: 16, padding: "12px 14px", border: "2px solid var(--color-divider)", borderLeft: "4px solid var(--color-accent)", background: "var(--color-bg)", cursor: "pointer", fontFamily: "var(--font-body)", color: "var(--color-text)", minHeight: 44 }}>
        <div style={{ textAlign: "left" }}>
          <div style={smallCaps}>My compliance</div>
          <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>{comp.line}</div>
          {comp.next && <div style={{ fontSize: 11, color: "var(--color-accent-700)", fontWeight: 600, marginTop: 2 }}>{comp.next}</div>}
        </div>
        <Chevron style={{ flex: "0 0 auto" }} />
      </button>
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 16, paddingTop: 6 }}>
        <div style={{ ...smallCaps, margin: "8px 0 4px" }}>Employee file</div>
        {MENU.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setSec(id)} style={rowBtn}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>{label}</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flex: "0 0 auto" }}>
              {id === "quals" && comp.expiring > 0 && <span className="tag tag-accent">{comp.expiring} expiring</span>}
              <Chevron />
            </span>
          </button>
        ))}
      </div>
      <button type="button" onClick={() => navigate("/m/help")} style={{ ...rowBtn, marginTop: 12, borderTop: "2px solid var(--color-divider)" }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>Help &amp; how-to</span>
        <Chevron style={{ flex: "0 0 auto" }} />
      </button>
      <div style={{ borderTop: "2px solid var(--color-divider)", marginTop: 20, paddingTop: 12 }}>
        <div style={{ ...smallCaps, marginBottom: 6 }}>Security</div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0" }}>
          <span style={{ fontSize: 14 }}>App PIN</span><span className="tag tag-neutral">Set ····</span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--color-neutral-300)" }}>
          <span style={{ fontSize: 14 }}>Fingerprint unlock</span>
          {bioOk === false ? <span className="tag tag-outline">Not available on this phone</span> : (
            <button type="button" onClick={toggleBio} aria-pressed={bioOn} style={{ border: "2px solid var(--color-text)", background: bioOn ? "var(--color-text)" : "var(--color-bg)", color: bioOn ? "var(--color-neutral-100)" : "var(--color-text)", padding: "8px 18px", minHeight: 40, fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>{bioOn ? "On" : "Off"}</button>
          )}
        </div>
        <button type="button" className="btn btn-secondary btn-block" onClick={() => { signOut(); navigate("/m/login", { replace: true }); }} style={{ marginTop: 14, minHeight: 44 }}>Sign out</button>
      </div>
    </div>
  );
}
