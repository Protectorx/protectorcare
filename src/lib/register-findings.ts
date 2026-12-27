// What a worker's register checks found, for the roster (Q22). A banning order in force is refused by the database
// (20261224112800: offers, rostering, starts and check-ins); this says why, where staff roster. Any other record found
// (a compliance notice, an enforceable undertaking, a suspension, or a banning order no longer in force) is a warning
// only: staff can still roster (owner, 24 December 2026).
import { actionTypeLabel, currentChecks, type RegisterCheck } from "@/lib/register-checks";
import { registerAct, type BanningRegister } from "@/lib/banning-orders";
import type { RosterFlag } from "@/lib/roster";

export interface RegisterFinding {
  register: BanningRegister;
  checkedOn: string;
  actions: string[];
  /** A banning order in force: the database refuses this worker. */
  blocks: boolean;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`; };

type CheckRow = Pick<RegisterCheck, "id" | "supersedes" | "checked_on" | "recorded_at" | "result" | "action_types" | "register" | "banning_order_in_force">;

/** One worker's checks: for each register, the latest check nobody corrected, when it found a record. */
export function workerFindings(rows: CheckRow[]): RegisterFinding[] {
  const current = currentChecks(rows);
  const seen = new Set<string>();
  const out: RegisterFinding[] = [];
  for (const c of current) {
    const register = (c.register ?? "ndis_act") as BanningRegister;
    if (seen.has(register)) continue;
    seen.add(register);
    if (c.result !== "record_found") continue;
    out.push({ register, checkedOn: c.checked_on, actions: c.action_types, blocks: c.banning_order_in_force === true });
  }
  return out;
}

/** "Banning order in force (NDIS Act 2013, checked 12 Dec 2026)". */
export function findingText(f: RegisterFinding): string {
  const what = f.actions.map((a) => (a === "banning_order" ? (f.blocks ? "Banning order in force" : "Banning order, not in force") : actionTypeLabel(a))).join(", ");
  return `${what} (${registerAct(f.register)}, checked ${day(f.checkedOn)})`;
}

/** What a worker picker says for the chosen worker, if anything: `past` is what they cannot be ("rostered"),
 *  `base` the verb for what staff can still do ("roster"). Q22 (the roster) and Q41 (the Assign Workers dialog and
 *  the early childhood team picker) share it. */
export function workerNotice(findings: RegisterFinding[], past: string, base: string): { kind: "block" | "warn"; text: string } | null {
  const blocking = findings.filter((f) => f.blocks);
  if (blocking.length > 0) {
    return { kind: "block", text: `This worker can't be ${past}: ${blocking.map(findingText).join("; ")}. Choose another worker.` };
  }
  if (findings.length > 0) {
    return { kind: "warn", text: `A register check found a record: ${findings.map(findingText).join("; ")}. You can still ${base} them; review it first.` };
  }
  return null;
}

/** What the add-shift dialog says for the chosen worker, if anything. */
export function rosterNotice(findings: RegisterFinding[]): { kind: "block" | "warn"; text: string } | null {
  return workerNotice(findings, "rostered", "roster");
}

/** Q41: what the Assign Workers dialog says for the chosen worker. */
export function assignmentNotice(findings: RegisterFinding[]): { kind: "block" | "warn"; text: string } | null {
  return workerNotice(findings, "assigned", "assign");
}

/** Q41: what the early childhood team's add-practitioner picker says for the chosen worker. */
export function ecTeamNotice(findings: RegisterFinding[]): { kind: "block" | "warn"; text: string } | null {
  return workerNotice(findings, "added to this child's early childhood team", "add");
}

/** Warnings on shifts already rostered to a worker with a record found that does not block. A banning order in force is
 *  already flagged by the database (the compliance flag gives the reason). */
export function registerFlags(shifts: { id: string; employee_id: string | null; shift_date: string }[],
                              byWorker: Map<string, RegisterFinding[]>): RosterFlag[] {
  const flags: RosterFlag[] = [];
  for (const s of shifts) {
    if (!s.employee_id) continue;
    const warn = (byWorker.get(s.employee_id) ?? []).filter((f) => !f.blocks);
    if (warn.length === 0) continue;
    flags.push({ shift_id: s.id, employee_id: s.employee_id, shift_date: s.shift_date, code: "register_record", severity: "warn",
                 message: `A register check found a record: ${warn.map(findingText).join("; ")}` });
  }
  return flags;
}

/** A swap gives the shift to the colleague, and any return shift to the requester. For each worker who would take a
 *  shift, what a register check found that does not block. A banning order in force is the swap's own blocker: the
 *  database gives the reason, and the swap can't be approved. */
export function swapRegisterWarnings(swap: { requester: string; target: string; return_shift_id: string | null },
                                     ids: { requester_employee_id: string; target_employee_id: string } | undefined,
                                     byWorker: Map<string, RegisterFinding[]>): string[] {
  if (!ids) return [];
  const takers: [string, string][] = [[swap.target, ids.target_employee_id]];
  if (swap.return_shift_id) takers.push([swap.requester, ids.requester_employee_id]);
  const out: string[] = [];
  for (const [name, id] of takers) {
    const warn = (byWorker.get(id) ?? []).filter((f) => !f.blocks);
    if (warn.length > 0) out.push(`${name}: a register check found a record: ${warn.map(findingText).join("; ")}`);
  }
  return out;
}

/** Group an organisation's worker checks by worker. */
export function findingsByWorker(rows: (CheckRow & { employee_id: string | null })[]): Map<string, RegisterFinding[]> {
  const byWorker = new Map<string, CheckRow[]>();
  for (const r of rows) {
    if (!r.employee_id) continue;
    byWorker.set(r.employee_id, [...(byWorker.get(r.employee_id) ?? []), r]);
  }
  const out = new Map<string, RegisterFinding[]>();
  for (const [id, list] of byWorker) {
    const f = workerFindings(list);
    if (f.length > 0) out.set(id, f);
  }
  return out;
}
