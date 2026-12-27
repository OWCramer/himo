// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { join } from 'node:path'
import type { AccountState, Game, RestorePlan, Settings, SignInProvider, SyncedSetup } from '@shared/types'
import { folderOf, games, serial, setEnabled, toGame } from './games'
import { deploy } from './mods/deploy'
import { pairUp, replacedBy } from './mods/same'
import { applyProfile, currentProfiles } from './profiles'
import { trackedInstall, trackedLink } from './jobs'
import { paths, readJson, secrets, settings, updateSettings, writeJson } from './store'

/**
 * Accounts and sync, through Supabase. Sign-in is with Steam, in the user's browser, through the
 * steam-auth edge function; it comes back on himo://auth/callback with a one-time token. The
 * session is kept in the OS keychain.
 *
 * What syncs is each game's setup (which mods, from where, enabled, in what order) and the
 * settings; never mod files, API keys or local paths. Restoring re-downloads the mods.
 *
 * Several PCs share one account, so a PC only uploads over what it has seen: it remembers which
 * version of each game's list it last uploaded (sync.json). When the account's is another one (a
 * first sign-in here, or a change from another PC) and has mods this PC doesn't, this PC's list is
 * held back until those are restored, or the user says to keep this PC's.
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
let settingsAdopted: () => void = () => {}

export function initAccount(onChange: (s: AccountState) => void, open: (url: string) => void, adopted: () => void = () => {}): void {
  publish = onChange
  openUrl = open
  settingsAdopted = adopted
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
    mods: mods.map(({ source, sourceId, fileId, part, file, name, modName, fileName, version, enabled, priority, url, dependency, choices }) =>
      // A pasted link can carry a key (MEGA's #…, a signed share link's ?…): it stays on this PC,
      // and the mod is listed by name only, like a mod from a file.
      source === 'link' && /[#?]/.test(sourceId)
        ? { source: 'local' as const, sourceId: '', name, version, enabled, priority, dependency }
        : { source, sourceId, fileId, part, file, name, modName, fileName, version, enabled, priority, url: source === 'link' && url && /[#?]/.test(url) ? undefined : url, dependency, choices }),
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
    const here = pairUp(setup.mods, state.mods)
    const keyOf = (i: number): string | undefined => here.get(i)?.key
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

/** What this PC last agreed on with each account: the `updatedAt` of each game's list it uploaded, by
 *  Steam app id, and whether the account's settings have been taken in. */
interface Seen { games: Record<string, string>; settings?: boolean }
const seenFile = (): string => join(paths.data, 'sync.json')
const seenBy = (user: string): Seen => {
  const s = readJson<Record<string, Seen>>(seenFile(), {})[user]
  return { games: s?.games ?? {}, settings: s?.settings }
}
const remember = (user: string, seen: Seen): void => writeJson(seenFile(), { ...readJson<Record<string, Seen>>(seenFile(), {}), [user]: seen })

/** The copy of a game that syncs, where several launchers have it (one list per Steam app id): Steam's first. */
function gameFor(appId: number, all: Game[] = games()): Game | undefined {
  return all.find((g) => g.appId === appId && g.store === 'steam' && !g.bottle) ?? all.find((g) => g.appId === appId && !g.bottle)
}

/** The account's mods this PC lacks and could install. */
function missingHere(setup: SyncedSetup, game: Game | undefined): SyncedSetup['mods'] {
  const have = game ? folderOf(game.id).load().mods : []
  const here = pairUp(setup.mods, have)
  return setup.mods.filter((m, i) => m.source !== 'local' && m.source !== 'fork' && !m.dependency && !here.has(i))
}

/** The settings that follow the account. */
function adopt(s: Partial<Settings>): void {
  const mine = settings()
  updateSettings({
    theme: s.theme ?? mine.theme,
    showAdult: s.showAdult ?? mine.showAdult,
    autoDeploy: s.autoDeploy ?? mine.autoDeploy,
    // Never in place of links the user set on this PC.
    links: Object.fromEntries([...new Set([...Object.keys(s.links ?? {}), ...Object.keys(mine.links)])].map((id) => [id, { ...s.links?.[id], ...mine.links[id] }])),
  })
  settingsAdopted()
}

/** Games being restored now: their half-installed lists aren't uploaded. */
const restoring = new Set<number>()

let current: Promise<unknown> = Promise.resolve()
/** Uploads the setup of every game that has mods (but see `Seen`), and the settings. One at a time. */
export function syncNow(): Promise<AccountState> {
  const next = current.then(upload)
  current = next.catch(() => {})
  return next
}

