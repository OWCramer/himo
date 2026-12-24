// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { half, identity, type Mat, multiply, stripTriangles, transform } from '../geometry'
import { Cursor, NifError, NODES, OLD_SHAPES, readGeometry, readHeader } from './nifBlocks'

/**
 * Bethesda’s .nif meshes, read by Himo itself: the shapes of Fallout 4's and Skyrim SE's meshes
 * (BSTriShape and the shapes made from it) and of the older games' (NiTriShape and NiTriStrips:
 * Oblivion, Fallout 3, New Vegas, Skyrim), placed by the nodes above them, with the textures
 * their shaders name. Anything else in a mesh is stepped over.
 */

export { NifError }

export interface NifShape {
  name: string
  positions: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  indices: Uint16Array | Uint32Array
  /** Texture paths its shader names: [diffuse, normal…] (game-relative, e.g. textures\x_d.dds). */
  textures: string[]
  /** Its material file (Fallout 4's .bgsm), which names the textures when the shader doesn't. */
  material?: string
}

type Looks = Pick<NifShape, 'textures' | 'material'>

/** Vertices and triangles' corners in one file, together: shapes can share them, to make a small file huge. */
const MAX_POINTS = 8_000_000
/** Fallout 4's and Skyrim SE's: the vertices are in the shape itself. */
const NEW_SHAPES = new Set(['BSTriShape', 'BSSubIndexTriShape', 'BSMeshLODTriShape', 'BSDynamicTriShape'])

