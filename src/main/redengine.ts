// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview } from '@shared/types'
import { MissingTool, runDevTool, runDevToolOutput, ToolBlocked } from './studio/devtools'
import { walk } from './studio/snapshots'

/**
 * Cyberpunk 2077's .archive files (REDengine 4): read with WolvenKit, the game's community
 * modding tool. An archive keeps its files by a hash of their path; WolvenKit names the ones it
 * knows (the game's, and most mods'), and the rest show as their hash. Meshes come out as glTF
 * with their materials' textures, which WolvenKit takes from the game's own archives.
 */

export function isRedArchive(file: string): boolean {
  if (!/\.archive$/i.test(file)) return false
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const head = Buffer.alloc(4)
    return readSync(fd, head, 0, 4, 0) === 4 && head.toString('latin1') === 'RDAR'
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The lines of `archive -l` that are files: paths (WolvenKit writes them with backslashes), or
 *  the hash of one it has no name for. */
export function redEntries(output: string): string[] {
  const out: string[] = []
  for (const raw of output.split(/\r?\n/)) {
    const t = raw.replace(/\x1b\[[\d;]*m/g, '').trim()
    if (!t || /^\[/.test(t) || /\s{2,}/.test(t)) continue
    if (/^\d{6,20}$/.test(t)) out.push(t)
    // A path in folders (names may have spaces), or a bare file name (no spaces: not a sentence).
    else if (/[\\/]/.test(t) ? /^[\w .+\-()[\]{}@#&'!,~]+([\\/][\w .+\-()[\]{}@#&'!,~]+)*\.\w{1,12}$/.test(t) : /^[\w.+\-()]+\.\w{1,12}$/.test(t)) out.push(t.replace(/\\/g, '/'))
  }
  return out
}

export async function listRed(file: string): Promise<ArchiveListing> {
  try {
    // All it printed (runDevTool keeps only the end, enough for an error but not for a list).
    const { stdout } = await runDevToolOutput('wolvenkit', ['archive', file, '-l'], dirname(file), 3 * 60_000)
    return { entries: redEntries(stdout) }
  } catch (e) {
    if (e instanceof MissingTool) return { entries: [], missing: e.tool }
    if (e instanceof ToolBlocked) return { entries: [], error: e.message }
    return { entries: [], error: `WolvenKit couldn’t read this archive: ${(e as Error).message.replace(/^WolvenKit failed: /, '').slice(0, 400)}` }
  }
}

/**
 * One file of the archive, exported: a .mesh as glTF with its materials (their textures from the
 * game's archives, when the game is here), a texture (.xbm) as PNG.
 */
export async function previewRed(file: string, entry: string, game: string | undefined, scratch: string): Promise<AssetPreview> {
  if (!/^[^\0\r\n]{1,400}$/.test(entry) || entry.includes('..')) throw new Error('That isn’t a file in the archive.')
  const st = statSync(file)
  const id = createHash('sha256').update(['red1', file, st.size, st.mtimeMs, entry, game ?? ''].join('|')).digest('hex').slice(0, 24)
  const out = join(scratch, id)
  const shown = (): string[] => (existsSync(out) ? walk(out) : []).filter((f) => /\.(glb|gltf|png)$/i.test(f)).sort((a, b) => order(a) - order(b))
  if (shown().length) return { id, files: shown(), withGame: !!game }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const which = /^\d{6,20}$/.test(entry) ? ['--hash', entry] : ['-w', entry.replace(/\//g, '\\')]
  try {
    const log = await runDevTool('wolvenkit', ['uncook', file, '-o', out, '--uext', 'png', ...which, ...(game ? ['-gp', game] : []), ...(/\.mesh$/i.test(entry) ? ['--mesh-export-type', 'WithMaterials'] : [])], dirname(file), 10 * 60_000)
    if (!shown().length) {
      rmSync(out, { recursive: true, force: true })
      const said = log.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/).filter((l) => /error|fail|exception|not found|unsupported/i.test(l)).slice(-2).join(' ').slice(0, 300)
      return { files: [], error: said ? `WolvenKit couldn’t export it: ${said}` : 'There was nothing in it to show (it may not be a mesh or a texture).' }
    }
    return { id, files: shown(), withGame: !!game }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    if (e instanceof MissingTool) return { files: [], missing: e.tool }
    if (e instanceof ToolBlocked) return { files: [], error: e.message }
    return { files: [], error: (e as Error).message.slice(0, 500) }
  }
}

/** The model first, then its pictures. */
const order = (f: string): number => (/\.(glb|gltf)$/i.test(f) ? 0 : 1)

/** Cyberpunk 2077's folder, when this is it (WolvenKit reads the game's archives from there). */
export function cyberpunkRoot(install: string): string | undefined {
  return existsSync(join(install, 'bin', 'x64', 'Cyberpunk2077.exe')) || existsSync(join(install, 'archive', 'pc', 'content')) ? install : undefined
}
