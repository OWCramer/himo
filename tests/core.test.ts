import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { archiveType, isLaterPart } from '../src/main/archive'

import { dropboxFile, resolveHost, safeFileName } from '../src/main/download/downloader'
import { words } from '../src/main/match'
import { base64Url, splitKey } from '../src/main/download/mega'
import { deploy, deployState, purge } from '../src/main/mods/deploy'
import { planLayout } from '../src/main/mods/layout'
import { GameFolder } from '../src/main/mods/staging'
import type { GameState } from '../src/main/mods/staging'
import { parseNxm } from '../src/main/sources/nexus'
import { partKey } from '../src/main/sources/types'
import { requirementFromLink } from '../src/main/sources/requirements'
import { withStatus } from '../src/main/loaders'
import { parseDependency } from '../src/main/sources/thunderstore'
import { libraries, readManifest } from '../src/main/steam/library'
import { parseVdf, str } from '../src/main/steam/vdf'
import type { InstalledMod } from '../src/shared/types'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'himo-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function write(base: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const path = join(base, ...rel.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
}

function read(base: string, rel: string): string {
  return readFileSync(join(base, ...rel.split('/')), 'utf8')
}

function makeGame(files: Record<string, string> = { 'game.exe': 'MZ', 'Data/Skyrim.esm': 'vanilla', 'Data/Textures/sky.dds': 'vanilla sky' }) {
  const library = join(root, 'lib')
  const install = join(library, 'steamapps', 'common', 'Game')
  write(install, files)
  return { library, install, folder: GameFolder.for(library, 4242, install) }
}

function mod(key: string, priority: number, enabled = true): InstalledMod {
  return { key, source: 'local', sourceId: key, name: key, enabled, priority, installedAt: '2026-01-01', files: 1 }
}

function stageMod(folder: GameFolder, key: string, files: Record<string, string>, modRoot?: string): number {
  const unpacked = join(root, `unpacked-${key}`)
  write(unpacked, files)
  return folder.stage(unpacked, { modRoot }, { source: 'local' }, key).files
}