export function readNif(buf: Buffer): NifShape[] {
  const nif = readHeader(buf)
  const { bs, blocks } = nif
  const enter = (b: number): Cursor => new Cursor(nif, blocks[b]!.start, blocks[b]!.end)
  /** What NiAVObject starts every node and shape with, after its name. */
  const avObject = (c: Cursor): { name: string; local: Mat; properties: number[] } => {
    const name = c.net()
    c.skip(bs > 26 ? 4 : 2) // flags
    const t = [c.f32(), c.f32(), c.f32()]
    const r = Array.from({ length: 9 }, () => c.f32())
    const s = c.f32()
    const properties: number[] = []
    if (bs <= 34) { const n = c.u32(); c.need(n * 4); for (let k = 0; k < n; k++) properties.push(c.i32()) }
    c.skip(4) // collision
    // Bethesda's rotation is row-major; into a column-major matrix with the scale.
    return { name, properties, local: [r[0]! * s, r[3]! * s, r[6]! * s, 0, r[1]! * s, r[4]! * s, r[7]! * s, 0, r[2]! * s, r[5]! * s, r[8]! * s, 0, t[0]!, t[1]!, t[2]!, 1] }
  }

  // The tree: which block each node holds, and each block's own transform.
  const parent = new Map<number, number>()
  const local = new Map<number, Mat>()
  for (const [b, block] of blocks.entries()) {
    if (!NODES.has(block.type)) continue
    try {
      const c = enter(b)
      local.set(b, avObject(c).local)
      const children = c.u32()
      if (children > 100_000) continue
      for (let n = 0; n < children; n++) { const child = c.i32(); if (child >= 0) parent.set(child, b) }
    } catch { /* a node Himo can't read: its children stay where they are */ }
  }
  const world = (b: number, depth = 0): Mat => {
    const own = local.get(b) ?? identity()
    const p = parent.get(b)
    return p === undefined || depth > 64 ? own : multiply(world(p, depth + 1), own)
  }

  // What a shader or property says of a shape's looks, read once: many shapes can wear the same one.
  const looks = new Map<number, Looks>()
  const looksOf = (b: number): Looks => {
    let have = looks.get(b)
    if (!have) {
      have = { textures: [] }
      if (blocks[b]) try { have = readLooks(b) } catch { /* plain */ }
      looks.set(b, have)
    }
    return have
  }
  const textureSet = (b: number): string[] => {
    if (blocks[b]?.type !== 'BSShaderTextureSet') return []
    const c = enter(b)
    const n = c.u32()
    return n > 20 ? [] : Array.from({ length: n }, () => c.text())
  }
  const readLooks = (b: number): Looks => {
    const c = enter(b)
    switch (blocks[b]!.type) {
      case 'BSLightingShaderProperty': case 'BSEffectShaderProperty': {
        const effect = blocks[b]!.type === 'BSEffectShaderProperty'
        if (bs < 130 && !effect) c.skip(4) // Skyrim's shader type comes first
        const name = c.net()
        // Fallout 4's shaders are named after their material file.
        const material = /\.(bgsm|bgem)$/i.test(name) ? name : undefined
        c.skip(8 + 16) // flags, UV offset and scale
        return { textures: effect ? [c.text()].filter(Boolean) : textureSet(c.i32()), material }
      }
      // Fallout 3's and New Vegas's.
      case 'BSShaderPPLightingProperty': case 'Lighting30ShaderProperty':
        c.net()
        c.skip(2 + 16 + 4) // flags; type, flags and reflection; clamping
        return { textures: textureSet(c.i32()) }
      case 'BSShaderNoLightingProperty':
        c.net()
        c.skip(2 + 16 + 4)
        return { textures: [c.text()].filter(Boolean) }
      // Oblivion's: only the colour is named, as the game finds the normal map by its name.
      case 'NiTexturingProperty': {
        c.net()
        c.skip(nif.version > 0x14010001 ? 2 : 4) // flags, or how it's applied
        c.skip(4) // how many textures
        const source = c.u8() ? c.i32() : -1
        if (blocks[source]?.type !== 'NiSourceTexture') return { textures: [] }
        const s = enter(source)
        s.net()
        const file = s.u8() ? s.name() : ''
        return { textures: file ? [file, file.replace(/(\.\w+)?$/, '_n$1')] : [] }
      }
      default: return { textures: [] }
    }
  }

  const shapes: NifShape[] = []
  let total = 0
  const count = (points: number): void => { if ((total += points) > MAX_POINTS) throw new NifError('This mesh is too big to show here.') }
  for (const [b, block] of blocks.entries()) {
    const old = OLD_SHAPES.has(block.type)
    if (!old && !NEW_SHAPES.has(block.type)) continue
    try {
      const c = enter(b)
      const { name, local: own, properties } = avObject(c)
      if (/^EditorMarker/i.test(name)) continue // only for the modding tools: never seen in the game
      const shape = old ? oldShape(c, properties) : newShape(c, block.type === 'BSDynamicTriShape')
      if (!shape) continue
      const m = multiply(parent.has(b) ? world(parent.get(b)!) : identity(), own)
      transform(shape.positions, m, 1)
      if (shape.normals) transform(shape.normals, m, 0)
      shapes.push({ name: name || `${block.type} ${b}`, ...shape })
    } catch (e) {
      if (total > MAX_POINTS) throw e
      // A shape Himo can't read: the rest still show.
    }
  }

  function oldShape(c: Cursor, properties: number[]): Omit<NifShape, 'name'> | null {
    const data = blocks[c.i32()]
    if (data?.type !== 'NiTriShapeData' && data?.type !== 'NiTriStripsData') return null
    // Skyrim's shader comes last, after the skin and the (unused) materials.
    if (bs > 34) {
      c.skip(4)
      c.skip(c.u32() * 8)
      c.skip(4 + 1)
      properties = [c.i32()]
    }
    const g = readGeometry(nif, data.start, data.end, data.type === 'NiTriStripsData')
    if (!g) return null
    count(g.positions.length / 3 + g.corners.count)
    const { corners } = g
    let indices: Uint32Array
    if (corners.strips) {
      let from = 0
      const parts = corners.strips.map((n) => { const start = from; from += n; return stripTriangles(n, (i) => corners.at(start + i)) })
      indices = new Uint32Array(parts.reduce((sum, p) => sum + p.length, 0))
      let to = 0
      for (const p of parts) { indices.set(p, to); to += p.length }
    } else indices = Uint32Array.from({ length: corners.count }, (_, i) => corners.at(i))
    const worn = properties.map(looksOf).find((l) => l.textures.length || l.material)
    return { positions: g.positions, normals: g.normals, uvs: g.uvs, indices, textures: worn?.textures ?? [], material: worn?.material }
  }

  function newShape(c: Cursor, dynamic: boolean): Omit<NifShape, 'name'> | null {
    c.skip(16) // bounding sphere
    c.skip(4) // skin
    const shader = c.i32()
    c.skip(4) // alpha
    const low = c.u32()
    const desc = BigInt(low) | (BigInt(c.u32()) << 32n)
    const triangles = bs >= 130 ? c.u32() : c.u16()
    const vertices = c.u16()
    const dataSize = c.u32()
    if (!dataSize || !vertices || !triangles) return null
    const nib = (n: number): number => Number((desc >> BigInt(n * 4)) & 0xfn)
    const flags = Number((desc >> 44n) & 0xfffn)
    const stride = nib(0) * 4
    const uvAt = nib(2) * 4
    const normalAt = nib(4) * 4
    const full = (flags & 0x400) !== 0 || bs === 100
    const hasUv = (flags & 0x2) !== 0
    const hasNormal = (flags & 0x8) !== 0
    // Each vertex has to hold what it says it does.
    if (stride < (full ? 12 : 6) || (hasUv && uvAt + 4 > stride) || (hasNormal && normalAt + 3 > stride) || vertices * stride > dataSize) return null
    c.need(vertices * stride + triangles * 6)
    count(vertices + triangles * 3)
    const positions = new Float32Array(vertices * 3)
    const normals = hasNormal ? new Float32Array(vertices * 3) : undefined
    const uvs = hasUv ? new Float32Array(vertices * 2) : undefined
    for (let v = 0; v < vertices; v++) {
      const o = c.at + v * stride
      for (let k = 0; k < 3; k++) positions[v * 3 + k] = full ? buf.readFloatLE(o + k * 4) : half(buf.readUInt16LE(o + k * 2))
      if (uvs) { uvs[v * 2] = half(buf.readUInt16LE(o + uvAt)); uvs[v * 2 + 1] = half(buf.readUInt16LE(o + uvAt + 2)) }
      if (normals) for (let k = 0; k < 3; k++) normals[v * 3 + k] = buf[o + normalAt + k]! / 127.5 - 1
    }
    c.skip(vertices * stride)
    const indices = new Uint16Array(triangles * 3)
    for (let n = 0; n < triangles * 3; n++) { const i = c.u16(); indices[n] = i < vertices ? i : 0 }
    // Skyrim's faces keep their positions apart, after the shape
    // (at the block's end: their size, then a Vector4 for each vertex).
    if (dynamic) {
      const from = c.end - vertices * 16
      if (from - 4 >= c.at && buf.readUInt32LE(from - 4) === vertices * 16) {
        for (let v = 0; v < vertices; v++) for (let k = 0; k < 3; k++) positions[v * 3 + k] = buf.readFloatLE(from + v * 16 + k * 4)
      }
    }
    return { positions, normals, uvs, indices, ...looksOf(shader) }
  }

  if (!shapes.length) throw new NifError('This mesh has no shapes Himo can read (it may be a skeleton, collision or another kind of mesh).')
  return shapes
}

/** A Fallout 4 material file's textures (.bgsm/.bgem): the paths in it, in order (diffuse first). */
export function materialTextures(buf: Buffer): string[] {
  const out: string[] = []
  for (let i = 0; i + 4 < buf.length; i++) {
    const n = buf.readUInt32LE(i)
    if (n < 5 || n > 260 || i + 4 + n > buf.length) continue
    const s = buf.toString('latin1', i + 4, i + 4 + n).replace(/\0$/, '')
    if (/^[\x20-\x7e]+\.dds$/i.test(s)) { out.push(s); i += 3 + n }
  }
  return out
}
