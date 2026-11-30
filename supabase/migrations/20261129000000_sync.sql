-- What Himo accounts keep: each game's mod setup, and the app's settings. Never mod files,
-- API keys or paths. Every row belongs to one user, who alone can read or change it.

create table public.game_setups (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  app_id integer not null check (app_id > 0),
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, app_id)
);

create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.game_setups enable row level security;
alter table public.user_settings enable row level security;

create policy "Users read their own setups" on public.game_setups
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users add their own setups" on public.game_setups
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users change their own setups" on public.game_setups
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users delete their own setups" on public.game_setups
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "Users read their own settings" on public.user_settings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users add their own settings" on public.user_settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users change their own settings" on public.user_settings
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Keeps a setup from growing without bound (a game's list of mods is a few KB).
alter table public.game_setups add constraint game_setups_size check (pg_column_size(data) < 512000);
alter table public.user_settings add constraint user_settings_size check (pg_column_size(data) < 64000);
