import { createClient } from 'npm:@supabase/supabase-js@2';
import { PDFDocument, StandardFonts, rgb, type PDFImage } from 'npm:pdf-lib@1.17.1';

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { resolveComplianceEmail, clientIp } from "../_shared/compliance-identity.ts";
import { complianceLogoPathOk, compliancePlatformPathOk } from "../_shared/storage-path.ts";
import { appOriginOrEmpty } from "../_shared/app-url.ts";
const corsHeaders = {
  // L6: restrict to the app origin (PUBLIC_SITE_ORIGIN). Mirrors generate-payslip.
  // The app's own origin when PUBLIC_SITE_ORIGIN is unset (APP_URL), never the marketing site (board task CFG2).
  'Access-Control-Allow-Origin': Deno.env.get('PUBLIC_SITE_ORIGIN') ?? appOriginOrEmpty(),
  'Vary': 'Origin',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Downloads are authorized by an entitlement, but we also IP rate-limit as a
// backstop (mirrors family-verify). Tuned higher than verification's 5/hr
// because a bundle purchase legitimately downloads many documents in a row.
const MAX_DOWNLOADS_PER_HOUR = 60;

function admin() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );
}

interface BusinessProfile {
  business_name?: string | null;
  trading_name?: string | null;
  abn?: string | null;
  acn?: string | null;
  ndis_provider_no?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  suburb?: string | null;
  state?: string | null;
  postcode?: string | null;
  phone?: string | null;
  email_contact?: string | null;
  website?: string | null;
  contact_person?: string | null;
  contact_role?: string | null;
  logo_path?: string | null;
}

function fullAddress(p: BusinessProfile): string {
  return [p.address_line1, p.address_line2, [p.suburb, p.state, p.postcode].filter(Boolean).join(' ')]
    .filter(Boolean).join(', ');
}

function tokenMap(p: BusinessProfile): Record<string, string> {
  return {
    BUSINESS_NAME: p.business_name ?? '',
    TRADING_NAME: p.trading_name ?? p.business_name ?? '',
    ABN: p.abn ?? '',
    ACN: p.acn ?? '',
    NDIS_PROVIDER_NO: p.ndis_provider_no ?? '',
    ADDRESS: fullAddress(p),
    PHONE: p.phone ?? '',
    EMAIL: p.email_contact ?? '',
    WEBSITE: p.website ?? '',
    CONTACT_PERSON: p.contact_person ?? '',
    CONTACT_ROLE: p.contact_role ?? '',
    DATE: new Date().toLocaleDateString('en-AU'),
  };
}

async function personalisePdf(pdfBytes: Uint8Array, p: BusinessProfile, logoBytes: Uint8Array | null, logoMime: string | null): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const tokens = tokenMap(p);

  // Try AcroForm fields first
  try {
    const form = pdf.getForm();
    for (const field of form.getFields()) {
      const name = field.getName().toLowerCase();
      const key = name.toUpperCase();
      const value = tokens[key] ?? tokens[key.replace(/[-\s]/g, '_')] ?? '';
      if (value && (field.constructor.name === 'PDFTextField')) {
        try { (field as unknown as { setText(text: string): void }).setText(value); } catch { /* ignore */ }
      }
    }
    try { form.flatten(); } catch { /* some fonts may not flatten */ }
  } catch { /* no form */ }

  // Cover page
  const helv = await pdf.embedFont(StandardFonts.Helvetica);
  const helvBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  let logoImage: PDFImage | null = null;
  if (logoBytes && logoMime) {
    try {
      if (logoMime === 'image/png') logoImage = await pdf.embedPng(logoBytes);
      else if (logoMime === 'image/jpeg') logoImage = await pdf.embedJpg(logoBytes);
    } catch { /* ignore unsupported logos */ }
  }

  const cover = pdf.insertPage(0, [595.28, 841.89]); // A4
  const { width, height } = cover.getSize();
  const accent = rgb(0.07, 0.18, 0.45);

  cover.drawRectangle({ x: 0, y: height - 140, width, height: 140, color: accent });
  cover.drawText(p.business_name || 'Compliance Document', {
    x: 50, y: height - 80, size: 22, font: helvBold, color: rgb(1, 1, 1),
  });
  if (p.abn) cover.drawText(`ABN ${p.abn}`, { x: 50, y: height - 110, size: 11, font: helv, color: rgb(1, 1, 1) });

  if (logoImage) {
    const max = 90;
    const scale = Math.min(max / logoImage.width, max / logoImage.height);
    const w = logoImage.width * scale;
    const h = logoImage.height * scale;
    cover.drawImage(logoImage, { x: width - w - 40, y: height - h - 25, width: w, height: h });
  }

  let y = height - 200;
  const line = (label: string, value?: string | null) => {
    if (!value) return;
    cover.drawText(label, { x: 50, y, size: 10, font: helvBold, color: rgb(0.3, 0.3, 0.3) });
    cover.drawText(value, { x: 160, y, size: 10, font: helv, color: rgb(0, 0, 0) });
    y -= 20;
  };
  line('Provider', p.business_name);
  line('Trading as', p.trading_name);
  line('NDIS Provider #', p.ndis_provider_no);
  line('Address', fullAddress(p));
  line('Phone', p.phone);
  line('Email', p.email_contact);
  line('Website', p.website);
  line('Contact', [p.contact_person, p.contact_role].filter(Boolean).join(' — '));
  line('Issued', new Date().toLocaleDateString('en-AU'));

  cover.drawText('This document has been personalised for the organisation listed above.', {
    x: 50, y: 80, size: 9, font: helv, color: rgb(0.4, 0.4, 0.4),
  });

  // Footer overlay on every page (skip the cover, index 0)
  const pages = pdf.getPages();
  const footerText = [p.business_name, p.abn ? `ABN ${p.abn}` : ''].filter(Boolean).join(' · ');
  for (let i = 1; i < pages.length; i++) {
    const page = pages[i];
    const { width: pw } = page.getSize();
    page.drawText(footerText, { x: 30, y: 18, size: 8, font: helv, color: rgb(0.45, 0.45, 0.45) });
    page.drawText(`Page ${i} of ${pages.length - 1}`, { x: pw - 90, y: 18, size: 8, font: helv, color: rgb(0.45, 0.45, 0.45) });
  }

  return await pdf.save();
}

