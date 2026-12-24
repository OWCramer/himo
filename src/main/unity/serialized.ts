// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { type Bundle, type BundleFile, UnityError } from './bundle'

/**
 * Unity's serialized files: the objects in a bundle (meshes, textures, materials…). Their layout
 * changes with every Unity version, but a bundle carries its own description of it (type trees:
 * each field's type, name and size, in order), so objects are read by that rather than by
 * version. Nothing in one is trusted: every length is checked against the object's own bytes.
 */

export type Value = number | bigint | boolean | string | Buffer | Float32Array | Uint16Array | Uint32Array | Int32Array | Value[] | { [field: string]: Value }

interface Field { type: string; name: string; size: number; align: boolean; children: Field[]; min?: number; always?: number }
export interface UnityObject { file: SerializedFile; id: string; classId: number; start: number; size: number; type: Field | null }
export interface SerializedFile { bundleFile: BundleFile; objects: Map<string, UnityObject>; externals: string[] }

const MAX_METADATA = 128 << 20
/** Fields in all of a file's types together. */
const MAX_FIELDS = 1_000_000
/** Values one object may make (numbers in arrays apart, which stay packed). */
const MAX_VALUES = 1_000_000
/** Values stepped over in one object: no memory, only time. */
const MAX_STEPS = 20_000_000

/** Names Unity keeps out of the file, as every file would repeat them: found by their place in this text. */
const COMMON = ('AABB|AnimationClip|AnimationCurve|AnimationState|Array|Base|BitField|bitset|bool|char|ColorRGBA|Component|data|deque|double|dynamic_array|FastPropertyName|first|float|'
  + 'Font|GameObject|Generic Mono|GradientNEW|GUID|GUIStyle|int|list|long long|map|Matrix4x4f|MdFour|MonoBehaviour|MonoScript|m_ByteSize|m_Curve|m_EditorClassIdentifier|'
  + 'm_EditorHideFlags|m_Enabled|m_ExtensionPtr|m_GameObject|m_Index|m_IsArray|m_IsStatic|m_MetaFlag|m_Name|m_ObjectHideFlags|m_PrefabInternal|m_PrefabParentObject|m_Script|'
  + 'm_StaticEditorFlags|m_Type|m_Version|Object|pair|PPtr<Component>|PPtr<GameObject>|PPtr<Material>|PPtr<MonoBehaviour>|PPtr<MonoScript>|PPtr<Object>|PPtr<Prefab>|'
  + 'PPtr<Sprite>|PPtr<TextAsset>|PPtr<Texture>|PPtr<Texture2D>|PPtr<Transform>|Prefab|Quaternionf|Rectf|RectInt|RectOffset|second|set|short|size|SInt16|SInt32|SInt64|SInt8|'
  + 'staticvector|string|TextAsset|TextMesh|Texture|Texture2D|Transform|TypelessData|UInt16|UInt32|UInt64|UInt8|unsigned int|unsigned long long|unsigned short|vector|Vector2f|'
  + 'Vector3f|Vector4f|m_ScriptingClassIdentifier|Gradient|Type*|int2_storage|int3_storage|BoundsInt|m_CorrespondingSourceObject|m_PrefabInstance|m_PrefabAsset|FileSize|'
  + 'Hash128').split('|')
const commonAt = new Map<number, string>()
for (let at = 0, n = 0; n < COMMON.length; at += COMMON[n++]!.length + 1) commonAt.set(at, COMMON[n]!)

