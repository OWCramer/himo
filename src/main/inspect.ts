// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, StudioFile } from '@shared/types'
import { folderOf } from './games'
import { MissingTool, runDevTool } from './studio/devtools'
import { inside } from './studio/studio'

/**
 * Looking inside an installed mod without changing it: its files (pictures, models and sounds
 * open in Studio's viewers) and what an Unreal .pak or .utoc in it holds. Only the mod's own
 * files; the game's aren't read.
 */

function modRoot(gameId: string, key: string): string {
  const folder = folderOf(gameId)
  if (!folder.load().mods.some((m) => m.key === key)) throw new Error('That mod isn’t installed.')
  return folder.modDir(key)
}

export function modFiles(gameId: string, key: string): StudioFile[] {
  const root = modRoot(gameId, key)
  return folderOf(gameId).files(key).slice(0, 20_000).map((path) => ({ path, size: statSync(join(root, ...path.split('/'))).size }))
}

/** A file of an installed mod, for the himo-mod:// previews; null if there's no such file. */
export function modFilePath(gameId: string, key: string, path: string): string | null {
  const f = inside(modRoot(gameId, key), path)
  return existsSync(f) && statSync(f).isFile() ? f : null
}

/** What's in a .pak (repak) or .utoc (retoc) of the mod: the paths inside it. */
export async function listArchive(gameId: string, key: string, path: string): Promise<ArchiveListing> {
  const file = modFilePath(gameId, key, path)
  if (!file) throw new Error('No such file.')
  const utoc = /\.utoc$/i.test(file)
  if (!utoc && !/\.pak$/i.test(file)) throw new Error('Only .pak and .utoc files list their contents.')
  try {
    const out = await runDevTool(utoc ? 'retoc' : 'repak', ['list', file], dirname(file), 2 * 60_000)
    return { entries: archiveEntries(out) }
  } catch (e) {
    if (e instanceof MissingTool) return { entries: [], missing: e.tool }
    const message = (e as Error).message
    return { entries: [], error: /aes|encrypt/i.test(message) ? 'This file is encrypted, so Himo can’t list what’s in it.' : message.slice(0, 500) }
  }
}

/** The paths in a tool's listing: one per line, the part that looks like a path. */
export function archiveEntries(output: string): string[] {
  const out: string[] = []
  for (const line of output.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    const path = t.split(/\s+/).reverse().find((x) => /[/\\]|\.\w{2,10}$/.test(x))
    if (path) out.push(path.replace(/\\/g, '/').replace(/^\.\.\/\.\.\/\.\.\//, ''))
    if (out.length >= 50_000) break
  }
  return out
}
