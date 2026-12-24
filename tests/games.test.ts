import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledMod } from '../src/shared/types'

let games: typeof import('../src/main/games')
let store: typeof import('../src/main/store')
let steam: string
const DS = '3000001'
const VOICE = 'a0b1c2d3'
const install = (dir: string, ...rest: string[]): string => join(steam, 'steamapps', 'common', dir, ...rest)
const put = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }
const mod = (key: string, over: Partial<InstalledMod> = {}): InstalledMod => ({ key, source: 'local', sourceId: key, name: key, enabled: true, priority: 1, installedAt: '2026-01-01', files: 1, ...over })

beforeEach(async () => {
  vi.resetModules()
  steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  store = await import('../src/main/store')
  store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  games = await import('../src/main/games')
  await games.scan()
})

describe('editing a mod that’s in the game', () => {
  const file = 'JPVoice_Characters_P.pak'
  it('doesn’t change the game until the edit is put in', async () => {
    await games.deployGame(DS)
    const staged = join(games.folderOf(DS).modDir(VOICE), file)
    const live = install('DragonSword Awakening', file)
    expect(statSync(live).ino).toBe(statSync(staged).ino)
    await games.editStarts(DS, VOICE)
    expect(games.detail(DS).deploy.inSync).toBe(true)
    writeFileSync(staged, 'EDITED')
    // Another change deploys meanwhile: still not one file with the game's.
    await games.setEnabled(DS, 'b4c5d6e7', false)
    writeFileSync(staged, 'EDITED AGAIN')
    expect(readFileSync(live, 'utf8')).toBe('EDITED')
    await games.editEnds(DS, VOICE)
    store.updateSettings({ autoDeploy: false })
    await games.modEdited(DS, VOICE)
    expect(readFileSync(live, 'utf8')).toBe('EDITED')
    // "Put in Game" does, with auto-deploy off too.
    await games.modEdited(DS, VOICE, true)
    expect(readFileSync(live, 'utf8')).toBe('EDITED AGAIN')
    expect(statSync(live).ino).toBe(statSync(staged).ino)
    expect(games.detail(DS).deploy).toMatchObject({ inSync: true, method: 'hardlink' })
  })

  it('says the game is behind after an edit, and links untouched files again', async () => {
    await games.deployGame(DS)
    const dir = games.folderOf(DS).modDir(VOICE)
    await games.editStarts(DS, VOICE)
    writeFileSync(join(dir, file), 'EDITED')
    await games.editEnds(DS, VOICE)
    expect(readFileSync(install('DragonSword Awakening', file), 'utf8')).toBe('voice')
    expect(games.detail(DS).deploy).toMatchObject({ inSync: false, replaced: 0 })
    expect(statSync(join(dir, 'JPVoice_Characters_P.utoc')).ino).toBe(statSync(install('DragonSword Awakening', 'JPVoice_Characters_P.utoc')).ino)
  })
})

describe('moving a mod', () => {
  it('keeps the files turned off, off', async () => {
    await games.setFilesOff(DS, VOICE, ['JPVoice_Characters_P.utoc'])
    const moved = await games.moveMod(DS, VOICE, 'DS/Content/Paks/~mods', false)
    expect(moved.mods.find((m) => m.key === VOICE)!.off).toEqual(['DS/Content/Paks/~mods/JPVoice_Characters_P.utoc'])
    expect(existsSync(install('DragonSword Awakening', 'DS', 'Content', 'Paks', '~mods', 'JPVoice_Characters_P.pak'))).toBe(true)
    expect(existsSync(install('DragonSword Awakening', 'DS', 'Content', 'Paks', '~mods', 'JPVoice_Characters_P.utoc'))).toBe(false)
  })

  it('never puts one file over another that hasn’t moved yet', async () => {
    const id = '367520'
    const f = games.folderOf(id)
    const read = (rel: string): string => readFileSync(join(f.modDir('aaaa1111'), ...rel.split('/')), 'utf8')
    put(join(f.modDir('aaaa1111'), 'Foo', 'Foo', 'info.json'), 'inner')
    put(join(f.modDir('aaaa1111'), 'Foo', 'info.json'), 'outer')
    f.save({ mods: [mod('aaaa1111')], deployment: null })
    await games.moveMod(id, 'aaaa1111', '', false)
    expect([read('Foo/info.json'), read('info.json')]).toEqual(['inner', 'outer'])
    await games.moveMod(id, 'aaaa1111', 'Foo', false)
    expect([read('Foo/Foo/info.json'), read('Foo/info.json')]).toEqual(['inner', 'outer'])
  })
})

