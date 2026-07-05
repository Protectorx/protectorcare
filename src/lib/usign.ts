// USIGN shared constants for the prepare flow.

// Document types offered when preparing an envelope. The wet-ink set below is
// blocked (legally requires a physical signature/witness).
export const USIGN_DOC_TYPES = [
  { value: "ndis_service_agreement", label: "NDIS Service Agreement" },
  { value: "consent", label: "Consent Form" },
  { value: "care_plan_signoff", label: "Care Plan Sign-off" },
  { value: "general", label: "General Agreement" },
] as const;

// Wet-ink-only document types — cannot be signed electronically under the ETA 1999
// carve-outs. Blocked at preparation.
export const WET_INK_DOC_TYPES = new Set([
  "will",
  "codicil",
  "statutory_declaration",
  "power_of_attorney",
  "affidavit",
]);

export function isWetInkOnly(docType: string | null | undefined): boolean {
  return !!docType && WET_INK_DOC_TYPES.has(String(docType).toLowerCase());
}

// Field types + default sizes (normalized 0–1 of the page).
export const USIGN_FIELD_TYPES = [
  { value: "signature", label: "Signature", w: 0.24, h: 0.06 },
  { value: "initial", label: "Initial", w: 0.08, h: 0.05 },
  { value: "date", label: "Date", w: 0.14, h: 0.04 },
  { value: "text", label: "Text", w: 0.18, h: 0.04 },
  { value: "checkbox", label: "Checkbox", w: 0.03, h: 0.03 },
] as const;

export type UsignFieldType = (typeof USIGN_FIELD_TYPES)[number]["value"];

export const USIGN_AUTH_METHODS = [
  { value: "email", label: "Email link only" },
  { value: "access_code", label: "Email link + access code" },
] as const;

/** Render every page of a PDF (ArrayBuffer) to canvases, matching the codebase's
 *  pdfjs setup (CarePlanUpload). Returns canvases + their pixel sizes. */
export async function renderPdfPages(
  data: ArrayBuffer,
  scale = 1.3,
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number }[]> {
  const pdfWorkerUrl = (await import("pdfjs-dist/build/pdf.worker.mjs?url")).default;
  const pdfjs: any = await import("pdfjs-dist/build/pdf.mjs");
  if (pdfjs.GlobalWorkerOptions) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const doc = await pdfjs.getDocument({ data }).promise;
  const out: { canvas: HTMLCanvasElement; width: number; height: number }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext("2d")!;
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push({ canvas, width: viewport.width, height: viewport.height });
  }
  return out;
}
