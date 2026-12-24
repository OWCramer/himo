// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ArchiveListing, AssetPreview } from '@shared/types'
import { writeGlb } from '../gltf'
import { resolveCaseInsensitive } from '../mods/layout'
import { previewName } from '../previewName'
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
  // A mesh's textures can be anywhere in the mod: any change to it makes the mesh again.
  const id = createHash('sha256').update(['beth2', source, st.size, st.mtimeMs, entry, /\.nif$/i.test(entry) ? stateOf(places.mod) : ''].join('|')).digest('hex').slice(0, 24)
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
      const file = previewName(name.replace(/\.dds$/i, ''), 'dds')
      writeFileSync(join(out, file), bytes)
      return { id, files: [file] }
    }
    if (!/\.nif$/i.test(name)) return { files: [], error: 'Only meshes (.nif) and textures (.dds) can be shown.' }
    const shapes = readNif(bytes)
    const finder = new Finder(places, archive)
    const materials: NonNullable<AssetPreview['materials']> = {}
    // Each texture once, by its path: two in different folders can have the same name.
    const pictures = new Map<string, string | undefined>()
    const names = new Set<string>()
    let room = MAX_TEXTURES
    const picture = (path: string | undefined): string | undefined => {
      if (!path) return undefined
      // The game reads .dds, whatever its mesh says (some still name the .tga it was made from).
      const dds = path.replace(/\.\w{3}$/, '.dds')
      const key = dds.replace(/\\/g, '/').toLowerCase()
      if (pictures.has(key)) return pictures.get(key)
      let made: string | undefined
      const tex = room > 0 ? finder.find(dds, ['textures/']) : null
      if (tex && (room -= tex.length) >= 0) {
        made = `tex/${previewName(key.split('/').pop()!.replace(/\.dds$/, ''), 'dds', names)}`
        mkdirSync(join(out, 'tex'), { recursive: true })
        writeFileSync(join(out, made), tex)
      }
      pictures.set(key, made)
      return made
    }
    const meshes = shapes.map((s, i) => {
      const material = `${s.name} ${i}`
      let paths = s.textures
      if (!paths[0] && s.material) {
        const mat = finder.find(s.material, ['materials/'])
        if (mat) paths = materialTextures(mat)
      }
      const color = picture(paths[0])
      const normal = picture(normalOf(paths))
      if (color || normal) materials[material] = { color, normal }
      return { name: s.name, material, positions: s.positions, normals: s.normals, uvs: s.uvs, indices: s.indices }
    })
    // Bethesda's up is Z; the viewer's is Y.
    writeFileSync(join(out, 'model.glb'), writeGlb(meshes, [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]))
    writeFileSync(saved, JSON.stringify(materials))
    return { id, files: ['model.glb', ...[...pictures.values()].filter((f) => f !== undefined)], materials }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    return { files: [], error: (e as Error).message.slice(0, 400) }
  }
}

/** A mesh's textures together: past this it's plain where they'd go. */
const MAX_TEXTURES = 512 << 20
const MAX_TEXTURE = 256 << 20

/**
 * Which of a shape's textures is its normal map: named _n, or else the second, where shaders keep
 * it. Not one in the model's own directions (_msn, on Skyrim's bodies), which would light it wrong.
 */
export function normalOf(paths: string[]): string | undefined {
  const rest = paths.slice(1).filter((p) => /\.\w{3}$/.test(p))
  return rest.find((p) => /_n\.\w{3}$/i.test(p)) ?? (paths[1] && !/_(msn|s|g|m|e|sk|em|d)\.\w{3}$/i.test(paths[1]) ? paths[1] : undefined)
}

/** The mod's files as they are now, in short: different after any change. */
function stateOf(mod: string): string {
  const hash = createHash('sha256')
  for (const f of walk(mod)) { const st = statSync(join(mod, ...f.split('/'))); hash.update(`${f}|${st.size}|${st.mtimeMs}\n`) }
  return hash.digest('hex')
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

  /** The file's bytes; null when it isn't anywhere, or the mesh names something that isn't a place in the game. */
  find(path: string, prefixes: string[]): Buffer | null {
    try { return this.look(path, prefixes) } catch { return null }
  }

  private look(path: string, prefixes: string[]): Buffer | null {
    const clean = path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^data\//i, '')
    const tries = [clean, ...prefixes.filter((p) => !clean.toLowerCase().startsWith(p)).map((p) => `${p}${clean}`)]
    for (const t of tries) {
      for (const root of [join(this.places.mod, 'Data'), this.places.mod, join(this.places.game, 'Data')]) {
        const f = resolveCaseInsensitive(root, t)
        const st = existsSync(f) ? statSync(f) : undefined
        if (st?.isFile()) return st.size > MAX_TEXTURE ? null : readFileSync(f)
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