describe('a .dll mod beside an Unreal game’s launcher', () => {
  it('is said to be in the wrong place, and moves to the real .exe', async () => {
    const game = 'DragonSword Awakening'
    put(install(game, 'DS', 'Binaries', 'Win64', 'DS-Win64-Shipping.exe'), 'MZ')
    const f = games.folderOf(DS)
    put(join(f.modDir('fix'), 'xinput1_3.dll'), 'MZ')
    put(join(f.modDir('fix'), 'Fix.ini'), 'x')
    const state = f.load()
    f.save({ ...state, mods: [...state.mods, mod('fix', { files: 2 })] })
    await games.deployGame(DS)
    expect(existsSync(install(game, 'xinput1_3.dll'))).toBe(true)
    const to = games.detail(DS).misplaced.fix!
    expect(to).toBe('DS/Binaries/Win64')
    const after = await games.moveMod(DS, 'fix', to, false)
    expect(after.misplaced.fix).toBeUndefined()
    expect(existsSync(install(game, 'xinput1_3.dll'))).toBe(false)
    expect(existsSync(install(game, 'DS', 'Binaries', 'Win64', 'xinput1_3.dll'))).toBe(true)
    expect(existsSync(install(game, 'DS', 'Binaries', 'Win64', 'Fix.ini'))).toBe(true)
  })
})

describe('updating a mod', () => {
  it('puts the mods back in the game with auto-deploy off', async () => {
    await games.deployGame(DS)
    store.updateSettings({ autoDeploy: false })
    const f = games.folderOf(DS)
    const old = f.load().mods.find((m) => m.key === VOICE)!
    const d = await games.addMod(DS, { ...old, key: f.fork(VOICE) }, VOICE)
    expect(d.deploy).toMatchObject({ inSync: true, deployedFiles: 8 })
  })

  it('leaves the game alone when nothing was deployed', async () => {
    store.updateSettings({ autoDeploy: false })
    const f = games.folderOf(DS)
    const old = f.load().mods.find((m) => m.key === VOICE)!
    expect((await games.addMod(DS, { ...old, key: f.fork(VOICE) }, VOICE)).deploy.deployedFiles).toBe(0)
  })

  it('keeps its place in every profile', async () => {
    const id = '402180'
    const f = games.folderOf(id)
    put(join(f.modDir('old11111'), 'a.txt'), '1')
    f.save({ mods: [mod('old11111')], deployment: null })
    await games.createProfile(id, 'Second', true)
    put(join(f.modDir('new11111'), 'a.txt'), '2')
    await games.addMod(id, mod('new11111'), 'old11111')
    const d = await games.switchProfile(id, 'default')
    expect(d.mods.map((m) => [m.key, m.enabled])).toEqual([['new11111', true]])
    expect(readFileSync(install('Sakura Swim Club', 'a.txt'), 'utf8')).toBe('2')
  })
})

it('keeps a made-up library’s plugins.txt out of the user’s own folders', async () => {
  const local = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = mkdtempSync(join(tmpdir(), 'himo-local-'))
  try {
    await games.deployGame('489830')
    expect(existsSync(join(process.env.LOCALAPPDATA, 'Skyrim Special Edition'))).toBe(false)
    expect(readFileSync(join(steam, 'user', 'Local', 'Skyrim Special Edition', 'plugins.txt'), 'latin1')).toBe('*SkyUI_SE.esp\r\n')
  } finally {
    if (local === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = local
  }
})
