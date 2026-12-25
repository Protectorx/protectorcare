// The report builder's rules (Q24): which filter operators a column type takes, what a filter value must look like,
// what a failed query means for the person running the report, and how grouped figures are computed.

export type ColumnType = "text" | "number" | "date";
export type AggType = "none" | "count" | "sum" | "avg";
export interface FilterDef { column: string; operator: string; value: string }

/** The operators each column type takes. "Contains" (ilike) is text only: on a number or a date the database refuses
 *  it (42883, operator does not exist), which the builder used to show as an empty result. */
export const OPERATORS: Record<ColumnType, { value: string; label: string }[]> = {
  text: [
    { value: "eq", label: "Equals" },
    { value: "neq", label: "Not Equal" },
    { value: "ilike", label: "Contains" },
  ],
  number: [
    { value: "eq", label: "Equals" },
    { value: "neq", label: "Not Equal" },
    { value: "gt", label: "Greater" },
    { value: "lt", label: "Less" },
  ],
  date: [
    { value: "eq", label: "On" },
    { value: "neq", label: "Not on" },
    { value: "gt", label: "After" },
    { value: "lt", label: "Before" },
  ],
};

export function operatorAllowed(type: ColumnType, operator: string): boolean {
  return OPERATORS[type].some((o) => o.value === operator);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Why a filter cannot run as it stands, or null. An empty value is no filter (it is skipped). */
export function filterProblem(type: ColumnType, label: string, f: FilterDef): string | null {
  if (!operatorAllowed(type, f.operator)) {
    const allowed = OPERATORS[type].map((o) => o.label).join(", ");
    return `${label} is a ${type} column: use ${allowed}.`;
  }
  const v = f.value.trim();
  if (v === "") return null;
  if (type === "number" && !Number.isFinite(Number(v))) return `${label} is a number: enter a number, such as 3 or 2.5.`;
  if (type === "date" && (!DATE_RE.test(v) || Number.isNaN(Date.parse(v)))) return `${label} is a date: enter it as YYYY-MM-DD.`;
  return null;
}

/** What a failed report query means, in words the person running it can act on. */
export function describeReportError(error: { code?: string; message?: string } | null | undefined): string {
  const code = error?.code ?? "";
  const message = error?.message ?? "unknown error";
  if (code === "42883") return `A filter does not apply to its column's type (${message}). Choose another operator.`;
  if (code === "22P02" || code === "22007" || code === "22008" || code === "22003") {
    return `A filter value does not fit its column (${message}). Check the values.`;
  }
  if (code === "42703" || code === "PGRST204" || code === "PGRST200") {
    return `This data source has no such column (${message}). Choose other columns.`;
  }
  if (code === "42501") return `You are not allowed to read this data source (${message}).`;
  return `The report could not be run: ${message}`;
}

/** One request's worth of rows, and the most a grouped report reads (in pages) before it says it was cut. */
export const REPORT_PAGE = 1000;
export const REPORT_MAX_ROWS = 20_000;
/** The rows a plain (ungrouped) report shows. */
export const REPORT_SHOW_ROWS = 100;

/**
 * The columns a grouped report reads (and sorts by, so a page boundary cannot change the figures), or null when the
 * report is not grouped. Count needs only the group: it has no Column picker and counts rows (Q46: it used to need a
 * column too, so Group By with Count ran as a plain list). Sum and Average need the group and their column.
 */
export function groupedColumns(group: string, aggType: AggType, aggColumn: string): string[] | null {
  if (!group || aggType === "none") return null;
  if (aggType === "count") return [group];
  return aggColumn ? [...new Set([group, aggColumn])] : null;
}

/** Why a grouped Sum or Average cannot run as it stands (no number column chosen), or null. */
export function aggregateProblem(group: string, aggType: AggType, aggColumn: string, numberColumns: string[]): string | null {
  if (!group || (aggType !== "sum" && aggType !== "avg")) return null;
  if (numberColumns.includes(aggColumn)) return null;
  if (numberColumns.length === 0) return "This data source has no number column to add up or average: use Count.";
  return aggType === "sum" ? "Choose the column to add up." : "Choose the column to average.";
}

/** Grouped figures over the rows given: one entry a group, with its number of rows, or the sum or average of the
 *  column (Count needs no column). */
export function aggregateRows(
  rows: Record<string, unknown>[],
  groupBy: string,
  aggType: Exclude<AggType, "none">,
  aggColumn = "",
): Record<string, string | number>[] {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const key = String(row[groupBy] ?? "Unknown");
    const values = groups.get(key) ?? [];
    values.push(aggType === "count" ? 1 : Number(row[aggColumn]) || 0);
    groups.set(key, values);
  }
  return [...groups.entries()].map(([group, values]) => {
    const sum = values.reduce((a, b) => a + b, 0);
    const result = aggType === "count" ? values.length : aggType === "sum" ? sum : sum / values.length;
    return { group, [aggType]: Math.round(result * 100) / 100 };
  });
}
