// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * A minimal glTF writer (.glb): meshes of triangles with positions, normals and UVs, each with a
 * plain material named for it (Himo's viewer puts the textures on by that name). Enough to show a
 * mesh Himo read itself in the same viewer as the rest.
 */

export interface GlbMesh { name: string; material: string; positions: Float32Array; normals?: Float32Array; uvs?: Float32Array; indices: Uint16Array | Uint32Array }

export function writeGlb(meshes: GlbMesh[], rootRotation?: [number, number, number, number]): Buffer {
  const chunks: Buffer[] = []
  let length = 0
  const views: Array<Record<string, unknown>> = []
  const accessors: Array<Record<string, unknown>> = []
  const add = (data: ArrayBufferView, target: number): number => {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length, target })
    chunks.push(bytes)
    length += bytes.length
    const pad = (4 - (length % 4)) % 4
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad }
    return views.length - 1
  }
  const accessor = (view: number, count: number, type: string, componentType: number, extra: Record<string, unknown> = {}): number => {
    accessors.push({ bufferView: view, componentType, count, type, ...extra })
    return accessors.length - 1
  }
  const materials: string[] = []
  const meshes_: Array<Record<string, unknown>> = []
  for (const m of meshes) {
    // A damaged mesh's numbers that aren't: glTF has no way to say them.
    for (const list of [m.positions, m.normals, m.uvs]) if (list) for (let i = 0; i < list.length; i++) if (!Number.isFinite(list[i]!)) list[i] = 0
    const count = m.positions.length / 3
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < m.positions.length; i++) { const k = i % 3; min[k] = Math.min(min[k]!, m.positions[i]!); max[k] = Math.max(max[k]!, m.positions[i]!) }
    const attributes: Record<string, number> = { POSITION: accessor(add(m.positions, 34962), count, 'VEC3', 5126, { min, max }) }
    if (m.normals) attributes.NORMAL = accessor(add(m.normals, 34962), count, 'VEC3', 5126)
    if (m.uvs) attributes.TEXCOORD_0 = accessor(add(m.uvs, 34962), count, 'VEC2', 5126)
    const indices = accessor(add(m.indices, 34963), m.indices.length, 'SCALAR', m.indices instanceof Uint32Array ? 5125 : 5123)
    let material = materials.indexOf(m.material)
    if (material < 0) { materials.push(m.material); material = materials.length - 1 }
    meshes_.push({ name: m.name, primitives: [{ attributes, indices, material }] })
  }
  const json = {
    asset: { version: '2.0', generator: 'Himo' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'root', children: meshes.map((_, i) => i + 1), ...(rootRotation ? { rotation: rootRotation } : {}) }, ...meshes.map((m, i) => ({ name: m.name, mesh: i }))],
    meshes: meshes_,
    materials: materials.map((name) => ({ name, doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.85 } })),
    buffers: [{ byteLength: length }],
    bufferViews: views,
    accessors,
  }
  let text = Buffer.from(JSON.stringify(json), 'utf8')
  const textPad = (4 - (text.length % 4)) % 4
  if (textPad) text = Buffer.concat([text, Buffer.alloc(textPad, 0x20)])
  const bin = Buffer.concat(chunks, length)
  const header = Buffer.alloc(12)
  header.writeUInt32LE(0x46546c67, 0) // glTF
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8)
  const chunk = (type: number, data: Buffer): Buffer => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]) }
  return Buffer.concat([header, chunk(0x4e4f534a, text), chunk(0x004e4942, bin)])
}
