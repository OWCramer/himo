// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * Bethesda's .nif meshes, read by Himo itself: the shapes of Fallout 4's and Skyrim SE's meshes
 * (BSTriShape and the shapes made from it), placed by the nodes above them, with the textures
 * their shaders name. Older games' shapes (NiTriShape) and anything else are skipped: every block's
 * size is in the header, so what isn't read is stepped over.
 */

export interface NifShape {
  name: string
  positions: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  indices: Uint16Array
  /** Texture paths its shader names: [diffuse, normal…] (game-relative, e.g. textures\x_d.dds). */
  textures: string[]
  /** Its material file (Fallout 4's .bgsm), which names the textures when the shader doesn't. */
  material?: string
}

export class NifError extends Error {}

const NODES = new Set(['NiNode', 'BSFadeNode', 'BSLeafAnimNode', 'BSMultiBoundNode', 'BSOrderedNode', 'BSValueNode', 'BSTreeNode', 'BSMasterParticleSystem', 'NiBillboardNode', 'NiSwitchNode', 'NiLODNode', 'BSRangeNode', 'BSDebrisNode', 'BSBlastNode', 'BSDamageStage', 'NiSortAdjustNode', 'BSWeakReferenceNode'])
const SHAPES = new Set(['BSTriShape', 'BSSubIndexTriShape', 'BSMeshLODTriShape', 'BSDynamicTriShape', 'BSLODTriShape'])

type Mat = number[] // 4x4, column-major

