// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { GlbMesh } from '../gltf'
import { identity, type Mat, multiply, placed, transform } from '../geometry'
import { Bundle, UnityError } from './bundle'
import { MESH_FIELDS, readMesh, type UnityMesh } from './mesh'
import { bytes, fields, list, num, readName, readObject, readSerialized, type SerializedFile, str, type UnityObject, type Value } from './serialized'

/**
 * What's in a bundle, for the list and the viewer: its assets by name, and how its objects fit
 * together (which mesh is where, wearing which materials), so a model shows whole and dressed.
 */

/** The kinds of object listed, by Unity's class number. (Models are Himo's: a prefab with meshes in it.) */
const LISTED: Record<number, string> = {
  21: 'Material', 28: 'Texture2D', 43: 'Mesh', 48: 'Shader', 49: 'TextAsset', 74: 'AnimationClip', 83: 'AudioClip', 114: 'MonoBehaviour', 128: 'Font', 187: 'Texture2DArray', 213: 'Sprite', 329: 'VideoClip',
}
const MAX_OBJECTS = 200_000
/** Transforms and renderers read to put models together: past this, only the bundle's assets are listed. */
const MAX_SCENE = 60_000
const MAX_MODEL_INDICES = 6_000_000
const MAX_MODEL_VERTICES = 4_000_000

export interface UnityAsset { name: string; type: string; pathId: string; object?: UnityObject }
interface Placed {
  transform: string
  mesh: UnityObject
  materials: Array<UnityObject | undefined>
  /** The transform of its first bone, when it's on a skeleton. */
  bone?: string
}

export class UnityBundle {
  private byName: Map<string, SerializedFile>
  private listed?: Promise<UnityAsset[]>
  private constructor(readonly bundle: Bundle, private files: SerializedFile[]) {
    this.byName = new Map(files.map((f) => [last(f.bundleFile.path), f]))
  }

  static async open(file: string): Promise<UnityBundle> {
    const bundle = await Bundle.open(file)
    const files: SerializedFile[] = []
    let failed: unknown
    for (const f of bundle.files.slice(0, 1000)) {
      if (/\.(ress|resource)$/i.test(f.path)) continue
      try { const s = await readSerialized(bundle, f); if (s) files.push(s) } catch (e) { failed ??= e }
    }
    if (!files.length) throw failed ?? new UnityError('This bundle has nothing in it that Himo knows.')
    // Without its descriptions nothing in it can be read: said at once, not object by object.
    if (files.every((f) => [...f.objects.values()].every((o) => !o.type)) && files.some((f) => f.objects.size)) {
      throw new UnityError('This bundle leaves out the description of its objects (its type trees), which Himo needs to read it by itself.')
    }
    return new UnityBundle(bundle, files)
  }

  read(o: UnityObject, only?: readonly string[]): Promise<Record<string, Value>> { return readObject(this.bundle, o, only) }

  assets(): Promise<UnityAsset[]> { return (this.listed ??= this.list()) }

  private async list(): Promise<UnityAsset[]> {
    const pause = breather()
    const out: UnityAsset[] = []
    for (const [root, parts] of await this.models()) {
      const { game, file } = this.places.get(root)!
      const o = this.follow(game, file)
      out.push({ name: (o && await readName(this.bundle, o)) || await readName(this.bundle, parts[0]!.mesh), type: 'Model', pathId: o?.id ?? '0', object: o })
    }
    for (const f of this.files) {
      for (const o of f.objects.values()) {
        const type = LISTED[o.classId]
        if (!type) continue
        if (out.length >= MAX_OBJECTS) return out
        await pause()
        out.push({ name: await readName(this.bundle, o), type, pathId: o.id, object: o })
      }
    }
    return out
  }

  /** The object a reference (a file's number and an id) means, if it's in this bundle. */
  follow(ref: Value | undefined, from: SerializedFile): UnityObject | undefined {
    const { m_FileID, m_PathID } = fields(ref)
    if (m_PathID === undefined || typeof m_PathID === 'object') return undefined
    const other = num(m_FileID)
    const file = other ? this.byName.get(last(from.externals[other - 1] ?? '')) : from
    return file ? file.objects.get(String(m_PathID)) : undefined
  }

  // How the objects fit together: transforms (a tree), and what's drawn at each.

  private places = new Map<string, { parent?: string; local: Mat; game: Value | undefined; file: SerializedFile }>()
  private drawn: Placed[] = []
  private scene?: Promise<void>

