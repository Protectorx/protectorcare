-- Recovered from the prod migration ledger (supabase_migrations.schema_migrations
-- version 20260626140643). This migration was applied to prod but its file was
-- missing from the repo, so a from-scratch `supabase db reset` could not recreate
-- the print_jobs / tenant_printer_settings tables. Restored verbatim for parity.

-- Print jobs audit log
CREATE TABLE IF NOT EXISTS print_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  document_type TEXT NOT NULL CHECK (document_type IN ('invoice','payslip','care_plan','incident_report','shift_report','client_profile')),
  document_id UUID,
  document_title TEXT,
  printer_name TEXT,
  paper_size TEXT DEFAULT 'A4',
  orientation TEXT DEFAULT 'portrait',
  status TEXT DEFAULT 'completed',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE print_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_print_jobs" ON print_jobs
  USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));
CREATE INDEX IF NOT EXISTS idx_print_jobs_tenant ON print_jobs(tenant_id, created_at DESC);

-- Printer settings (per tenant)
CREATE TABLE IF NOT EXISTS tenant_printer_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  paper_size TEXT DEFAULT 'A4',
  orientation TEXT DEFAULT 'portrait' CHECK (orientation IN ('portrait','landscape')),
  is_default BOOLEAN DEFAULT false,
  location TEXT,
  notes TEXT,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE tenant_printer_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_printer_settings" ON tenant_printer_settings
  USING (tenant_id = (SELECT tenant_id FROM profiles WHERE id = auth.uid()));
CREATE INDEX IF NOT EXISTS idx_printer_settings_tenant ON tenant_printer_settings(tenant_id);
