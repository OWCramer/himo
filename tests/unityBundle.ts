/**
 * Makes small Unity bundles for the tests, as Unity lays them out: objects written by type trees
 * that go into the file with them, in a UnityFS container. No game's files are used.
 */

type Node = { type: string; name: string; size: number; align?: boolean; children: Node[] }
const PLAIN: Record<string, number> = { bool: 1, UInt8: 1, char: 1, int: 4, 'unsigned int': 4, UInt16: 2, SInt64: 8, UInt64: 8, float: 4 }
export const plain = (type: string, name: string): Node => ({ type, name, size: PLAIN[type]!, children: [] })
export const group = (type: string, name: string, children: Node[]): Node => ({ type, name, size: -1, children })
export const array = (name: string, of: Node, type = 'vector'): Node => ({ type, name, size: -1, children: [{ type: 'Array', name: 'Array', size: -1, align: true, children: [plain('int', 'size'), { ...of, name: 'data' }] }] })
export const text = (name: string): Node => array(name, plain('char', 'data'), 'string')
export const raw = (name: string): Node => ({ type: 'TypelessData', name, size: -1, align: true, children: [plain('int', 'size'), plain('UInt8', 'data')] })
export const ref = (name: string, to = 'Object'): Node => group(`PPtr<${to}>`, name, [plain('int', 'm_FileID'), plain('SInt64', 'm_PathID')])
const floats = (type: string, name: string, of: string[]): Node => group(type, name, of.map((n) => plain('float', n)))
export const to = (id: number, file = 0): unknown => ({ m_FileID: file, m_PathID: id })

function write(node: Node, value: unknown, out: Buffer[], length: { n: number }): void {
  const put = (b: Buffer): void => { out.push(b); length.n += b.length }
  if (node.type === 'Array' || node.type === 'TypelessData') {
    const items = typeof value === 'string' ? Buffer.from(value) : (value as ArrayLike<unknown>) ?? []
    const n = Buffer.alloc(4); n.writeUInt32LE(items.length); put(n)
    if (Buffer.isBuffer(items)) put(items)
    else for (let i = 0; i < items.length; i++) write(node.children[1]!, items[i], out, length)
  } else if (node.children.length) {
    if (node.children[0]!.type === 'Array') write(node.children[0]!, value, out, length)
    else for (const c of node.children) write(c, (value as Record<string, unknown> | undefined)?.[c.name], out, length)
  } else {
    const b = Buffer.alloc(node.size)
    const v = Number(value ?? 0)
    if (node.type === 'float') b.writeFloatLE(v)
    else if (node.size === 8) b.writeBigInt64LE(BigInt(v))
    else if (node.size === 4) b.writeUInt32LE(v >>> 0)
    else if (node.size === 2) b.writeUInt16LE(v)
    else b[0] = v
    put(b)
  }
  if (node.align && length.n % 4) put(Buffer.alloc(4 - (length.n % 4)))
}

const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const be32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }
const be64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b }
const le64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b }
const pad = (b: Buffer, to: number): Buffer => (b.length % to ? Buffer.concat([b, Buffer.alloc(to - (b.length % to))]) : b)

function tree(root: Node): Buffer {
  const nodes: Buffer[] = []
  let names = ''
  const at = (s: string): number => { const p = names.length; names += `${s}\0`; return p }
  const go = (n: Node, level: number): void => {
    const b = Buffer.alloc(32)
    b.writeUInt16LE(1, 0)
    b[2] = level
    // Names Unity keeps out of the file are named by their place in its own list.
    b.writeUInt32LE(n.name === 'm_Name' ? 0x80000000 + 427 : at(n.name), 8)
    b.writeUInt32LE(n.type === 'string' ? 0x80000000 + 840 : at(n.type), 4)
    b.writeInt32LE(n.size, 12)
    b.writeUInt32LE(n.align ? 0x4000 : 0, 20)
    nodes.push(b)
    for (const c of n.children) go(c, level + 1)
  }
  go(root, 0)
  return Buffer.concat([u32(nodes.length), u32(names.length), ...nodes, Buffer.from(names, 'latin1')])
}

export interface Made { id: number; classId: number; value: Record<string, unknown> }

