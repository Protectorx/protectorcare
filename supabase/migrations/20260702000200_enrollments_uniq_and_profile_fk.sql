-- The e-learning UI (src/pages/Elearning.tsx) enrols workers into courses via
-- upsert(..., { onConflict: "course_id,user_id" }) and reads with an embedded
-- profiles(full_name). Neither worked: there was no unique constraint matching
-- the ON CONFLICT, and no FK from enrollments.user_id to profiles for PostgREST
-- to embed. (The code also targeted a non-existent "course_enrollments" table;
-- that reference is corrected to "enrollments" in the same change set.)
--
-- Add the unique constraint (idempotent worker re-invite) and the profiles FK
-- (enables the embed). enrollments is empty, so both apply cleanly.

alter table public.enrollments
  add constraint enrollments_course_user_uniq unique (course_id, user_id);

alter table public.enrollments
  add constraint enrollments_user_id_profiles_fkey
  foreign key (user_id) references public.profiles(id) on delete cascade;
