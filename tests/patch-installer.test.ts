import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sevenZip } from '../src/main/archive'
import { isNsis, payload, placeOf, unsigned } from '../src/main/mods/patchInstaller'

const ran = vi.hoisted(() => ({ times: 0 }))
vi.mock('../src/main/installer', async (original) => ({ ...(await original<object>()), runInstaller: async () => { ran.times++; return 0 } }))

const fixture = (name: string): string => join(__dirname, 'fixtures', 'nsis', name)
// Needs the 7-Zip Himo ships (scripts/fetch-7zip.mjs): the one in node_modules can't open installers.
const withNsis = it.skipIf(/7zip-bin/.test(sevenZip()))
const PLUGINS = ['modern-wizard.bmp', 'nsDialogs.dll', 'System.dll', 'SteamApps.dll', 'UserInfo.dll', '$(LSTR_60).exe', 'LaunchCustom.dll', 'BitmapUtils.dll', 'modern-header.bmp'].map((f) => `$PLUGINSDIR\\${f}`)
const put = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text) }

describe('the files in a patch’s installer', () => {
  const game = mkdtempSync(join(tmpdir(), 'himo-vn-'))
  for (const f of ['data.xp3', 'data.xp3.sig']) put(join(game, f), 'x')
  // As 7-Zip lists NekoNyan's own installers.
  it.each([
    ['Café Stella (1829980)', ['$INSTDIR$_16_\\adult.xp3.sig'], ['adult.xp3', 'readme_en.txt']],
    ['Riddle Joker (1277930)', ['adult.xp3.sig', 'adult2.xp3.sig'], ['adult.xp3', 'adult2.xp3', 'patch_extra.xp3', 'patch_extra.xp3.sig']],
    ['Senren＊Banka (1144400)', ['$INSTDIR$_17_\\$_18_adult.xp3.sig', '$INSTDIR$_17_\\$_18_adult2.xp3.sig'], ['adult.xp3', 'adult2.xp3', 'patch_extra.xp3', 'patch_extra.xp3.sig']],
  ])('%s: only the signatures, by their real names', (_name, inside, beside) => {
    const got = [...payload([...PLUGINS, ...inside], beside, game).values()]
    expect(got).toEqual(beside.filter((f) => /^adult\d?\.xp3$/.test(f)).map((f) => `${f}.sig`))
    expect(unsigned([...beside, ...got], game)).toEqual([])
    expect(unsigned(beside, game)).toEqual(beside.filter((f) => /^adult\d?\.xp3$/.test(f)))
  })

  it('leaves out the installer’s own files and its uninstaller', () => {
    for (const p of ['$PLUGINSDIR\\System.dll', '$TEMP\\a.exe', '$SMPROGRAMS\\Game\\x.lnk', '[NSIS].nsi', 'uninst.exe', 'Uninstall.exe', '$INSTDIR\\unins000.exe']) expect(placeOf(p)).toBe('skip')
    expect(placeOf('plugin\\universal.dll')).toEqual({ to: 'plugin/universal.dll', sure: true })
  })

  it('doesn’t guess', () => {
    for (const p of ['$APPDATA\\Game\\save.dat', '$INSTDIR\\$(LSTR_5).xp3', '..\\x.dll', '$INSTDIR\\..\\x.dll', '$EXEDIR\\a', 'C:\\x.dll']) expect(placeOf(p)).toBeNull()
    expect(() => payload(['$INSTDIR$_3_\\voices.bin'], [], game)).toThrow('voices.bin')
    expect(() => payload(['$INSTDIR\\a.xp3', '$INSTDIR$_3_\\A.xp3'], [], game)).toThrow('more than one')
    expect(() => payload(PLUGINS, ['adult.xp3'], game)).toThrow('none')
  })

  it('tells an installer from a program that only mentions one', () => {
    expect(isNsis(fixture('patch.exe'))).toBe(true)
    const other = join(game, 'other.exe')
    put(other, 'MZ NullsoftInst')
    expect(isNsis(other)).toBe(false)
  })
})

