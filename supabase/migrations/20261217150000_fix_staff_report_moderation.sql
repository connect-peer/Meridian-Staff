begin;

-- Ensure the Safety report action uses the columns and service-role grants
-- required by supabase/functions/meridian-staff/index.ts.
alter table public.reports
  add column if not exists action_taken text,
  add column if not exists reviewer_note text,
  add column if not exists staff_reviewed_by uuid references auth.users(id) on delete set null;

alter table public.meridian_user_restrictions
  add column if not exists staff_updated_by uuid references auth.users(id) on delete set null;

grant select, update on table public.reports to service_role;
grant select, insert, update on table public.meridian_user_restrictions to service_role;

commit;
