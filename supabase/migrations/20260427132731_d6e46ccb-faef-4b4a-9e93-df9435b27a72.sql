-- ============================================
-- CHILDCARE OPERATIONS MVP
-- ============================================

CREATE OR REPLACE FUNCTION public.enforce_childcare_capability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _tid uuid;
BEGIN
  _tid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  IF _tid IS NULL THEN RETURN NEW; END IF;
  IF NOT public.tenant_has_capability(_tid, 'care.childcare') THEN
    RAISE EXCEPTION 'CAPABILITY_DISABLED: care.childcare is not enabled for this tenant'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END; $$;

-- Helper: is caller a childcare manager (admin or manager role)
CREATE OR REPLACE FUNCTION public.is_childcare_manager(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_role(_user_id, 'platform_admin'::app_role)
      OR public.has_role(_user_id, 'company_admin'::app_role)
      OR public.has_role(_user_id, 'manager'::app_role);
$$;

-- ============================================
-- 1. CENTRES
-- ============================================
CREATE TABLE public.childcare_centres (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  name text NOT NULL,
  code text,
  address text, suburb text, state text, postcode text,
  phone text, email text,
  licensed_capacity int NOT NULL DEFAULT 0,
  open_time time DEFAULT '07:00',
  close_time time DEFAULT '18:00',
  status text NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, code)
);
CREATE INDEX idx_childcare_centres_tenant ON public.childcare_centres(tenant_id) WHERE deleted_at IS NULL;
ALTER TABLE public.childcare_centres ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view centres" ON public.childcare_centres FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "manage centres" ON public.childcare_centres FOR ALL
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_centres_upd BEFORE UPDATE ON public.childcare_centres FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_centres_cap BEFORE INSERT OR UPDATE ON public.childcare_centres FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 2. ROOMS
-- ============================================
CREATE TABLE public.childcare_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  name text NOT NULL,
  room_type text NOT NULL DEFAULT 'standard',
  age_min_months int NOT NULL DEFAULT 0,
  age_max_months int NOT NULL DEFAULT 72,
  licensed_capacity int NOT NULL DEFAULT 0,
  educator_ratio int NOT NULL DEFAULT 5,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX idx_childcare_rooms_centre ON public.childcare_rooms(centre_id) WHERE deleted_at IS NULL;
ALTER TABLE public.childcare_rooms ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view rooms" ON public.childcare_rooms FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "manage rooms" ON public.childcare_rooms FOR ALL
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_rooms_upd BEFORE UPDATE ON public.childcare_rooms FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_rooms_cap BEFORE INSERT OR UPDATE ON public.childcare_rooms FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 3. ENROLMENTS
-- ============================================
CREATE TABLE public.childcare_enrolments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE RESTRICT,
  room_id uuid REFERENCES public.childcare_rooms(id) ON DELETE SET NULL,
  child_first_name text NOT NULL,
  child_last_name text NOT NULL,
  child_date_of_birth date NOT NULL,
  child_crn text,
  parent_name text NOT NULL,
  parent_email text, parent_phone text, parent_crn text,
  start_date date NOT NULL DEFAULT CURRENT_DATE,
  end_date date,
  days_of_week int[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending',
  ccs_eligible boolean NOT NULL DEFAULT false,
  ccs_percentage numeric(5,2),
  notes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX idx_childcare_enrol_tenant ON public.childcare_enrolments(tenant_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_childcare_enrol_centre ON public.childcare_enrolments(centre_id);
CREATE INDEX idx_childcare_enrol_room ON public.childcare_enrolments(room_id);
ALTER TABLE public.childcare_enrolments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view enrolments" ON public.childcare_enrolments FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "manage enrolments" ON public.childcare_enrolments FOR ALL
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_enrol_upd BEFORE UPDATE ON public.childcare_enrolments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_enrol_cap BEFORE INSERT OR UPDATE ON public.childcare_enrolments FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 4. KIOSK DEVICES
-- ============================================
CREATE TABLE public.childcare_kiosk_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  device_code text NOT NULL,
  device_name text NOT NULL,
  paired boolean NOT NULL DEFAULT false,
  paired_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_code)
);
ALTER TABLE public.childcare_kiosk_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view kiosks" ON public.childcare_kiosk_devices FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "manage kiosks" ON public.childcare_kiosk_devices FOR ALL
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_kiosk_upd BEFORE UPDATE ON public.childcare_kiosk_devices FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_kiosk_cap BEFORE INSERT OR UPDATE ON public.childcare_kiosk_devices FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 5. ATTENDANCE
-- ============================================
CREATE TABLE public.childcare_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  enrolment_id uuid NOT NULL REFERENCES public.childcare_enrolments(id) ON DELETE CASCADE,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  room_id uuid REFERENCES public.childcare_rooms(id) ON DELETE SET NULL,
  attendance_date date NOT NULL DEFAULT CURRENT_DATE,
  sign_in_at timestamptz, sign_in_by_name text, sign_in_signature text,
  sign_out_at timestamptz, sign_out_by_name text, sign_out_signature text,
  kiosk_device_id uuid REFERENCES public.childcare_kiosk_devices(id) ON DELETE SET NULL,
  is_absent boolean NOT NULL DEFAULT false,
  is_late boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cc_att_enrol ON public.childcare_attendance(enrolment_id, attendance_date);
