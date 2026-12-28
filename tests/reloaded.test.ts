import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { fromBefore, mainVersion } from '../src/main/gameNews'
import * as games from '../src/main/games'
import { loaderNeeded } from '../src/main/loaders'
import { planLayout, strayDocs } from '../src/main/mods/layout'
import { isReloadedII, knownPage, lists } from '../src/main/mods/reloaded'
import { findVariants } from '../src/main/mods/variants'
import { paths, updateSettings } from '../src/main/store'
import type { InstalledMod } from '../src/shared/types'

// Granblue Fantasy: Relink as it was set up by hand: Reloaded-II with links into Himo's folders, the mods off in Himo.
const APP = 881020
const EXE = 'granblue_fantasy_relink.exe'
const temp = (): string => mkdtempSync(join(tmpdir(), 'himo-r2-'))
const put = (dir: string, files: Record<string, string>): string => { for (const [f, data] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), data) } return dir }
const config = (id: string, needs: string[] = []): string => `\uFEFF${JSON.stringify({ ModId: id, ModName: id, ModDependencies: needs, SupportedAppId: [EXE] })}`
const id = String(APP)
let steam: string, install: string, home: string, id2key: Record<string, string>

const appFile = (): string => join(home, 'Apps', EXE, 'AppConfig.json')
const app = (): { EnabledMods: string[]; SortedMods: string[]; AppIcon?: string } => JSON.parse(readFileSync(appFile(), 'utf8'))
const inMods = (): string[] => readdirSync(join(home, 'Mods')).sort()
const folder = () => games.folderOf(id)
const reload = (): void => { put(steam, { 'user/dotnet/9.0.23/x': '' }) }

function add(name: string, files: Record<string, string>, over: Partial<InstalledMod> = {}): string {
  const f = folder()
  const { key } = f.stage(put(temp(), files), {}, { source: 'nexus' })
  const s = f.load()
  f.save({ ...s, mods: [...s.mods, { key, source: 'nexus', sourceId: name, name, enabled: true, priority: s.mods.length + 1, installedAt: 'x', files: 1, ...over }] })
  return id2key[name] = key
}

beforeEach(async () => {
  id2key = {}
  steam = temp()
  paths.data = temp()
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  put(steam, { [`steamapps/appmanifest_${id}.acf`]: `"AppState"\n{\n"appid" "${id}"\n"name" "Granblue Fantasy: Relink"\n"StateFlags" "4"\n"installdir" "Relink"\n"buildid" "1"\n}\n`, [`steamapps/common/Relink/${EXE}`]: 'exe', 'steamapps/common/Relink/data.i': 'x' })
  install = join(steam, 'steamapps', 'common', 'Relink')
  process.env.HIMO_STEAM_ROOT = steam
  home = put(join(steam, 'Reloaded-II'), { 'Reloaded-II.exe': '', 'Mods/lib.hooks/ModConfig.json': config('lib.hooks') })
  mkdirSync(join(home, 'Apps'))
  put(steam, { 'user/Roaming/Reloaded-Mod-Loader-II/ReloadedII.json': JSON.stringify({ LauncherPath: join(home, 'Reloaded-II.exe'), ModConfigDirectory: join(home, 'Mods'), ApplicationConfigDirectory: join(home, 'Apps') }) })
  reload()
  updateSettings({ autoDeploy: true })
  await games.scan()
})

