// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview, StudioFile } from '@shared/types'
import { folderOf } from './games'
import { MissingTool, runDevTool } from './studio/devtools'
import { walk } from './studio/snapshots'
import { paths, settings } from './store'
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

// Seeing an asset: CUE4Parse.CLI turns it into glTF (meshes) or PNG (textures), from the mod's
// .pak alone. Kept per pak, asset and settings, so looking again is instant.

const exportsDir = (): string => join(paths.data, 'inspect')
export const ENGINES = /^GAME_[A-Za-z0-9_]{2,60}$/

export async function previewAsset(gameId: string, key: string, archive: string, asset: string): Promise<AssetPreview> {
  const file = modFilePath(gameId, key, archive)
  if (!file) throw new Error('No such file.')
  if (/\.utoc$/i.test(file)) return { files: [], error: 'Unreal 5 IoStore mods (.utoc) can only be read with the game’s own files, so Himo can’t show these.' }
  if (!/\.pak$/i.test(file)) throw new Error('Only .pak files.')
  if (!/^[^\0\r\n]{1,400}$/.test(asset) || asset.includes('..')) throw new Error('That isn’t an asset in the pak.')
  const opts = settings().inspect?.[gameId] ?? {}
  const engine = opts.engine && ENGINES.test(opts.engine) ? opts.engine : 'GAME_UE5_LATEST'
  const mappings = opts.mappings && /\.usmap$/i.test(opts.mappings) && existsSync(opts.mappings) ? opts.mappings : undefined
  const st = statSync(file)
  const id = createHash('sha256').update([file, st.size, st.mtimeMs, asset, engine, mappings ?? ''].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const shown = (): string[] => walk(out).filter((f) => /\.(glb|gltf|png)$/i.test(f)).sort((a, b) => rank(a) - rank(b))
  if (existsSync(out) && shown().length) return { id, files: shown() }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const args = (pattern: string): string[] => ['--pak', file, '-p', pattern, '-o', out, '-g', engine, '--mesh-format', 'Gltf2', '--texture-format', 'Png', '-y', ...(mappings ? ['-m', mappings] : [])]
  try {
    let log = await runDevTool('cue4parse', args(asset), dirname(file), 3 * 60_000)
    // The pak's own paths can differ from the tool's in their start (mount point): find it by name.
    if (!shown().length && /no matches/i.test(log)) log = await runDevTool('cue4parse', args(`*${asset.split('/').pop()}`), dirname(file), 3 * 60_000)
    if (!shown().length) {
      rmSync(out, { recursive: true, force: true })
      const why = log.split(/\r?\n/).filter((l) => /error|exception|fail|unsupported|mapping|no matches/i.test(l)).slice(-3).join(' ')
      return { files: [], error: why ? `Couldn’t turn it into something to show: ${why.slice(0, 400)}` : 'There was nothing in it to show (it may not be a mesh or a texture).' }
    }
    return { id, files: shown() }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    if (e instanceof MissingTool) return { files: [], missing: e.tool }
    const message = (e as Error).message
    return { files: [], error: /mapping|unversioned/i.test(message) ? 'This game’s assets need a mappings file (.usmap) to read. Pick one under Options.' : message.slice(0, 500) }
  }
}

/** Models first, then pictures. */
const rank = (f: string): number => (/\.glb$/i.test(f) ? 0 : /\.gltf$/i.test(f) ? 1 : 2)

/** A file the tool made, for the himo-mod://x/<id>/ previews. */
export function exportFilePath(id: string, path: string): string | null {
  if (!/^[a-f0-9]{24}$/.test(id) || !existsSync(join(exportsDir(), id))) return null
  const f = inside(join(exportsDir(), id), path)
  return existsSync(f) && statSync(f).isFile() ? f : null
}

/** Old previews go after a while (they're only a cache). */
export function pruneExports(maxAgeDays = 14): void {
  try {
    for (const d of readdirSync(exportsDir())) {
      const full = join(exportsDir(), d)
      if (Date.now() - statSync(full).mtimeMs > maxAgeDays * 86_400_000) rmSync(full, { recursive: true, force: true })
    }
  } catch { /* none yet */ }
}