CREATE INDEX idx_cc_att_centre ON public.childcare_attendance(centre_id, attendance_date);
ALTER TABLE public.childcare_attendance ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view attendance" ON public.childcare_attendance FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "insert attendance" ON public.childcare_attendance FOR INSERT WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "update attendance" ON public.childcare_attendance FOR UPDATE USING (tenant_id = public.get_user_tenant_id(auth.uid())) WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "delete attendance" ON public.childcare_attendance FOR DELETE
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_att_upd BEFORE UPDATE ON public.childcare_attendance FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_att_cap BEFORE INSERT OR UPDATE ON public.childcare_attendance FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 6. BOOKINGS
-- ============================================
CREATE TABLE public.childcare_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  enrolment_id uuid NOT NULL REFERENCES public.childcare_enrolments(id) ON DELETE CASCADE,
  centre_id uuid NOT NULL REFERENCES public.childcare_centres(id) ON DELETE CASCADE,
  room_id uuid REFERENCES public.childcare_rooms(id) ON DELETE SET NULL,
  booking_date date NOT NULL,
  session_type text NOT NULL DEFAULT 'full_day',
  start_time time, end_time time,
  is_recurring boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'confirmed',
  fee_amount numeric(10,2),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_cc_book_enrol ON public.childcare_bookings(enrolment_id, booking_date);
CREATE INDEX idx_cc_book_centre ON public.childcare_bookings(centre_id, booking_date);
ALTER TABLE public.childcare_bookings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "view bookings" ON public.childcare_bookings FOR SELECT USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE POLICY "manage bookings" ON public.childcare_bookings FOR ALL
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));
CREATE TRIGGER trg_book_upd BEFORE UPDATE ON public.childcare_bookings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_book_cap BEFORE INSERT OR UPDATE ON public.childcare_bookings FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ============================================
-- 7. RATIO HELPER
-- ============================================
CREATE OR REPLACE FUNCTION public.childcare_room_ratio_status(_room_id uuid, _date date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _room record; _present int; _required int;
BEGIN
  SELECT * INTO _room FROM public.childcare_rooms WHERE id = _room_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','room_not_found'); END IF;
  SELECT COUNT(*) INTO _present FROM public.childcare_attendance
   WHERE room_id = _room_id AND attendance_date = _date
     AND sign_in_at IS NOT NULL AND sign_out_at IS NULL AND is_absent = false;
  _required := CEIL(_present::numeric / GREATEST(_room.educator_ratio,1));
  RETURN jsonb_build_object(
    'room_id', _room_id, 'children_present', _present,
    'capacity', _room.licensed_capacity, 'ratio', _room.educator_ratio,
    'required_educators', _required, 'over_capacity', _present > _room.licensed_capacity
  );
END; $$;