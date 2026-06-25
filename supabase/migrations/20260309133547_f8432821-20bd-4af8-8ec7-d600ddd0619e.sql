
-- permissions is a global lookup table - enable RLS with public read
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "anyone_can_read" ON public.permissions FOR SELECT USING (true);