/** Version 22 (Unity 2020 on) of a serialized file, with its type trees unless told otherwise. */
export function serialized(objects: Made[], opts: { trees?: boolean; version?: number; claim?: number } = {}): Buffer {
  const classes = [...new Set(objects.map((o) => o.classId))]
  const types = classes.map((c) => Buffer.concat([u32(c), Buffer.from([0]), Buffer.from([0xff, 0xff]), ...(c === 114 ? [Buffer.alloc(16)] : []), Buffer.alloc(16), ...(opts.trees === false ? [] : [tree(TYPES[c]!), u32(0)])]))
  const data: Buffer[] = []
  let at = 0
  const placed = objects.map((o) => {
    const out: Buffer[] = []
    write(TYPES[o.classId]!, o.value, out, { n: 0 })
    const b = pad(Buffer.concat(out), 8)
    const start = at
    data.push(b)
    at += b.length
    return { ...o, start: opts.claim ? 0 : start, size: opts.claim ?? b.length }
  })
  let meta = Buffer.concat([Buffer.from('2021.3.0f1\0'), u32(19), Buffer.from([opts.trees === false ? 0 : 1]), u32(types.length), ...types, u32(objects.length)])
  for (const o of placed) meta = Buffer.concat([pad(meta, 4), le64(o.id), le64(o.start), u32(o.size), u32(classes.indexOf(o.classId))])
  meta = Buffer.concat([meta, u32(0), u32(0), u32(0), Buffer.from([0])])
  const dataAt = Math.ceil((48 + meta.length) / 16) * 16
  const head = Buffer.concat([be32(0), be32(0), be32(opts.version ?? 22), be32(0), Buffer.alloc(4), be32(meta.length), be64(dataAt + at), be64(dataAt), be64(0)])
  return Buffer.concat([pad(Buffer.concat([head, meta]), 16), ...data])
}

/** LZ4 with nothing found to repeat: right, if no smaller. */
export function lz4(data: Buffer): Buffer {
  const extra: number[] = []
  if (data.length >= 15) { let n = data.length - 15; for (; n >= 255; n -= 255) extra.push(255); extra.push(n) }
  return Buffer.concat([Buffer.from([Math.min(15, data.length) << 4, ...extra]), data])
}

/** LZMA of literals only (lc 3, lp 0, pb 2, as Unity's), with the range coder done properly. */
export function lzma(data: Buffer): Buffer {
  const out: number[] = []
  let low = 0n
  let range = 0xffffffff
  let cache = 0
  let pending = 1
  const shift = (): void => {
    if (low < 0xff000000n || low > 0xffffffffn) {
      const carry = Number(low >> 32n)
      for (; pending; pending--) { out.push((cache + carry) & 0xff); cache = 0xff }
      cache = Number((low >> 24n) & 0xffn)
    }
    pending++
    low = (low & 0x00ffffffn) << 8n
  }
  const bit = (p: Uint16Array, i: number, b: number): void => {
    const bound = (range >>> 11) * p[i]!
    if (!b) { range = bound; p[i]! += (2048 - p[i]!) >>> 5 } else { low += BigInt(bound); range -= bound; p[i]! -= p[i]! >>> 5 }
    while (range < 0x1000000) { range = (range << 8) >>> 0; shift() }
  }
  const isMatch = new Uint16Array(4).fill(1024)
  const literals = new Uint16Array(0x300 << 3).fill(1024)
  for (let i = 0; i < data.length; i++) {
    bit(isMatch, i & 3, 0)
    const at = 0x300 * ((i ? data[i - 1]! : 0) >> 5)
    let m = 1
    for (let k = 7; k >= 0; k--) { const b = (data[i]! >> k) & 1; bit(literals, at + m, b); m = (m << 1) | b }
  }
  for (let i = 0; i < 5; i++) shift()
  return Buffer.concat([Buffer.from([0x5d, 0, 0, 0x80, 0]), Buffer.from(out)])
}

