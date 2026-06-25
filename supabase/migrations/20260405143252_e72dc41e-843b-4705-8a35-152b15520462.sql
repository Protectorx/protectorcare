
-- Add bank/super/emergency fields to employees
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS bank_bsb text,
  ADD COLUMN IF NOT EXISTS bank_account_number text,
  ADD COLUMN IF NOT EXISTS bank_account_name text,
  ADD COLUMN IF NOT EXISTS super_fund_name text,
  ADD COLUMN IF NOT EXISTS super_member_number text,
  ADD COLUMN IF NOT EXISTS super_usi text,
  ADD COLUMN IF NOT EXISTS emergency_contact_name text,
  ADD COLUMN IF NOT EXISTS emergency_contact_phone text,
  ADD COLUMN IF NOT EXISTS emergency_contact_relationship text,
  ADD COLUMN IF NOT EXISTS address text;

-- Create profile_change_requests table
CREATE TABLE IF NOT EXISTS profile_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL,
  field_section text NOT NULL,
  requested_changes jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE profile_change_requests ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Workers see own requests" ON profile_change_requests
  FOR SELECT TO authenticated
  USING (requested_by = auth.uid());

CREATE POLICY "Workers create requests" ON profile_change_requests
  FOR INSERT TO authenticated
  WITH CHECK (requested_by = auth.uid());

CREATE POLICY "Admins manage requests" ON profile_change_requests
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin'))
  );

-- Create worker_referrals table
CREATE TABLE IF NOT EXISTS worker_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  submitted_by uuid NOT NULL,
  referral_type text NOT NULL,
  name text NOT NULL,
  contact text,
  notes text,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE worker_referrals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Workers see own referrals" ON worker_referrals
  FOR SELECT TO authenticated
  USING (submitted_by = auth.uid());

CREATE POLICY "Workers create referrals" ON worker_referrals
  FOR INSERT TO authenticated
  WITH CHECK (submitted_by = auth.uid());

CREATE POLICY "Admins manage referrals" ON worker_referrals
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin'))
  );
