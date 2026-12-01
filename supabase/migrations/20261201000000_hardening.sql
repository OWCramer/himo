-- Defence in depth on top of row-level security: signed-out requests (the anon role) get no
-- access at all to the sync tables.
revoke all on table public.game_setups from anon;
revoke all on table public.user_settings from anon;

-- Steam sign-in answers already used, so a callback can't be replayed. Only the steam-auth
-- function (the service role) touches it: row-level security is on with no policies, and the
-- API roles have no grants.
create table public.steam_nonces (
  nonce text primary key,
  used_at timestamptz not null default now()
);
alter table public.steam_nonces enable row level security;
revoke all on table public.steam_nonces from anon, authenticated;