describe('vdf', () => {
  it('parses nested blocks and ignores key case', () => {
    const v = parseVdf('"AppState"\n{\n\t"appid"\t"10"\n\t"MountedConfig"\n\t{\n\t\t"BetaKey"\t"uncut"\n\t}\n}\n// comment')
    expect(str(v, 'appstate', 'APPID')).toBe('10')
    expect(str(v, 'AppState', 'mountedconfig', 'betakey')).toBe('uncut')
  })

  it('reads libraries and manifests', () => {
    const lib = join(root, 'Steam')
    mkdirSync(join(lib, 'steamapps', 'common', 'Foo'), { recursive: true })
    writeFileSync(join(lib, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${lib.replaceAll('\\', '\\\\')}"\n\t}\n}\n`)
    writeFileSync(join(lib, 'steamapps', 'appmanifest_99.acf'), '"AppState"\n{\n"appid" "99"\n"name" "Foo"\n"installdir" "Foo"\n"StateFlags" "4"\n"buildid" "7"\n}')
    expect(libraries(lib)).toEqual([lib])
    const game = readManifest(lib, join(lib, 'steamapps', 'appmanifest_99.acf'), { path: lib })
    expect(game).toMatchObject({ appId: 99, name: 'Foo', buildId: '7', fullyInstalled: true })
  })
})

describe('layout', () => {
  it('steps into a wrapper folder and keeps folders the game has at the root', () => {
    const { install } = makeGame()
    const unpacked = join(root, 'u')
    write(unpacked, { 'Cool Mod v2/Data/Textures/sky.dds': 'x' })
    const { root: start, map } = planLayout(unpacked, install, { modRoot: 'Data' }, { source: 'nexus' })
    expect(start).toBe(join(unpacked, 'Cool Mod v2'))
    expect(map('Data/Textures/sky.dds')).toBe('Data/Textures/sky.dds')
  })

  it('puts loose plugin files in the game’s mod folder', () => {
    const { install } = makeGame()
    const unpacked = join(root, 'u')
    write(unpacked, { 'MyMod.esp': 'x', 'textures/a.dds': 'y' })
    const { map } = planLayout(unpacked, install, { modRoot: 'Data' }, { source: 'nexus' })
    expect(map('MyMod.esp')).toBe('Data/MyMod.esp')
    expect(map('textures/a.dds')).toBe('Data/textures/a.dds')
  })

  it('keeps a lone folder that says where its files go', () => {
    const { install } = makeGame()
    const place = (name: string, files: string[], profile: object): string[] => {
      const u = join(root, name)
      write(u, Object.fromEntries(files.map((f) => [f, 'x'])))
      const { root: start, map } = planLayout(u, install, profile, { source: 'nexus' })
      const skipped = start.slice(u.length + 1).replaceAll('\\', '/')
      return files.map((f) => map(skipped ? f.slice(skipped.length + 1) : f)!)
    }
    expect(place('k1', ['SKSE/Plugins/Fix.dll'], { modRoot: 'Data' })).toEqual(['Data/SKSE/Plugins/Fix.dll'])
    expect(place('k2', ['Iron v2/textures/armor/a.dds'], { modRoot: 'Data' })).toEqual(['Data/textures/armor/a.dds'])
    expect(place('k3', ['CJBCheats/manifest.json', 'CJBCheats/CJB.dll'], { modRoot: 'Mods' })).toEqual(['Mods/CJBCheats/manifest.json', 'Mods/CJBCheats/CJB.dll'])
    expect(place('k4', ['patchers/P.dll'], { loader: 'bepinex' })).toEqual(['BepInEx/patchers/mod/P.dll'])
  })

  it('gives BepInEx plugins their own folder, and BepInExPack the root', () => {
    const { install } = makeGame({ 'Game.exe': 'MZ' })
    const plugin = join(root, 'p')
    write(plugin, { 'manifest.json': '{}', 'Mod.dll': 'x', 'config/mod.cfg': 'c' })
    const p = planLayout(plugin, install, { loader: 'bepinex' }, { source: 'thunderstore', packageName: 'Me-Mod' })
    expect(p.map('Mod.dll')).toBe('BepInEx/plugins/Me-Mod/Mod.dll')
    expect(p.map('config/mod.cfg')).toBe('BepInEx/config/mod.cfg')

    // A package that brings its own BepInEx/plugins folder still gets one of its own.
    const nested = join(root, 'n')
    write(nested, { 'manifest.json': '{}', 'BepInEx/plugins/More.dll': 'x', 'BepInEx/config/more.cfg': 'c' })
    const n = planLayout(nested, install, { loader: 'bepinex' }, { source: 'thunderstore', packageName: 'Me-More' })
    expect(n.map('BepInEx/plugins/More.dll')).toBe('BepInEx/plugins/Me-More/More.dll')
    expect(n.map('BepInEx/config/more.cfg')).toBe('BepInEx/config/more.cfg')
    expect(n.map('manifest.json')).toBe('BepInEx/plugins/Me-More/manifest.json')

    const pack = join(root, 'pack')
    write(pack, { 'manifest.json': '{}', 'BepInExPack/winhttp.dll': 'x', 'BepInExPack/BepInEx/core/BepInEx.dll': 'y' })
    const b = planLayout(pack, install, { loader: 'bepinex' }, { source: 'thunderstore', packageName: 'BepInEx-BepInExPack' })
    expect(b.root).toBe(join(pack, 'BepInExPack'))
    expect(b.map('BepInEx/core/BepInEx.dll')).toBe('BepInEx/core/BepInEx.dll')
  })

  it('puts Ren’Py patches from the Shiori list into game/', () => {
    const { install } = makeGame({ 'game/script.rpa': 'steam', 'Game.exe': 'MZ' })
    const unpacked = join(root, 'u')
    write(unpacked, { 'patch.rpa': 'x' })
    expect(planLayout(unpacked, install, {}, { source: 'shiori' }).map('patch.rpa')).toBe('game/patch.rpa')
  })
})

describe('deploy', () => {
  it('links mods in, backs up what they replace, and purges back to vanilla', () => {
    const { install, folder } = makeGame()
    stageMod(folder, 'a', { 'Data/Textures/sky.dds': 'mod sky', 'Data/New.esp': 'new' })
    let state: GameState = { mods: [mod('a', 1)], deployment: null }
    state = deploy(folder, state)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('mod sky')
    expect(read(install, 'Data/New.esp')).toBe('new')
    // A hardlink: the same file as the staged copy.
    expect(statSync(join(install, 'Data/Textures/sky.dds')).ino).toBe(statSync(join(folder.modDir('a'), 'Data/Textures/sky.dds')).ino)
    expect(deployState(folder, state)).toMatchObject({ inSync: true, method: 'hardlink', deployedFiles: 2, replaced: 0 })

    state = purge(folder, state)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('vanilla sky')
    expect(existsSync(join(install, 'Data/New.esp'))).toBe(false)
    expect(existsSync(join(folder.backupDir, 'Data/Textures/sky.dds'))).toBe(false)
  })

  it('lets the higher priority win a conflict, and reports it', () => {
    const { install, folder } = makeGame()
    stageMod(folder, 'low', { 'Data/Textures/sky.dds': 'low' })
    stageMod(folder, 'high', { 'Data/Textures/SKY.dds': 'high' })
    const state = deploy(folder, { mods: [mod('low', 1), mod('high', 2)], deployment: null })
    expect(read(install, 'Data/Textures/sky.dds')).toBe('high')
    expect(deployState(folder, state).conflicts).toEqual([{ path: 'Data/Textures/SKY.dds', winner: 'high', losers: ['low'] }])
  })

  it('redeploys exactly the enabled mods', () => {
    const { install, folder } = makeGame()
    stageMod(folder, 'a', { 'Data/A.esp': 'a' })
    stageMod(folder, 'b', { 'Data/B.esp': 'b' })
    let state = deploy(folder, { mods: [mod('a', 1), mod('b', 2)], deployment: null })
    state = deploy(folder, { ...state, mods: [mod('a', 1, false), mod('b', 2)] })
    expect(existsSync(join(install, 'Data/A.esp'))).toBe(false)
    expect(read(install, 'Data/B.esp')).toBe('b')
  })

  it('puts the game back after a deploy that stopped partway, and never writes over a backup', async () => {
    const { appendFileSync, linkSync, renameSync } = await import('node:fs')
    const { install, folder } = makeGame()
    stageMod(folder, 'a', { 'Data/Textures/sky.dds': 'mod sky', 'Data/New.esp': 'new' })
    // A deploy killed after moving the game's sky to backup/ and linking both mod files in.
    mkdirSync(join(folder.backupDir, 'Data/Textures'), { recursive: true })
    const log = join(folder.root, 'deploying.log')
    appendFileSync(log, `${JSON.stringify({ op: 'backup', rel: 'Data/Textures/sky.dds' })}\n`)
    renameSync(join(install, 'Data/Textures/sky.dds'), join(folder.backupDir, 'Data/Textures/sky.dds'))
    appendFileSync(log, `${JSON.stringify({ op: 'file', rel: 'Data/Textures/sky.dds' })}\n`)
    linkSync(join(folder.modDir('a'), 'Data/Textures/sky.dds'), join(install, 'Data/Textures/sky.dds'))
    appendFileSync(log, `${JSON.stringify({ op: 'file', rel: 'Data/New.esp' })}\n`)
    linkSync(join(folder.modDir('a'), 'Data/New.esp'), join(install, 'Data/New.esp'))
    // The next deploy puts the game back first, then deploys cleanly: the backup is the real sky.
    let state = deploy(folder, { mods: [mod('a', 1)], deployment: null })
    expect(existsSync(log)).toBe(false)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('mod sky')
    state = purge(folder, state)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('vanilla sky')
    expect(existsSync(join(install, 'Data/New.esp'))).toBe(false)
    // A backup left in the way is kept aside, not overwritten.
    mkdirSync(join(folder.backupDir, 'Data/Textures'), { recursive: true })
    writeFileSync(join(folder.backupDir, 'Data/Textures/sky.dds'), 'older original')
    state = deploy(folder, state)
    purge(folder, state)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('vanilla sky')
    const kept = join(folder.root, 'backup-kept', 'Data', 'Textures')
    expect(readFileSync(join(kept, readdirSync(kept)[0]!), 'utf8')).toBe('older original')
  })

  it('leaves a file alone that Steam replaced, and keeps the original aside', () => {
    const { install, folder } = makeGame()
    stageMod(folder, 'a', { 'Data/Textures/sky.dds': 'mod sky' })
    let state = deploy(folder, { mods: [mod('a', 1)], deployment: null })
    // Steam verifies the game: a new file in place of the link.
    rmSync(join(install, 'Data/Textures/sky.dds'))
    writeFileSync(join(install, 'Data/Textures/sky.dds'), 'steam sky v2')
    expect(deployState(folder, state).replaced).toBe(1)
    state = purge(folder, state)
    expect(read(install, 'Data/Textures/sky.dds')).toBe('steam sky v2')
    expect(read(folder.modDir('a'), 'Data/Textures/sky.dds')).toBe('mod sky')
  })

  it('forks a mod into a real copy', () => {
    const { folder } = makeGame()
    stageMod(folder, 'a', { 'Data/A.esp': 'a' })
    const copy = folder.fork('a')
    writeFileSync(join(folder.modDir(copy), 'Data/A.esp'), 'edited')
    expect(read(folder.modDir('a'), 'Data/A.esp')).toBe('a')
  })
})

describe('links and names', () => {
  it('parses nxm links', () => {
    expect(parseNxm('nxm://skyrimspecialedition/mods/266/files/123?key=abc&expires=99&user_id=1')).toEqual({
      domain: 'skyrimspecialedition', modId: '266', fileId: '123', key: 'abc', expires: '99',
    })
    expect(parseNxm('https://example.com')).toBeNull()
  })

  it('parses Thunderstore dependency strings', () => {
    expect(parseDependency('BepInEx-BepInExPack-5.4.2100')).toEqual({ modId: 'BepInEx-BepInExPack', version: '5.4.2100' })
    expect(parseDependency('a-b-c-1.0.0')).toEqual({ modId: 'a-b-c', version: '1.0.0' })
  })

  it('resolves hosts like Shiori does', () => {
    expect(resolveHost('page', 'https://www.dropbox.com/s/abc/patch.zip?dl=0')).toBe('direct')
    expect(dropboxFile('https://www.dropbox.com/s/abc/patch.zip?dl=0')).toBe('https://www.dropbox.com/s/abc/patch.zip?dl=1')
    expect(resolveHost('page', 'https://mega.nz/file/abc#def')).toBe('mega')
    expect(resolveHost('page', 'https://drive.google.com/file/d/xyz/view')).toBe('gdrive')
    expect(resolveHost('page', 'https://vndb.org/r123')).toBe('page')
    expect(safeFileName('../../evil.exe')).toBe('evil.exe')
  })

  it('knows split archives', () => {
    expect(archiveType('a.7z.001')).toBe('7z')
    expect(isLaterPart('a.part2.rar')).toBe(true)
    expect(isLaterPart('a.part1.rar')).toBe(false)
    expect(isLaterPart('a.z01')).toBe(true)
  })

  it('normalises game names for matching', () => {
    expect(words('ELDEN RING™')).toBe(words('Elden Ring'))
  })

  it('splits MEGA keys', () => {
    const { key, nonce, metaMac } = splitKey(base64Url('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))
    expect([key.length, nonce.length, metaMac.length]).toEqual([16, 8, 8])
  })
})

describe('matching names', async () => {
  const { score, searchTerms, AUTO_LINK } = await import('../src/main/match')
  it('links names that differ only in punctuation, ™ and editions', () => {
    expect(score('NieR:Automata™', 'NieR: Automata')).toBe(1)
    expect(score('NieR Replicant™ ver.1.22474487139...', 'NieR Replicant')).toBeGreaterThanOrEqual(AUTO_LINK)
    expect(score('The Elder Scrolls V: Skyrim Special Edition', 'The Elder Scrolls V: Skyrim')).toBeGreaterThanOrEqual(AUTO_LINK)
    expect(score("Baldur's Gate 3", 'Baldurs Gate 3')).toBe(1)
    expect(score('Pokémon Legends', 'Pokemon Legends')).toBe(1)
  })
  it('only suggests a name that is the start of another game’s', () => {
    expect(score('Hollow Knight: Silksong', 'Hollow Knight')).toBeLessThan(AUTO_LINK)
    expect(score('Hollow Knight: Silksong', 'Hollow Knight')).toBeGreaterThan(0.5)
    expect(score('Stardew Valley', 'Terraria')).toBeLessThan(0.35)
  })
  it('searches by the main title when the full name finds nothing', () => {
    expect(searchTerms('NieR:Automata™')).toEqual(['nier automata', 'nier'])
  })
})

describe('requirements and loaders', async () => {
  const { engineOf, loaderNeeded, loaderNamed, withStatus, unmetRequirements } = await import('../src/main/loaders')
  const { requirementFromLink } = await import('../src/main/sources/requirements')
  it('tells Unity Mono from IL2CPP games, and sees loaders in the folder', () => {
    const { install } = makeGame({ 'MiSide.exe': 'MZ', 'UnityPlayer.dll': '', 'GameAssembly.dll': '' })
    expect(engineOf(install)).toEqual({ unity: true, il2cpp: true, bepinex: false, melonloader: false, renpy: false, ue4ss: false })
    write(install, { 'winhttp.dll': '', 'BepInEx/core/BepInEx.Core.dll': '' })
    expect(engineOf(install).bepinex).toBe(true)
    const renpy = makeGame({ 'Game.exe': 'MZ', 'renpy/__init__.py': '', 'game/archive.rpa': '' })
    expect(engineOf(renpy.install).renpy).toBe(true)
  })
  it('knows UE4SS: where it goes, when it’s there, and which mods need it', async () => {
    const { ue4ssFolder } = await import('../src/main/loaders')
    const { planLayout } = await import('../src/main/mods/layout')
    const { install } = makeGame({ 'Palworld.exe': 'MZ', 'Pal/Binaries/Win64/Palworld-Win64-Shipping.exe': 'MZ', 'Pal/Content/Paks/Pal-Windows.pak': 'p' })
    expect(ue4ssFolder(install)).toBe('Pal/Binaries/Win64')
    const engine = engineOf(install)
    expect(engine).toMatchObject({ unreal: 'Pal', ue4ss: false })
    // Its zip (dwmapi.dll and ue4ss/) goes beside the game's real .exe.
    const zip = join(root, 'ue4ss-zip')
    write(zip, { 'dwmapi.dll': 'x', 'ue4ss/UE4SS.dll': 'x', 'ue4ss/Mods/Keybinds/Scripts/main.lua': 'x' })
    const { map } = planLayout(zip, install, {}, { source: 'link', prefix: 'Pal/Binaries/Win64' })
    expect(['dwmapi.dll', 'ue4ss/UE4SS.dll'].map(map)).toEqual(['Pal/Binaries/Win64/dwmapi.dll', 'Pal/Binaries/Win64/ue4ss/UE4SS.dll'])
    write(install, { 'Pal/Binaries/Win64/ue4ss/UE4SS.dll': 'x' })
    expect(engineOf(install).ue4ss).toBe(true)
    // A Lua mod needs it; UE4SS itself and .pak mods don't.
    expect(loaderNeeded(['Pal/Binaries/Win64/ue4ss/Mods/FastTravel/Scripts/main.lua'], engine)).toBe('ue4ss')
    expect(loaderNeeded(['FastTravel/Scripts/main.lua'], engine)).toBe('ue4ss')
    expect(loaderNeeded(['Pal/Binaries/Win64/dwmapi.dll', 'Pal/Binaries/Win64/ue4ss/UE4SS.dll', 'Pal/Binaries/Win64/ue4ss/Mods/Keybinds/Scripts/main.lua'], engine)).toBeNull()
    expect(loaderNeeded(['Pal/Content/Paks/~mods/Outfit_P.pak'], engine)).toBeNull()
    expect(loaderNamed('Requires UE4SS (RE-UE4SS 3.0+)', engine)).toBe('ue4ss')
    const { MAPPINGS_SCRIPT } = await import('../src/main/jobs')
    expect(MAPPINGS_SCRIPT).toContain('DumpUSMAP()')
    // Lua strings stay on one line (a \n meant for Lua must not become a real line break), and
    // it tries once: the marker is written before the dump.
    for (const line of MAPPINGS_SCRIPT.split('\n')) expect((line.match(/"/g) ?? []).length % 2).toBe(0)
    expect(MAPPINGS_SCRIPT).toContain('\\n")')
    expect(MAPPINGS_SCRIPT.indexOf('io.open(marker, "w")')).toBeLessThan(MAPPINGS_SCRIPT.indexOf('DumpUSMAP()'))
  })
  it('works out the loader a mod needs from its files', () => {
    const mono = { unity: true, il2cpp: false, bepinex: false, melonloader: false }
    expect(loaderNeeded(['BepInEx/plugins/Mod/Mod.dll'], mono)).toBe('bepinex5')
    expect(loaderNeeded(['BepInEx/plugins/Mod/Mod.dll'], { ...mono, il2cpp: true })).toBe('bepinex6')
    expect(loaderNeeded(['Mods/Cool.dll'], mono)).toBe('melonloader')
    expect(loaderNeeded(['Mods/Cool.dll'], { ...mono, unity: false })).toBeNull() // Stardew's Mods/ isn't MelonLoader
    expect(loaderNeeded(['winhttp.dll', 'BepInEx/core/BepInEx.dll'], mono)).toBeNull() // BepInEx itself
    expect(loaderNamed('Requires BepInEx 6 to work', { ...mono, il2cpp: true })).toBe('bepinex6')
    expect(loaderNamed('melonloder https://melonwiki.xyz/', mono)).toBe('melonloader')
    expect(loaderNamed('Melon Loader', mono)).toBe('melonloader')
    expect(loaderNamed('melons', mono)).toBeNull()
  })
  it('marks requirements installed, off or missing, and lists what enabled mods lack', () => {
    const { install, folder } = makeGame({ 'Game.exe': 'MZ', 'UnityPlayer.dll': '' })
    stageMod(folder, 'p', { 'BepInEx/plugins/P/P.dll': 'x' })
    const smapi = { ...mod('s', 1), source: 'nexus' as const, sourceId: '2400', enabled: false }
    const plugin = { ...mod('p', 2), requires: [{ name: 'SMAPI', source: 'nexus' as const, modId: '2400' }] }
    const engine = engineOf(install)
    expect(withStatus([{ name: 'SMAPI', source: 'nexus', modId: '2400' }], [smapi], engine)[0]?.status).toBe('disabled')
    const unmet = unmetRequirements(folder, [smapi, plugin], engine)
    expect(unmet.p?.map((r) => [r.name, r.status])).toEqual([['SMAPI', 'disabled'], ['BepInEx 5', 'missing']])
  })
  it('reads GameBanana-style name and link requirements', () => {
    expect(requirementFromLink('Song Pack', 'https://gamebanana.com/mods/382272')).toEqual({ name: 'Song Pack', source: 'gamebanana', modId: '382272', url: 'https://gamebanana.com/mods/382272' })
    expect(requirementFromLink('DeltaPatcher', 'https://github.com/x/y/releases').source).toBeUndefined()
  })
})

describe('Unreal Engine games', () => {
  const ue = { 'DS.exe': 'MZ', 'Engine/Binaries/x': '', 'DS/Content/Paks/DS-Windows.pak': 'vanilla' }
  it('puts loose .pak files, and folders of them, in Content/Paks/~mods', () => {
    const { install } = makeGame(ue)
    const u = join(root, 'u')
    write(u, { 'JP Voice/Characters_P.pak': 'x', 'JP Voice/Characters_P.utoc': 'x', 'JP Voice/Story/Story_P.pak': 'y', 'JP Voice/README.txt': 'r' })
    const { map } = planLayout(u, install, {}, { source: 'nexus' })
    expect(map('Characters_P.pak')).toBe('DS/Content/Paks/~mods/Characters_P.pak')
    expect(map('Story/Story_P.pak')).toBe('DS/Content/Paks/~mods/Story/Story_P.pak')
  })
  it('puts a mod the game loads as a .dll beside the real .exe, not the launcher', () => {
    // FINAL FANTASY VII REMAKE and its ultrawide fix: ff7remake.exe only starts End/Binaries/Win64's.
    const { install } = makeGame({ 'ff7remake.exe': 'MZ', 'Engine/x': '', 'End/Binaries/Win64/ff7remake_.exe': 'MZ', 'End/Content/Paks/pakchunk0.pak': '' })
    const place = (name: string, files: Record<string, string>, rel: string): string | null => {
      write(join(root, name), files)
      return planLayout(join(root, name), install, {}, { source: 'nexus' }).map(rel)
    }
    const fix = { 'xinput1_3.dll': 'MZ', 'FF7R_UltrawideFix.ini': '', 'THIRD-PARTY-LICENSE.txt': '' }
    expect(place('fix', fix, 'xinput1_3.dll')).toBe('End/Binaries/Win64/xinput1_3.dll')
    expect(place('fix', fix, 'FF7R_UltrawideFix.ini')).toBe('End/Binaries/Win64/FF7R_UltrawideFix.ini')
    expect(place('asi', { 'dxgi.dll': 'MZ', 'scripts/fix.asi': '' }, 'scripts/fix.asi')).toBe('End/Binaries/Win64/scripts/fix.asi')
    // One laid out as the game is goes where it says.
    expect(place('whole', { 'End/Binaries/Win64/dxgi.dll': 'MZ', 'readme.txt': '' }, 'End/Binaries/Win64/dxgi.dll')).toBe('End/Binaries/Win64/dxgi.dll')
  })
  it('leaves a .dll in the game’s folder when there’s no other .exe', () => {
    const { install } = makeGame(ue)
    write(join(root, 'd'), { 'dxgi.dll': 'MZ' })
    expect(planLayout(join(root, 'd'), install, {}, { source: 'nexus' }).map('dxgi.dll')).toBe('dxgi.dll')
  })
  it('follows an archive that brings its own ~mods or Content folder', () => {
    const { install } = makeGame(ue)
    const a = join(root, 'a')
    write(a, { '~mods/x.pak': '' })
    // A lone ~mods folder is stepped into: what's in it is loose .pak files.
    expect(planLayout(a, install, {}, { source: 'nexus' }).map('x.pak')).toBe('DS/Content/Paks/~mods/x.pak')
    const b = join(root, 'b')
    write(b, { 'Content/Paks/~mods/y.pak': '', 'Content/Movies/z.mp4': '' })
    expect(planLayout(b, install, {}, { source: 'nexus' }).map('Movies/z.mp4')).toBe('DS/Content/Movies/z.mp4')
  })
})

describe('several files of one mod', () => {
  it('knows the same file a version apart', () => {
    expect(partKey('Equipment Plus - Hardcore v1.8.zip')).toBe(partKey('Equipment Plus - Hardcore v1.9.zip'))
    expect(partKey('Equipment Plus - Hardcore v1.8.zip')).not.toBe(partKey('Equipment Plus - Normal v1.8.zip'))
    expect(partKey('JP Voices 2.0.1')).toBe(partKey('JP Voices 2.1'))
  })
})

describe('requirements Himo can’t install', () => {
  it('labels GameBanana tools and finds ones installed by hand', () => {
    const efmi = requirementFromLink('EFMI', 'https://gamebanana.com/tools/21846')
    expect(efmi).toEqual({ name: 'EFMI', url: 'https://gamebanana.com/tools/21846', notes: 'GameBanana tool' })
    const engine = { unity: false, il2cpp: false, bepinex: false, melonloader: false }
    expect(withStatus([efmi], [], engine)[0]!.status).toBe('manual')
    const mod = { key: 'a', source: 'local', sourceId: 'x', name: 'EFMI v1.2', enabled: true, priority: 1, installedAt: '', files: 3 } as InstalledMod
    expect(withStatus([efmi], [mod], engine)[0]!.status).toBe('installed')
  })
})

describe('GameBanana 1-Click links', () => {
  it('reads the file and mod, mods only', async () => {
    const { parseGameBananaLink } = await import('../src/main/sources/gamebanana')
    expect(parseGameBananaLink('himo:https://gamebanana.com/mmdl/1414214,Mod,424541')).toEqual({ fileId: '1414214', modId: '424541' })
    expect(parseGameBananaLink('himo://https://gamebanana.com/mmdl/12,Mod,42/')).toEqual({ fileId: '12', modId: '42' })
    expect(parseGameBananaLink('himo:https://files.gamebanana.com/mmdl/13,Mod,42')).toEqual({ fileId: '13', modId: '42' })
    expect(parseGameBananaLink('himo:https://gamebanana.com/mmdl/13,Sound,42')).toBeNull()
    expect(parseGameBananaLink('himo:https://evil.example/mmdl/13,Mod,42')).toBeNull()
    expect(parseGameBananaLink('himo:https://gamebanana.com.evil.example/mmdl/13,Mod,42')).toBeNull()
    expect(parseGameBananaLink('himo://auth/callback?x=1')).toBeNull()
  })
})

describe('mod updates', () => {
  it('only counts a newer version as an update', async () => {
    const { isNewer } = await import('../src/main/modUpdates')
    expect(isNewer('1', '1.3')).toBe(false)
    expect(isNewer('1', '1.1.0')).toBe(false)
    expect(isNewer('1.0', '1')).toBe(false)
    expect(isNewer('v1.2', '1.2')).toBe(false)
    expect(isNewer('1.10', '1.9')).toBe(true)
    expect(isNewer('2', '1.9.9')).toBe(true)
    expect(isNewer('1.2b', '1.2')).toBe(true)
    expect(isNewer('beta 3', 'beta 2')).toBe(true)
    expect(isNewer(undefined, '1')).toBe(false)
  })
})

describe('archive safety', () => {
  it('reads 7-Zip’s listing and finds links and paths that lead outside', async () => {
    const { parseListing, unsafeEntries } = await import('../src/main/archive')
    const listing = `7-Zip 26.06\n\nListing archive: mod.zip\n\n--\nPath = mod.zip\nType = zip\n\n----------\nPath = Mod/readme.txt\nFolder = -\nAttributes = A\n\nPath = Mod/link\nFolder = -\nAttributes = A -lrwxrwxrwx\n\nPath = ../../evil.dll\nAttributes = A\n\nPath = C:\\Windows\\evil.dll\nAttributes = A\n\nPath = Mod/Data\nFolder = +\nAttributes = D drwxr-xr-x\n`
    const entries = parseListing(listing)
    expect(entries.map((e) => e.path)).toEqual(['Mod/readme.txt', 'Mod/link', '../../evil.dll', 'C:\\Windows\\evil.dll', 'Mod/Data'])
    expect(unsafeEntries(entries)).toEqual(['Mod/link', '../../evil.dll', 'C:\\Windows\\evil.dll'])
  })
})