describe('installing such patches', () => {
  const ID = '402180'
  let games: typeof import('../src/main/games')
  let jobs: typeof import('../src/main/jobs')
  let game: string
  let from: string
  const inGame = (f: string): string | undefined => (existsSync(join(game, f)) ? readFileSync(join(game, f), 'utf8') : undefined)

  beforeEach(async () => {
    vi.resetModules()
    vi.restoreAllMocks()
    ran.times = 0
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    const store = await import('../src/main/store')
    store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    mkdirSync(join(store.paths.data, 'cache'), { recursive: true })
    writeFileSync(join(store.paths.data, 'cache', 'shiori-index.json'), JSON.stringify({ games: { [ID]: { title: 'A Novel', patches: 1 } } }))
    games = await import('../src/main/games')
    jobs = await import('../src/main/jobs')
    await games.scan()
    store.updateSettings({ onboarded: true })
    game = games.folderOf(ID).install
    // A KiriKiri game that checks its archives, with a file patches replace.
    for (const f of ['data.xp3', 'patch_extra.xp3']) { put(join(game, f), `the game's ${f}`); put(join(game, `${f}.sig`), `the game's signature of ${f}`) }
    from = mkdtempSync(join(tmpdir(), 'himo-patch-'))
  })

  /** Installs a patch's files as the user would from an archive of them; the error, if it failed. */
  async function install(files: Record<string, string>, exe?: string): Promise<string | undefined> {
    const src = join(from, `src${Math.random()}`)
    for (const [f, text] of Object.entries(files)) put(join(src, f), text)
    if (exe) { mkdirSync(src, { recursive: true }); copyFileSync(fixture(exe), join(src, 'Game_Steam_R18DLC.exe')) }
    const zip = join(from, 'patch.7z')
    execFileSync(sevenZip(), ['a', zip, `${src}/*`], { stdio: 'ignore' })
    const id = jobs.installFiles(ID, [zip])
    return vi.waitFor(() => {
      const j = jobs.jobs().find((x) => x.id === id)!
      if (!['done', 'failed'].includes(j.status)) throw new Error(j.status)
      return j.error
    }, 15_000)
  }
  const PATCH = { 'adult.xp3': 'one', 'adult2.xp3': 'two', 'patch_extra.xp3': 'new', 'patch_extra.xp3.sig': 'new signature' }

  withNsis('puts in what’s inside the installer with the rest, and not the installer; off and removed like any mod', async () => {
    expect(await install(PATCH, 'patch.exe')).toBeUndefined()
    const [mod] = games.detail(ID).mods
    expect(games.folderOf(ID).files(mod!.key).sort()).toEqual(['adult.xp3', 'adult.xp3.sig', 'adult2.xp3', 'adult2.xp3.sig', 'patch_extra.xp3', 'patch_extra.xp3.sig'])
    expect(inGame('adult2.xp3.sig')).toBe('signature of adult2.xp3')
    expect(statSync(join(game, 'adult.xp3.sig')).ino).toBe(statSync(join(games.folderOf(ID).modDir(mod!.key), 'adult.xp3.sig')).ino)
    expect(games.detail(ID).unopened).toEqual({})
    await games.setEnabled(ID, mod!.key, false)
    expect([inGame('adult.xp3.sig'), inGame('patch_extra.xp3')]).toEqual([undefined, 'the game\'s patch_extra.xp3'])
    await games.setEnabled(ID, mod!.key, true)
    expect(inGame('patch_extra.xp3')).toBe('new')
    await games.uninstall(ID, mod!.key)
    expect([inGame('adult.xp3'), inGame('adult.xp3.sig'), inGame('patch_extra.xp3.sig')]).toEqual([undefined, undefined, 'the game\'s signature of patch_extra.xp3'])
    expect(ran.times).toBe(0)
  }, 30_000)

  // Such as Island Diary (1559760), whose patch is nothing but an installer.
  withNsis('puts in a patch that’s only an installer, folders and all', async () => {
    expect(await install({}, 'whole.exe')).toBeUndefined()
    expect(games.folderOf(ID).files(games.detail(ID).mods[0]!.key).sort()).toEqual(['patch3.xp3', 'patch3.xp3.sig', 'plugin/extra.dll'])
    expect(inGame('plugin/extra.dll')).toBe('the whole patch')
    expect(ran.times).toBe(0)
  }, 30_000)

  it('installs an ordinary patch as before, programs included', async () => {
    expect(await install({ 'patch2.xp3': 'x', 'Game.exe': 'MZ the game, patched' })).toBeUndefined()
    expect([inGame('patch2.xp3'), inGame('Game.exe')]).toEqual(['x', 'MZ the game, patched'])
  }, 30_000)

  it('says how to do it by hand, and installs nothing, for an installer it can’t open', async () => {
    const error = await install({ 'adult.xp3': 'one', 'Setup.exe': 'MZ Inno Setup Setup Data (6.0)' })
    expect(error).toContain('run Setup.exe, and choose the game’s folder')
    expect(error).toContain(game)
    expect(games.detail(ID).mods).toEqual([])
    expect([inGame('adult.xp3'), inGame('Setup.exe')]).toEqual([undefined, undefined])
  }, 30_000)

  withNsis('isn’t installed when a signature the game wants isn’t in it', async () => {
    expect(await install({ ...PATCH, 'adult3.xp3': 'three' }, 'patch.exe')).toContain('adult3.xp3')
    expect(games.detail(ID).mods).toEqual([])
    expect(inGame('adult.xp3')).toBeUndefined()
  }, 30_000)

  withNsis('completes one that was put in with its installer', async () => {
    const folder = games.folderOf(ID)
    const key = 'abcd1234'
    for (const [f, text] of Object.entries(PATCH)) put(join(folder.modDir(key), f), text)
    copyFileSync(fixture('patch.exe'), join(folder.modDir(key), 'Game_Steam_R18DLC.exe'))
    // A signature the user took out of the installer already, as it was.
    put(join(game, 'adult.xp3.sig'), 'the user’s own')
    put(join(game, 'savedata', 'save.dat'), 'my progress')
    folder.save({ mods: [{ key, source: 'shiori', sourceId: 'p', fileId: 'f', name: 'P', enabled: true, priority: 1, installedAt: '2026-01-01', files: 5 }], deployment: null })
    await games.deployGame(ID)
    expect(games.detail(ID).unopened).toEqual({ [key]: 'Game_Steam_R18DLC.exe' })
    expect(inGame('Game_Steam_R18DLC.exe')).toBeDefined()

    const after = await games.repairPatch(ID, key)
    expect(after.unopened).toEqual({})
    expect(after.deploy.inSync).toBe(true)
    expect(after.mods[0]).toMatchObject({ key, fileId: 'f', enabled: true, files: 6, off: ['Game_Steam_R18DLC.exe'] })
    expect([inGame('adult.xp3.sig'), inGame('adult2.xp3.sig'), inGame('Game_Steam_R18DLC.exe'), inGame('savedata/save.dat')]).toEqual(['signature of adult.xp3', 'signature of adult2.xp3', undefined, 'my progress'])
    await games.uninstall(ID, key)
    expect([inGame('adult.xp3.sig'), inGame('patch_extra.xp3'), inGame('adult2.xp3.sig')]).toEqual(['the user’s own', 'the game\'s patch_extra.xp3', undefined])
    expect(ran.times).toBe(0)
  }, 30_000)

  withNsis('opens a download that is the installer without asking, and never runs one without a yes', async () => {
    vi.spyOn(jobs.SOURCES.shiori, 'detail').mockRejectedValue(new Error('x'))
    const { createServer } = await import('node:http')
    let exe = readFileSync(fixture('whole.exe'))
    const server = createServer((_q, r) => r.end(exe)).listen(0)
    await new Promise((r) => server.once('listening', r))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/setup.exe`
    vi.spyOn(jobs.SOURCES.shiori, 'resolve').mockImplementation(async () => ({ sourceId: 'p', name: 'P', url: 'https://example.com/p', downloads: [{ host: 'direct', url, name: 'setup.exe' }], hints: {}, installer: true, patcher: true }))
    expect(await jobs.trackedInstall(ID, 'shiori', 'p').done).toBe(true)
    expect(inGame('patch3.xp3.sig')).toBe('signature of adult.xp3')
    exe = Buffer.from('MZ Inno Setup Setup Data')
    const job = jobs.trackedInstall(ID, 'shiori', 'p')
    expect(await job.done).toBe(false)
    expect(jobs.jobs().find((j) => j.id === job.id)!.error).toMatch(process.platform === 'win32' ? /say yes/ : /by yourself|install it yourself/)
    // The one that was in stays in.
    expect(inGame('patch3.xp3')).toBe('the whole patch')
    expect(ran.times).toBe(0)
    server.close()
  }, 30_000)
})
