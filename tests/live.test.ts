// Talks to the real sites: run with HIMO_LIVE=1 npm test. Skipped otherwise (and in CI).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { gamebanana } from '../src/main/sources/gamebanana'
import { nexus } from '../src/main/sources/nexus'
import { shiori } from '../src/main/sources/shiori'
import { thunderstore } from '../src/main/sources/thunderstore'
import { paths, updateSettings } from '../src/main/store'
import type { Game } from '../src/shared/types'

const live = process.env.HIMO_LIVE === '1'

function game(appId: number, name: string, links: Game['links']): Game {
  return { id: String(appId), store: 'steam', artVersion: 0, appId, name, installPath: '', library: '', buildId: '', windowsBuild: true, links, profile: {}, mods: 0, enabled: 0 }
}

describe.skipIf(!live)('live sources', () => {
  beforeAll(() => { paths.data = mkdtempSync(join(tmpdir(), 'himo-live-')) })

  it('Nexus: matches, lists, searches and describes', async () => {
    expect(await nexus.match!({ appId: 413150, name: 'Stardew Valley' })).toEqual({ nexus: 'stardewvalley' })
    const g = game(413150, 'Stardew Valley', { nexus: 'stardewvalley' })
    const top = await nexus.browse(g, {})
    expect(top.items[0]?.name).toMatch(/SMAPI/)
    const search = await nexus.browse(g, { query: 'tractor' })
    expect(search.items.length).toBeGreaterThan(0)
    const d = await nexus.detail(g, '2400')
    expect(d.files.length).toBeGreaterThan(0)
    expect(d.descriptionFormat).toBe('bbcode')
    expect(d.name).toMatch(/SMAPI/)
    // The mod's whole gallery (v3), not just its main picture.
    const gallery = await nexus.detail(game(3000001, 'DragonSword: Awakening', { nexus: 'dragonswordawakening' }), '126')
    expect(gallery.images.length).toBeGreaterThan(5)
    const next = await nexus.browse(g, { page: 1 })
    expect(next.items[0]?.id).not.toBe(top.items[0]?.id)
  }, 30_000)

  it('GameBanana: a requirement that is a tool is a link, not a mod', async () => {
    const d = await gamebanana.detail(game(0, 'Arknights: Endfield', { gamebanana: 21842 }), '677039')
    expect(d.requirements).toContainEqual(expect.objectContaining({ name: 'EFMI', notes: 'GameBanana tool' }))
    expect(d.requirements.some((r) => r.source)).toBe(false)
  }, 30_000)

  it('GameBanana: matches, lists and resolves a download', async () => {
    expect(await gamebanana.match!({ appId: 367520, name: 'Hollow Knight' })).toEqual({ gamebanana: 8609 })
    const g = game(367520, 'Hollow Knight', { gamebanana: 8609 })
    const list = await gamebanana.browse(g, {})
    expect(list.items.length).toBeGreaterThan(0)
    const r = await gamebanana.resolve(g, list.items[0]!.id)
    expect(r.downloads[0]?.url).toMatch(/^https:\/\/gamebanana\.com\/dl\//)
  }, 30_000)

  it('Thunderstore: matches, lists and resolves dependencies', async () => {
    expect(await thunderstore.match!({ appId: 1966720, name: 'Lethal Company' })).toEqual({ thunderstore: 'lethal-company' })
    const g = game(1966720, 'Lethal Company', { thunderstore: 'lethal-company' })
    const list = await thunderstore.browse(g, { query: 'MoreCompany' })
    expect(list.items.some((i) => i.id === 'notnotnotswipez-MoreCompany')).toBe(true)
    const r = await thunderstore.resolve(g, 'notnotnotswipez-MoreCompany')
    expect(r.dependencies?.[0]?.modId).toBe('BepInEx-BepInExPack')
  }, 60_000)

  it('Shiori: lists a listed game’s patches', async () => {
    const list = await shiori.browse(game(2122430, 'Renai Royale', { shiori: true }), {})
    expect(list.unavailable ?? list.items.length).toBeTruthy()
  }, 30_000)
})

describe.skipIf(!live)('live install', () => {
  it('installs a Thunderstore mod and its BepInEx dependency into the game', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync, statSync } = await import('node:fs')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    updateSettings({ onboarded: true })
    const games = await import('../src/main/games')
    const { trackedInstall } = await import('../src/main/jobs')
    await games.scan()
    const { done } = trackedInstall('1966720', 'thunderstore', 'notnotnotswipez-MoreCompany')
    expect(await done).toBe(true)
    const detail = games.detail('1966720')
    expect(detail.mods.map((m) => m.sourceId).sort()).toEqual(['BepInEx-BepInExPack', 'notnotnotswipez-MoreCompany'])
    expect(detail.mods.find((m) => m.sourceId === 'BepInEx-BepInExPack')?.dependency).toBe(true)
    const install = join(steam, 'steamapps', 'common', 'Lethal Company')
    // BepInEx beside the .exe; the plugin in its own folder; both hardlinks into staging.
    expect(existsSync(join(install, 'winhttp.dll'))).toBe(true)
    expect(existsSync(join(install, 'BepInEx', 'core', 'BepInEx.dll'))).toBe(true)
    expect(existsSync(join(install, 'BepInEx', 'plugins', 'notnotnotswipez-MoreCompany', 'MoreCompany.dll'))).toBe(true)
    expect(detail.deploy).toMatchObject({ inSync: true, method: 'hardlink' })
    expect(statSync(join(install, 'winhttp.dll')).nlink).toBe(2)
    await games.purgeGame('1966720')
    expect(existsSync(join(install, 'winhttp.dll'))).toBe(false)
    expect(existsSync(join(install, 'Lethal Company.exe'))).toBe(true)
  }, 180_000)
})

