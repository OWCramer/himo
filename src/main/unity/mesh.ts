// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { half, stripTriangles } from '../geometry'
import { type Bundle, UnityError } from './bundle'
import { bytes, fields, list, num, type Value } from './serialized'
import { streamed } from './texture'

/**
 * Unity's Mesh: its vertices (kept as the graphics card wants them: a few streams, each with some
 * of the channels) and its triangles, in submeshes that each wear their own material.
 */

export interface UnityMesh {
  positions: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  /** One for each submesh, in order: three corners a triangle, into the vertices above. */
  parts: Uint32Array[]
}

const MAX_VERTICES = 4_000_000
const MAX_INDICES = 6_000_000

/** The fields of a Mesh this reads (not its expressions, which can be most of it). */
export const MESH_FIELDS = ['m_Name', 'm_SubMeshes', 'm_BindPose', 'm_MeshCompression', 'm_IndexFormat', 'm_IndexBuffer', 'm_VertexData', 'm_CompressedMesh', 'm_StreamData']

/** A number's kinds in a vertex: how wide, and how it's read. Unity has numbered them three ways. */
type Kind = [size: number, read: (b: Buffer, at: number) => number]
const FLOAT: Kind = [4, (b, at) => b.readFloatLE(at)]
const HALF: Kind = [2, (b, at) => half(b.readUInt16LE(at))]
const UNORM8: Kind = [1, (b, at) => b[at]! / 255]
const SNORM8: Kind = [1, (b, at) => Math.max(-1, b.readInt8(at) / 127)]
const UNORM16: Kind = [2, (b, at) => b.readUInt16LE(at) / 65535]
const SNORM16: Kind = [2, (b, at) => Math.max(-1, b.readInt16LE(at) / 32767)]
const INT8: Kind = [1, (b, at) => b[at]!]
const INT16: Kind = [2, (b, at) => b.readUInt16LE(at)]
const INT32: Kind = [4, (b, at) => b.readUInt32LE(at)]
const KINDS_2019 = [FLOAT, HALF, UNORM8, SNORM8, UNORM16, SNORM16, INT8, INT8, INT16, INT16, INT32, INT32]
const KINDS_2017 = [FLOAT, HALF, UNORM8, UNORM8, SNORM8, UNORM16, SNORM16, INT8, INT8, INT16, INT16, INT32, INT32]
const KINDS_5 = [FLOAT, HALF, UNORM8, INT8, INT32]

export async function readMesh(bundle: Bundle, mesh: Record<string, Value>): Promise<UnityMesh> {
  if (num(mesh.m_MeshCompression) && num(fields(fields(mesh.m_CompressedMesh).m_Vertices).m_NumItems)) throw new UnityError('This mesh is kept in Unity’s compressed form, which Himo doesn’t read by itself.')
  const year = Number.parseInt(bundle.version, 10) || 0
  const kinds = year >= 2019 ? KINDS_2019 : year >= 2017 ? KINDS_2017 : KINDS_5
  const vertexData = fields(mesh.m_VertexData)
  const count = num(vertexData.m_VertexCount)
  if (!count) throw new UnityError('This mesh is empty (the game or the mod’s code fills it in while the game runs).')
  if (count > MAX_VERTICES) throw new UnityError('This mesh is too big to show here.')
  const data = await streamed(bundle, bytes(vertexData.m_DataSize), mesh.m_StreamData)

  const channels = list(vertexData.m_Channels).slice(0, 32).map((c) => {
    const f = fields(c)
    const kind = kinds[num(f.format)]
    const wide = num(f.dimension) & 0xf
    if (wide && !kind) throw new UnityError('This mesh has a kind of vertex Himo doesn’t know.')
    // (A byte in real ones: endless streams of nothing would run Himo out of memory.)
    if (wide && !(num(f.stream) >= 0 && num(f.stream) < 256)) throw new UnityError('This mesh is damaged.')
    return { stream: num(f.stream), offset: num(f.offset), wide, kind: kind ?? FLOAT }
  })
  // One stream after another, each starting on a multiple of 16; a vertex takes a multiple of 4.
  const streams: Array<{ start: number; stride: number }> = []
  let start = 0
  for (let s = 0; s <= Math.max(0, ...channels.filter((c) => c.wide).map((c) => c.stream)); s++) {
    const stride = Math.max(0, ...channels.filter((c) => c.wide && c.stream === s).map((c) => c.offset + c.wide * c.kind[0]))
    streams.push({ start, stride: (stride + 3) & ~3 })
    start = (start + count * ((stride + 3) & ~3) + 15) & ~15
    if (start > data.length + 15) throw new UnityError('This mesh is cut short: the bundle is damaged.')
  }
  const channel = (n: number, wide: number): Float32Array | undefined => {
    const c = channels[n]
    if (!c || c.wide < wide) return undefined
    const { start, stride } = streams[c.stream]!
    const [size, read] = c.kind
    if (start + (count - 1) * stride + c.offset + wide * size > data.length) return undefined
    const out = new Float32Array(count * wide)
    for (let v = 0, o = 0; v < count; v++) for (let k = 0; k < wide; k++) out[o++] = read(data, start + v * stride + c.offset + k * size)
    return out
  }
  // The channels were renumbered in 2018 (tangents moved up, for more UVs after the colours).
  const positions = channel(0, 3)
  if (!positions) throw new UnityError('This mesh has no positions Himo can read.')
  const uvs = channel(year >= 2018 ? 4 : 3, 2)

  const raw = bytes(mesh.m_IndexBuffer)
  const wide = num(mesh.m_IndexFormat) === 1 ? 4 : 2
  let total = 0
  const parts = list(mesh.m_SubMeshes).slice(0, 4096).map((s) => {
    const f = fields(s)
    const from = Math.floor(num(f.firstByte) / wide)
    const n = Math.max(0, Math.min(num(f.indexCount), Math.floor(raw.length / wide) - from))
    if ((total += n) > MAX_INDICES) throw new UnityError('This mesh is too big to show here.')
    const base = num(f.baseVertex)
    const at = (i: number): number => { const v = (wide === 4 ? raw.readUInt32LE((from + i) * 4) : raw.readUInt16LE((from + i) * 2)) + base; return v >= 0 && v < count ? v : 0 }
    return triangles(num(f.topology), n, at)
  })
  return { positions, normals: channel(1, 3), uvs, parts }
}

/** A submesh's corners as separate triangles: it can be made of those, of a strip, or of quads. */
function triangles(topology: number, n: number, at: (i: number) => number): Uint32Array {
  if (topology === 0) return Uint32Array.from({ length: n - (n % 3) }, (_, i) => at(i))
  if (topology === 1) return stripTriangles(n, at)
  if (topology === 2) return Uint32Array.from({ length: Math.floor(n / 4) * 6 }, (_, i) => at(Math.floor(i / 6) * 4 + [0, 1, 2, 0, 2, 3][i % 6]!))
  return new Uint32Array() // lines and points: nothing to fill
}