/** A UnityFS container: the files one after another, in blocks of `block` bytes packed by `method`. */
export function unityFs(files: Array<[string, Buffer]>, method: 0 | 1 | 2 = 2, block = 1000, claim?: number): Buffer {
  const pack = (b: Buffer): Buffer => (method === 0 ? b : method === 1 ? lzma(b) : lz4(b))
  const whole = Buffer.concat(files.map(([, b]) => b))
  const blocks: Array<{ size: number; data: Buffer }> = []
  for (let at = 0; at < whole.length; at += block) { const b = whole.subarray(at, at + block); blocks.push({ size: claim ?? b.length, data: pack(b) }) }
  const be16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b }
  let at = 0
  const list = Buffer.concat([Buffer.alloc(16), be32(blocks.length), ...blocks.map((b) => Buffer.concat([be32(b.size), be32(b.data.length), be16(method)])),
    be32(files.length), ...files.map(([name, b]) => { const e = Buffer.concat([be64(at), be64(b.length), be32(4), Buffer.from(`${name}\0`)]); at += b.length; return e })])
  const packed = method ? lz4(list) : list
  const names = Buffer.concat([Buffer.from('UnityFS\0'), be32(7), Buffer.from('5.x.x\x002021.3.0f1\0')])
  const total = Buffer.concat([names, be64(0), be32(packed.length), be32(list.length), be32(0x40 | (method ? 2 : 0))])
  return Buffer.concat([pad(total, 16), packed, ...blocks.map((b) => b.data)])
}

const NAME = text('m_Name')
const VEC3 = (name: string): Node => floats('Vector3f', name, ['x', 'y', 'z'])
const STREAM = group('StreamingInfo', 'm_StreamData', [plain('UInt64', 'offset'), plain('unsigned int', 'size'), text('path')])
export const TYPES: Record<number, Node> = {
  1: group('GameObject', 'Base', [array('m_Component', group('ComponentPair', 'data', [ref('component')])), plain('unsigned int', 'm_Layer'), NAME]),
  4: group('Transform', 'Base', [ref('m_GameObject'), floats('Quaternionf', 'm_LocalRotation', ['x', 'y', 'z', 'w']), VEC3('m_LocalPosition'), VEC3('m_LocalScale'), array('m_Children', ref('data')), ref('m_Father')]),
  21: group('Material', 'Base', [NAME, ref('m_Shader'), group('UnityPropertySheet', 'm_SavedProperties', [
    array('m_TexEnvs', group('pair', 'data', [text('first'), group('UnityTexEnv', 'second', [ref('m_Texture'), floats('Vector2f', 'm_Scale', ['x', 'y']), floats('Vector2f', 'm_Offset', ['x', 'y'])])]), 'map')])]),
  23: group('MeshRenderer', 'Base', [ref('m_GameObject'), { ...plain('bool', 'm_Enabled'), align: true }, array('m_Materials', ref('data'))]),
  28: group('Texture2D', 'Base', [NAME, plain('int', 'm_Width'), plain('int', 'm_Height'), plain('int', 'm_TextureFormat'), raw('image data'), STREAM]),
  33: group('MeshFilter', 'Base', [ref('m_GameObject'), ref('m_Mesh')]),
  43: group('Mesh', 'Base', [NAME,
    array('m_SubMeshes', group('SubMesh', 'data', ['firstByte', 'indexCount', 'topology', 'baseVertex', 'firstVertex', 'vertexCount'].map((n) => plain(n === 'topology' ? 'int' : 'unsigned int', n)))),
    group('BlendShapeData', 'm_Shapes', [array('vertices', group('BlendShapeVertex', 'data', [VEC3('vertex'), plain('unsigned int', 'index')]))]),
    array('m_BindPose', floats('Matrix4x4f', 'data', Array.from({ length: 16 }, (_, i) => `e${i >> 2}${i % 4}`))),
    { ...plain('UInt8', 'm_MeshCompression'), align: true }, plain('int', 'm_IndexFormat'), array('m_IndexBuffer', plain('UInt8', 'data')),
    group('VertexData', 'm_VertexData', [plain('unsigned int', 'm_VertexCount'), array('m_Channels', group('ChannelInfo', 'data', ['stream', 'offset', 'format', 'dimension'].map((n) => plain('UInt8', n)))), raw('m_DataSize')]), STREAM]),
  49: group('TextAsset', 'Base', [NAME, text('m_Script')]),
  114: group('MonoBehaviour', 'Base', [ref('m_GameObject'), { ...plain('UInt8', 'm_Enabled'), align: true }, ref('m_Script'), NAME, plain('SInt64', 'big'), array('numbers', plain('float', 'data')), raw('blob')]),
  137: group('SkinnedMeshRenderer', 'Base', [ref('m_GameObject'), array('m_Materials', ref('data')), ref('m_Mesh'), array('m_Bones', ref('data'))]),
  213: group('Sprite', 'Base', [NAME, group('SpriteRenderData', 'm_RD', [ref('texture')])]),
}

const f32 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b }))
const u16 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }))

