// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import type { FoundGame } from './types'
import { windowsProgram } from '../store'

/**
 * Games from launchers other than Steam:
 *   Epic Games Launcher   the new launcher's install list (installations.jsonl, Windows), and
 *                         the old launcher's install manifests (*.item, JSON), on Windows and macOS
 *   GOG Galaxy / GOG      the Windows registry entries GOG installers write
 *   Heroic                its installed lists for Epic (Legendary) and GOG, on any system
 * Only games whose folder exists are listed.
 */
const run = promisify(execFile)

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }
const readJson = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as T } catch { return null } }

export async function otherLaunchers(home = homedir()): Promise<FoundGame[]> {
  const v2 = process.platform === 'win32' && process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'com.epicgames.eglv2')] : []
  const found = [...v2.flatMap(epicV2), ...epic(home), ...heroic(home), ...(await gog())]
  // One entry per game, even when two launchers report it (Epic and Heroic, say).
  const seen = new Set<string>()
  return found.filter((g) => {
    const key = g.installPath.toLowerCase()
    if (seen.has(key) || seen.has(g.id)) return false
    seen.add(key)
    seen.add(g.id)
    return true
  })
}

interface EpicManifest {
  DisplayName?: string
  InstallLocation?: string
  AppName?: string
  CatalogNamespace?: string
  CatalogItemId?: string
  AppVersionString?: string
  bIsIncompleteInstall?: boolean
  bIsApplication?: boolean
}

function epic(home: string): FoundGame[] {
  const dirs = process.platform === 'win32'
    ? [join(process.env.PROGRAMDATA ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')]
    : process.platform === 'darwin' ? [join(home, 'Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests')] : []
  const games: FoundGame[] = []
  for (const dir of dirs) {
    let files: string[] = []
    try { files = readdirSync(dir).filter((f) => f.endsWith('.item')) } catch { continue }
    for (const f of files) {
      const m = readJson<EpicManifest>(join(dir, f))
      if (!m?.AppName || !m.InstallLocation || m.bIsIncompleteInstall || m.bIsApplication === false || !isDir(m.InstallLocation)) continue
      games.push({
        id: `epic:${m.AppName}`,
        store: 'epic',
        name: m.DisplayName || m.AppName,
        installPath: m.InstallLocation,
        buildId: m.AppVersionString ?? '',
        windowsBuild: process.platform === 'win32',
        launch: `com.epicgames.launcher://apps/${encodeURIComponent(m.AppName)}?action=launch&silent=true`,
      })
    }
  }
  return games
}

interface EpicInstall {
  installationId?: string
  complete?: boolean
  dir?: string
  platform?: string
  namespace?: string
  itemId?: string
  artifactId?: string
  version?: string
}

interface EpicCatalogItem {
  title?: string
  categories?: Array<{ path?: string }>
  mainGameItem?: unknown
  customAttributes?: { FolderName?: { value?: string } }
}

/**
 * The new Epic Games Launcher (2026, "eglv2"): %LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl,
 * a log it appends to (a header, then a whole snapshot of an install each time it changes, so the
 * last line for an install is the current one). Names, and whether it's a game rather than an
 * add-on, come from its catalog cache. The app id (artifactId) is the old launcher's AppName.
 */
export function epicV2(dataDir: string): FoundGame[] {
  let log = ''
  try { log = readFileSync(join(dataDir, 'installations.jsonl'), 'utf8') } catch { return [] }
  const latest = new Map<string, EpicInstall>()
  for (const line of log.split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry: EpicInstall
    try { entry = JSON.parse(line) as EpicInstall } catch { continue }
    if (!entry.installationId) continue // the header
    latest.set(entry.installationId, entry)
  }
  const catalog = readJson<{ items?: Record<string, { item?: EpicCatalogItem }> }>(join(dataDir, 'cache', 'prod', 'catalog-cache.json'))?.items ?? {}
  const games: FoundGame[] = []
  for (const g of latest.values()) {
    if (!g.complete || !g.dir || !g.artifactId || !isDir(g.dir)) continue
    const item = g.itemId ? catalog[g.itemId]?.item : undefined
    // Add-ons and DLC (they have a main game), and apps that aren't games.
    if (item && (item.mainGameItem || (item.categories && !item.categories.some((c) => c.path === 'games')))) continue
    const full = g.namespace && g.itemId ? `${g.namespace}:${g.itemId}:${g.artifactId}` : g.artifactId
    games.push({
      id: `epic:${g.artifactId}`,
      store: 'epic',
      name: item?.title || basename(g.dir),
      installPath: g.dir,
      buildId: g.version ?? '',
      windowsBuild: (g.platform ?? 'Windows') === 'Windows',
      launch: `com.epicgames.launcher://apps/${encodeURIComponent(full).replace(/%3A/g, ':')}?action=launch&silent=true`,
    })
  }
  return games
}

/** GOG installers record each game under HKLM\SOFTWARE\WOW6432Node\GOG.com\Games\<id>. */
async function gog(): Promise<FoundGame[]> {
  if (process.platform !== 'win32') return []
  let out = ''
  try { out = (await run(windowsProgram('reg.exe'), ['query', 'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games', '/s'], { windowsHide: true, maxBuffer: 8 << 20 })).stdout } catch { return [] }
  const games: FoundGame[] = []
  for (const block of out.split(/\r?\n(?=HKEY_)/)) {
    const value = (name: string): string | undefined => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.+)$`, 'mi').exec(block)?.[1]?.trim()
    const id = value('gameID')
    const path = value('path')
    if (!id || !path || !isDir(path)) continue
    games.push({
      id: `gog:${id}`,
      store: 'gog',
      name: value('gameName') ?? basename(path),
      installPath: path,
      buildId: value('ver') ?? value('version') ?? '',
      windowsBuild: true,
      launch: `goggalaxy://openGameView/${id}`,
    })
  }
  return games
}

/** Heroic Games Launcher (Linux mostly; also Windows and macOS), native or Flatpak. */
function heroic(home: string): FoundGame[] {
  const roots = process.platform === 'win32' ? [join(process.env.APPDATA ?? '', 'heroic')]
    : process.platform === 'darwin' ? [join(home, 'Library/Application Support/heroic')]
    : [join(home, '.config/heroic'), join(home, '.var/app/com.heroicgameslauncher.hgl/config/heroic')]
  const games: FoundGame[] = []
  for (const root of roots.filter(isDir)) {
    const legendary = readJson<Record<string, { app_name?: string; title?: string; install_path?: string; version?: string; platform?: string }>>(join(root, 'legendaryConfig/legendary/installed.json')) ?? {}
    for (const [app, g] of Object.entries(legendary)) {
      if (!g.install_path || !isDir(g.install_path)) continue
      games.push({ id: `epic:${g.app_name ?? app}`, store: 'epic', name: g.title ?? app, installPath: g.install_path, buildId: g.version ?? '', windowsBuild: (g.platform ?? 'Windows') === 'Windows' })
    }
    const gogList = readJson<{ installed?: Array<{ appName: string; install_path?: string; platform?: string; version?: string }> }>(join(root, 'gog_store/installed.json'))
    for (const g of gogList?.installed ?? []) {
      if (!g.install_path || !isDir(g.install_path)) continue
      games.push({ id: `gog:${g.appName}`, store: 'gog', name: basename(g.install_path), installPath: g.install_path, buildId: g.version ?? '', windowsBuild: (g.platform ?? 'windows').toLowerCase() === 'windows' })
    }
  }
  return games
}

