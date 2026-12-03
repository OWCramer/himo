// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import type { AccountState, RestorePlan, SignInProvider, SyncedSetup } from '@shared/types'
import { folderOf, games, serial, setEnabled, toGame } from './games'
import { deploy } from './mods/deploy'
import { applyProfile, currentProfiles } from './profiles'
import { trackedInstall, trackedLink } from './jobs'
import { secrets, settings, updateSettings } from './store'

/**
 * Accounts and sync, through Supabase. Sign-in is with Steam, in the user's browser, through the
 * steam-auth edge function; it comes back on himo://auth/callback with a one-time token. The
 * session is kept in the OS keychain.
 *
 * What syncs is each game's setup (which mods, from where, enabled, in what order) and the
 * settings; never mod files, API keys or local paths. Restoring re-downloads the mods.
 */
const URL_ = import.meta.env.MAIN_VITE_SUPABASE_URL as string | undefined
const KEY = import.meta.env.MAIN_VITE_SUPABASE_ANON_KEY as string | undefined
export const CALLBACK = 'himo://auth/callback'
/** Steam sign-in's public address (login.himo.app/steam), when the build has one. */
const STEAM_LOGIN = (import.meta.env.MAIN_VITE_STEAM_LOGIN_URL as string | undefined) || undefined

let client: SupabaseClient | null = null
let session: Session | null = null
const state: AccountState = { configured: !!(URL_ && KEY), syncing: false }
let publish: (s: AccountState) => void = () => {}
let openUrl: (url: string) => void = () => {}

export function initAccount(onChange: (s: AccountState) => void, open: (url: string) => void): void {
  publish = onChange
  openUrl = open
  if (!URL_ || !KEY) return
  client = createClient(URL_, KEY, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage: {
        getItem: (k) => secrets.get(`sb:${k}`) ?? null,
        setItem: (k, v) => secrets.set(`sb:${k}`, v),
        removeItem: (k) => secrets.set(`sb:${k}`, null),
      },
    },
  })
  client.auth.onAuthStateChange((_event, s) => {
    session = s
    describeUser()
    publish(accountState())
  })
  void client.auth.getSession().then(({ data }) => {
    session = data.session
    describeUser()
    publish(accountState())
  })
}

function describeUser(): void {
  const u = session?.user
  if (!u) { delete state.user; return }
  const meta = u.user_metadata as Record<string, string | undefined>
  const provider = meta.provider ?? u.app_metadata.provider ?? 'email'
  state.user = {
    id: u.id,
    name: meta.full_name ?? meta.name ?? meta.user_name ?? meta.preferred_username ?? u.email ?? 'Signed in',
    provider,
    avatar: meta.avatar_url ?? meta.picture,
  }
}

export function accountState(): AccountState {
  return { ...state }
}

/** When the user last started signing in: a callback is only taken soon after. */
let signingInSince = 0
const SIGN_IN_WINDOW = 15 * 60_000

/** Sign-in is Steam's, through the steam-auth function (Steam only speaks OpenID 2.0). */
export async function signIn(_provider: SignInProvider): Promise<void> {
  if (!client || !URL_) throw new Error('Accounts aren’t available in this build.')
  signingInSince = Date.now()
  openUrl(`${STEAM_LOGIN ?? `${URL_}/functions/v1/steam-auth`}/start`)
}

/** himo://auth/callback?token_hash=…, from the steam-auth function: a one-time token for a session. */
export async function handleAuthCallback(url: string): Promise<void> {
  if (!client) return
  // Only a sign-in started here: otherwise any page could send a himo:// link that signs the user
  // into someone else's account, whose mod lists Himo would then sync and restore.
  if (!signingInSince || Date.now() - signingInSince > SIGN_IN_WINDOW) return
  signingInSince = 0
  const params = new URL(url).searchParams
  const fail = params.get('error_description') ?? params.get('error')
  try {
    if (fail) throw new Error(fail)
    const tokenHash = params.get('token_hash')
    if (!tokenHash) return
    const result = await client.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })
    if (result.error) throw result.error
    state.error = undefined
    await syncNow()
  } catch (e) {
    state.error = `Couldn’t sign in: ${(e as Error).message}`
    publish(accountState())
  }
}

