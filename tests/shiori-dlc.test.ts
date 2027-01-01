import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Game } from '../src/shared/types'

vi.mock('../src/main/sources/http', async (original) => ({
  ...(await original<object>()),
  cached: (_key: string, _ms: number, get: () => unknown) => get(),
  getJson: async (url: string) => url.endsWith('index.json')
    ? { games: { 100: { title: 'A Novel', patches: 1 } } }
    : { patches: [{ id: 'dlc', name: '18+ DLC on Steam', kind: 'adult', adult: true, official: true, by: 'Steam', source: { site: 'x', page: 'https://example.com' }, files: [{ host: 'steam', url: 'https://store.steampowered.com/app/200', dlc: 200, name: null, size: null }] }] },
}))
const { shiori } = await import('../src/main/sources/shiori')

let apps: string
let game: Game
/** The game's manifest, as Steam writes it. */
const manifest = (depots: string, config = ''): void => writeFileSync(join(apps, 'appmanifest_100.acf'),
  `"AppState"\n{\n"appid" "100"\n"InstalledDepots"\n{\n"101"\n{\n"manifest" "1"\n"size" "5"\n}\n${depots}}\n"UserConfig"\n{\n"language" "english"\n${config}}\n}\n`)
const OURS = '"201"\n{\n"manifest" "2"\n"size" "5"\n"dlcappid" "200"\n}\n'
const state = async () => (await shiori.detail(game, 'dlc')).dlc

beforeEach(() => {
  apps = join(mkdtempSync(join(tmpdir(), 'himo-dlc-')), 'steamapps')
  mkdirSync(join(apps, 'common', 'A Novel'), { recursive: true })
  game = { id: '100', store: 'steam', appId: 100, name: 'A Novel', installPath: join(apps, 'common', 'A Novel') } as Game
})

describe('the sidebar’s count', () => {
  it('has patches Steam installed, apart from Himo’s own mods', async () => {
    manifest(OURS + '}\n"installdir" "A Novel"\n"name" "A Novel"\n"Rest"\n{\n')
    process.env.HIMO_STEAM_ROOT = join(apps, '..')
    const store = await import('../src/main/store')
    store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    const games = await import('../src/main/games')
    await games.scan()
    expect(games.toGame('100').steamPatches).toBeUndefined()
    store.updateSettings({ onboarded: true, showAdult: true })
    await games.readSteamPatches()
    expect(games.toGame('100')).toMatchObject({ steamPatches: 1, mods: 0, enabled: 0 })
    store.updateSettings({ showAdult: false })
    expect(games.toGame('100').steamPatches).toBeUndefined()
  })
})

describe('a Shiori patch that’s Steam DLC', () => {
  it('is installed when one of the game’s depots belongs to it', async () => {
    manifest(OURS)
    expect(await state()).toEqual({ appId: 200, state: 'installed' })
    await expect(shiori.resolve(game, 'dlc')).rejects.toThrow('already installed')
  })

  it('is off when it’s switched off in Steam', async () => {
    manifest(OURS, '"DisabledDLC" "150,200"\n')
    expect(await state()).toEqual({ appId: 200, state: 'off' })
  })

  it('isn’t seen with no depot, or only another DLC’s, and its store page opens', async () => {
    manifest(OURS.replace('"200"', '"2000"'), '"DisabledDLC" "2000"\n')
    expect(await state()).toEqual({ appId: 200, state: 'unseen' })
    await expect(shiori.resolve(game, 'dlc')).rejects.toMatchObject({ url: 'https://store.steampowered.com/app/200/' })
  })

  it('says nothing either way without a manifest, or for another launcher’s game', async () => {
    expect((await state())?.state).toBeUndefined()
    manifest(OURS)
    game = { ...game, store: 'epic' }
    expect(await state()).toEqual({ appId: 200, state: undefined })
  })
})
