/// <reference types="electron-vite/node" />

interface ImportMetaEnv {
  /** The Supabase project accounts use; without it the account features are hidden. */
  readonly MAIN_VITE_SUPABASE_URL?: string
  readonly MAIN_VITE_SUPABASE_ANON_KEY?: string
  /** "true" when the macOS build is signed with a Developer ID, so it can update itself. */
  readonly MAIN_VITE_MAC_SIGNED?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
