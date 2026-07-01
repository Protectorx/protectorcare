-- The e-learning UI (src/pages/Elearning.tsx) creates/publishes/filters courses
-- by status ('draft'/'published'), pass_mark, and is_mandatory, but the courses
-- table had none of these (it only had is_published). Every createCourse insert
-- and publishCourse update failed, and the list filters/badges read undefined.
-- Add the columns the code expects. courses is empty, so defaults apply cleanly;
-- backfill status from any legacy is_published flag defensively.
alter table public.courses
  add column if not exists status text not null default 'draft',
  add column if not exists pass_mark integer,
  add column if not exists is_mandatory boolean not null default false;

update public.courses set status = 'published' where is_published is true and status = 'draft';
