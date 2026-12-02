// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview, StudioFile } from '@shared/types'
import { folderOf, localGame } from './games'
import { MissingTool, runDevTool, runDevToolOutput } from './studio/devtools'
import { walk } from './studio/snapshots'
import { paths, settings } from './store'
import { inside } from './studio/studio'
import { readRpa, readRpaFile } from './rpa'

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
  if (/\.rpa$/i.test(file)) {
    try { return { entries: readRpa(file).map((e) => e.path) } } catch (e) { return { entries: [], error: (e as Error).message } }
  }
  const utoc = /\.utoc$/i.test(file)
  if (!utoc && !/\.pak$/i.test(file)) throw new Error('Only .pak, .utoc and .rpa files list their contents.')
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
  if (/\.rpa$/i.test(file)) return previewRpaFile(file, asset)
  if (/\.utoc$/i.test(file)) return { files: [], error: 'Unreal 5 IoStore mods (.utoc) can only be read with the game’s own files, so Himo can’t show these.' }
  if (!/\.pak$/i.test(file)) throw new Error('Only .pak files.')
  if (!/^[^\0\r\n]{1,400}$/.test(asset) || asset.includes('..')) throw new Error('That isn’t an asset in the pak.')
  const opts = settings().inspect?.[gameId] ?? {}
  const engine = opts.engine && ENGINES.test(opts.engine) ? opts.engine : 'GAME_UE5_LATEST'
  const mappings = (opts.mappings && /\.usmap$/i.test(opts.mappings) && existsSync(opts.mappings) ? opts.mappings : undefined) ?? gameMappings(gameId)
  const st = statSync(file)
  const id = createHash('sha256').update([file, st.size, st.mtimeMs, asset, engine, mappings ?? ''].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const shown = (): string[] => walk(out).filter((f) => /\.(glb|gltf|png)$/i.test(f)).sort((a, b) => rank(a) - rank(b))
  if (existsSync(out) && shown().length) return { id, files: shown() }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const settingsArgs = ['-g', engine, ...(mappings ? ['-m', mappings] : [])]
  try {
    // The asset by the name the tool knows it by (its paths can start differently from repak's).
    // The pak on its own first; if that finds nothing, the folder it's in (the mod's own files).
    let read = ['--pak', file, ...settingsArgs]
    const first = await assetNames(file, read)
    let known = first.names
    let said = first.said
    // A pak CUE4Parse can't open (some tools that make paks leave out the index it looks things up
    // in, "No path hash index", though the game and repak don't need it): the folder won't open
    // either, so straight to unpacking.
    if (!known.length && !first.unopenable) {
      const inFolder = ['-i', dirname(file), ...settingsArgs]
      const again = await assetNames(file, inFolder)
      if (again.names.length) { read = inFolder; known = again.names } else said = again.said || said
    }
    if (!known.length) {
      // repak, which listed the pak, unpacks it; CUE4Parse reads the files loose, without the pak.
      const loose = await unpacked(file)
      if ('dir' in loose) {
        const fromLoose = ['-i', loose.dir, ...settingsArgs]
        const third = await assetNames(file, fromLoose)
        if (third.names.length) { read = fromLoose; known = third.names } else said = third.said || said
      } else said = `${said} Unpacking it with repak didn’t work either: ${loose.error}`.trim()
    }
    const key = matchAsset(asset, known)
    if (!key) {
      rmSync(out, { recursive: true, force: true })
      const ioStore = existsSync(file.replace(/\.pak$/i, '.utoc'))
      return {
        files: [],
        error: known.length ? `CUE4Parse didn’t find ${asset.split('/').pop()} in this pak.`
          : ioStore ? 'This mod keeps its assets in its .utoc (Unreal 5’s IoStore), which can only be read with the game’s own files, so Himo can’t show them.'
          : `CUE4Parse found no assets it can read in this pak.${said ? ` It said: ${said}` : ''}${/repak/.test(said) ? '' : ` Try another Unreal version${mappings ? '' : ', or a mappings file'} under Options.`}`,
      }
    }
    const log = await runDevTool('cue4parse', [...read, '-p', key, '-o', out, '--mesh-format', 'Gltf2', '--texture-format', 'Png', '-y'], dirname(file), 3 * 60_000)
    if (!shown().length) {
      rmSync(out, { recursive: true, force: true })
      const why = log.split(/\r?\n/).filter((l) => /error|exception|fail|unsupported|mapping/i.test(l) && !/culture/i.test(l)).slice(-3).join(' ')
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

/**
 * The pak's files, unpacked by repak into the preview cache (kept while the pak is the same).
 * Read from the project's folder (Pal/, holding Content/…) when the pak has one, so the names
 * CUE4Parse gives them are the game's own (Pal/Content/…).
 */
async function unpacked(file: string): Promise<{ dir: string } | { error: string }> {
  const st = statSync(file)
  // Short names: Unreal's paths are long, and Windows can't use paths over 260 characters.
  const dir = join(exportsDir(), `u-${createHash('sha256').update([file, st.size, st.mtimeMs].join('|')).digest('hex').slice(0, 12)}`)
  const into = join(dir, 'p')
  const done = join(dir, '.himo-done')
  const root = (): string => {
    const top = readdirSync(into, { withFileTypes: true })
    return top.length === 1 && top[0]!.isDirectory() ? join(into, top[0]!.name) : into
  }
  if (existsSync(done)) return { dir: root() }
  rmSync(dir, { recursive: true, force: true })
  // repak makes the folder it's given, not the ones above it.
  mkdirSync(dir, { recursive: true })
  try {
    await runDevTool('repak', ['unpack', '--output', into, file], dirname(file), 5 * 60_000)
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    if (e instanceof MissingTool) throw e
    const message = (e as Error).message
    console.warn('repak unpack failed', file, message)
    return { error: message.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 200) || 'it stopped without saying why.' }
  }
  writeFileSync(done, '')
  return { dir: root() }
}

const names = new Map<string, string[]>()
/** The assets in a pak as CUE4Parse names them (its list mode), kept per pak and settings. */
async function assetNames(file: string, read: string[]): Promise<{ names: string[]; said: string; unopenable?: boolean }> {
  const st = statSync(file)
  const id = [file, st.size, st.mtimeMs, ...read].join('|')
  const have = names.get(id)
  if (have) return { names: have, said: '' }
  // -v: why a pak didn't open is only said in its detailed log (and it still exits as if fine).
  const { stdout, stderr } = await runDevToolOutput('cue4parse', [...read, '-l', '-v'], dirname(file), 3 * 60_000)
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // Its list is one asset path a line; the detailed log's lines start "[time level]".
  const list = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[^[\s][^\s]*\/[^\s]+\.[a-z0-9]+$/i.test(l))
  if (list.length) names.set(id, list)
  const failed = lines.filter((l) => /no path hash index|exception while loading pak|ParserException/i.test(l))
  const unopenable = failed.length > 0
  // What it complained about, for the message: why a pak didn't open, else its last real lines.
  const said = unopenable
    ? `${failed[0]!.replace(/^\[[^\]]*\]\s*/, '').slice(0, 200)}`
    : lines.filter((l) => !/^\[/.test(l) && !/culture|^loading|^output format|^total assets: \d+$|^no matches|^added wildcard/i.test(l)).slice(-3).join(' ').slice(0, 300)
  return { names: list, said, unopenable }
}

/** A mappings file in the game's folder: UE4SS writes Mappings.usmap there when asked to
 *  (its "generate .usmap" key), and some games or mods ship one. */
export function gameMappings(gameId: string): string | undefined {
  let root: string
  try { root = localGame(gameId).installPath } catch { return undefined }
  const found: string[] = []
  let visited = 0
  const look = (dir: string, depth: number): void => {
    if (depth > 5 || found.length || ++visited > 3000) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    const usmap = entries.find((e) => e.isFile() && /\.usmap$/i.test(e.name))
    if (usmap) { found.push(join(dir, usmap.name)); return }
    // Not the folders of a game's assets and videos: thousands of files, never a mappings file.
    for (const e of entries) if (e.isDirectory() && !/^(content|movies|splash|localization|shaders|\..*)$/i.test(e.name)) look(join(dir, e.name), depth + 1)
  }
  look(root, 0)
  return found[0]
}

/** The tool's name for an asset repak listed: the same path, or the same ending (paths can differ
 *  at the start), or else the same file name. */
export function matchAsset(asset: string, known: string[]): string | undefined {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\.(uasset|umap|uexp|ubulk)$/i, '').toLowerCase()
  const want = norm(asset)
  const parts = want.split('/')
  const exact = known.find((k) => norm(k) === want)
  if (exact) return exact
  for (let drop = 1; drop < parts.length; drop++) {
    const tail = parts.slice(drop).join('/')
    const hits = known.filter((k) => norm(k).endsWith(`/${tail}`) || norm(k) === tail)
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) return hits.find((k) => /\.uasset$/i.test(k)) ?? hits[0]
  }
  return undefined
}

/** A file out of a Ren'Py archive, to show as it is (pictures, sounds, scripts). */
function previewRpaFile(file: string, path: string): AssetPreview {
  const st = statSync(file)
  const id = createHash('sha256').update(['rpa', file, st.size, st.mtimeMs, path].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const entry = readRpa(file).find((e) => e.path === path)
  if (!entry) return { files: [], error: 'That file isn’t in the archive.' }
  const name = path.split('/').filter((p) => p && p !== '..' && p !== '.').pop() || 'file'
  if (!existsSync(join(out, name))) {
    if (entry.length > 512 << 20) return { files: [], error: 'That file is too big to show here.' }
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name), readRpaFile(file, entry))
  }
  return { id, files: [name] }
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
