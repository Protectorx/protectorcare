// Display helpers shared by the subcontractor workspace sections.
export const AUD = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));

export const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "—");
