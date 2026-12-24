// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * A .nif's header: which game's it is, and its blocks (nodes, shapes, shaders…) by type, each
 * with where it starts and ends. Fallout 3 and later write every block's size there. Oblivion's
 * don't, and its files are full of blocks (physics, animation) Himo has no use for: the ones it
 * does need are found by looking for the next place that can only be one (see `find`).
 */

export class NifError extends Error {}

export interface Block { type: string; start: number; end: number }
export interface Nif {
  buf: Buffer
  version: number
  /** Bethesda's own version: 11 Oblivion, 34 Fallout 3 and New Vegas, 83 Skyrim, 100 Skyrim SE, 130 Fallout 4. */
  bs: number
  blocks: Block[]
  strings: string[]
}

/** Every node: Himo only needs what they all start with (their place) and their children. */
export const NODES = new Set(['NiNode', 'BSFadeNode', 'BSLeafAnimNode', 'BSMultiBoundNode', 'BSOrderedNode', 'BSValueNode', 'BSTreeNode', 'BSMasterParticleSystem', 'NiBillboardNode', 'NiSwitchNode', 'NiLODNode', 'BSRangeNode', 'BSDebrisNode', 'BSBlastNode', 'BSDamageStage', 'NiSortAdjustNode', 'BSWeakReferenceNode'])
/** The older games' shapes, whose vertices are in a block of their own. */
export const OLD_SHAPES = new Set(['NiTriShape', 'NiTriStrips', 'BSSegmentedTriShape', 'BSLODTriShape'])

const V = (a: number, b: number, c: number, d: number): number => (a << 24) + (b << 16) + (c << 8) + d

/** Reads on from a place in the file, up to the end of the block it's in. */
export class Cursor {
  constructor(readonly nif: Pick<Nif, 'buf' | 'version' | 'bs' | 'strings'>, public at: number, public end: number) {}
  need(n: number): void { if (!(n >= 0) || this.at + n > this.end) throw new NifError('The mesh file is cut short.') }
  private go(n: number): number { this.need(n); const p = this.at; this.at += n; return p }
  u8(): number { return this.nif.buf[this.go(1)]! }
  u16(): number { return this.nif.buf.readUInt16LE(this.go(2)) }
  u32(): number { return this.nif.buf.readUInt32LE(this.go(4)) }
  i32(): number { return this.nif.buf.readInt32LE(this.go(4)) }
  f32(): number { return this.nif.buf.readFloatLE(this.go(4)) }
  skip(n: number): void { this.go(n) }
  /** Text with its length before it. */
  text(): string {
    const n = this.u32()
    if (n > 4096) throw new NifError('The mesh file is damaged.')
    const p = this.go(n)
    return this.nif.buf.toString('latin1', p, p + n).replace(/\0+$/, '')
  }
  shortText(): string { const n = this.u8(); const p = this.go(n); return this.nif.buf.toString('latin1', p, p + n).replace(/\0$/, '') }
  /** A name: in the block itself in Oblivion's, in the header's list since. */
  name(): string { return this.nif.version < V(20, 1, 0, 3) ? this.text() : this.nif.strings[this.i32()] ?? '' }
  /** What everything with a name starts with: it, its extra data and its controller. */
  net(): string { const name = this.name(); this.skip(this.u32() * 4); this.skip(4); return name }
}

