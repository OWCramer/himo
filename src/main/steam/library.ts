// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { block, parseVdf, str } from './vdf'
import { devEnv, windowsProgram } from '../store'
import type { SteamDlc } from '@shared/types'

/** A Steam install: the native one, or one inside a CrossOver/Whisky bottle on macOS. */
export interface SteamRoot {
  path: string
  bottle?: string
}

export interface SteamGame {
  appId: number
  name: string
  library: string
  installDir: string
  buildId: string
  fullyInstalled: boolean
  installPath: string
  windowsBuild: boolean
  bottle?: string
  /** The Steam install it came from, for its artwork cache. */
  steamRoot: string
}

const run = promisify(execFile)

/** Steam's folders on this computer. Bottles count as their own Steam installs. */
export async function findSteamRoots(platform: NodeJS.Platform = process.platform, home = homedir()): Promise<SteamRoot[]> {
  const roots: SteamRoot[] = []
  const add = (path: string, bottle?: string): void => {
    if (!existsSync(join(path, 'steamapps'))) return
    const full = resolve(path)
    if (!roots.some((r) => samePath(r.path, full))) roots.push({ path: full, bottle })
  }
  // A made-up library for the smoke test (scripts/fake-steam.mjs), in place of the real ones.
  if (devEnv('HIMO_STEAM_ROOT')) {
    add(devEnv('HIMO_STEAM_ROOT')!)
    return roots
  }
  if (platform === 'win32') {
    const fromRegistry = await registrySteamPath()
    if (fromRegistry) add(fromRegistry)
    add('C:\\Program Files (x86)\\Steam')
    add('C:\\Program Files\\Steam')
  } else if (platform === 'darwin') {
    add(join(home, 'Library/Application Support/Steam'))
    // Windows games run on Macs through Wine bottles, each with its own Steam.
    for (const bottles of [
      join(home, 'Library/Application Support/CrossOver/Bottles'),
      join(home, 'Library/Containers/com.isaacmarovitz.Whisky/Bottles'),
    ]) {
      for (const bottle of safeDirs(bottles)) {
        for (const pf of ['Program Files (x86)', 'Program Files']) add(join(bottles, bottle, 'drive_c', pf, 'Steam'), bottle)
      }
    }
  } else {
    add(join(home, '.local/share/Steam'))
    add(join(home, '.steam/steam'))
    add(join(home, '.steam/debian-installation'))
    add(join(home, '.var/app/com.valvesoftware.Steam/.local/share/Steam'))
  }
  return roots
}

async function registrySteamPath(): Promise<string | undefined> {
  try {
    const { stdout } = await run(windowsProgram('reg.exe'), ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true })
    const m = /SteamPath\s+REG_SZ\s+(.+)/.exec(stdout)
    return m?.[1]?.trim().replaceAll('/', '\\')
  } catch {
    return undefined
  }
}

/** The library folders a Steam install knows about. */
export function libraries(root: string): string[] {
  const found: string[] = []
  for (const file of [join(root, 'steamapps', 'libraryfolders.vdf'), join(root, 'config', 'libraryfolders.vdf')]) {
    if (!existsSync(file)) continue
    const folders = block(parseVdf(readFileSync(file, 'utf8')), 'libraryfolders')
    for (const entry of Object.values(folders ?? {})) {
      if (typeof entry !== 'object') continue
      const path = str(entry, 'path')
      if (!path) continue
      const native = nativePath(root, path)
      if (existsSync(join(native, 'steamapps')) && !found.some((f) => samePath(f, native))) found.push(native)
    }
    break
  }
  if (found.length === 0 && existsSync(join(root, 'steamapps'))) found.push(root)
  return found
}

/** A bottle's Steam writes Windows paths (C:\\...); they live under the bottle's drive_c. */
function nativePath(root: string, path: string): string {
  if (process.platform !== 'win32' && /^[a-z]:[\\/]/i.test(path)) {
    const driveC = root.slice(0, root.toLowerCase().indexOf('drive_c') + 'drive_c'.length)
    if (driveC.endsWith('drive_c') && path[0]!.toLowerCase() === 'c') return join(driveC, ...path.slice(3).split(/[\\/]+/))
  }
  return path.replaceAll('\\\\', '\\')
}

export function readManifest(library: string, file: string, root: SteamRoot): SteamGame | null {
  let text: string
  try { text = readFileSync(file, 'utf8') } catch { return null }
  const state = block(parseVdf(text), 'AppState')
  const appId = Number(str(state, 'appid'))
  const installDir = str(state, 'installdir')
  if (!state || !Number.isInteger(appId) || !installDir) return null
  const steamapps = join(library, 'steamapps')
  // Proton keeps a prefix per game under compatdata; a game with one runs its Windows build.
  const proton = process.platform === 'linux' && existsSync(join(steamapps, 'compatdata', String(appId)))
  return {
    appId,
    name: str(state, 'name') ?? installDir,
    library,
    installDir,
    buildId: str(state, 'buildid') ?? '',
    fullyInstalled: str(state, 'StateFlags') === '4',
    installPath: join(steamapps, 'common', installDir),
    windowsBuild: proton || root.bottle !== undefined || process.platform === 'win32',
    bottle: root.bottle,
    steamRoot: root.path,
  }
}

/**
 * Whether one of a Steam game's DLCs is installed, from the game's manifest as it is now: each depot
 * there names the DLC it belongs to, and the ones switched off in Steam are listed apart.
 */
export function dlcState(installPath: string, appId: number, dlc: number): SteamDlc['state'] {
  let dir = dirname(installPath)
  while (basename(dir).toLowerCase() !== 'steamapps') { if (dir === dirname(dir)) return undefined; dir = dirname(dir) }
  let text: string
  try { text = readFileSync(join(dir, `appmanifest_${appId}.acf`), 'utf8') } catch { return undefined }
  const state = block(parseVdf(text), 'AppState')
  if (!state) return undefined
  if ((str(state, 'UserConfig', 'DisabledDLC') ?? '').split(',').some((id) => Number(id) === dlc)) return 'off'
  const depots = Object.values(block(state, 'InstalledDepots') ?? {})
  return depots.some((d) => typeof d === 'object' && Number(str(d, 'dlcappid')) === dlc) ? 'installed' : 'unseen'
}

/** Tools and runtimes Steam installs as apps; nobody mods these. */
const NOT_GAMES = /^(Proton|Steam Linux Runtime|Steamworks Common Redistributables|Steam Audio|SteamVR)/i

export function installedGames(roots: SteamRoot[]): SteamGame[] {
  const games: SteamGame[] = []
  for (const root of roots) {
    for (const library of libraries(root.path)) {
      const steamapps = join(library, 'steamapps')
      for (const name of safeFiles(steamapps).filter((f) => /^appmanifest_\d+\.acf$/.test(f)).sort()) {
        const game = readManifest(library, join(steamapps, name), root)
        if (!game || NOT_GAMES.test(game.name) || !isDir(game.installPath)) continue
        if (!games.some((g) => g.appId === game.appId && g.bottle === game.bottle)) games.push(game)
      }
    }
  }
  return games.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
}

export function gameId(game: Pick<SteamGame, 'appId' | 'bottle'>): string {
  return game.bottle ? `${game.appId}@${game.bottle}` : String(game.appId)
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'linux' ? resolve(a) === resolve(b) : resolve(a).toLowerCase() === resolve(b).toLowerCase()
}

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

function safeDirs(path: string): string[] {
  try { return readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) } catch { return [] }
}

function safeFiles(path: string): string[] {
  try { return readdirSync(path) } catch { return [] }
}
