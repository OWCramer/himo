/// <reference types="electron-vite/node" />

interface ImportMetaEnv {
  /** The Supabase project accounts use; without it the account features are hidden. */
  readonly MAIN_VITE_SUPABASE_URL?: string
  readonly MAIN_VITE_SUPABASE_ANON_KEY?: string
  /** Steam sign-in under Himo's domain (https://login.himo.app/steam); see workers/login. */
  readonly MAIN_VITE_STEAM_LOGIN_URL?: string
  /** "true" when the macOS build is signed with a Developer ID, so it can update itself. */
  readonly MAIN_VITE_MAC_SIGNED?: string
  /** The application slug Nexus Mods issues on registration; turns on Nexus sign-in (SSO). */
  readonly MAIN_VITE_NEXUS_SLUG?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
