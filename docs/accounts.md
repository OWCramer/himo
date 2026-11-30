# Setting up accounts

Himo’s accounts run on [Supabase](https://supabase.com). The app talks to it directly with the project’s public anon key; row-level security means each user can only read and write their own rows. Nothing else is hosted.

## 1. Project and database

1. Create a Supabase project.
2. With the [Supabase CLI](https://supabase.com/docs/guides/cli): `supabase link --project-ref <ref>`, then `supabase db push` to create `game_setups` and `user_settings` from `supabase/migrations/`.

## 2. Sign-in providers

In **Authentication → URL Configuration**, add `himo://auth/callback` to the redirect URLs.

In **Authentication → Providers → Email**, turn **off** “Allow new users to sign up”. Steam users get an address like `<steamid>@steam.himo.invalid`; with email sign-up open, someone could register one of those first.

- **GitHub:** create an OAuth app at github.com/settings/developers with the callback URL Supabase shows, and paste its client ID and secret into the GitHub provider.
- **Google:** create an OAuth client (Web application) in Google Cloud with the callback URL Supabase shows, and paste its ID and secret into the Google provider.
- **Steam:** Steam only speaks OpenID 2.0, so it goes through an edge function:

  ```bash
  supabase functions deploy steam-auth --no-verify-jwt
  supabase secrets set STEAM_WEB_API_KEY=<key>   # optional: Steam names and avatars
  ```

  The function checks Steam’s answer with Steam, makes a user for the Steam ID, and hands the app a one-time token on `himo://auth/callback`.

## 3. The build

Set these as GitHub Actions **variables** (not secrets; they’re public), and in `.env` for `npm run dev`:

```
MAIN_VITE_SUPABASE_URL=https://<ref>.supabase.co
MAIN_VITE_SUPABASE_ANON_KEY=<anon key>
```

Never put the service role key in the app or the repository.

## What’s stored

`game_setups`: per user and Steam app id, the game’s links and its mods (source, id, file, name, version, on/off, order). `user_settings`: theme, adult-content setting, auto-deploy, and the sites each game is linked to. Not stored: mod files, API keys, paths, or anything from the PC beyond that.
