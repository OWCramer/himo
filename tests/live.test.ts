// Talks to the real sites: run with HIMO_LIVE=1 npm test. Skipped otherwise (and in CI).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { gamebanana } from '../src/main/sources/gamebanana'
import { nexus } from '../src/main/sources/nexus'
import { shiori } from '../src/main/sources/shiori'
import { thunderstore } from '../src/main/sources/thunderstore'
import { paths } from '../src/main/store'
import type { Game } from '../src/shared/types'

const live = process.env.HIMO_LIVE === '1'

function game(appId: number, name: string, links: Game['links']): Game {
  return { id: String(appId), appId, name, installPath: '', library: '', buildId: '', windowsBuild: true, links, profile: {}, mods: 0, enabled: 0 }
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

describe.skipIf(!live)('live ModWorkshop and links', () => {
  it('browses ModWorkshop, installs a BLT mod into mods/, and installs from a GitHub link', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const { modworkshop } = await import('../src/main/sources/modworkshop')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    expect(await modworkshop.match!({ appId: 218620, name: 'PAYDAY 2' })).toEqual({ modworkshop: 1 })
    const games = await import('../src/main/games')
    const { trackedInstall, trackedLink } = await import('../src/main/jobs')
    await games.scan()
    const list = await modworkshop.browse(games.toGame('218620'), { query: 'BeardLib' })
    expect(list.items[0]?.name).toBe('BeardLib')
    expect(await trackedInstall('218620', 'modworkshop', '14924').done).toBe(true)
    const install = join(steam, 'steamapps', 'common', 'PAYDAY 2')
    expect(existsSync(join(install, 'mods', 'BeardLib', 'supermod.xml'))).toBe(true)

    const linked = trackedLink('1966720', 'https://github.com/BepInEx/BepInEx')
    const ok = await linked.done
    if (!ok) process.stdout.write(`LINK JOB ${JSON.stringify((await import('../src/main/jobs')).jobs().find((j) => j.id === linked.id))}\n`)
    expect(ok).toBe(true)
    const mods = games.detail('1966720').mods
    expect(mods[0]).toMatchObject({ source: 'link', sourceId: 'https://github.com/BepInEx/BepInEx', name: 'BepInEx' })
    expect(existsSync(join(steam, 'steamapps', 'common', 'Lethal Company', 'winhttp.dll'))).toBe(true)
  }, 240_000)
})

describe.skipIf(!live)('live requirements and links', () => {
  it('reads Nexus and ModWorkshop requirements, resolves mod links, and installs BepInEx 6', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    const games = await import('../src/main/games')
    await games.scan()
    const { modworkshop } = await import('../src/main/sources/modworkshop')
    const stardew = games.toGame('413150')
    const cp = await nexus.detail(stardew, '1915')
    expect(cp.requirements).toContainEqual(expect.objectContaining({ source: 'nexus', modId: '2400' }))
    const menu = await modworkshop.detail(games.toGame('218620'), '58869')
    expect(menu.requirements[0]).toMatchObject({ source: 'modworkshop', modId: '58342' })

    const { resolveModLink } = await import('../src/main/links')
    const all = games.games()
    expect(await resolveModLink('https://www.nexusmods.com/stardewvalley/mods/2400', all)).toEqual({ gameId: '413150', source: 'nexus', modId: '2400' })
    expect(await resolveModLink('https://modworkshop.net/mod/14924', all)).toEqual({ gameId: '218620', source: 'modworkshop', modId: '14924' })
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
