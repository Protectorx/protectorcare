import { createClient } from 'npm:@supabase/supabase-js@2';
import { complianceLogoFolder, complianceLogoPathOk } from '../_shared/storage-path.ts';
import { z } from 'npm:zod@4.6.7';

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { resolveComplianceEmail } from "../_shared/compliance-identity.ts";
const corsHeaders = {
  // L6: restrict to the app origin when PUBLIC_SITE_ORIGIN is set (falls back to
  // '*' if unset, so no behaviour change until configured). Mirrors generate-payslip.
  'Access-Control-Allow-Origin': Deno.env.get('PUBLIC_SITE_ORIGIN') ?? '*',
  'Vary': 'Origin',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const ProfileSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  business_name: z.string().trim().max(200).optional().nullable(),
  trading_name: z.string().trim().max(200).optional().nullable(),
  abn: z.string().trim().max(20).optional().nullable(),
  acn: z.string().trim().max(20).optional().nullable(),
  ndis_provider_no: z.string().trim().max(40).optional().nullable(),
  address_line1: z.string().trim().max(200).optional().nullable(),
  address_line2: z.string().trim().max(200).optional().nullable(),
  suburb: z.string().trim().max(100).optional().nullable(),
  state: z.string().trim().max(20).optional().nullable(),
  postcode: z.string().trim().max(10).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  email_contact: z.string().trim().max(255).optional().nullable(),
  website: z.string().trim().max(255).optional().nullable(),
  contact_person: z.string().trim().max(150).optional().nullable(),
  contact_role: z.string().trim().max(150).optional().nullable(),
  prefill_enabled: z.boolean().optional(),
});

const ALLOWED_LOGO_MIME = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp'];

function admin() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );
}

serveWithSentry("compliance-business-profile", async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const action = (body.action ?? 'get') as 'get' | 'upsert' | 'upload-logo' | 'logo-url';
    const sb = admin();

    // Identity is the verified email (compliance session token or signed-in
    // user JWT) — NEVER a body-supplied email (CSO #1). Every action below
    // operates only on this email.
    const emailLc = await resolveComplianceEmail(sb, req, body);
    if (!emailLc) return json({ error: 'unauthorized' }, 401);

    if (action === 'get') {
      const { data } = await sb
        .from('compliance_business_profiles')
        .select('*')
        .eq('email', emailLc)
        .maybeSingle();
      return json({ profile: data ?? null });
    }

    if (action === 'upsert') {
      // Force identity from the verified session; ignore any body email.
      const parsed = ProfileSchema.safeParse({ ...body, email: emailLc });
      if (!parsed.success) return json({ error: parsed.error.flatten() }, 400);
      const p = parsed.data;
      const row = { ...p, email: emailLc };
      const { data, error } = await sb
        .from('compliance_business_profiles')
        .upsert(row, { onConflict: 'email' })
        .select('*')
        .maybeSingle();
      if (error) throw error;
      return json({ profile: data });
    }

    if (action === 'upload-logo') {
      const contentType = z.string().parse(body.contentType);
      const sizeBytes = z.number().int().positive().max(2 * 1024 * 1024).parse(body.sizeBytes);
      if (!ALLOWED_LOGO_MIME.includes(contentType)) return json({ error: 'Unsupported logo type' }, 400);
      const ext = contentType === 'image/png' ? 'png' : contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/svg+xml' ? 'svg' : 'webp';
      const path = `${complianceLogoFolder(emailLc)}/logo-${Date.now()}.${ext}`;
      const { data, error } = await sb.storage.from('compliance-logos').createSignedUploadUrl(path);
      if (error) throw error;
      return json({ path, token: data.token, signedUrl: data.signedUrl, sizeBytes });
    }

    if (action === 'logo-url') {
      const { data: profile } = await sb
        .from('compliance_business_profiles')
        .select('logo_path')
        .eq('email', emailLc)
        .maybeSingle();
      // only a logo in the caller's own folder (task #12 round 4: the path comes from the row, signed with the service role)
      if (!profile?.logo_path || !complianceLogoPathOk(profile.logo_path, emailLc)) return json({ url: null });
      const { data: signed, error } = await sb.storage
        .from('compliance-logos')
        .createSignedUrl(profile.logo_path, 600);
      if (error) throw error;
      return json({ url: signed.signedUrl });
    }

    if (action === 'attach-logo') {
      const path = z.string().min(1).max(500).parse(body.path);
      // the logo upload-logo minted a URL for: the caller's own folder, never another buyer's object
      if (!complianceLogoPathOk(path, emailLc)) return json({ error: 'Logo path is not in your folder' }, 400);
      const { error } = await sb
        .from('compliance_business_profiles')
        .update({ logo_path: path })
        .eq('email', emailLc);
      if (error) throw error;
      return json({ ok: true });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    console.error('compliance-business-profile error', e);
    return json({ error: (e as Error).message }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}