export function readNif(buf: Buffer): NifShape[] {
  let at = 0
  const need = (n: number): void => { if (at + n > buf.length) throw new NifError('The mesh file is cut short.') }
  const u8 = (): number => { need(1); return buf[at++]! }
  const u16 = (): number => { need(2); const v = buf.readUInt16LE(at); at += 2; return v }
  const u32 = (): number => { need(4); const v = buf.readUInt32LE(at); at += 4; return v }
  const i32 = (): number => { need(4); const v = buf.readInt32LE(at); at += 4; return v }
  const f32 = (): number => { need(4); const v = buf.readFloatLE(at); at += 4; return v }
  const skip = (n: number): void => { need(n); at += n }
  const exportString = (): string => { const n = u8(); need(n); const s = buf.toString('latin1', at, at + n).replace(/\0$/, ''); at += n; return s }
  const sizedString = (): string => { const n = u32(); if (n > 4096) throw new NifError('The mesh file is damaged.'); need(n); const s = buf.toString('latin1', at, at + n); at += n; return s }

  // Header.
  const nl = buf.indexOf(0x0a)
  if (nl < 0 || !buf.toString('latin1', 0, nl).startsWith('Gamebryo File Format')) throw new NifError('This isn’t a .nif mesh.')
  at = nl + 1
  const version = u32()
  if (version !== 0x14020007) throw new NifError('Only Fallout 4’s and Skyrim’s meshes can be shown (this .nif is from an older game).')
  skip(1) // endianness
  const userVersion = u32()
  const blocks = u32()
  let bs = 0
  if (userVersion >= 3) {
    bs = u32()
    exportString() // author
    if (bs > 130) skip(4)
    if (bs < 131) exportString() // process script
    exportString() // export script
    if (bs >= 103) exportString() // max filepath
  }
  if (bs < 100) throw new NifError('Only Fallout 4’s and Skyrim Special Edition’s meshes can be shown (this one is from an older game).')
  if (bs > 139) throw new NifError('Starfield’s and Fallout 76’s meshes aren’t ones Himo reads yet.')
  if (blocks > 100_000) throw new NifError('The mesh file is damaged.')
  const typeCount = u16()
  const types: string[] = []
  for (let n = 0; n < typeCount; n++) types.push(sizedString())
  const blockType: string[] = []
  for (let n = 0; n < blocks; n++) blockType.push(types[u16() & 0x7fff] ?? '')
  const sizes: number[] = []
  for (let n = 0; n < blocks; n++) sizes.push(u32())
  const stringCount = u32()
  skip(4) // longest string
  const strings: string[] = []
  for (let n = 0; n < stringCount; n++) strings.push(sizedString())
  const groups = u32()
  skip(groups * 4)
  const starts: number[] = []
  for (const size of sizes) { starts.push(at); at += size }

  const str = (i: number): string => (i >= 0 && i < strings.length ? strings[i]! : '')
  // What NiObjectNET and NiAVObject start every node and shape with.
  const net = (): string => { const name = str(i32()); const extra = u32(); skip(extra * 4); skip(4); return name }
  const avObject = (): { name: string; local: Mat } => {
    const name = net()
    skip(4) // flags
    const t = [f32(), f32(), f32()]
    const r = Array.from({ length: 9 }, f32)
    const s = f32()
    if (bs <= 34) { const p = u32(); skip(p * 4) }
    skip(4) // collision
    // Bethesda's rotation is row-major; into a column-major matrix with the scale.
    return { name, local: [r[0]! * s, r[3]! * s, r[6]! * s, 0, r[1]! * s, r[4]! * s, r[7]! * s, 0, r[2]! * s, r[5]! * s, r[8]! * s, 0, t[0]!, t[1]!, t[2]!, 1] }
  }

  // The tree: which block each node holds, and each block's own transform.
  const parent = new Map<number, number>()
  const local = new Map<number, Mat>()
  for (let b = 0; b < blocks; b++) {
    if (!NODES.has(blockType[b]!)) continue
    at = starts[b]!
    try {
      local.set(b, avObject().local)
      const children = u32()
      if (children > 100_000) continue
      for (let c = 0; c < children; c++) { const child = i32(); if (child >= 0) parent.set(child, b) }
    } catch { /* a node Himo can't read: its children stay where they are */ }
  }
  const world = (b: number, depth = 0): Mat => {
    const own = local.get(b) ?? identity()
    const p = parent.get(b)
    return p === undefined || depth > 64 ? own : multiply(world(p, depth + 1), own)
  }

  // A shader's textures: its texture set, and (Fallout 4) the material file it's named after.
  const shader = (b: number): { textures: string[]; material?: string } => {
    if (b < 0 || b >= blocks) return { textures: [] }
    const type = blockType[b]
    if (type !== 'BSLightingShaderProperty' && type !== 'BSEffectShaderProperty') return { textures: [] }
    at = starts[b]!
    if (bs < 130 && type === 'BSLightingShaderProperty') skip(4) // Skyrim's shader type comes first
    const name = net()
    const material = /\.(bgsm|bgem)$/i.test(name) ? name : undefined
    if (type === 'BSEffectShaderProperty') {
      skip(8 + 16) // flags, UV offset and scale
      return { textures: [sizedString()].filter(Boolean), material }
    }
    skip(8 + 16)
    const set = i32()
    if (set < 0 || blockType[set] !== 'BSShaderTextureSet') return { textures: [], material }
    at = starts[set]!
    const n = u32()
    if (n > 20) return { textures: [], material }
    return { textures: Array.from({ length: n }, sizedString), material }
  }

  const shapes: NifShape[] = []
  for (let b = 0; b < blocks; b++) {
    const type = blockType[b]!
    if (!SHAPES.has(type)) continue
    try {
      at = starts[b]!
      const { name, local: own } = avObject()
      skip(16) // bounding sphere
      skip(4) // skin
      const shaderRef = i32()
      skip(4) // alpha
      const desc = buf.readBigUInt64LE(at)
      at += 8
      const triangles = bs >= 130 ? u32() : u16()
      const vertices = u16()
      const dataSize = u32()
      if (!dataSize || !vertices || !triangles) continue
      const nib = (n: number): number => Number((desc >> BigInt(n * 4)) & 0xfn)
      const flags = Number((desc >> 44n) & 0xfffn)
      const stride = nib(0) * 4
      const uvAt = nib(2) * 4
      const normalAt = nib(4) * 4
      const full = (flags & 0x400) !== 0 || bs === 100
      const hasUv = (flags & 0x2) !== 0
      const hasNormal = (flags & 0x8) !== 0
      if (!stride || vertices * stride > dataSize) continue
      need(vertices * stride + triangles * 6)
      const positions = new Float32Array(vertices * 3)
      const normals = hasNormal ? new Float32Array(vertices * 3) : undefined
      const uvs = hasUv ? new Float32Array(vertices * 2) : undefined
      for (let v = 0; v < vertices; v++) {
        const o = at + v * stride
        for (let k = 0; k < 3; k++) positions[v * 3 + k] = full ? buf.readFloatLE(o + k * 4) : half(buf.readUInt16LE(o + k * 2))
        if (uvs) { uvs[v * 2] = half(buf.readUInt16LE(o + uvAt)); uvs[v * 2 + 1] = half(buf.readUInt16LE(o + uvAt + 2)) }
        if (normals) for (let k = 0; k < 3; k++) normals[v * 3 + k] = buf[o + normalAt + k]! / 127.5 - 1
      }
      at += vertices * stride
      const indices = new Uint16Array(triangles * 3)
      for (let n = 0; n < triangles * 3; n++) { const i = u16(); indices[n] = i < vertices ? i : 0 }
      // Skyrim's faces keep their positions apart, after the shape.
      // (at the block's end: their size, then a Vector4 for each vertex).
      if (type === 'BSDynamicTriShape') {
        const end = starts[b]! + sizes[b]!
        const from = end - vertices * 16
        if (from - 4 >= at && buf.readUInt32LE(from - 4) === vertices * 16) {
          for (let v = 0; v < vertices; v++) for (let k = 0; k < 3; k++) positions[v * 3 + k] = buf.readFloatLE(from + v * 16 + k * 4)
        }
      }
      const m = multiply(parent.has(b) ? world(parent.get(b)!) : identity(), own)
      transform(positions, m, 1)
      if (normals) transform(normals, m, 0)
      shapes.push({ name: name || `${type} ${b}`, positions, normals, uvs, indices, ...shader(shaderRef) })
    } catch { /* a shape Himo can't read: the rest still show */ }
  }
  if (!shapes.length) throw new NifError('This mesh has no shapes Himo can read (it may be a skeleton, collision or an older kind of mesh).')
  return shapes
}

function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const f = h & 0x3ff
  if (e === 0) return s * f * 2 ** -24
  if (e === 31) return f ? NaN : s * Infinity
  return s * (1 + f / 1024) * 2 ** (e - 15)
}

function identity(): Mat { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }
function multiply(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!
  return out
}
/** Positions (w 1) or directions (w 0) by a matrix, in place; directions made unit length again. */
function transform(v: Float32Array, m: Mat, w: number): void {
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i]!, y = v[i + 1]!, z = v[i + 2]!
    let nx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w
    let ny = m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w
    let nz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w
    if (!w) { const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l }
    v[i] = nx; v[i + 1] = ny; v[i + 2] = nz
  }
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
