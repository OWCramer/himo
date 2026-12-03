# Setting up accounts

Himo’s accounts run on [Supabase](https://supabase.com). The app talks to it directly with the project’s public anon key; row-level security means each user can only read and write their own rows. Nothing else is hosted.

## 1. Project and database

1. Create a Supabase project.
2. With the [Supabase CLI](https://supabase.com/docs/guides/cli): `supabase link --project-ref <ref>`, then `supabase db push` to create `game_setups` and `user_settings` from `supabase/migrations/`.

## 2. Sign-in providers

In **Authentication → URL Configuration**, add `himo://auth/callback` to the redirect URLs.

Optionally, turn off email sign-up in **Authentication → Providers → Email**: Himo doesn’t use it. (Steam users get an address like `<steamid>@steam.himo.invalid`; the function only signs into an account it created for that Steam ID, so registering one of those addresses gets nobody anything.)

Sign-in is Steam only.

- **Steam:** Steam only speaks OpenID 2.0, so it goes through an edge function:

  ```bash
  supabase functions deploy steam-auth --no-verify-jwt
  ```

  The function checks Steam’s answer with Steam, makes a user for the Steam ID, and hands the app a one-time token on `himo://auth/callback`.

  So that Steam’s page names Himo’s domain, sign-in runs under **login.himo.app**: a Cloudflare Worker (`workers/login`, deployed with `npx wrangler deploy` there) passes `/steam/start` and `/steam/callback` to the function. The function's `STEAM_LOGIN_BASE` secret is `https://login.himo.app/steam`, and the app's `STEAM_LOGIN_URL` build variable is the same.

## 3. The build

Set these as GitHub Actions **variables** (not secrets; they’re public), and in `.env` for `npm run dev`:

```
MAIN_VITE_SUPABASE_URL=https://<ref>.supabase.co
MAIN_VITE_SUPABASE_ANON_KEY=<anon key>
```

Never put the service role key in the app or the repository.

## What’s stored

`game_setups`: per user and Steam app id, the game’s links and its mods (source, id, file, name, version, on/off, order). A mod installed from a pasted link whose address carries a key (MEGA’s `#…`, a signed `?…` share link) is stored by name only. `user_settings`: theme, adult-content setting, auto-deploy, which mod sites are on, and the sites each game is linked to; nothing else from Settings. Not stored: mod files, API keys, folder paths (custom games, mod folders, mappings files), or anything from the PC beyond that. Account → Delete Synced Data removes it all and signs out.

## Security

- **Keys:** the app only carries the project URL and the public anon key. The service role key exists only in Supabase (the edge function reads it from its environment); it's never in the app, the repository or CI.
- **Data:** row-level security on every table; each user reads and writes only their own rows. Signed-out requests have no grants at all. `steam_nonces` has no grants for API roles.
- **Auth:** the only redirect allowed is `himo://auth/callback`; anonymous sign-in, manual linking and email/password sign-in are off; refresh tokens rotate.
- **Steam:** answers must be signed by Steam over every field used, fresh (under five minutes), and unused (nonces are recorded); accounts are pinned to their Steam ID in `app_metadata`, which only the server can write.
- **API:** only the `public` schema is exposed (no GraphQL); SSL is required for database connections.
- `supabase/config.toml` holds these settings; `supabase config push --remote=<ref>` applies them, and `supabase db advisors --remote=<ref>` checks the database.
