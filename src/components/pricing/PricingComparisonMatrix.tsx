import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

type Cell = boolean | string;

interface Row {
  label: string;
  values: [Cell, Cell, Cell, Cell]; // Starter, Growth, Business, Enterprise
}

interface Section {
  title: string;
  rows: Row[];
}

// Pricing v4 (2026-09-23): per worker, minimum 5, unlimited clients. Multi-Segment is retired.
const TIERS = ["Starter", "Growth", "Business", "Enterprise"] as const;

const SECTIONS: Section[] = [
  {
    title: "Operations",
    rows: [
      { label: "Price per worker / month", values: ["A$7", "A$12", "A$18", "Custom"] },
      { label: "Minimum billable workers", values: ["5", "5", "5", "By contract"] },
      { label: "Active clients / participants", values: ["Unlimited", "Unlimited", "Unlimited", "Unlimited"] },
      { label: "Care segments included", values: ["2", "2", "2", "All"] },
      { label: "Rostering & geofenced check-in", values: [true, true, true, true] },
      { label: "SCHADS payroll automation", values: [true, true, true, true] },
      { label: "Family Portal", values: [true, true, true, true] },
    ],
  },
  {
    title: "Claiming & billing",
    rows: [
      { label: "PRODA B2B (NDIS)", values: [true, true, true, true] },
      { label: "CCS submission (Childcare)", values: [true, true, true, true] },
      { label: "HCP service records (Aged Care)", values: [true, true, true, true] },
      { label: "In-platform claiming, no per-claim fees", values: [true, true, true, true] },
      { label: "Basiq direct debit", values: [true, true, true, true] },
    ],
  },
  {
    title: "Compliance",
    rows: [
      { label: "Worker screening tracking", values: [true, true, true, true] },
      { label: "Rostering hard-block on expired qualifications", values: [true, true, true, true] },
      { label: "Compliance dashboard", values: [false, true, true, true] },
      { label: "Audit trail exports", values: [false, true, true, true] },
      { label: "NQF / QIP (Childcare)", values: [false, true, true, true] },
    ],
  },
  {
    title: "Reporting & AI",
    rows: [
      { label: "Standard dashboards", values: [true, true, true, true] },
      { label: "Advanced reporting", values: [false, true, true, true] },
      { label: "AI assistant (notes, summaries)", values: [false, true, true, true] },
      { label: "Cross-segment unified reporting", values: [false, false, true, true] },
    ],
  },
  {
    title: "Support & infrastructure",
    rows: [
      { label: "Email support", values: [true, true, true, true] },
      { label: "Priority email + chat", values: [false, true, true, true] },
      { label: "Phone support", values: [false, false, false, true] },
      { label: "Dedicated CSM", values: [false, false, false, true] },
      { label: "SSO & SAML", values: [false, false, false, true] },
      { label: "99.9% SLA", values: [false, false, false, true] },
      {
        label: "Migration assistance",
        values: ["$499 add-on", "$499 add-on", "$499 add-on", "Included"],
      },
    ],
  },
];

function CellRender({ value }: { value: Cell }) {
  if (value === true) {
    return <Check className="h-4 w-4 text-primary mx-auto" aria-label="Included" />;
  }
  if (value === false) {
    return <Minus className="h-4 w-4 text-muted-foreground mx-auto" aria-label="Not included" />;
  }
  return <span className="text-sm text-foreground/90 font-medium">{value}</span>;
}

export function PricingComparisonMatrix() {
  return (
    <div className="space-y-10">
      {/* >=768px: full table */}
      <div className="hidden md:block">
        {SECTIONS.map((section) => (
          <div key={section.title} className="mb-8">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground sticky top-16 bg-background py-2 border-b z-10">
              {section.title}
            </h3>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b text-sm text-muted-foreground">
                  <th className="text-left py-3 font-medium w-[40%]">Feature</th>
                  {TIERS.map((t) => (
                    <th key={t} className="text-center py-3 font-medium">
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.rows.map((row, i) => (
                  <tr
                    key={row.label}
                    className={cn("border-b", i % 2 === 1 ? "bg-muted/30" : "")}
                  >
                    <td className="py-3 px-2 text-sm text-foreground/90">{row.label}</td>
                    {row.values.map((v, idx) => (
                      <td key={idx} className="py-3 px-2 text-center align-middle">
                        <CellRender value={v} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      {/* <768px: stacked cards per feature group */}
      <div className="md:hidden space-y-6">
        {SECTIONS.map((section) => (
          <div key={section.title} className="rounded-lg border bg-card">
            <div className="px-4 py-3 border-b bg-muted/40">
              <h3 className="text-sm font-semibold">{section.title}</h3>
            </div>
            <div className="divide-y">
              {section.rows.map((row) => (
                <div key={row.label} className="px-4 py-3">
                  <p className="text-sm font-medium mb-2">{row.label}</p>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {TIERS.map((t, idx) => (
                      <div
                        key={t}
                        className="flex items-center justify-between rounded bg-muted/30 px-2 py-1"
                      >
                        <span className="text-muted-foreground">{t}</span>
                        <CellRender value={row.values[idx]} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}