describe('Reloaded-II mods', () => {
  it('keep their files as they came, several in one archive too', () => {
    const at = (files: Record<string, string>): string[] => { const u = put(temp(), files); const { root, map } = planLayout(u, install, {}, { source: 'nexus' }); return [root.slice(u.length).replaceAll('\\', '/'), ...['ModConfig.json', 'a/ModConfig.json'].map((f) => map(f) ?? '')] }
    expect(at({ 'Some mod/x.y/ModConfig.json': config('a'), 'Some mod/x.y/GBFR/data/m': '' })[0]).toBe('/Some mod/x.y')
    expect(at({ 'pack/a/ModConfig.json': config('a'), 'pack/b/ModConfig.json': config('b') })[0]).toBe('/pack')
    // Another program's file of that name is nothing to do with it.
    expect(at({ 'top/ModConfig.json': '{"a":1}', 'top/data/x': '' })[0]).toBe('/top')
    expect(loaderNeeded(['ModConfig.json', 'a.dll'], {} as never)).toBe('reloaded')
  })

  it('go to Reloaded-II, on and in Himo’s order, and never into the game', async () => {
    add('A', { 'A/ModConfig.json': config('mod.a', ['lib.hooks']), 'A/GBFR/data/x': 'a' })
    add('B', { 'one/ModConfig.json': config('mod.b1'), 'two/ModConfig.json': config('mod.b2') })
    let d = await games.deployGame(id)
    expect(inMods()).toEqual(['lib.hooks', 'mod.a', 'mod.b1', 'mod.b2'])
    expect(readdirSync(install).sort()).toEqual(['data.i', EXE])
    expect(readFileSync(join(home, 'Mods/mod.a/GBFR/data/x'), 'utf8')).toBe('a')
    expect(app().EnabledMods).toEqual(['mod.a', 'mod.b1', 'mod.b2'])
    expect([d.deploy.inSync, d.unmet, d.blocked, d.reloaded]).toEqual([true, {}, {}, { withGame: false }])

    await games.reorder(id, [id2key.A!, id2key.B!])
    expect(app().EnabledMods).toEqual(['mod.b1', 'mod.b2', 'mod.a'])
    d = await games.setEnabled(id, id2key.B!, false)
    expect([app().EnabledMods, inMods(), d.deploy.inSync]).toEqual([['mod.a'], ['lib.hooks', 'mod.a'], true])
    await games.purgeGame(id)
    expect([app().EnabledMods, inMods()]).toEqual([[], ['lib.hooks']])
    await games.deployGame(id)
    await games.uninstall(id, id2key.A!)
    expect([app().EnabledMods, inMods(), existsSync(folder().modDir(id2key.B!))]).toEqual([[], ['lib.hooks'], true])
  })

  it('leave the user’s own mods and choices there alone', async () => {
    put(home, { 'Mods/mine/ModConfig.json': config('mine'), 'Mods/mod.own/ModConfig.json': config('mod.own'), [`Apps/${EXE}/AppConfig.json`]: JSON.stringify({ AppId: EXE, AppLocation: join(install, EXE), EnabledMods: ['mine', 'mod.own'], SortedMods: ['mine', 'mod.own'], AppIcon: 'own.png' }) })
    const own = add('Own', { 'ModConfig.json': config('mod.own') })
    add('A', { 'ModConfig.json': config('mod.a') })
    const d = await games.deployGame(id)
    expect(app()).toMatchObject({ EnabledMods: ['mine', 'mod.own', 'mod.a'], AppIcon: 'own.png' })
    expect(lstatSync(join(home, 'Mods/mod.own')).isSymbolicLink()).toBe(false)
    expect(d.blocked[own]).toMatch(/its own copy/)
    await games.purgeGame(id)
    expect([app().EnabledMods, inMods()]).toEqual([['mine', 'mod.own'], ['lib.hooks', 'mine', 'mod.own']])
    expect(lists({ EnabledMods: ['x', 'b', 'y', 'a'], SortedMods: [] }, ['a', 'b', 'c'], new Set(['a', 'b', 'c'])).EnabledMods).toEqual(['x', 'a', 'y', 'b', 'c'])
  })

  it('keep their place in the order when turned off and on, between the user’s own', async () => {
    put(home, { 'Mods/mine/ModConfig.json': config('mine'), [`Apps/${EXE}/AppConfig.json`]: JSON.stringify({ AppId: EXE, AppLocation: join(install, EXE), EnabledMods: ['mod.a', 'mine', 'mod.b'], SortedMods: ['mod.a', 'mine', 'mod.b'] }) })
    const a = add('A', { 'ModConfig.json': config('mod.a') })
    add('B', { 'ModConfig.json': config('mod.b') })
    await games.deployGame(id)
    await games.setEnabled(id, a, false)
    expect(app().EnabledMods).toEqual(['mine', 'mod.b'])
    const d = await games.setEnabled(id, a, true)
    expect([app().EnabledMods, d.deploy.inSync]).toEqual([['mod.a', 'mine', 'mod.b'], true])
  })

  it('that lack something stay out, as one stops them all, and so do those that need them', async () => {
    const a = add('A', { 'ModConfig.json': config('mod.a', ['mod.gone']) })
    const b = add('B', { 'ModConfig.json': config('mod.b', ['mod.a']) })
    const m = add('M', { 'ModConfig.json': config('mod.m', ['gbfrelink.utility.manager']) })
    add('C', { 'ModConfig.json': config('mod.c') })
    const d = await games.deployGame(id)
    expect(app().EnabledMods).toEqual(['mod.c'])
    expect(d.unmet[a]).toMatchObject([{ name: 'mod.gone', status: 'missing' }])
    expect(d.unmet[b]).toMatchObject([{ name: 'mod.a', status: 'missing' }])
    expect(d.unmet[m]).toMatchObject([{ source: 'nexus', modId: '526', status: 'missing' }])
  })

  it('are said to lack Reloaded-II when it isn’t here or can’t run', async () => {
    const a = add('A', { 'ModConfig.json': config('mod.a') })
    writeFileSync(join(steam, 'user/Roaming/Reloaded-Mod-Loader-II/ReloadedII.json'), '{}')
    const d = await games.deployGame(id)
    expect(d.unmet[a]).toMatchObject([{ loader: 'reloaded', status: 'missing' }])
    expect(readdirSync(install).sort()).toEqual(['data.i', EXE])
  })

  it('with files turned off are led to a folder without them', async () => {
    const a = add('A', { 'ModConfig.json': config('mod.a'), 'data/x': '1', 'data/y': '2' })
    await games.deployGame(id)
    await games.setFilesOff(id, a, ['data/y'])
    expect(readdirSync(join(home, 'Mods/mod.a/data'))).toEqual(['x'])
    expect(existsSync(join(folder().modDir(a), 'data/y'))).toBe(true)
    await games.setFilesOff(id, a, [])
    expect(readdirSync(join(home, 'Mods/mod.a/data'))).toEqual(['x', 'y'])
    expect(existsSync(join(folder().root, 'reloaded', a))).toBe(false)
  })

  it('linked in by hand and off in Himo are taken over just as they are', async () => {
    const [a, b, c] = ['A', 'B', 'C'].map((n) => add(n, { 'ModConfig.json': config(`mod.${n.toLowerCase()}`, ['lib.hooks']), 'data/x': n }, { enabled: false }))
    add('Game', { 'dinput8.dll': 'x' }, { priority: 9 })
    for (const [n, k] of [['mod.a', a], ['mod.b', b], ['mod.c', c]] as const) symlinkSync(folder().modDir(k!), join(home, 'Mods', n), 'junction')
    const text = JSON.stringify({ AppId: EXE, AppLocation: join(install, EXE), EnabledMods: ['lib.hooks', 'mod.b', 'mod.a'], SortedMods: ['lib.hooks', 'mod.b', 'mod.a', 'mod.c'], DontInject: true }, null, 2)
    put(home, { [`Apps/${EXE}/AppConfig.json`]: text })
    const { reloaded: _r, ...s } = folder().load()
    folder().save(s)
    // Until they're taken over, a deploy leaves them alone.
    await games.deployGame(id)
    expect([readFileSync(appFile(), 'utf8'), inMods()]).toEqual([text, ['lib.hooks', 'mod.a', 'mod.b', 'mod.c']])
    expect(await games.settleReloaded(id)).toBe(0)
    const mods = folder().load().mods
    expect(mods.map((m) => [m.name, m.enabled, m.priority])).toEqual([['A', true, 2], ['B', true, 1], ['C', false, 3], ['Game', true, 9]])
    expect(readFileSync(appFile(), 'utf8')).toBe(text)
    // Then an update of one, with a new folder, moves its link along.
    const f = folder()
    const { key } = f.stage(put(temp(), { 'ModConfig.json': config('mod.a', ['lib.hooks']), 'data/x': 'new' }), {}, { source: 'nexus' })
    await games.addMod(id, { ...mods[0]!, key, fileId: '2' }, a)
    expect(realpathSync(join(home, 'Mods/mod.a'))).toBe(realpathSync(f.modDir(key)))
    expect(app().EnabledMods).toEqual(['lib.hooks', 'mod.b', 'mod.a'])
    expect(existsSync(f.modDir(a!))).toBe(false)
  })

  it('an older Himo put loose in the game come out of it', async () => {
    const a = add('A', { 'ModConfig.json': config('mod.a') })
    const f = folder()
    const { reloaded: _r, ...s } = f.load()
    writeFileSync(join(install, 'ModConfig.json'), readFileSync(join(f.modDir(a), 'ModConfig.json')))
    const { ino, size, mtimeMs } = (await import('node:fs')).statSync(join(install, 'ModConfig.json'))
    f.save({ ...s, deployment: { at: '', signature: `${a}:1:x`, files: [{ path: 'ModConfig.json', mod: a, method: 'copy', ino: String(ino), size, mtimeMs }], backups: [], dirs: [] } })
    expect(await games.settleReloaded(id)).toBe(1)
    expect(readdirSync(install).sort()).toEqual(['data.i', EXE])
    expect(app().EnabledMods).toEqual(['mod.a'])
  })
})

