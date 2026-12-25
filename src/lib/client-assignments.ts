// Q26: assigning a worker to a client. Removing a worker keeps their assignment row with is_active = false, and the
// table allows one row per (client, employee), so assigning them again re-activates that row instead of inserting a
// second one (which the unique key refused with a raw database error). The steps are passed in so this is testable.

export interface AssignSteps {
  /** the existing row for this client and worker, if any */
  findExisting: () => Promise<{ id: string; is_active: boolean } | null>;
  /** set is_active = true on that row; resolves to the number of rows changed */
  reactivate: (id: string) => Promise<number>;
  /** insert a new row; rejects with the database error */
  insert: () => Promise<void>;
}

export type AssignOutcome = "assigned" | "reassigned" | "already_assigned";

const isUniqueViolation = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === "23505" || /duplicate key value/i.test(x?.message ?? "");
};

export async function assignWorker(steps: AssignSteps): Promise<AssignOutcome> {
  const reuse = async (row: { id: string; is_active: boolean }): Promise<AssignOutcome> => {
    if (row.is_active) return "already_assigned";
    const n = await steps.reactivate(row.id);
    if (n !== 1) throw new Error("The worker could not be assigned again: you may not have permission to change assignments.");
    return "reassigned";
  };
  const existing = await steps.findExisting();
  if (existing) return reuse(existing);
  try {
    await steps.insert();
    return "assigned";
  } catch (e) {
    // someone else assigned (or removed) them in the meantime: use the row that is now there
    if (!isUniqueViolation(e)) throw e;
    const now = await steps.findExisting();
    if (!now) throw e;
    return reuse(now);
  }
}

/** Removing: the update must change exactly one row, or the screen says so instead of "Worker removed". */
export function checkRemoved(rowsChanged: number) {
  if (rowsChanged !== 1) {
    throw new Error("The worker was not removed: the assignment may already have ended, or you may not have permission.");
  }
}
