// Worker design building blocks shared across screens (segmented choice, list rows, form cards).
export function Seg<T extends string>({ options, value, onChange, stacked }: { options: readonly T[]; value: T | null; onChange: (v: T) => void; stacked?: boolean }) {
  const base: React.CSSProperties = { padding: "10px 14px", minHeight: 44, border: "2px solid var(--color-divider)", background: "var(--color-bg)", fontFamily: "var(--font-body)", fontSize: 13, fontWeight: 600, cursor: "pointer", color: "var(--color-text)", textAlign: "left", flex: stacked ? undefined : 1 };
  const on: React.CSSProperties = { ...base, background: "var(--color-text)", color: "var(--color-neutral-100)", borderColor: "var(--color-text)" };
  return (
    <div role="radiogroup" style={stacked ? { display: "flex", flexDirection: "column", gap: 6 } : { display: "flex", gap: 6 }}>
      {options.map((o) => <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => onChange(o)} style={value === o ? on : base}>{o}</button>)}
    </div>
  );
}

/** Title + "+ Add" / "Close" button above a Work-hub list. */
export function ListHead({ title, open, onToggle, openLabel }: { title: string; open?: boolean; onToggle?: () => void; openLabel?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8 }}>
      <span style={{ fontSize: 13, fontWeight: 600 }}>{title}</span>
      {onToggle && <button type="button" className="btn btn-secondary" onClick={onToggle} style={{ minHeight: 40 }}>{open ? "Close" : openLabel}</button>}
    </div>
  );
}

/** Title / sub on the left, a status tag on the right. */
export function TagRow({ title, sub, tag, cls }: { title: React.ReactNode; sub?: React.ReactNode; tag?: string; cls?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0", borderBottom: "1px solid var(--color-neutral-300)", gap: 12 }}>
      <div><div style={{ fontSize: 14, fontWeight: 600 }}>{title}</div>{sub && <div style={{ fontSize: 12, color: "var(--color-neutral-600)", marginTop: 2 }}>{sub}</div>}</div>
      {tag && <span className={`tag ${cls ?? ""}`} style={{ flex: "0 0 auto" }}>{tag}</span>}
    </div>
  );
}

export const smallCaps: React.CSSProperties = { fontSize: 11, letterSpacing: ".12em", textTransform: "uppercase", color: "var(--color-neutral-600)" };
export const emptyText: React.CSSProperties = { fontSize: 13, color: "var(--color-neutral-600)", padding: "18px 0" };

/** Shown when a screen's data couldn't be fetched — never an empty list pretending there's nothing. */
export function LoadError({ what, onRetry, busy }: { what: string; onRetry: () => void; busy?: boolean }) {
  return (
    <div className="card" style={{ marginTop: 12, padding: 16 }}>
      <div className="card-title">Couldn’t load {what}</div>
      <div className="card-meta" style={{ marginTop: 4 }}>Check your connection and try again.</div>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onRetry} style={{ marginTop: 10, minHeight: 44 }}>{busy ? "Trying…" : "Try again"}</button>
    </div>
  );
}