/**
 * An outfit as mods ship them: a prefab holding a square (two submeshes, one triangle each, the
 * second counted from vertex 3 on) and the same square on a skeleton; two materials; a picture in
 * the bundle's .resS and one in the object itself.
 */
export function outfit(): { objects: Made[]; stream: Buffer } {
  const quad = Buffer.concat([[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]].map(([x, y]) => f32(x!, y!, 0, 0, 0, -1, x!, y!)))
  const turn = { x: 0, y: 0, z: 0, w: 1 }
  const one = { x: 1, y: 1, z: 1 }
  const zero = { x: 0, y: 0, z: 0 }
  // Bottom row first: red then green, and above it blue then white.
  const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128])
  const stream = Buffer.concat([Buffer.alloc(16, 9), pixels])
  const mesh = {
    m_Name: 'Square',
    m_SubMeshes: [{ firstByte: 0, indexCount: 3, vertexCount: 3 }, { firstByte: 6, indexCount: 3, baseVertex: 3, firstVertex: 3, vertexCount: 3 }],
    m_Shapes: { vertices: [{ vertex: zero, index: 1 }] },
    m_BindPose: [{ e00: 1, e11: 1, e22: 1, e33: 1, e13: -5 }],
    m_IndexBuffer: u16(0, 2, 1, 0, 2, 1),
    m_VertexData: { m_VertexCount: 6, m_Channels: [{ dimension: 3 }, { offset: 12, dimension: 3 }, {}, {}, { offset: 24, dimension: 2 }], m_DataSize: quad },
  }
  const objects: Made[] = [
    { id: 1, classId: 1, value: { m_Name: 'Outfit' } }, { id: 2, classId: 1, value: { m_Name: 'Body' } }, { id: 3, classId: 1, value: { m_Name: 'Bone' } },
    { id: 11, classId: 4, value: { m_GameObject: to(1), m_LocalRotation: turn, m_LocalPosition: zero, m_LocalScale: one } },
    { id: 12, classId: 4, value: { m_GameObject: to(2), m_LocalRotation: turn, m_LocalPosition: { x: 10, y: 0, z: 0 }, m_LocalScale: { x: 2, y: 2, z: 2 }, m_Father: to(11) } },
    { id: 13, classId: 4, value: { m_GameObject: to(3), m_LocalRotation: turn, m_LocalPosition: { x: 0, y: 7, z: 0 }, m_LocalScale: one, m_Father: to(11) } },
    { id: 21, classId: 43, value: mesh },
    { id: 31, classId: 21, value: { m_Name: 'Cloth', m_SavedProperties: { m_TexEnvs: [{ first: '_BumpMap', second: { m_Texture: to(42) } }, { first: '_MainTex', second: { m_Texture: to(41) } }] } } },
    { id: 32, classId: 21, value: { m_Name: 'Skin', m_SavedProperties: { m_TexEnvs: [{ first: '_BumpMap', second: { m_Texture: to(41) } }] } } },
    { id: 41, classId: 28, value: { m_Name: 'Body_D', m_Width: 2, m_Height: 2, m_TextureFormat: 4, m_StreamData: { offset: 16, size: 16, path: 'archive:/CAB-1/CAB-1.resS' } } },
    { id: 42, classId: 28, value: { m_Name: 'Body_N', m_Width: 4, m_Height: 4, m_TextureFormat: 10, 'image data': Buffer.alloc(8, 3) } },
    { id: 43, classId: 28, value: { m_Name: 'Phone', m_Width: 4, m_Height: 4, m_TextureFormat: 48, 'image data': Buffer.alloc(16) } },
    { id: 51, classId: 33, value: { m_GameObject: to(2), m_Mesh: to(21) } },
    { id: 52, classId: 23, value: { m_GameObject: to(2), m_Enabled: 1, m_Materials: [to(31), to(32)] } },
    { id: 53, classId: 137, value: { m_GameObject: to(1), m_Materials: [to(31)], m_Mesh: to(21), m_Bones: [to(13)] } },
    { id: 61, classId: 49, value: { m_Name: 'read me', m_Script: 'Hello.' } },
    { id: 62, classId: 114, value: { m_Name: 'Settings', big: 2 ** 40, numbers: [1, 2.5], blob: Buffer.alloc(3) } },
    { id: 63, classId: 213, value: { m_Name: 'Icon', m_RD: { texture: to(41) } } },
  ]
  return { objects, stream }
}
