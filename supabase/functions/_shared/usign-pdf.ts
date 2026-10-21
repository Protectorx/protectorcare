// USIGN — PDF sealing + completion certificate (pdf-lib). Flattens captured field
// values (signatures/dates/text) onto the source PDF, and builds a standalone
// completion certificate. Used by usign/seal.
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";

// deno-lint-ignore no-explicit-any
type Any = any;

export interface SealField {
  field_type: string;
  page: number;
  pos_x: number; pos_y: number; width: number; height: number;
  value: string | null;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Flatten the signer's field values onto the source PDF. Normalized field coords
// (top-left origin, 0..1) are converted to pdf-lib's bottom-left origin.
export async function sealDocument(sourceBytes: Uint8Array, fields: SealField[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const helv = await pdf.embedFont(StandardFonts.Helvetica);
  const pages = pdf.getPages();

  for (const f of fields) {
    if (!f.value) continue;
    const page = pages[(f.page ?? 1) - 1];
    if (!page) continue;
    const { width: pw, height: ph } = page.getSize();
    const x = f.pos_x * pw;
    const yBottom = ph - (f.pos_y + f.height) * ph;
    const w = f.width * pw;
    const h = f.height * ph;

    if (f.field_type === "signature" || f.field_type === "initial") {
      try {
        const img = await pdf.embedPng(dataUrlToBytes(f.value));
        const scale = Math.min(w / img.width, h / img.height);
        page.drawImage(img, { x, y: yBottom, width: img.width * scale, height: img.height * scale });
      } catch { /* skip malformed image */ }
    } else if (f.field_type === "checkbox") {
      if (f.value === "true") page.drawText("X", { x: x + 1, y: yBottom + 1, size: Math.min(h * 0.9, 12), font: helv, color: rgb(0, 0, 0) });
    } else {
      // date / text
      page.drawText(String(f.value).slice(0, 120), { x: x + 1, y: yBottom + h * 0.25, size: Math.min(h * 0.7, 11), font: helv, color: rgb(0.05, 0.05, 0.2) });
    }
  }
  return await pdf.save();
}

export interface CertInput {
  envelope: Any;
  recipients: Any[];
  documentHash: string;
  signatureB64: string;
  keyFingerprint: string;
  sealedAt: string;
}

export async function buildCertificate(input: CertInput): Promise<Uint8Array> {
  const { envelope, recipients, documentHash, signatureB64, keyFingerprint, sealedAt } = input;
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]); // A4
  const helv = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const { height } = page.getSize();
  let y = height - 56;

  const line = (text: string, opts: { size?: number; font?: Any; color?: Any; gap?: number } = {}) => {
    page.drawText(text, { x: 50, y, size: opts.size ?? 10, font: opts.font ?? helv, color: opts.color ?? rgb(0.1, 0.1, 0.1) });
    y -= opts.gap ?? 16;
  };

  line("Certificate of Completion", { size: 20, font: bold, gap: 10 });
  line("USIGN — ProtectorCare electronic signature", { size: 10, color: rgb(0.4, 0.4, 0.4), gap: 24 });

  line("Document", { size: 11, font: bold, gap: 18 });
  line(`Title: ${envelope.title}`);
  line(`Type: ${envelope.doc_type ?? "—"}`);
  line(`Envelope ID: ${envelope.id}`);
  line(`Completed: ${envelope.completed_at ?? sealedAt}`, { gap: 24 });

  line("Signers", { size: 11, font: bold, gap: 18 });
  for (const r of recipients) {
    line(`${r.routing_order}. ${r.name} <${r.email}>`, { font: bold, gap: 14 });
    line(`   Status: ${r.status} · Auth: ${r.auth_method} · IP: ${r.signed_ip ?? "—"}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 12 });
    line(`   Viewed: ${r.viewed_at ?? "—"} · Signed: ${r.signed_at ?? "—"}`, { size: 9, color: rgb(0.35, 0.35, 0.35), gap: 18 });
  }
  y -= 8;

  line("Consent", { size: 11, font: bold, gap: 18 });
  line("Each signer confirmed they agree to sign electronically and that their", { size: 9, color: rgb(0.3, 0.3, 0.3), gap: 12 });
  line("electronic signature is legally binding (Electronic Transactions Act 1999 (Cth)).", { size: 9, color: rgb(0.3, 0.3, 0.3), gap: 24 });

  line("Cryptographic seal", { size: 11, font: bold, gap: 18 });
  line(`SHA-256 (sealed document): ${documentHash}`, { size: 8, gap: 12 });
  line(`Key fingerprint: ${keyFingerprint}`, { size: 8, gap: 12 });
  line(`RSA signature (base64, truncated): ${signatureB64.slice(0, 88)}…`, { size: 8, gap: 12 });
  line(`Sealed at: ${sealedAt}`, { size: 8, gap: 20 });

  line("Any modification to the sealed document invalidates the signature above.", { size: 8, color: rgb(0.4, 0.4, 0.4) });

  return await pdf.save();
}
