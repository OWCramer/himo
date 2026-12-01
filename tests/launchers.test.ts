import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { epicV2, otherLaunchers } from '../src/main/launchers/others'

const home = (): string => mkdtempSync(join(tmpdir(), 'himo-home-'))
const write = (path: string, text: string): void => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text) }

describe('other launchers', () => {
  it.skipIf(process.platform !== 'darwin')('reads Epic’s install manifests, skipping unfinished installs', async () => {
    const h = home()
    const manifests = join(h, 'Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests')
    const hades = join(h, 'Games/Hades')
    mkdirSync(hades, { recursive: true })
    write(join(manifests, 'a.item'), JSON.stringify({ DisplayName: 'Hades', AppName: 'Min', InstallLocation: hades, AppVersionString: '1.38' }))
    write(join(manifests, 'b.item'), JSON.stringify({ DisplayName: 'Half', AppName: 'Half', InstallLocation: hades + '2', bIsIncompleteInstall: true }))
    const games = await otherLaunchers(h)
    expect(games).toEqual([expect.objectContaining({ id: 'epic:Min', store: 'epic', name: 'Hades', installPath: hades, buildId: '1.38' })])
    expect(games[0]!.launch).toBe('com.epicgames.launcher://apps/Min?action=launch&silent=true')
  })

  it.skipIf(process.platform === 'win32')('reads Heroic’s Epic and GOG games, once each', async () => {
    const h = home()
    const root = process.platform === 'darwin' ? join(h, 'Library/Application Support/heroic') : join(h, '.config/heroic')
    const a = join(h, 'Heroic/Celeste'), b = join(h, 'Heroic/Witcher 3')
    mkdirSync(a, { recursive: true }); mkdirSync(b, { recursive: true })
    write(join(root, 'legendaryConfig/legendary/installed.json'), JSON.stringify({ Salt: { app_name: 'Salt', title: 'Celeste', install_path: a, platform: 'Windows' }, Gone: { title: 'Gone', install_path: join(h, 'nope') } }))
    write(join(root, 'gog_store/installed.json'), JSON.stringify({ installed: [{ appName: '1207664663', install_path: b, platform: 'linux' }] }))
    const games = await otherLaunchers(h)
    expect(games.map((g) => [g.id, g.name, g.windowsBuild])).toEqual([['epic:Salt', 'Celeste', true], ['gog:1207664663', 'Witcher 3', false]])
  })
})

describe('added games', () => {
  it('reads the new Epic launcher’s install log, last line per install, games only', () => {
    const data = mkdtempSync(join(tmpdir(), 'himo-eglv2-'))
    const dnf = join(data, 'DNFDUEL')
    const dlc = join(data, 'DLC')
    mkdirSync(dnf)
    mkdirSync(dlc)
    const line = (o: object) => JSON.stringify(o)
    writeFileSync(join(data, 'installations.jsonl'), [
      line({ version: 1, entries: 1 }),
      line({ installationId: 'A', complete: false, dir: dnf, namespace: 'ns', itemId: 'item', artifactId: 'app', pendingVersion: '1.8.1-0' }),
      line({ installationId: 'A', complete: true, dir: dnf, platform: 'Windows', namespace: 'ns', itemId: 'item', artifactId: 'app', version: '1.8.1-0' }),
      line({ installationId: 'B', complete: true, dir: dlc, namespace: 'ns', itemId: 'dlc', artifactId: 'dlcapp' }),
      line({ installationId: 'C', complete: true, dir: join(data, 'gone'), namespace: 'ns', itemId: 'x', artifactId: 'gone' }),
      'not json',
      '',
    ].join('\n'))
    mkdirSync(join(data, 'cache', 'prod'), { recursive: true })
    writeFileSync(join(data, 'cache', 'prod', 'catalog-cache.json'), JSON.stringify({ items: {
      item: { item: { title: 'DNF Duel', categories: [{ path: 'games' }, { path: 'applications' }], mainGameItem: null } },
      dlc: { item: { title: 'DNF Duel Season Pass', categories: [{ path: 'addons' }], mainGameItem: { id: 'item' } } },
    } }))
    expect(epicV2(data)).toEqual([{
      id: 'epic:app', store: 'epic', name: 'DNF Duel', installPath: dnf, buildId: '1.8.1-0', windowsBuild: true,
      launch: 'com.epicgames.launcher://apps/ns:item:app?action=launch&silent=true',
    }])
    expect(epicV2(join(data, 'nowhere'))).toEqual([])
  })

  it('adds a folder as a game, finds its Steam twin, and removes it with its mods taken out', async () => {
    const { paths } = await import('../src/main/store')
    paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    process.env.HIMO_STEAM_ROOT = join(paths.data, 'no-steam')
    const folder = join(home(), 'Hades')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'Hades.exe'), 'MZ')
    const games = await import('../src/main/games')
    await games.scan()
    const added = await games.addCustomGame('Hades', folder)
    expect(added).toMatchObject({ store: 'custom', name: 'Hades', installPath: folder })
    await expect(games.addCustomGame('Again', folder)).rejects.toThrow(/already/)
    // Its mods live in Himo's data folder.
    expect(games.localGame(added.id).stagingRoot.startsWith(paths.data)).toBe(true)
    const f = games.folderOf(added.id)
    mkdirSync(join(f.modDir('m1'), 'Content'), { recursive: true })
    writeFileSync(join(f.modDir('m1'), 'Content', 'mod.pak'), 'x')
    f.save({ mods: [{ key: 'm1', source: 'local', sourceId: 'm1', name: 'm', enabled: true, priority: 1, installedAt: '', files: 1 }], deployment: null })
    await games.deployGame(added.id)
    expect(existsSync(join(folder, 'Content', 'mod.pak'))).toBe(true)
    await games.removeCustomGame(added.id)
    expect(existsSync(join(folder, 'Content', 'mod.pak'))).toBe(false)
    expect(games.games().some((g) => g.id === added.id)).toBe(false)
  }, 60_000)
})

describe('Linux AppImage links', () => {
  it('writes a .desktop file that opens himo:// and nxm:// links', async () => {
    const { readFileSync } = await import('node:fs')
    const { registerAppImage } = await import('../src/main/linux')
    const data = mkdtempSync(join(tmpdir(), 'himo-xdg-'))
    process.env.XDG_DATA_HOME = data
    registerAppImage('/home/deck/My Apps/Himo-1.0.AppImage', true)
    const desktop = readFileSync(join(data, 'applications', 'himo.desktop'), 'utf8')
    expect(desktop).toContain('Exec="/home/deck/My Apps/Himo-1.0.AppImage" %u')
    expect(desktop).toContain('MimeType=x-scheme-handler/himo;x-scheme-handler/nxm;')
    registerAppImage('/home/deck/Himo.AppImage', false)
    expect(readFileSync(join(data, 'applications', 'himo.desktop'), 'utf8')).toContain('MimeType=x-scheme-handler/himo;\n')
    delete process.env.XDG_DATA_HOME
  })
})
