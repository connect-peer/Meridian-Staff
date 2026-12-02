-- Separate staff identities. Use meridian_portal_staff_* because the existing
-- meridian_staff_accounts table is the guardian-email allowlist (user_id only).
-- Apply only after reviewing the existing Meridian schema.
begin;
-- The staff app never reads these tables directly; the Edge Function uses service role.
create table if not exists public.meridian_portal_staff_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  username_normalized text not null unique,
  display_name text not null,
  recovery_email text not null,
  internal_email text not null unique,
  status text not null default 'setup_pending' check (status in ('setup_pending','active','suspended')),
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint meridian_staff_username_length check (char_length(username) between 3 and 40),
  constraint meridian_staff_display_name_length check (char_length(display_name) between 1 and 80)
);
create table if not exists public.meridian_portal_staff_roles (
  user_id uuid not null references public.meridian_portal_staff_accounts(user_id) on delete cascade,
  role text not null check (role in ('admin','safety','finance','metrics')),
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);
create table if not exists public.meridian_portal_staff_invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  roles text[] not null check (cardinality(roles) > 0 and roles <@ array['safety','finance','metrics','admin']::text[]),
  created_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.meridian_portal_staff_bootstrap_state (
  singleton boolean primary key default true check (singleton),
  consumed_at timestamptz,
  consumed_by_invite uuid references public.meridian_portal_staff_invites(id) on delete set null
);
insert into public.meridian_portal_staff_bootstrap_state(singleton) values(true) on conflict(singleton) do nothing;
create table if not exists public.meridian_portal_staff_setup_challenges (
  id uuid primary key default gen_random_uuid(),
  invite_hash text,
  mode text not null default 'setup' check (mode in ('setup','recovery')),
  recovery_user_id uuid references public.meridian_portal_staff_accounts(user_id) on delete cascade,
  username text not null,
  username_normalized text not null,
  display_name text not null,
  recovery_email text not null,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  attempts smallint not null default 0 check (attempts between 0 and 6),
  expires_at timestamptz not null,
  used_at timestamptz,
  last_sent_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists meridian_staff_setup_email_recent_idx on public.meridian_portal_staff_setup_challenges(recovery_email, created_at desc);
create table if not exists public.meridian_portal_staff_audit_log (
  id bigint generated always as identity primary key,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_username text not null,
  action text not null,
  target_type text,
  target_id text,
  details jsonb not null default '{}'::jsonb check (octet_length(details::text) <= 4000),
  created_at timestamptz not null default now()
);
alter table public.reports add column if not exists staff_reviewed_by uuid references auth.users(id) on delete set null;
alter table public.tutor_verification_requests add column if not exists staff_reviewed_by uuid references auth.users(id) on delete set null;
alter table public.mentor_achievements add column if not exists staff_reviewed_by uuid references auth.users(id) on delete set null;
alter table public.meridian_user_restrictions add column if not exists staff_updated_by uuid references auth.users(id) on delete set null;
create index if not exists meridian_staff_audit_recent_idx on public.meridian_portal_staff_audit_log(created_at desc);

alter table public.meridian_portal_staff_accounts enable row level security;
alter table public.meridian_portal_staff_roles enable row level security;
alter table public.meridian_portal_staff_invites enable row level security;
alter table public.meridian_portal_staff_bootstrap_state enable row level security;
alter table public.meridian_portal_staff_setup_challenges enable row level security;
alter table public.meridian_portal_staff_audit_log enable row level security;
revoke all on public.meridian_portal_staff_accounts, public.meridian_portal_staff_roles,
  public.meridian_portal_staff_invites, public.meridian_portal_staff_bootstrap_state, public.meridian_portal_staff_setup_challenges,
  public.meridian_portal_staff_audit_log from public, anon, authenticated;
grant all on public.meridian_portal_staff_accounts, public.meridian_portal_staff_roles,
  public.meridian_portal_staff_invites, public.meridian_portal_staff_bootstrap_state, public.meridian_portal_staff_setup_challenges,
  public.meridian_portal_staff_audit_log to service_role;
grant usage, select on sequence public.meridian_portal_staff_audit_log_id_seq to service_role;

-- No direct table grants are exposed to browser identities. This check is usable
-- by server-side integrations and does not grant access based on profile roles.
create or replace function public.meridian_staff_has_role(p_role text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.meridian_portal_staff_accounts a
    join public.meridian_portal_staff_roles r on r.user_id = a.user_id
    where a.user_id = (select auth.uid()) and a.status = 'active'
      and (r.role = 'admin' or r.role = p_role)
  );
$$;
revoke all on function public.meridian_staff_has_role(text) from public, anon, authenticated;

-- Atomically consumes a verified email challenge and the one-time invitation.
create or replace function public.meridian_staff_consume_setup(p_challenge uuid, p_code_hash text)
returns table(username text, username_normalized text, display_name text, recovery_email text, invite_hash text, roles text[], mode text, user_id uuid, internal_email text)
language plpgsql security definer set search_path = '' as $$
declare c public.meridian_portal_staff_setup_challenges%rowtype; i public.meridian_portal_staff_invites%rowtype; account public.meridian_portal_staff_accounts%rowtype; granted text[];
begin
  select * into c from public.meridian_portal_staff_setup_challenges where id=p_challenge for update;
  if not found or c.used_at is not null or c.expires_at <= now() or c.attempts >= 6 then
    raise exception 'Setup code expired. Request a new invitation code.' using errcode='42501';
  end if;
  if c.code_hash <> p_code_hash then
    update public.meridian_portal_staff_setup_challenges set attempts=attempts+1 where id=c.id;
    return;
  end if;
  if c.mode='setup' then
    select * into i from public.meridian_portal_staff_invites where code_hash=c.invite_hash for update;
    if not found or i.used_at is not null or i.expires_at <= now() then
      raise exception 'Invitation expired or already used.' using errcode='42501';
    end if;
    if exists(select 1 from public.meridian_portal_staff_accounts where username_normalized=c.username_normalized) then
      raise exception 'That staff username is already taken.' using errcode='23505';
    end if;
    granted := i.roles;
    update public.meridian_portal_staff_invites set used_at=now() where id=i.id;
  else
    select * into account from public.meridian_portal_staff_accounts where user_id=c.recovery_user_id and status='setup_pending' for update;
    if not found or account.username_normalized<>c.username_normalized or account.recovery_email<>c.recovery_email then
      raise exception 'Recovery is no longer available for this account.' using errcode='42501';
    end if;
    select array_agg(role) into granted from public.meridian_portal_staff_roles where user_id=account.user_id;
    if coalesce(cardinality(granted),0)=0 then raise exception 'This staff account has no active role.' using errcode='42501'; end if;
  end if;
  update public.meridian_portal_staff_setup_challenges set used_at=now() where id=c.id;
  if c.mode='setup' then
    return query select c.username,c.username_normalized,c.display_name,c.recovery_email,c.invite_hash,granted,c.mode,null::uuid,null::text;
  else
    return query select account.username,account.username_normalized,account.display_name,account.recovery_email,null::text,granted,c.mode,account.user_id,account.internal_email;
  end if;
end;
$$;
revoke all on function public.meridian_staff_consume_setup(uuid,text) from public, anon, authenticated;
grant execute on function public.meridian_staff_consume_setup(uuid,text) to service_role;

create or replace function public.meridian_staff_create_bootstrap_invite(p_code_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare expiry timestamptz := now() + interval '48 hours'; invite_id uuid; state public.meridian_portal_staff_bootstrap_state%rowtype;
begin
  select * into state from public.meridian_portal_staff_bootstrap_state where singleton=true for update;
  if exists(select 1 from public.meridian_portal_staff_accounts where status in ('active','setup_pending')) then
    raise exception 'Initial Admin setup is already complete.' using errcode='42501';
  end if;
  if state.consumed_at is not null and exists(select 1 from public.meridian_portal_staff_invites where id=state.consumed_by_invite and used_at is null and expires_at>now()) then
    raise exception 'An initial Admin invitation is already active.' using errcode='42501';
  end if;
  update public.meridian_portal_staff_bootstrap_state set consumed_at=null,consumed_by_invite=null where singleton=true;
  insert into public.meridian_portal_staff_invites(code_hash,roles,expires_at) values(p_code_hash,array['admin']::text[],expiry) returning id into invite_id;
  update public.meridian_portal_staff_bootstrap_state set consumed_at=now(),consumed_by_invite=invite_id where singleton=true and consumed_at is null;
  if not found then raise exception 'Initial Admin setup has already been used.' using errcode='42501'; end if;
  return expiry;
end;
$$;
revoke all on function public.meridian_staff_create_bootstrap_invite(text) from public, anon, authenticated;
grant execute on function public.meridian_staff_create_bootstrap_invite(text) to service_role;

comment on table public.meridian_portal_staff_accounts is 'Separate Meridian staff identities; not linked to learner/mentor profiles.';
comment on table public.meridian_portal_staff_setup_challenges is 'Short-lived email verification codes for one-time staff invitation setup.';
comment on table public.meridian_portal_staff_audit_log is 'Audit trail for staff sign-ins, role changes, moderation and finance actions. Never store document contents or credentials.';
commit;