export async function readSerialized(bundle: Bundle, bundleFile: BundleFile): Promise<SerializedFile | null> {
  if (bundleFile.size < 48) return null
  const head = await bundle.read(bundleFile, 0, 48)
  const version = head.readUInt32BE(8)
  // Not a serialized file (texture or sound data beside one), unless its name says it should be.
  const wide = version >= 22
  const metadata = wide ? head.readUInt32BE(20) : head.readUInt32BE(0)
  const size = wide ? Number(head.readBigUInt64BE(24)) : head.readUInt32BE(4)
  const dataAt = wide ? Number(head.readBigUInt64BE(32)) : head.readUInt32BE(12)
  if (version < 9 || version > 64 || size > bundleFile.size || dataAt > size || metadata > size) return null
  if (version < 15) throw new UnityError('This bundle is from an older Unity than Himo reads by itself.')
  if (version > 22) throw new UnityError(`This bundle is from a newer Unity (${bundle.version}) than Himo reads by itself yet.`)
  if (head[16] !== 0) throw new UnityError('This bundle was made for a console, which Himo doesn’t read by itself.')
  if (metadata > MAX_METADATA) throw new UnityError('The bundle’s list of objects is damaged.')
  const at = wide ? 48 : 20
  const r = new Reader(await bundle.read(bundleFile, at, Math.min(metadata, bundleFile.size - at)))
  r.cstring() // Unity's version
  r.skip(4) // platform
  const hasTrees = r.u8() !== 0

  let room = MAX_FIELDS
  const readType = (isRef: boolean): { classId: number; root: Field | null } => {
    const classId = r.i32()
    if (version >= 16) r.skip(1) // stripped
    const script = version >= 17 ? r.i16() : -1
    if ((isRef && script >= 0) || (version < 16 ? classId < 0 : classId === 114)) r.skip(16)
    r.skip(16)
    const root = hasTrees ? readTree(r, version, (n) => (room -= n) >= 0) : null
    if (hasTrees && version >= 21) {
      if (isRef) { r.cstring(); r.cstring(); r.cstring() } else r.skip(r.count(4) * 4)
    }
    return { classId, root }
  }
  const types = Array.from({ length: r.count(20) }, () => readType(false))

  const byClass = new Map(types.map((t) => [t.classId, t]))
  const file: SerializedFile = { bundleFile, objects: new Map(), externals: [] }
  let claimed = 0
  for (let n = r.count(20); n > 0; n--) {
    r.align()
    const id = r.i64().toString()
    const start = dataAt + (wide ? Number(r.i64()) : r.u32())
    const length = r.u32()
    const typeIndex = r.i32()
    const type = version < 16 ? byClass.get(typeIndex) : types[typeIndex]
    const classId = version < 16 ? r.u16() : type?.classId ?? -1
    if (version < 17) r.skip(version === 15 || version === 16 ? 3 : 2) // script index, and stripped
    if (start < 0 || start + length > bundleFile.size) throw new UnityError('Something in the bundle points outside it: it’s damaged.')
    // Objects never share bytes: ones that do only want to be read over and over.
    if ((claimed += length) > bundleFile.size) throw new UnityError('The bundle’s list of objects is damaged.')
    file.objects.set(id, { file, id, classId, start, size: length, type: type?.root ?? null })
  }
  for (let n = r.count(12); n > 0; n--) { r.skip(4); r.align(); r.skip(8) } // scripts
  for (let n = r.count(22); n > 0; n--) { r.cstring(); r.skip(20); file.externals.push(r.cstring()) }
  return file
}

/** A type's fields, from the flat list the file keeps (each with its depth) into a tree. */
function readTree(r: Reader, version: number, fits: (count: number) => boolean): Field {
  const count = r.u32()
  const textSize = r.u32()
  const each = version >= 19 ? 32 : 24
  if (count < 1 || !fits(count)) throw new UnityError('The bundle’s description of its objects is damaged.')
  const nodes = r.take(count * each)
  const text = r.take(textSize)
  const names = new Map<number, string>()
  const name = (ref: number): string => {
    if (ref & 0x80000000) return commonAt.get(ref & 0x7fffffff) ?? ''
    let s = names.get(ref)
    if (s === undefined) {
      // No longer than a real one, as every field could name the same endless text.
      const near = text.subarray(ref, ref + 512)
      s = near.toString('utf8', 0, Math.max(0, near.indexOf(0)))
      names.set(ref, s)
    }
    return s
  }
  const above: Field[] = []
  let root: Field | undefined
  for (let n = 0; n < count; n++) {
    const at = n * each
    const level = nodes[at + 2]!
    const field: Field = { type: name(nodes.readUInt32LE(at + 4)), name: name(nodes.readUInt32LE(at + 8)), size: nodes.readInt32LE(at + 12), align: (nodes.readUInt32LE(at + 20) & 0x4000) !== 0, children: [] }
    // One root, and each field one deeper at most than the one before it.
    if (level === 0 ? root : level > above.length) throw new UnityError('The bundle’s description of its objects is damaged.')
    if (level === 0) root = field
    else above[level - 1]!.children.push(field)
    above.length = level
    above.push(field)
  }
  return root!
}

/**
 * An object's fields: all of them, or only those in `only` (the rest are stepped over, as a face's
 * expressions alone can be millions of values). Reading stops after the last one asked for.
 */