export function readHeader(buf: Buffer): Nif {
  const nl = buf.subarray(0, 256).indexOf(0x0a)
  const first = nl < 0 ? '' : buf.toString('latin1', 0, nl)
  if (!/^(Gamebryo|NetImmerse) File Format/.test(first)) throw new NifError('This isn’t a .nif mesh.')
  const nif: Nif = { buf, version: 0, bs: 0, blocks: [], strings: [] }
  const c = new Cursor(nif, nl + 1, buf.length)
  const version = (nif.version = c.u32())
  const sized = version === V(20, 2, 0, 7)
  if (!sized && !(version >= V(10, 1, 0, 0) && version <= V(20, 0, 0, 5))) throw new NifError('This mesh is from an older game (or another) than the ones Himo reads: Oblivion to Fallout 4.')
  if (version >= V(20, 0, 0, 3) && c.u8() !== 1) throw new NifError('This mesh was made for a console, which Himo doesn’t read.')
  const user = c.u32()
  const count = c.u32()
  if (user >= 3 && (sized || version === V(20, 0, 0, 5) || user <= 11)) {
    const bs = (nif.bs = c.u32())
    c.shortText() // author
    if (bs > 130) c.skip(4)
    if (bs < 131) c.shortText() // process script
    c.shortText() // export script
    if (bs >= 103) c.shortText() // max filepath
  }
  if (nif.bs > 139) throw new NifError('Starfield’s and Fallout 76’s meshes aren’t ones Himo reads yet.')
  if (count > 100_000) throw new NifError('The mesh file is damaged.')
  const types = Array.from({ length: c.u16() }, () => c.text())
  const blocks = (nif.blocks = Array.from({ length: count }, () => ({ type: types[c.u16() & 0x7fff] ?? '', start: 0, end: 0 })))
  if (sized) {
    for (const b of blocks) b.end = c.u32()
    const strings = c.u32()
    c.skip(4) // the longest's length
    c.need(strings * 4)
    for (let n = 0; n < strings; n++) nif.strings.push(c.text())
  }
  c.skip(c.u32() * 4) // groups
  if (sized) {
    // One after another: no two share a byte, so a small file can't claim the same vertices over and over.
    for (const b of blocks) { b.start = c.at; c.skip(b.end); b.end = c.at }
  } else find(nif, c.at)
  return nif
}

/**
 * Oblivion's blocks, whose sizes aren't written: the ones Himo needs, in the order they come, each
 * at the next place that reads as one (a node's rotation has to be a rotation, a texture's name a
 * file's name…). What's between is stepped over. One not found is left out (it starts and ends at 0).
 */
function find(nif: Nif, from: number): void {
  const { buf, blocks } = nif
  // Looking is quick, but a made-up file could have it look through everything for every block.
  let looks = buf.length * 4 + 1_000_000
  let at = from
  for (const b of blocks) {
    const fits = b.type === 'NiTriShapeData' || b.type === 'NiTriStripsData' ? (p: number): number => readGeometry(nif, p, buf.length, b.type === 'NiTriStripsData')?.end ?? 0
      : NODES.has(b.type) || OLD_SHAPES.has(b.type) ? (p: number): number => placed(nif, p)
        : b.type === 'NiTexturingProperty' ? (p: number): number => texturing(nif, p)
          : b.type === 'NiSourceTexture' ? (p: number): number => source(nif, p) : undefined
    if (!fits) continue
    for (let p = at; p < buf.length && looks > 0; p++, looks--) {
      const end = fits(p)
      if (!end) continue
      // Where it ends isn't always known, only a place inside it: reading may go on past that.
      b.start = p
      b.end = buf.length
      at = end
      break
    }
  }
}

const u32At = (buf: Buffer, p: number): number => (p >= 0 && p + 4 <= buf.length ? buf.readUInt32LE(p) : 0xfffffffe)
/** A reference to a block, or none (-1). */
const isRef = (nif: Nif, p: number): boolean => { const v = u32At(nif.buf, p); return v === 0xffffffff || v < nif.blocks.length }

/** Past a short text that could be a name; 0 when it can't. */
function pastText(buf: Buffer, p: number, least = 0): number {
  const n = u32At(buf, p)
  if (n > 260 || n < least || p + 4 + n > buf.length) return 0
  for (let i = p + 4; i < p + 4 + n; i++) if (buf[i]! < 0x20 || buf[i] === 0x7f) return 0
  return p + 4 + n
}

/** Past a name, extra data and a controller. */
function pastNet(nif: Nif, p: number): number {
  const q = pastText(nif.buf, p)
  if (!q) return 0
  const extra = u32At(nif.buf, q)
  if (extra > 64) return 0
  for (let n = 0; n <= extra; n++) if (!isRef(nif, q + 4 + n * 4)) return 0
  return q + 8 + extra * 4
}

/** A node's or shape's start: its place, with a rotation that is one. */
function placed(nif: Nif, p: number): number {
  const q = pastNet(nif, p)
  if (!q || q + 54 > nif.buf.length) return 0
  const f = (n: number): number => nif.buf.readFloatLE(q + 2 + n * 4)
  for (let n = 0; n < 3; n++) if (!(Math.abs(f(n)) < 1e6)) return 0
  for (let r = 3; r < 12; r += 3) if (!(Math.abs(Math.hypot(f(r), f(r + 1), f(r + 2)) - 1) < 0.01)) return 0
  return f(12) > 0 && f(12) < 1e4 && u32At(nif.buf, q + 54) < 64 ? q + 58 : 0
}

