
-- Fix: Enable RLS on currencies (public read, admin write)
ALTER TABLE public.currencies ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can read currencies" ON public.currencies
  FOR SELECT TO authenticated USING (true);

CREATE POLICY "Only platform admins can modify currencies" ON public.currencies
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'));