describe.skipIf(!live)('live matching', () => {
  it('links names with punctuation, ™ and versions, and only suggests sequels', async () => {
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    expect(await nexus.match!({ appId: 524220, name: 'NieR:Automata™' })).toEqual({ nexus: 'nierautomata' })
    expect(await nexus.match!({ appId: 1113560, name: 'NieR Replicant™ ver.1.22474487139...' })).toEqual({ nexus: 'nierreplicant' })
    expect(await gamebanana.match!({ appId: 524220, name: 'NieR:Automata™' })).toEqual({ gamebanana: 7911 })
    expect(await gamebanana.match!({ appId: 1113560, name: 'NieR Replicant™ ver.1.22474487139...' })).toEqual({ gamebanana: 25387 })
    expect(await thunderstore.match!({ appId: 1966720, name: 'Lethal Company' })).toEqual({ thunderstore: 'lethal-company' })
    // Not linked by itself (the base game's page is a different game), but offered first.
    const silksong = await nexus.findGames!('Hollow Knight: Silksong')
    for (const s of silksong) console.log('  silksong candidate:', s.name, s.score.toFixed(2))
    expect(silksong[0]?.name).toMatch(/Hollow Knight/)
  }, 120_000)
})

describe.skipIf(!live)('live links', () => {
  it('installs from a GitHub link, picking the Windows build', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    updateSettings({ onboarded: true })
    const games = await import('../src/main/games')
    const { trackedLink } = await import('../src/main/jobs')
    await games.scan()
    expect(await trackedLink('1966720', 'https://github.com/BepInEx/BepInEx').done).toBe(true)
    expect(games.detail('1966720').mods[0]).toMatchObject({ source: 'link', sourceId: 'https://github.com/BepInEx/BepInEx', name: 'BepInEx' })
    expect(existsSync(join(steam, 'steamapps', 'common', 'Lethal Company', 'winhttp.dll'))).toBe(true)
  }, 240_000)
})