  private readScene(): Promise<void> {
    return (this.scene ??= (async () => {
      const key = (o: UnityObject | undefined): string | undefined => o && `${this.files.indexOf(o.file)}:${o.id}`
      const all = this.files.flatMap((f) => [...f.objects.values()].filter((o) => [4, 23, 33, 137, 224].includes(o.classId)))
      if (all.length > MAX_SCENE || !all.some((o) => o.classId === 23 || o.classId === 137)) return
      const pause = breather()
      const read = async (o: UnityObject): Promise<Record<string, Value>> => { await pause(); try { return await this.read(o, SCENE_FIELDS) } catch { return {} } }
      const at = new Map<string, string>() // a game object → its transform
      for (const o of all.filter((x) => x.classId === 4 || x.classId === 224)) {
        const t = await read(o)
        const three = (v: Value | undefined): number[] => [num(fields(v).x), num(fields(v).y), num(fields(v).z)]
        const local = placed(three(t.m_LocalPosition), [...three(t.m_LocalRotation), num(fields(t.m_LocalRotation).w)], three(t.m_LocalScale))
        this.places.set(key(o)!, { parent: key(this.follow(t.m_Father, o.file)), local, game: t.m_GameObject, file: o.file })
        const game = key(this.follow(t.m_GameObject, o.file))
        if (game) at.set(game, key(o)!)
      }
      const filters = new Map<string, UnityObject>() // a game object → the mesh its renderer draws
      for (const o of all.filter((x) => x.classId === 33)) {
        const f = await read(o)
        const game = key(this.follow(f.m_GameObject, o.file))
        const mesh = this.follow(f.m_Mesh, o.file)
        if (game && mesh) filters.set(game, mesh)
      }
      for (const o of all.filter((x) => x.classId === 23 || x.classId === 137)) {
        const r = await read(o)
        const game = key(this.follow(r.m_GameObject, o.file))
        const mesh = o.classId === 137 ? this.follow(r.m_Mesh, o.file) : game ? filters.get(game) : undefined
        const where = game && at.get(game)
        if (mesh?.classId !== 43 || !where) continue
        const bone = key(this.follow(list(r.m_Bones)[0], o.file))
        this.drawn.push({ transform: where, mesh, materials: list(r.m_Materials).slice(0, 256).map((m) => this.follow(m, o.file)), ...(bone && this.places.has(bone) ? { bone } : {}) })
      }
    })())
  }

  /** The bundle's models: each object at the top of a tree with meshes somewhere in it. */
  private async models(): Promise<Map<string, Placed[]>> {
    await this.readScene()
    const out = new Map<string, Placed[]>()
    for (const p of this.drawn) {
      let top = p.transform
      for (let n = 0; n < 256; n++) { const up = this.places.get(top)?.parent; if (!up || !this.places.has(up)) break; top = up }
      const have = out.get(top)
      if (have) have.push(p)
      else out.set(top, [p])
    }
    return out
  }

  private world(key: string): Mat {
    let m = identity()
    // Up to the top; no deeper than a real model is, in case the tree loops.
    for (let at: string | undefined = key, n = 0; at && n < 256; n++) {
      const p = this.places.get(at)
      if (!p) break
      m = multiply(p.local, m)
      at = p.parent
    }
    return m
  }

  /** A mesh, or a whole model, as pieces to show; `wears` hears each piece's material. */
  async pieces(asset: UnityAsset, wears: (material: UnityObject | undefined, n: number) => Promise<string>): Promise<GlbMesh[]> {
    await this.readScene()
    let parts: Array<Omit<Placed, 'transform'> & { transform?: string }>
    if (asset.type === 'Mesh') {
      const mesh = asset.object!
      // As it stands in the model it's part of, wearing what it wears there.
      parts = [this.drawn.find((p) => p.mesh === mesh) ?? { mesh, materials: [] }]
    } else {
      parts = [...(await this.models())].find(([root]) => { const p = this.places.get(root)!; return this.follow(p.game, p.file) === asset.object })?.[1] ?? []
    }
    const out: GlbMesh[] = []
    const read = new Map<UnityObject, { mesh: UnityMesh; bind: Value | undefined; name: string }>()
    let total = 0
    let vertices = 0
    const pause = breather()
    let failed: unknown
    for (const p of parts) {
      let m = read.get(p.mesh)
      if (!m) {
        try {
          await pause()
          const raw = await this.read(p.mesh, MESH_FIELDS)
          m = { mesh: await readMesh(this.bundle, raw), bind: list(raw.m_BindPose)[0], name: str(raw.m_Name) }
          read.set(p.mesh, m)
        } catch (e) { failed ??= e; continue } // the rest of the model still shows
        if ((vertices += m.mesh.positions.length / 3) > MAX_MODEL_VERTICES) throw new UnityError('This model is too big to show here.')
      }
      // A mesh on a skeleton isn't where its own object is, but where its bones take it: at rest,
      // any one of them says where that is.
      const where = p.bone && m.bind ? multiply(this.world(p.bone), bindPose(m.bind)) : p.transform ? this.world(p.transform) : identity()
      for (const [n, indices] of m.mesh.parts.entries()) {
        if (!indices.length) continue
        if ((total += indices.length) > MAX_MODEL_INDICES) throw new UnityError('This model is too big to show here.')
        // More submeshes than materials: the last goes on the rest.
        const material = await wears(p.materials[Math.min(n, p.materials.length - 1)], out.length)
        out.push(piece(m.name || asset.name, material, m.mesh, indices, where))
      }
    }
    if (!out.length) throw failed ?? new UnityError('There’s nothing in this mesh to show.')
    // The same thing in less detail, for when it's far away: only the full one.
    const names = new Set(out.map((m) => m.name))
    return out.filter((m) => !(/LOD[1-9]$/i.test(m.name) && names.has(`${m.name.slice(0, -1)}0`)))
  }