serveWithSentry("compliance-doc-download", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const { documentId } = body;
    if (!documentId) return json({ error: 'documentId required' }, 400);

    const sb = admin();

    // Identity comes from a verified compliance session token (guest flow) or a
    // signed-in user JWT — never a body-supplied email (CSO #2).
    const emailLc = await resolveComplianceEmail(sb, req, body);
    if (!emailLc) return json({ error: 'unauthorized' }, 401);

    // IP rate-limit backstop.
    const ip = clientIp(req);
    const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count: recentDownloads } = await sb
      .from('compliance_access_attempts')
      .select('*', { count: 'exact', head: true })
      .eq('ip_address', ip).eq('action', 'download').gte('attempted_at', oneHourAgo);
    if ((recentDownloads ?? 0) >= MAX_DOWNLOADS_PER_HOUR) {
      return json({ error: 'Too many downloads. Please try again later.' }, 429);
    }

    const { data: hasAccess, error: accessErr } = await sb.rpc('has_compliance_doc_access', {
      _email: emailLc, _doc_id: documentId,
    });
    if (accessErr) throw accessErr;
    if (!hasAccess) return json({ error: 'No access. Purchase required.' }, 403);

    await sb.from('compliance_access_attempts').insert({
      ip_address: ip, action: 'download', email: emailLc, success: true,
    });

    const { data: doc, error: docErr } = await sb
      .from('compliance_documents')
      .select('file_path, title')
      .eq('id', documentId).maybeSingle();
    if (docErr) throw docErr;
    if (!doc?.file_path) return json({ error: 'File not yet available' }, 404);
    // A paid template is a platform file: never one inside a tenant's {tenant}/ folder of the bucket (task #12 round 4;
    // the service role signs any path, and bulk-upload-compliance keeps tenants' own files in the same bucket).
    if (!compliancePlatformPathOk(doc.file_path)) return json({ error: 'File not yet available' }, 404);

    // Determine if any of this buyer's entitlements covering this doc requested prefill
    const { data: ents } = await sb
      .from('compliance_doc_entitlements')
      .select('scope, document_id, prefill, status')
      .ilike('email', emailLc)
      .eq('status', 'active');

    const wantsPrefill = (ents ?? []).some((e: { scope: string; document_id: string | null; prefill: boolean | null }) => {
      if (!e.prefill) return false;
      if (e.scope === 'document') return e.document_id === documentId;
      return true;
    });

    const filename = `${(doc.title as string).replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;

    if (!wantsPrefill) {
      const { data: signed, error: sErr } = await sb.storage
        .from('compliance-docs')
        .createSignedUrl(doc.file_path, 300, { download: filename });
      if (sErr) throw sErr;
      return json({ url: signed.signedUrl, prefilled: false });
    }

    // Load profile
    const { data: profile } = await sb
      .from('compliance_business_profiles')
      .select('*')
      .eq('email', emailLc)
      .maybeSingle();

    if (!profile || !profile.business_name) {
      return json({ error: 'profile_required', message: 'Please complete your business details to download personalised documents.' }, 409);
    }

    // Fetch original PDF
    const { data: dl, error: dlErr } = await sb.storage.from('compliance-docs').download(doc.file_path);
    if (dlErr) throw dlErr;
    const originalBytes = new Uint8Array(await dl.arrayBuffer());

    // Logo
    let logoBytes: Uint8Array | null = null;
    let logoMime: string | null = null;
    // Only a logo in this buyer's own folder (compliance-business-profile uploads it there); the path comes from the row.
    if (profile.logo_path && complianceLogoPathOk(profile.logo_path, emailLc)) {
      const { data: logoFile } = await sb.storage.from('compliance-logos').download(profile.logo_path);
      if (logoFile) {
        logoBytes = new Uint8Array(await logoFile.arrayBuffer());
        logoMime = logoFile.type || null;
        // pdf-lib only supports PNG/JPEG; SVG/webp falls back to no-image
        if (logoMime && !['image/png', 'image/jpeg'].includes(logoMime)) {
          logoBytes = null; logoMime = null;
        }
      }
    }

    let outBytes: Uint8Array;
    try {
      outBytes = await personalisePdf(originalBytes, profile as BusinessProfile, logoBytes, logoMime);
    } catch (e) {
      console.warn('personalisation failed, falling back to original', e);
      outBytes = originalBytes;
    }

    return new Response(outBytes, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    console.error('compliance-doc-download error', e);
    return json({ error: (e as Error).message }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
