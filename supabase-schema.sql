create table if not exists public.fuel_flights (
  id text primary key,
  data jsonb not null check (jsonb_typeof(data) = 'object')
);

create table if not exists public.fuel_sources (
  id text primary key,
  data jsonb not null check (jsonb_typeof(data) = 'object')
);

create table if not exists public.fuel_admins (
  firebase_uid text primary key,
  created_at timestamptz not null default now()
);

insert into public.fuel_admins (firebase_uid)
values
  ('UmoeoRljIFaFFZVrfZ61rfxFBr83'),
  ('poUdzuXUjDgb6QebG1YJU74DAZs2')
on conflict (firebase_uid) do nothing;

alter table public.fuel_flights enable row level security;
alter table public.fuel_sources enable row level security;
alter table public.fuel_admins enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.fuel_flights to anon, authenticated;
grant select, insert, update, delete on public.fuel_sources to anon, authenticated;
revoke all on public.fuel_admins from anon, authenticated;

create or replace function public.is_fuel_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
select coalesce(
    (select auth.jwt() ->> 'email_verified') = 'true'
    and (select auth.jwt() -> 'firebase' ->> 'sign_in_provider') = 'password',
    false
  )
    and exists (
      select 1
      from public.fuel_admins
      where firebase_uid = (select auth.jwt() ->> 'sub')
    );
$$;

revoke all on function public.is_fuel_admin() from public;
grant execute on function public.is_fuel_admin() to anon, authenticated;

drop policy if exists "Verified Firebase users can read flights" on public.fuel_flights;
create policy "Verified Firebase users can read flights"
  on public.fuel_flights for select to anon, authenticated
  using (
    (select auth.jwt() ->> 'email_verified') = 'true'
    and (select auth.jwt() -> 'firebase' ->> 'sign_in_provider') = 'password'
  );

drop policy if exists "Fuel admins can change flights" on public.fuel_flights;
create policy "Fuel admins can change flights"
  on public.fuel_flights for all to anon, authenticated
  using ((select public.is_fuel_admin()))
  with check ((select public.is_fuel_admin()));

drop policy if exists "Verified Firebase users can read sources" on public.fuel_sources;
create policy "Verified Firebase users can read sources"
  on public.fuel_sources for select to anon, authenticated
  using (
    (select auth.jwt() ->> 'email_verified') = 'true'
    and (select auth.jwt() -> 'firebase' ->> 'sign_in_provider') = 'password'
  );

drop policy if exists "Fuel admins can change sources" on public.fuel_sources;
create policy "Fuel admins can change sources"
  on public.fuel_sources for all to anon, authenticated
  using ((select public.is_fuel_admin()))
  with check ((select public.is_fuel_admin()));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fuel_flights'
    ) then
      alter publication supabase_realtime add table public.fuel_flights;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fuel_sources'
    ) then
      alter publication supabase_realtime add table public.fuel_sources;
    end if;
  end if;
end
$$;

-- After running this script, add the Firebase Auth UID of the administrator:
-- insert into public.fuel_admins (firebase_uid) values ('YOUR_FIREBASE_UID');