function texturing(nif: Nif, p: number): number {
  const q = pastNet(nif, p)
  if (!q || u32At(nif.buf, q) > 4 || !(u32At(nif.buf, q + 4) >= 1 && u32At(nif.buf, q + 4) <= 12) || nif.buf[q + 8] !== 1) return 0
  return nif.blocks[u32At(nif.buf, q + 9)]?.type === 'NiSourceTexture' ? q + 13 : 0
}

function source(nif: Nif, p: number): number {
  const q = pastNet(nif, p)
  if (!q || nif.buf[q] !== 1) return 0
  const end = pastText(nif.buf, q + 1, 5)
  return end && /\.\w{3}$/.test(nif.buf.toString('latin1', end - 4, end)) ? end : 0
}

export interface Geometry {
  positions: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  /** The triangles' corners: three each, or in strips of these lengths. */
  corners: { count: number; at: (i: number) => number; strips?: number[] }
  end: number
}

/** The older games' vertices and triangles (NiTriShapeData, NiTriStripsData); null when there aren't any here. */
export function readGeometry(nif: Nif, start: number, end: number, strips: boolean): Geometry | null {
  const { buf, version, bs } = nif
  let at = start + (version >= V(10, 1, 0, 114) ? 4 : 0) // group
  // Quick to say no: this is asked of every place in an Oblivion mesh.
  if (at + 5 > end || (at > start && buf.readUInt32LE(start) > 0xffff)) return null
  const count = buf.readUInt16LE(at)
  if (count < 3 || buf[at + 4] !== 1) return null
  at += 5
  // Where some numbers are, for each vertex; null when they can't be a mesh's (going by the first).
  const floats = (wide: number): number | null => {
    if (at + count * wide * 4 > end) return null
    for (let n = 0; n < wide; n++) if (!(Math.abs(buf.readFloatLE(at + n * 4)) < 1e6)) return null
    const from = at
    at += count * wide * 4
    return from
  }
  const flag = (): boolean | null => { const v = at < end ? buf[at++] : 2; return v === 1 ? true : v === 0 ? false : null }
  const positions = floats(3)
  if (positions === null || at + 6 > end) return null
  const flags = buf.readUInt16LE(at)
  at += 2 + (bs > 34 ? 4 : 0) // and Skyrim's material hash
  const hasNormals = flag()
  if (hasNormals === null) return null
  const normals = hasNormals ? floats(3) : undefined
  if (normals === null) return null
  if (hasNormals && flags & 0xf000) at += count * 24 // tangents
  at += 16 // its bounding sphere
  if (at > end || !(buf.readFloatLE(at - 4) >= 0)) return null
  const hasColors = flag()
  if (hasColors === null) return null
  if (hasColors) at += count * 16
  const sets = version === V(20, 2, 0, 7) && bs ? flags & 1 : flags & 63
  if (sets > 8) return null
  const uvs = sets ? floats(2) : undefined
  if (uvs === null) return null
  at += (sets > 1 ? (sets - 1) * count * 8 : 0) + 2 + (version >= V(20, 0, 0, 4) ? 4 : 0) // other UVs, flags, more data
  if (at + 4 > end) return null
  const triangles = buf.readUInt16LE(at)
  at += 2
  let points = triangles * 3
  let lengths: number[] | undefined
  if (strips) {
    const n = buf.readUInt16LE(at)
    at += 2
    if (at + n * 2 > end) return null
    lengths = Array.from({ length: n }, (_, i) => buf.readUInt16LE(at + i * 2))
    at += n * 2
    points = lengths.reduce((sum, x) => sum + x, 0)
  } else at += 4 // how many points, again
  const has = flag()
  if (has === null || !points || !has || at + points * 2 > end) return null
  const from = at
  // Copied out only now that it's sure: this is asked of a great many places.
  const copy = (where: number, wide: number): Float32Array => { const out = new Float32Array(count * wide); for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(where + i * 4); return out }
  return { positions: copy(positions, 3), normals: normals === undefined ? undefined : copy(normals, 3), uvs: uvs === undefined ? undefined : copy(uvs, 2), corners: { count: points, strips: lengths, at: (i) => { const v = buf.readUInt16LE(from + i * 2); return v < count ? v : 0 } }, end: at + points * 2 }
}
