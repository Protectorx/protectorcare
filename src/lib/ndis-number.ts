// AU NDIS participant number: NINE digits starting with "43" (NDIS myplace provider portal — bulk
// payment requests). The one definition for the app; the DB mirrors it in normalize_ndis() and the
// clients encrypt trigger. People paste "43 123 4567" or "431-234-567", so normalise first.
export const NDIS_NUMBER_RE = /^43\d{7}$/;

/** Strip spaces and dashes; returns the 9-digit number, or null if it isn't a valid NDIS number. */
export function normalizeNdisNumber(v: string | null | undefined): string | null {
  const s = String(v ?? "").replace(/[\s-]/g, "");
  return NDIS_NUMBER_RE.test(s) ? s : null;
}

export const isValidNdisNumber = (v: string | null | undefined) => normalizeNdisNumber(v) !== null;

export const NDIS_NUMBER_MESSAGE = "NDIS number must be 9 digits starting with 43";