  /** The texture a material is mostly made of. */
  async mainTexture(material: UnityObject): Promise<UnityObject | undefined> {
    const props = fields((await this.read(material)).m_SavedProperties)
    const found: Array<{ slot: string; texture: UnityObject }> = []
    for (const e of list(props.m_TexEnvs)) {
      const { first, second } = fields(e)
      const slot = str(first) || str(fields(first).name)
      const texture = this.follow(fields(second).m_Texture, material.file)
      if (texture?.classId === 28) found.push({ slot, texture })
    }
    for (const want of MAIN) { const hit = found.find((f) => want.test(f.slot)); if (hit) return hit.texture }
    return found.find((f) => !NOT_COLOUR.test(f.slot))?.texture
  }
}

/** What's read of the objects that say where things are. */
const SCENE_FIELDS = ['m_GameObject', 'm_LocalRotation', 'm_LocalPosition', 'm_LocalScale', 'm_Father', 'm_Mesh', 'm_Materials', 'm_Bones']

/** A file's name without its folders, any case. */
const last = (path: string): string => path.split('/').pop()!.toLowerCase()

/** Lets the rest of Himo go on during long work: waits a moment, but only when it's been a while. */
function breather(): () => Promise<void> {
  let since = Date.now()
  return async () => { if (Date.now() - since > 20) { await new Promise<void>((next) => setImmediate(next)); since = Date.now() } }
}

/** What shaders call their main texture: Unity's own, its newer pipelines', then habits. */
const MAIN = [/^_MainTex$/i, /^_Base(Color)?Map$/i, /^_(BaseTex(ture)?|MainTexture|Albedo\w*|Diffuse\w*|BaseColor\w*|ColorMap|ColorTex(ture)?|Tex(ture)?)$/i]
const NOT_COLOUR = /bump|normal|mask|metal|gloss|rough|smooth|spec|occlu|_ao|emis|height|parallax|detail|ramp|matcap|noise|lut|flow|shadow|outline|dissolve|cube|sdf|light/i

const bindPose = (v: Value): Mat => {
  const f = fields(v)
  return Array.from({ length: 16 }, (_, i) => num(f[`e${i % 4}${i >> 2}`]))
}

/**
 * One submesh with just the vertices it uses, in place. Unity's X points the other way from
 * glTF's, so it's turned over (and with it each triangle, to keep facing out). The UVs stay
 * Unity's, counted from the bottom, as its textures are kept bottom row first too.
 */
function piece(name: string, material: string, m: UnityMesh, corners: Uint32Array, where: Mat): GlbMesh {
  const at = new Map<number, number>()
  const indices = new Uint32Array(corners.length)
  for (let i = 0; i < corners.length; i++) {
    const v = corners[i]!
    let to = at.get(v)
    if (to === undefined) { to = at.size; at.set(v, to) }
    indices[i - (i % 3) + (2 - (i % 3))] = to
  }
  const pick = (from: Float32Array, wide: number): Float32Array => {
    const out = new Float32Array(at.size * wide)
    for (const [v, to] of at) for (let k = 0; k < wide; k++) out[to * wide + k] = from[v * wide + k]!
    return out
  }
  const positions = pick(m.positions, 3)
  const normals = m.normals && pick(m.normals, 3)
  transform(positions, where, 1)
  for (let i = 0; i < positions.length; i += 3) positions[i] = -positions[i]!
  if (normals) { transform(normals, where, 0); for (let i = 0; i < normals.length; i += 3) normals[i] = -normals[i]! }
  return { name, material, positions, normals, uvs: m.uvs && pick(m.uvs, 2), indices }
}

/** An object's fields as JSON, to read: raw data only by its size. */
export function asJson(v: Record<string, Value>): string {
  const plain = (x: Value): unknown =>
    typeof x === 'bigint' ? x.toString() : Buffer.isBuffer(x) ? `(${x.length} bytes)` : ArrayBuffer.isView(x) ? Array.from(x as Float32Array)
      : Array.isArray(x) ? x.map(plain) : typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, plain(y)])) : x
  return JSON.stringify(plain(v), null, 2)
}

export const textOf = (v: Record<string, Value>): string => (typeof v.m_Script === 'string' ? v.m_Script : bytes(v.m_Script).toString('utf8'))
