// Pure seeding logic for the AN-ACC funding surface's editable drafts
// (src/components/client-management/AnaccFundingTab.tsx). Kept out of the component so it is
// unit-testable and so the seeding contract is explicit:
//
//   every reducer here returns the PREVIOUS state object when nothing would change.
//
// React bails out of a functional setState that returns the same reference (Object.is), so
// re-running a seed effect can never schedule a render by itself. That is the invariant that
// stops the render loop QA hit on the tab: while the weights query had no data (no current
// AN-ACC rate → `enabled:false`), an inline `data = []` default allocated a fresh array every
// render, the effect keyed on it re-fired, set a fresh `{}`, re-rendered, and so on forever.

export interface WeightSeedRow {
  classification: number;
  nwau_weight: number | string;
}

export interface ResidentClassSeedRow {
  client_id: string;
  an_acc_classification: number | null;
}

/** Shallow equality for a string-valued draft record: same key set, same values. */
export function sameDraft(a: object, b: object): boolean {
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ak = Object.keys(ra);
  if (ak.length !== Object.keys(rb).length) return false;
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(rb, k) || ra[k] !== rb[k]) return false;
  }
  return true;
}

/** Server weight rows → per-class input drafts (strings, as the <Input>s hold them). */
export function seedWeightDraft(weights: readonly WeightSeedRow[]): Record<number, string> {
  const seed: Record<number, string> = {};
  for (const w of weights) seed[w.classification] = String(w.nwau_weight);
  return seed;
}

/**
 * Re-seed the weight drafts from server truth (after load / after a successful save).
 * Returns `prev` untouched when the seed is identical, so the caller's setState is a
 * no-op render-wise.
 */
export function reseedWeightDraft(
  prev: Record<number, string>,
  weights: readonly WeightSeedRow[],
): Record<number, string> {
  const seed = seedWeightDraft(weights);
  return sameDraft(prev, seed) ? prev : seed;
}

/**
 * Fill in resident class picks from persisted resident_details WITHOUT overriding a pick
 * already on screen. Returns `prev` untouched when nothing new arrives.
 */
export function seedResidentClass(
  prev: Record<string, string>,
  details: readonly ResidentClassSeedRow[],
): Record<string, string> {
  let next: Record<string, string> | null = null;
  for (const d of details) {
    if (d.an_acc_classification == null) continue;
    if ((next ?? prev)[d.client_id] != null) continue;
    if (!next) next = { ...prev };
    next[d.client_id] = String(d.an_acc_classification);
  }
  return next ?? prev;
}