export async function signOut(): Promise<AccountState> {
  await client?.auth.signOut()
  session = null
  delete state.user
  delete state.lastSync
  publish(accountState())
  return accountState()
}

function setupOf(gameId: string): SyncedSetup {
  const game = toGame(gameId)
  const state = folderOf(gameId).load()
  const mods = state.mods
  const index = new Map(mods.map((m, i) => [m.key, i]))
  const profiles = state.profiles ? currentProfiles(state) : undefined
  return {
    appId: game.appId,
    name: game.name,
    links: { nexus: game.links.nexus, gamebanana: game.links.gamebanana, thunderstore: game.links.thunderstore },
    mods: mods.map(({ source, sourceId, fileId, part, name, version, enabled, priority, url, dependency }) =>
      // A pasted link can carry a key (MEGA's #…, a signed share link's ?…): it stays on this PC,
      // and the mod is listed by name only, like a mod from a file.
      source === 'link' && /[#?]/.test(sourceId)
        ? { source: 'local' as const, sourceId: '', name, version, enabled, priority, dependency }
        : { source, sourceId, fileId, part, name, version, enabled, priority, url: source === 'link' && url && /[#?]/.test(url) ? undefined : url, dependency }),
    profiles: profiles && {
      active: profiles.active,
      list: profiles.list.map((p) => ({ id: p.id, name: p.name, mods: p.mods.filter((m) => index.has(m.key)).map((m) => ({ i: index.get(m.key)!, enabled: m.enabled, priority: m.priority })) })),
    },
    updatedAt: new Date().toISOString(),
  }
}

/** After a restore: the synced profiles, for a game that has none of its own yet, with the
 *  mods matched to the ones now installed. */
async function restoreProfiles(gameId: string, setup: SyncedSetup): Promise<void> {
  if (!setup.profiles || setup.profiles.list.length < 2) return
  await serial(gameId, () => {
    const folder = folderOf(gameId)
    const state = folder.load()
    if (state.profiles) return
    const keyOf = (i: number): string | undefined => {
      const m = setup.mods[i]
      return m && state.mods.find((x) => x.source === m.source && x.sourceId === m.sourceId && (x.part ?? '') === (m.part ?? ''))?.key
    }
    const list = setup.profiles!.list.map((p) => ({
      id: p.id,
      name: p.name,
      mods: p.mods.flatMap((m) => { const key = keyOf(m.i); return key ? [{ key, enabled: m.enabled, priority: m.priority }] : [] }),
    }))
    // The profile that was active on the account's last PC is active here too.
    folder.save({ ...state, profiles: { active: setup.profiles!.active, list } })
    const applied = applyProfile(folder.load(), setup.profiles!.active)
    folder.save(applied)
    if (applied.deployment || settings().autoDeploy) deploy(folder, applied)
  })
}

/** Uploads every game's setup that has mods, and the settings. */
export async function syncNow(): Promise<AccountState> {
  if (!client || !session) return accountState()
  state.syncing = true
  publish(accountState())
  try {
    const rows = games()
      // Synced by Steam app id: games Steam doesn't sell (app id 0) stay on this PC.
      .filter((g) => !g.bottle && g.appId > 0 && g.mods > 0)
      .map((g) => ({ user_id: session!.user.id, app_id: g.appId, data: setupOf(g.id), updated_at: new Date().toISOString() }))
    if (rows.length > 0) {
      const { error } = await client.from('game_setups').upsert(rows, { onConflict: 'user_id,app_id' })
      if (error) throw error
    }
    // Only these: nothing that names a folder on this PC (custom games, mod folders, mappings files).
    const { theme, showAdult, autoDeploy, links, sources } = settings()
    const { error } = await client.from('user_settings').upsert({ user_id: session.user.id, data: { theme, showAdult, autoDeploy, links, sources }, updated_at: new Date().toISOString() })
    if (error) throw error
    state.lastSync = new Date().toISOString()
    state.error = undefined
  } catch (e) {
    state.error = `Sync failed: ${(e as Error).message}`
  } finally {
    state.syncing = false
    publish(accountState())
  }
  return accountState()
}

/** Deletes everything synced for this account (its games' setups and settings) and signs out,
 *  so nothing is uploaded again until the user signs back in. */
export async function deleteSyncedData(): Promise<AccountState> {
  if (!client || !session) throw new Error('Sign in first.')
  const user = session.user.id
  const setups = await client.from('game_setups').delete().eq('user_id', user)
  if (setups.error) throw setups.error
  const kept = await client.from('user_settings').upsert({ user_id: user, data: {}, updated_at: new Date().toISOString() })
  if (kept.error) throw kept.error
  if (pending) { clearTimeout(pending); pending = null }
  return signOut()
}

let pending: NodeJS.Timeout | null = null
/** Called whenever a game's mods change; uploads a few seconds later. */
export function scheduleSync(): void {
  if (!session) return
  if (pending) clearTimeout(pending)
  pending = setTimeout(() => { pending = null; void syncNow() }, 5000)
}

/** The synced setups restorePlan last read, by Steam app id. */
const lastSetups = new Map<number, SyncedSetup>()

/** What restoring would install: each synced game, and the mods it has that this PC doesn't. */
export async function restorePlan(): Promise<RestorePlan[]> {
  if (!client || !session) throw new Error('Sign in first.')
  const { data, error } = await client.from('game_setups').select('app_id, data')
  if (error) throw error
  // Settings follow the account too (but never replace links the user set on this PC).
  const remote = await client.from('user_settings').select('data').maybeSingle()
  if (remote.data?.data) {
    const s = remote.data.data as Partial<ReturnType<typeof settings>>
    updateSettings({ theme: s.theme ?? settings().theme, showAdult: s.showAdult ?? settings().showAdult, autoDeploy: s.autoDeploy ?? settings().autoDeploy })
  }
  const local = games()
  lastSetups.clear()
  return (data ?? []).map((row) => {
    const setup = row.data as SyncedSetup
    lastSetups.set(setup.appId, setup)
    // The same game from any launcher: its Steam copy first.
    const game = local.find((g) => g.appId === setup.appId && g.store === 'steam' && !g.bottle) ?? local.find((g) => g.appId === setup.appId && !g.bottle)
    const have = game ? folderOf(game.id).load().mods : []
    const portable = setup.mods.filter((m) => m.source !== 'local' && m.source !== 'fork')
    return {
      appId: setup.appId,
      name: setup.name,
      installed: !!game,
      toInstall: portable.filter((m) => !m.dependency && !have.some((h) => h.source === m.source && h.sourceId === m.sourceId)),
      skipped: setup.mods.filter((m) => m.source === 'local' || m.source === 'fork').map((m) => m.name),
    }
  })
}

/** Installs the synced mods of these games (those Steam has installed), one at a time and
 *  lowest priority first so the order comes out as it was, then turns off the ones that were
 *  off. Returns how many mods were queued. */
export async function restore(appIds: number[]): Promise<number> {
  const plan = await restorePlan()
  let queued = 0
  for (const p of plan.filter((x) => appIds.includes(x.appId) && x.installed)) {
    const all = games()
    const game = all.find((g) => g.appId === p.appId && g.store === 'steam' && !g.bottle) ?? all.find((g) => g.appId === p.appId && !g.bottle)!
    const mods = [...p.toInstall].sort((a, b) => a.priority - b.priority)
    queued += mods.length
    const setup = lastSetups.get(p.appId)
    void (async () => {
      for (const m of mods) {
        if (m.source === 'local' || m.source === 'fork') continue
        const { done } = m.source === 'link' ? trackedLink(game.id, m.sourceId) : trackedInstall(game.id, m.source, m.sourceId, m.fileId, m.part ? { separate: '1' } : {})
        if (!(await done) || m.enabled) continue
        const installed = folderOf(game.id).load().mods.find((x) => x.source === m.source && x.sourceId === m.sourceId && (x.part ?? '') === (m.part ?? ''))
        if (installed) await setEnabled(game.id, installed.key, false)
      }
      if (setup) await restoreProfiles(game.id, setup).catch(() => {})
    })()
  }
  return queued
}