export async function readObject(bundle: Bundle, o: UnityObject, only?: readonly string[]): Promise<Record<string, Value>> {
  if (!o.type) throw new UnityError('This bundle leaves out the description of its objects (its type trees), which Himo needs to read them.')
  const r = new Reader(await bundle.read(o.file.bundleFile, o.start, o.size))
  let left = only ? o.type.children.filter((f) => only.includes(f.name)).length : Infinity
  const out: Record<string, Value> = Object.create(null) as Record<string, Value>
  for (const f of o.type.children) {
    if (left <= 0) break
    if (only && !only.includes(f.name)) { stepOver(r, f); continue }
    out[f.name] = readValue(r, f)
    left--
  }
  return out
}

const SIZES: Record<string, number> = {
  bool: 1, char: 1, SInt8: 1, UInt8: 1, short: 2, SInt16: 2, 'unsigned short': 2, UInt16: 2, int: 4, SInt32: 4, 'unsigned int': 4, UInt32: 4, 'Type*': 4, float: 4,
  'long long': 8, SInt64: 8, 'unsigned long long': 8, UInt64: 8, FileSize: 8, double: 8,
}

/** An object's name, when it has one: from its first bytes, as its data can be big. */
export async function readName(bundle: Bundle, o: UnityObject): Promise<string> {
  if (!o.type) return ''
  try {
    const r = new Reader(await bundle.read(o.file.bundleFile, o.start, Math.min(o.size, 4096)))
    for (const f of o.type.children) {
      if (f.name === 'm_Name') return str(readValue(r, f)).slice(0, 200)
      stepOver(r, f)
    }
  } catch { /* none Himo can read */ }
  return ''
}

/** The fewest bytes a value of this type takes: how many of them an array can really hold. */
function least(f: Field): number {
  if (f.min !== undefined) return f.min
  const own = SIZES[f.type]
  return (f.min = own !== undefined && !f.children.length ? own
    : f.type === 'Array' || f.type === 'TypelessData' ? 4
      : f.children.length ? Math.min(1 << 20, f.children.reduce((sum, c) => sum + least(c), 0)) : Math.max(0, f.size))
}

/** The bytes a value of this type always takes, wherever it is; undefined when that depends. */
function always(f: Field): number | undefined {
  if (f.always === undefined) {
    const sizes = f.type === 'Array' || f.type === 'TypelessData' ? [undefined] : f.children.length ? f.children.map(always) : [SIZES[f.type] ?? (f.size >= 0 ? f.size : undefined)]
    const padded = f.align || f.children.some((c) => c.align)
    f.always = padded || sizes.includes(undefined) ? -1 : (sizes as number[]).reduce((sum, n) => sum + n, 0)
  }
  return f.always < 0 ? undefined : f.always
}

/** Past a value without keeping it. */
function stepOver(r: Reader, f: Field): void {
  if (++r.steps > MAX_STEPS) throw new UnityError('This has more in it than Himo can show.')
  const size = always(f)
  if (size !== undefined) { r.skip(size); return }
  if (f.type === 'Array' || f.type === 'TypelessData') {
    const of = f.children[1]
    if (!of) throw new UnityError('The bundle’s description of its objects is damaged.')
    const each = always(of)
    const count = r.count(Math.max(least(of), 1))
    if (each !== undefined) r.skip(count * each)
    else for (let n = 0; n < count; n++) stepOver(r, of)
  } else if (f.children.length) for (const c of f.children) stepOver(r, c)
  else readPlain(r, f)
  if (f.align) r.align()
}

function readValue(r: Reader, f: Field): Value {
  if (f.type === 'ManagedReferencesRegistry') throw new UnityError('This data is kept in a way (SerializeReference) Himo doesn’t read by itself yet.')
  if (++r.values > MAX_VALUES) throw new UnityError('This has more in it than Himo can show.')
  let v: Value
  const list = f.children[0]?.type === 'Array' ? f.children[0] : undefined
  if (f.type === 'Array' || f.type === 'TypelessData') v = readArray(r, f)
  else if (list) {
    v = readArray(r, list)
    if (f.type === 'string' && v instanceof Buffer) v = v.toString('utf8')
  } else if (f.children.length) {
    const fields: { [field: string]: Value } = Object.create(null) as { [field: string]: Value }
    for (const c of f.children) fields[c.name] = readValue(r, c)
    v = fields
  } else v = readPlain(r, f)
  if (f.align) r.align()
  return v
}