describe.skipIf(!live)('live requirements and links', () => {
  it('reads Nexus requirements, resolves mod links, and installs BepInEx 6', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    updateSettings({ onboarded: true })
    const games = await import('../src/main/games')
    await games.scan()
    const stardew = games.toGame('413150')
    const cp = await nexus.detail(stardew, '1915')
    expect(cp.requirements).toContainEqual(expect.objectContaining({ source: 'nexus', modId: '2400' }))

    const { resolveModLink } = await import('../src/main/links')
    const all = games.games()
    expect(await resolveModLink('https://www.nexusmods.com/stardewvalley/mods/2400', all)).toEqual({ gameId: '413150', source: 'nexus', modId: '2400' })
    expect(await resolveModLink('https://thunderstore.io/package/notnotnotswipez/MoreCompany/', all)).toEqual({ gameId: '1966720', source: 'thunderstore', modId: 'notnotnotswipez-MoreCompany' })
    expect(await resolveModLink('https://www.nexusmods.com/skyrim/mods/1', all)).toBeNull() // not installed here

    const { trackedLoader } = await import('../src/main/jobs')
    expect(await trackedLoader('2527500', 'bepinex6').done).toBe(true)
    const miside = join(steam, 'steamapps', 'common', 'MiSide')
    expect(existsSync(join(miside, 'winhttp.dll'))).toBe(true)
    expect(existsSync(join(miside, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll'))).toBe(true)
    expect(games.detail('2527500').unmet).toEqual({})
  }, 240_000)
})

describe.skipIf(!live)('live mod updates', () => {
  it('finds a newer version and updates in place, keeping order and on/off', async () => {
    const { execFileSync } = await import('node:child_process')
    const { readFileSync, writeFileSync } = await import('node:fs')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    updateSettings({ onboarded: true })
    const games = await import('../src/main/games')
    const jobs = await import('../src/main/jobs')
    const { checkUpdates } = await import('../src/main/modUpdates')
    await games.scan()
    expect(await jobs.trackedInstall('1966720', 'thunderstore', 'notnotnotswipez-MoreCompany', '1.9.0').done).toBe(true)
    let mods = games.detail('1966720').mods
    const old = mods.find((m) => m.sourceId === 'notnotnotswipez-MoreCompany')!
    await games.setEnabled('1966720', old.key, false)
    // A GitHub link whose recorded version is behind.
    expect(await jobs.trackedLink('1966720', 'https://github.com/BepInEx/BepInEx').done).toBe(true)
    const state = join(steam, 'Himo', '1966720', 'state.json')
    const s = JSON.parse(readFileSync(state, 'utf8'))
    for (const m of s.mods) if (m.source === 'link') m.version = '5.4.20'
    writeFileSync(state, JSON.stringify(s))

    expect(await checkUpdates(['1966720'])).toBe(2)
    const updates = games.detail('1966720').updates
    expect(updates[old.key]?.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(await jobs.updateMod('1966720', old.key).done).toBe(true)
    mods = games.detail('1966720').mods
    const now = mods.find((m) => m.sourceId === 'notnotnotswipez-MoreCompany')!
    expect(now.version).not.toBe('1.9.0')
    expect(now).toMatchObject({ enabled: false, priority: old.priority })
    expect(games.detail('1966720').updates[now.key]).toBeUndefined()
  }, 240_000)
})

describe.skipIf(!live)('AI Studio tools', () => {
  beforeAll(() => { paths.data = mkdtempSync(join(tmpdir(), 'himo-live-tools-')) })

  it('installs the pinned tools from their releases (hash checked) and runs them', async () => {
    const { devTools, installDevTool, runDevTool } = await import('../src/main/studio/devtools')
    for (const t of devTools().filter((x) => x.canInstall && !x.installed)) {
      const after = await installDevTool(t.id)
      expect(after.find((x) => x.id === t.id)).toMatchObject({ installed: true, own: true })
      expect(await runDevTool(t.id, ['--version'], tmpdir())).toMatch(new RegExp(`${t.id}|\\d+\\.\\d+`, 'i')) // its name or its version
    }
  }, 120_000)
})