describe('what isn’t a choice of versions', () => {
  it('is how a game keeps its files', () => {
    const own = ['lod0', 'lod1', 'lod2'].map((l) => `M/GBFR/data/model_streaming/${l}/np0500.mmesh`).concat(['2k', '4k'].map((k) => `M/GBFR/data/texture/${k}/np0500_albd.texture`), ['np1300', 'np1310'].map((n) => `M/GBFR/data/model/np/${n}/vars/0.mmat`))
    expect(findVariants([...own, 'M/ModConfig.json'])).toEqual([])
    expect(findVariants(own).flatMap((g) => g.options.map((o) => o.label))).toEqual(['2k', '4k'])
    expect(findVariants(['White/ModConfig.json', 'White/data/a.tex', 'Black/ModConfig.json', 'Black/data/a.tex'])[0]!.options.map((o) => o.label)).toEqual(['White', 'Black'])
  })
})

describe('smaller things', () => {
  it('keeps readmes and licences out of the game’s folder', () => {
    const files = ['dinput8.dll', 'INSTALL.md', 'LICENSE.txt', 'libxess_LICENSE.txt', 'libxess_third_party_programs.txt', 'THIRD_PARTY_NOTICES.txt', 'settings.txt', 'noticeboard.txt', 'data/readme.txt']
    expect(strayDocs(files)).toEqual(files.slice(1, 6))
    expect(strayDocs(['README.md'])).toEqual([])
  })
  it('knows Reloaded-II and the game’s mod loader by the links pages give', () => {
    for (const name of ['Reloaded II', 'Reloaded-II', 'Reloaded II Mod Manager', 'Reloaded-II Mod Manager']) expect(isReloadedII({ name }), name).toBe(true)
    expect(isReloadedII({ name: 'Granblue Fantasy Relink - Endless Ragnarok Mod Loader (Reloaded-II)' })).toBe(false)
    const r = { name: 'Mod Manager', url: 'https://github.com/WistfulHopes/gbfrelink.utility.manager/releases/' }
    expect(knownPage(r, 'granbluefantasyrelink')).toMatchObject({ source: 'nexus', modId: '526' })
    expect(knownPage(r, 'skyrim')).toBe(r)
  })
  it('tells files from before the game’s main version', () => {
    const day = (d: string): number => Date.parse(d) / 1000
    const v = mainVersion([{ title: 'Ver. 2.1.1 Update Information', date: day('2026-12-03') }, { title: 'Ver. 2.0.3 Update Information', date: day('2026-07-31') }, { title: 'Is 50% off!', date: day('2026-12-18') }, { title: 'Ver. 1.3.2 Update Information', date: day('2024-06-28') }])
    expect(v).toMatchObject({ main: 2, named: '2.0.3' })
    expect(fromBefore('2024-05-01', v)).toMatch(/before the game’s version 2/)
    expect([fromBefore('2026-07-12', v), fromBefore(undefined, v), mainVersion([{ title: 'Ver. 2.0', date: 5 }])]).toEqual([undefined, undefined, undefined])
  })
})