async function upload(): Promise<AccountState> {
  if (!client || !session) return accountState()
  const user = session.user.id
  state.syncing = true
  publish(accountState())
  try {
    // What the account has comes first: if it can't be read, nothing is uploaded over it.
    const remote = await client.from('game_setups').select('app_id, data')
    if (remote.error) throw remote.error
    const theirs = new Map((remote.data ?? []).map((r) => [r.app_id as number, r.data as SyncedSetup]))
    const seen = seenBy(user)
    if (!seen.settings) {
      const kept = await client.from('user_settings').select('data').maybeSingle()
      if (kept.error) throw kept.error
      if (kept.data?.data) adopt(kept.data.data as Partial<Settings>)
    }
    const all = games()
    const rows = all
      // Synced by Steam app id: games Steam doesn't sell (app id 0) stay on this PC.
      .filter((g) => g.appId > 0 && gameFor(g.appId, all)?.id === g.id && g.mods > 0 && !restoring.has(g.appId))
      .filter((g) => { const t = theirs.get(g.appId); return !t || t.updatedAt === seen.games[g.appId] || missingHere(t, g).length === 0 })
      .map((g) => ({ user_id: user, app_id: g.appId, data: setupOf(g.id), updated_at: new Date().toISOString() }))
    // Signed out (or in as someone else) meanwhile: these aren't that account's.
    if (session?.user.id !== user) return accountState()
    if (rows.length > 0) {
      const { error } = await client.from('game_setups').upsert(rows, { onConflict: 'user_id,app_id' })
      if (error) throw error
      remember(user, { ...seen, games: { ...seen.games, ...Object.fromEntries(rows.map((r) => [r.app_id, r.data.updatedAt])) } })
    }
    // Only these: nothing that names a folder on this PC (custom games, mod folders, mappings files).
    const { theme, showAdult, autoDeploy, links, sources } = settings()
    const { error } = await client.from('user_settings').upsert({ user_id: user, data: { theme, showAdult, autoDeploy, links, sources }, updated_at: new Date().toISOString() })
    if (error) throw error
    remember(user, { ...seenBy(user), settings: true })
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
  // Settings follow the account too, unless this PC has changes that aren't uploaded yet.
  const remote = await client.from('user_settings').select('data').maybeSingle()
  if (remote.data?.data && !pending && !state.syncing && !state.error) adopt(remote.data.data as Partial<Settings>)
  const local = games()
  const seen = session ? seenBy(session.user.id) : { games: {} as Record<string, string> }
  lastSetups.clear()
  return (data ?? []).map((row) => {
    const setup = row.data as SyncedSetup
    lastSetups.set(setup.appId, setup)
    const game = gameFor(setup.appId, local)
    const toInstall = missingHere(setup, game)
    return {
      appId: setup.appId,
      name: setup.name,
      installed: !!game,
      toInstall,
      held: !!game && game.mods > 0 && toInstall.length > 0 && seen.games[setup.appId] !== setup.updatedAt,
      skipped: setup.mods.filter((m) => m.source === 'local' || m.source === 'fork').map((m) => m.name),
    }
  })
}

/** The user keeps this PC's list for a game: it goes over the account's. */
export async function keepLocalSetup(appId: number): Promise<AccountState> {
  if (!client || !session) throw new Error('Sign in first.')
  const user = session.user.id
  const { data, error } = await client.from('game_setups').select('app_id, data')
  if (error) throw error
  const theirs = (data ?? []).find((r) => r.app_id === appId)?.data as SyncedSetup | undefined
  const seen = seenBy(user)
  if (theirs) remember(user, { ...seen, games: { ...seen.games, [appId]: theirs.updatedAt } })
  return syncNow()
}

/** Installs the synced mods of these games (those Steam has installed), one at a time and
 *  lowest priority first so the order comes out as it was, then turns off the ones that were
 *  off. Returns how many mods were queued. */
export async function restore(appIds: number[]): Promise<number> {
  const plan = await restorePlan()
  let queued = 0
  for (const p of plan.filter((x) => appIds.includes(x.appId) && x.installed && !restoring.has(x.appId))) {
    const game = gameFor(p.appId)!
    const mods = [...p.toInstall].sort((a, b) => a.priority - b.priority)
    queued += mods.length
    const setup = lastSetups.get(p.appId)
    restoring.add(p.appId)
    void (async () => {
      for (const m of mods) {
        if (m.source === 'local' || m.source === 'fork') continue
        const chosen: Record<string, string> = m.choices ? { choices: JSON.stringify(m.choices) } : {}
        const { done } = m.source === 'link' ? trackedLink(game.id, m.sourceId, chosen) : trackedInstall(game.id, m.source, m.sourceId, m.fileId, { ...(m.part ? { separate: '1' } : {}), ...chosen })
        if (!(await done) || m.enabled) continue
        const installed = replacedBy(folderOf(game.id).load().mods, m)
        if (installed) await setEnabled(game.id, installed.key, false)
      }
      if (setup) await restoreProfiles(game.id, setup).catch(() => {})
    })().catch(() => {}).finally(() => { restoring.delete(p.appId); scheduleSync() })
  }
  return queued
}