function readPlain(r: Reader, f: Field): Value {
  switch (f.type) {
    case 'bool': return r.u8() !== 0
    case 'char': case 'UInt8': return r.u8()
    case 'SInt8': return (r.u8() << 24) >> 24
    case 'short': case 'SInt16': return r.i16()
    case 'unsigned short': case 'UInt16': return r.u16()
    case 'int': case 'SInt32': return r.i32()
    case 'unsigned int': case 'UInt32': case 'Type*': return r.u32()
    case 'float': return r.f32()
    case 'double': return r.take(8).readDoubleLE(0)
    case 'long long': case 'SInt64': return r.i64()
    case 'unsigned long long': case 'UInt64': case 'FileSize': return r.take(8).readBigUInt64LE(0)
    default:
      if (f.size < 0) throw new UnityError('Something in the bundle has a type Himo doesn’t know.')
      return r.take(f.size) // a type with nothing said about it but its size
  }
}

function readArray(r: Reader, f: Field): Value {
  const of = f.children[1]
  if (!of) throw new UnityError('The bundle’s description of its objects is damaged.')
  const each = least(of)
  // Values that take no room at all could be claimed without end.
  const count = r.count(Math.max(each, 1))
  let v: Value
  const plain = !of.children.length && !of.align
  if (plain && each === 1) v = r.take(count)
  else if (plain && of.type === 'float') v = r.numbers(count, Float32Array)
  else if (plain && (of.type === 'UInt16' || of.type === 'unsigned short')) v = r.numbers(count, Uint16Array)
  else if (plain && (of.type === 'unsigned int' || of.type === 'UInt32')) v = r.numbers(count, Uint32Array)
  else if (plain && (of.type === 'int' || of.type === 'SInt32')) v = r.numbers(count, Int32Array)
  else { const items: Value[] = []; for (let n = 0; n < count; n++) items.push(readValue(r, of)); v = items }
  if (f.align) r.align()
  return v
}

class Reader {
  private at = 0
  values = 0
  steps = 0
  constructor(private buf: Buffer) {}
  take(n: number): Buffer {
    if (n < 0 || this.at + n > this.buf.length) throw new UnityError('Something in the bundle is cut short: it’s damaged.')
    const b = this.buf.subarray(this.at, this.at + n)
    this.at += n
    return b
  }
  skip(n: number): void { this.take(n) }
  align(): void { this.at = Math.min(this.buf.length, (this.at + 3) & ~3) }
  u8(): number { return this.take(1)[0]! }
  u16(): number { return this.take(2).readUInt16LE(0) }
  i16(): number { return this.take(2).readInt16LE(0) }
  u32(): number { return this.take(4).readUInt32LE(0) }
  i32(): number { return this.take(4).readInt32LE(0) }
  i64(): bigint { return this.take(8).readBigInt64LE(0) }
  f32(): number { return this.take(4).readFloatLE(0) }
  /** How many follow, `each` bytes at least apiece: no more than there's room for. */
  count(each: number): number {
    const n = this.u32()
    if (n * each > this.buf.length - this.at) throw new UnityError('Something in the bundle is cut short: it’s damaged.')
    return n
  }
  numbers<T extends Float32Array | Uint16Array | Uint32Array | Int32Array>(count: number, Kind: { new (b: ArrayBuffer): T; BYTES_PER_ELEMENT: number }): T {
    // Copied: the numbers may not sit where a typed array can start.
    const bytes = new Uint8Array(this.take(count * Kind.BYTES_PER_ELEMENT))
    return new Kind(bytes.buffer as ArrayBuffer)
  }
  cstring(): string {
    const end = this.buf.indexOf(0, this.at)
    if (end < 0) throw new UnityError('The bundle’s list of objects is damaged.')
    const s = this.buf.toString('utf8', this.at, end)
    this.at = end + 1
    return s
  }
}

// What a value should be, or a harmless nothing: a bundle's fields can be missing or of another type.
/** (Finite: a count or an offset that isn't would get past the checks on it.) */
export const num = (v: Value | undefined): number => {
  const n = typeof v === 'number' ? v : typeof v === 'bigint' || typeof v === 'boolean' ? Number(v) : 0
  return Number.isFinite(n) ? n : 0
}
export const str = (v: Value | undefined): string => (typeof v === 'string' ? v : '')
export const list = (v: Value | undefined): Value[] => (Array.isArray(v) ? v : [])
export const bytes = (v: Value | undefined): Buffer => (Buffer.isBuffer(v) ? v : Buffer.alloc(0))
export const fields = (v: Value | undefined): { [field: string]: Value } => (v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) ? v : {})
