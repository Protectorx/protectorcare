-- Scheduled jobs. The schema registers its jobs with cron.schedule(name, schedule, command); the backend's
-- scheduler reads cron.job, runs each command on its schedule and records the run in cron.job_run_details.
create schema if not exists cron;

create sequence cron.jobid_seq;
create sequence cron.runid_seq;
create table cron.job (
  jobid bigint primary key default nextval('cron.jobid_seq'),
  schedule text not null,
  command text not null,
  nodename text not null default 'localhost',
  nodeport integer not null default 5432,
  database text not null default current_database(),
  username text not null default current_user,
  active boolean not null default true,
  jobname text
);
create unique index jobname_username_uniq on cron.job (jobname, username);
create table cron.job_run_details (
  jobid bigint,
  runid bigint primary key default nextval('cron.runid_seq'),
  job_pid integer,
  database text,
  username text,
  command text,
  status text,
  return_message text,
  start_time timestamptz,
  end_time timestamptz,
  -- The minute this run was for. With the unique index below, it is what makes a job run once per minute it is
  -- due, whichever instance of the runner gets there first and whatever their clocks say. (Not a pg_cron column.)
  scheduled_for timestamptz
);
create unique index job_run_details_once_per_minute on cron.job_run_details (jobid, scheduled_for)
  where scheduled_for is not null;

create or replace function cron.schedule(job_name text, schedule text, command text) returns bigint
language plpgsql as $$
declare v_id bigint;
begin
  insert into cron.job (schedule, command, jobname) values (schedule, command, job_name)
  on conflict (jobname, username) do update set schedule = excluded.schedule, command = excluded.command, active = true
  returning jobid into v_id;
  return v_id;
end $$;
create or replace function cron.schedule(schedule text, command text) returns bigint
language sql as $$ insert into cron.job (schedule, command) values (schedule, command) returning jobid $$;
create or replace function cron.unschedule(job_name text) returns boolean
language plpgsql as $$
begin
  delete from cron.job where jobname = job_name and username = current_user;
  if not found then raise exception 'could not find valid entry for job ''%''', job_name; end if;
  return true;
end $$;
create or replace function cron.unschedule(job_id bigint) returns boolean
language plpgsql as $$
begin
  delete from cron.job where jobid = job_id;
  if not found then raise exception 'could not find valid entry for job %', job_id; end if;
  return true;
end $$;
create or replace function cron.alter_job(
  job_id bigint, schedule text default null, command text default null,
  database text default null, username text default null, active boolean default null
) returns void language plpgsql as $$
begin
  update cron.job j
     set schedule = coalesce(alter_job.schedule, j.schedule),
         command = coalesce(alter_job.command, j.command),
         database = coalesce(alter_job.database, j.database),
         username = coalesce(alter_job.username, j.username),
         active = coalesce(alter_job.active, j.active)
   where j.jobid = job_id;
  if not found then raise exception 'could not find valid entry for job %', job_id; end if;
end $$;

-- What is in cron.job is run with the rights of the job runner's login, so who can write there is the whole
-- boundary. Stated outright rather than left to the absence of grants: nobody but the owner may use this schema,
-- its tables, its sequences or its functions.
revoke all on schema cron from public;
revoke all on all tables in schema cron from public;
revoke all on all sequences in schema cron from public;
revoke all on all functions in schema cron from public;
alter default privileges in schema cron revoke all on tables from public;
alter default privileges in schema cron revoke all on functions from public;
