import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import type { InstalledMod, SyncedSetup } from '../src/shared/types'

/** The account's tables, as Supabase would keep them. */
const db = { game_setups: new Map<unknown, any>(), user_settings: new Map<unknown, any>() }
let readFails = false
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    let changed: (event: string, session: unknown) => void = () => {}
    return {
      auth: {
        onAuthStateChange: (f: typeof changed) => { changed = f },
        getSession: async () => ({ data: { session: null } }),
        verifyOtp: async () => { changed('SIGNED_IN', { user: { id: 'u', user_metadata: {}, app_metadata: {} } }); return {} },
        signOut: async () => ({}),
      },
      from: (table: 'game_setups' | 'user_settings') => ({
        upsert: async (rows: any) => {
          const all = [rows].flat()
          if (new Set(all.map((r) => r.app_id)).size < all.length) return { error: new Error('cannot affect row a second time') }
          for (const r of all) db[table].set(r.app_id ?? r.user_id, structuredClone(r))
          return {}
        },
        select: () => {
          const answer = readFails ? { data: null, error: new Error('offline') } : { data: structuredClone([...db[table].values()]) }
          return Object.assign(Promise.resolve(answer), { maybeSingle: async () => ({ ...answer, data: answer.data?.[0] ?? null }) })
        },
      }),
    }
  },
}))

const SKYRIM = 489830
let games: typeof import('../src/main/games')
let account: typeof import('../src/main/account')
let store: typeof import('../src/main/store')
const remote = (n: number, updatedAt = 'other-pc'): void => {
  const mods = Array.from({ length: n }, (_, i) => ({ source: 'nexus' as const, sourceId: String(9000 + i), name: `m${i}`, enabled: true, priority: i }))
  const data: SyncedSetup = { appId: SKYRIM, name: 'Skyrim', links: {}, mods, updatedAt }
  db.game_setups.set(SKYRIM, { app_id: SKYRIM, data })
}
const synced = (): string[] => (db.game_setups.get(SKYRIM).data as SyncedSetup).mods.map((m) => m.sourceId)
async function signIn(): Promise<void> {
  account.initAccount(() => {}, () => {})
  await account.signIn('steam')
  await account.handleAuthCallback('himo://auth/callback?token_hash=t')
}

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('MAIN_VITE_SUPABASE_URL', 'https://x.invalid')
  vi.stubEnv('MAIN_VITE_SUPABASE_ANON_KEY', 'k')
  db.game_setups.clear(); db.user_settings.clear(); readFails = false
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  store = await import('../src/main/store')
  store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  games = await import('../src/main/games')
  account = await import('../src/main/account')
  await games.scan()
})

it('signing in on another PC keeps the account’s mods and takes in its settings', async () => {
  remote(40)
  db.user_settings.set('u', { user_id: 'u', data: { theme: 'dark', showAdult: true, autoDeploy: false, links: { '1': { nexus: 'theirs' }, '2': { nexus: 'theirs' } } } })
  store.updateSettings({ theme: 'light', links: { '2': { nexus: 'mine' } } })
  await signIn()
  expect(account.accountState().error).toBeUndefined()
  expect(synced()).toHaveLength(40)
  expect(store.settings()).toMatchObject({ theme: 'dark', showAdult: true, autoDeploy: false, links: { '1': { nexus: 'theirs' }, '2': { nexus: 'mine' } } })
  expect(db.user_settings.get('u').data.theme).toBe('dark')
  // Games the account doesn't have go up all the same.
  expect(db.game_setups.has(3000001)).toBe(true)
  const plan = await account.restorePlan()
  expect(plan.find((p) => p.appId === SKYRIM)).toMatchObject({ held: true })
  expect(plan.find((p) => p.appId === SKYRIM)!.toInstall).toHaveLength(40)
  expect(plan.find((p) => p.appId === 3000001)).toMatchObject({ held: false })
})

it('keeps holding back until the user keeps this PC’s list; then removing a mod syncs', async () => {
  remote(3)
  await signIn()
  await account.syncNow()
  expect(synced()).toHaveLength(3)
  await account.keepLocalSetup(SKYRIM)
  expect(synced()).toContain('12604')
  expect(synced()).toHaveLength(2)
  await games.uninstall('489830', 'e5f6a7b8')
  await account.syncNow()
  expect(synced()).toEqual(['12604'])
  // Another PC adds one: this PC's list no longer goes over it.
  remote(1, 'later')
  await account.syncNow()
  expect(synced()).toEqual(['9000'])
})

it('uploads nothing when the account can’t be read', async () => {
  remote(3)
  readFails = true
  await signIn()
  expect(account.accountState().error).toMatch(/offline/)
  expect(synced()).toHaveLength(3)
  expect(db.user_settings.size).toBe(0)
})

it('syncs one list for a game two launchers have', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'himo-copy-'))
  await games.addCustomGame('The Elder Scrolls V: Skyrim Special Edition', dir)
  const copy = games.games().find((g) => g.id.startsWith('custom:'))!
  games.localGame(copy.id).appId = SKYRIM
  const f = games.folderOf(copy.id)
  const mod: InstalledMod = { key: 'cccc1111', source: 'local', sourceId: 'x', name: 'x', enabled: true, priority: 1, installedAt: '', files: 0 }
  f.save({ mods: [mod], deployment: null })
  await signIn()
  expect(account.accountState().error).toBeUndefined()
  expect(synced()).toContain('12604')
})
