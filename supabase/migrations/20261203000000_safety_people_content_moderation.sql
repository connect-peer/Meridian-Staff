begin;

-- Only the safety Edge Function uses these privileges. Browser roles receive
-- no direct access. The function checks the active Safety staff role before
-- every search, restriction change, and content removal.
grant select (user_id, account_status, suspended_until, reason, updated_by, staff_updated_by, updated_at),
      insert (user_id, account_status, suspended_until, reason, updated_by, staff_updated_by, updated_at),
      update (account_status, suspended_until, reason, updated_by, staff_updated_by, updated_at),
      delete
  on table public.meridian_user_restrictions
  to service_role;

grant select (id, author_id, content, media_url, media_type, created_at), delete
  on table public.posts to service_role;
grant select (id, author_id, title, body, subject, created_at), delete
  on table public.doubts to service_role;

-- Restricted accounts cannot create new Bearings bookings. Existing sessions
-- remain intact so staff action does not silently cancel a scheduled call.
create or replace function public.meridian_guard_restricted_booking_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_user_id uuid;
  account_state text;
  until_at timestamptz;
begin
  for target_user_id in
    select unnest(array[new.learner_id, new.mentor_id])
  loop
    select account_status, suspended_until
      into account_state, until_at
      from public.meridian_user_restrictions
      where user_id = target_user_id;
    if account_state = 'banned'
      or (account_state = 'suspended' and (until_at is null or until_at > now())) then
      raise exception 'This Meridian account cannot create or receive bookings right now.' using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.meridian_guard_restricted_booking_participants() from public, anon, authenticated;
drop trigger if exists meridian_guard_restricted_booking_participants on public.peer_sessions;
create trigger meridian_guard_restricted_booking_participants
  before insert on public.peer_sessions
  for each row execute function public.meridian_guard_restricted_booking_participants();

commit;
