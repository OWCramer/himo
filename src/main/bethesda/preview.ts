// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ArchiveListing, AssetPreview } from '@shared/types'
import { writeGlb } from '../gltf'
import { resolveCaseInsensitive } from '../mods/layout'
import { walk } from '../studio/snapshots'
import { findEntry, readArchive, readEntry, type BethArchive } from './archives'
import { materialTextures, readNif } from './nif'

/**
 * Looking inside a Bethesda mod: what's in its .ba2/.bsa archives, its textures (.dds) and meshes
 * (.nif, made into glTF here). A mesh's textures are looked for in the mod (its loose files, then
 * its archives) and then in the game (its Data folder, then its archives), so a mod that uses the
 * game's textures shows with them.
 */

export function isBethArchive(file: string): boolean {
  return /\.(ba2|bsa)$/i.test(file)
}

export function listBeth(file: string): ArchiveListing {
  try {
    return { entries: readArchive(file).entries.map((e) => e.path).filter(Boolean).slice(0, 200_000) }
  } catch (e) {
    return { entries: [], error: (e as Error).message }
  }
}

/** Where to look for files a mesh names: the mod's folder, then the game's. */
export interface Places { mod: string; game: string }

/** One file from the mod: `archive` is a .ba2/.bsa in it (null for a loose file at `entry`). */
export function previewBeth(places: Places, archive: string | null, entry: string, scratch: string): AssetPreview {
  const source = archive ?? join(places.mod, ...entry.split('/'))
  const st = statSync(source)
  const id = createHash('sha256').update(['beth1', source, st.size, st.mtimeMs, entry].join('|')).digest('hex').slice(0, 24)
  const out = join(scratch, id)
  const shown = (): string[] => (existsSync(out) ? walk(out) : []).filter((f) => /\.(glb|dds)$/i.test(f)).sort((a, b) => (/\.glb$/i.test(a) ? 0 : 1) - (/\.glb$/i.test(b) ? 0 : 1))
  const saved = join(out, 'materials.json')
  if (shown().length) return { id, files: shown(), materials: existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) as AssetPreview['materials'] : undefined }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  try {
    const bytes = archive ? fromArchive(readArchive(archive), entry) : readFileSync(source)
    if (!bytes) return { files: [], error: 'That file isn’t in the archive.' }
    const name = entry.split('/').pop()!
    if (/\.dds$/i.test(name)) {
      writeFileSync(join(out, name), bytes)
      return { id, files: [name] }
    }
    if (!/\.nif$/i.test(name)) return { files: [], error: 'Only meshes (.nif) and textures (.dds) can be shown.' }
    const shapes = readNif(bytes)
    const finder = new Finder(places, archive)
    const materials: NonNullable<AssetPreview['materials']> = {}
    const pictures: string[] = []
    const meshes = shapes.map((s, i) => {
      const material = `${s.name} ${i}`
      let paths = s.textures.filter(Boolean)
      if (!paths[0] && s.material) {
        const mat = finder.find(s.material, ['materials/'])
        if (mat) paths = materialTextures(mat)
      }
      const diffuse = paths[0]
      if (diffuse) {
        const tex = finder.find(diffuse, ['textures/'])
        if (tex) {
          const file = `tex/${diffuse.replace(/\\/g, '/').split('/').pop()}`
          if (!pictures.includes(file)) { mkdirSync(join(out, 'tex'), { recursive: true }); writeFileSync(join(out, ...file.split('/')), tex); pictures.push(file) }
          materials[material] = { color: file }
        }
      }
      return { name: s.name, material, positions: s.positions, normals: s.normals, uvs: s.uvs, indices: s.indices }
    })
    // Bethesda's up is Z; the viewer's is Y.
    writeFileSync(join(out, 'model.glb'), writeGlb(meshes, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]))
    writeFileSync(saved, JSON.stringify(materials))
    return { id, files: ['model.glb', ...pictures], materials }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    return { files: [], error: (e as Error).message.slice(0, 400) }
  }
}

function fromArchive(archive: BethArchive, path: string): Buffer | null {
  const e = findEntry(archive, path)
  return e ? readEntry(archive, e) : null
}

/** Finds a file a mesh names, as the game would: the mod first, then the game. */
class Finder {
  private archives: Array<() => BethArchive | null>
  constructor(private places: Places, own: string | null) {
    const list = (dir: string): string[] => { try { return readdirSync(dir).filter((f) => /\.(ba2|bsa)$/i.test(f)).map((f) => join(dir, f)) } catch { return [] } }
    const modData = resolveCaseInsensitive(places.mod, 'Data')
    const gameData = resolveCaseInsensitive(places.game, 'Data')
    const files = [...(own ? [own] : []), ...list(modData), ...list(places.mod), ...list(gameData)]
    this.archives = [...new Set(files)].map((f) => { let a: BethArchive | null | undefined; return () => { if (a === undefined) { try { a = readArchive(f) } catch { a = null } } return a } })
  }

  find(path: string, prefixes: string[]): Buffer | null {
    const clean = path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^data\//i, '')
    const tries = [clean, ...prefixes.filter((p) => !clean.toLowerCase().startsWith(p)).map((p) => `${p}${clean}`)]
    for (const t of tries) {
      for (const root of [join(this.places.mod, 'Data'), this.places.mod, join(this.places.game, 'Data')]) {
        const f = resolveCaseInsensitive(root, t)
        if (existsSync(f) && statSync(f).isFile()) return readFileSync(f)
      }
    }
    for (const get of this.archives) {
      const a = get()
      if (!a) continue
      for (const t of tries) { const e = findEntry(a, t); if (e) return readEntry(a, e) }
    }
    return null
  }
}
