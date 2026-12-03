import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { findEntry, readArchive, readEntry } from '../src/main/bethesda/archives'
import { lz4Block, lz4Frame } from '../src/main/bethesda/lz4'
import { materialTextures, readNif } from '../src/main/bethesda/nif'
import { writeGlb } from '../src/main/gltf'

const dir = mkdtempSync(join(tmpdir(), 'himo-beth-'))
const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const u16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }
const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
const f32 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b }))
const sized = (s: string): Buffer => Buffer.concat([u32(s.length), Buffer.from(s, 'latin1')])

describe('LZ4', () => {
  it('decodes literals and overlapping matches, in blocks and frames', () => {
    // "abcabcabcabc": 3 literals, then a match 3 back for 9 bytes.
    const block = Buffer.from([0x35, 0x61, 0x62, 0x63, 0x03, 0x00])
    expect(lz4Block(block, 12).toString()).toBe('abcabcabcabc')
    const tail = Buffer.from([0x20, 0x21, 0x21]) // a last block of literals only
    const frame = Buffer.concat([u32(0x184d2204), Buffer.from([0x40, 0x70, 0xdf]), u32(block.length), block, u32(tail.length), tail, u32(0)])
    expect(lz4Frame(frame, 14).toString()).toBe('abcabcabcabc!!')
  })
})

describe('Bethesda archives', () => {
  it('reads a Fallout 4 .ba2 (general files, zlib), by path', () => {
    const files = [['meshes/armor/vest.nif', Buffer.from('a mesh')], ['scripts/quest.pex', Buffer.from('a script that is stored as it is')]] as const
    const body: Buffer[] = []
    const records: Buffer[] = []
    let offset = 24 + 36 * files.length
    for (const [i, [, data]] of files.entries()) {
      const packed = i === 0 ? deflateSync(data) : data
      records.push(Buffer.concat([u32(0), Buffer.from('nif\0'), u32(0), u32(0), u64(offset), u32(i === 0 ? packed.length : 0), u32(data.length), u32(0xbaadf00d)]))
      body.push(packed)
      offset += packed.length
    }
    const names = Buffer.concat(files.map(([p]) => Buffer.concat([u16(p.length), Buffer.from(p.replace(/\//g, '\\'))])))
    const file = join(dir, 'Mod - Main.ba2')
    writeFileSync(file, Buffer.concat([Buffer.from('BTDX'), u32(1), Buffer.from('GNRL'), u32(files.length), u64(offset), ...records, ...body, names]))
    const a = readArchive(file)
    expect(a.entries.map((e) => e.path)).toEqual(['meshes/armor/vest.nif', 'scripts/quest.pex'])
    expect(readEntry(a, findEntry(a, 'MESHES\\Armor\\Vest.nif')!).toString()).toBe('a mesh')
    expect(readEntry(a, a.entries[1]!).toString()).toBe('a script that is stored as it is')
  })

  it('reads a .ba2 texture back into a .dds', () => {
    const data = Buffer.alloc(16, 7) // one BC1-sized mip of a 4x4 texture… twice
    const packed = deflateSync(data)
    const header = Buffer.concat([u32(0), Buffer.from('dds\0'), u32(0), Buffer.from([0, 1]), u16(24), u16(4), u16(4), Buffer.from([1, 71]), u16(0)])
    const chunk = Buffer.concat([u64(24 + 48), u32(packed.length), u32(data.length), u16(0), u16(0), u32(0xbaadf00d)])
    const name = 'textures/vest_d.dds'
    const file = join(dir, 'Mod - Textures.ba2')
    writeFileSync(file, Buffer.concat([Buffer.from('BTDX'), u32(1), Buffer.from('DX10'), u32(1), u64(24 + 48 + packed.length), header, chunk, packed, u16(name.length), Buffer.from(name)]))
    const a = readArchive(file)
    const dds = readEntry(a, a.entries[0]!)
    expect(dds.toString('latin1', 0, 4)).toBe('DDS ')
    expect(dds.toString('latin1', 84, 88)).toBe('DX10')
    expect(dds.readUInt32LE(128)).toBe(71) // BC1
    expect(dds.subarray(148)).toEqual(data)
  })

  it('reads .bsa archives: Skyrim (zlib) and Skyrim SE (LZ4 frames, names inside)', () => {
    for (const version of [104, 105]) {
      const content = Buffer.from('abcabcabcabc')
      const named = version === 105
      const inner = version === 105
        ? Buffer.concat([u32(0x184d2204), Buffer.from([0x40, 0x70, 0xdf]), u32(6), Buffer.from([0x35, 0x61, 0x62, 0x63, 0x03, 0x00]), u32(0)])
        : deflateSync(content)
      const prefix = named ? Buffer.concat([Buffer.from([16]), Buffer.from('textures\\a.dds\0\0'.slice(0, 16))]) : Buffer.alloc(0)
      const data = Buffer.concat([prefix, u32(content.length), inner])
      const folderSize = version === 105 ? 24 : 16
      const dirName = Buffer.concat([Buffer.from([9]), Buffer.from('textures\0')])
      const dataAt = 36 + folderSize + dirName.length + 16 + 6
      const folder = version === 105 ? Buffer.concat([u64(1), u32(1), u32(0), u64(0)]) : Buffer.concat([u64(1), u32(1), u32(0)])
      const record = Buffer.concat([u64(2), u32(data.length), u32(dataAt)])
      const header = Buffer.concat([Buffer.from('BSA\0'), u32(version), u32(36), u32(0x1 | 0x2 | 0x4 | (named ? 0x100 : 0)), u32(1), u32(1), u32(9), u32(6), u16(0), u16(0)])
      const file = join(dir, `old${version}.bsa`)
      writeFileSync(file, Buffer.concat([header, folder, dirName, record, Buffer.from('a.dds\0'), data]))
      const a = readArchive(file)
      expect(a.entries.map((e) => e.path)).toEqual(['textures/a.dds'])
      expect(readEntry(a, a.entries[0]!).toString()).toBe('abcabcabcabc')
    }
  })
})

/** A Fallout 4 .nif: a root node (moved up 10) holding one BSTriShape triangle, its shader naming a texture. */
function nif(): Buffer {
  const head = Buffer.concat([Buffer.from('Gamebryo File Format, Version 20.2.0.7\n'), u32(0x14020007), Buffer.from([1]), u32(12), u32(4),
    u32(130), Buffer.from([1, 0]), Buffer.from([1, 0]), Buffer.from([1, 0]), Buffer.from([1, 0])])
  const types = ['BSFadeNode', 'BSTriShape', 'BSLightingShaderProperty', 'BSShaderTextureSet']
  const avObject = (name: number, t: number[]): Buffer => Buffer.concat([u32(name), u32(0), u32(0xffffffff), u32(14), f32(...t), f32(1, 0, 0, 0, 1, 0, 0, 0, 1), f32(1), u32(0xffffffff)])
  const root = Buffer.concat([avObject(0, [0, 0, 10]), u32(1), u32(1)])
  // Full-precision positions (flag 0x400) and UVs: 16 bytes of position, 4 of UV.
  const desc = (5n) | (4n << 8n) | (0x1n | 0x2n | 0x400n) << 44n
  const verts = Buffer.concat([f32(0, 0, 0, 0), u16(0), u16(0), f32(1, 0, 0, 0), u16(0x3c00), u16(0), f32(0, 1, 0, 0), u16(0), u16(0x3c00)])
  const descBuf = Buffer.alloc(8); descBuf.writeBigUInt64LE(desc)
  const shape = Buffer.concat([avObject(1, [0, 0, 0]), f32(0, 0, 0, 1), u32(0xffffffff), u32(2), u32(0xffffffff), descBuf, u32(1), u16(3), u32(verts.length + 6), verts, u16(0), u16(1), u16(2)])
  const shader = Buffer.concat([u32(0xffffffff), u32(0), u32(0xffffffff), u32(0), u32(0), f32(0, 0, 1, 1), u32(3)])
  const set = Buffer.concat([u32(2), sized('Armor\\Vest_d.dds'), sized('Armor\\Vest_n.dds')])
  const blocks = [root, shape, shader, set]
  return Buffer.concat([head, u16(types.length), ...types.map(sized), u16(0), u16(1), u16(2), u16(3), ...blocks.map((b) => u32(b.length)),
    u32(2), u32(5), sized('Root'), sized('Vest'), u32(0), ...blocks])
}

describe('Bethesda meshes', () => {
  it('reads a Fallout 4 .nif’s shapes, placed by their nodes, with their textures', () => {
    const shapes = readNif(nif())
    expect(shapes).toHaveLength(1)
    expect(shapes[0]!.name).toBe('Vest')
    expect([...shapes[0]!.positions]).toEqual([0, 0, 10, 1, 0, 10, 0, 1, 10])
    expect([...shapes[0]!.uvs!]).toEqual([0, 0, 1, 0, 0, 1])
    expect([...shapes[0]!.indices]).toEqual([0, 1, 2])
    expect(shapes[0]!.textures).toEqual(['Armor\\Vest_d.dds', 'Armor\\Vest_n.dds'])
  })

  it('writes a .glb the viewer can load', () => {
    const s = readNif(nif())[0]!
    const glb = writeGlb([{ name: s.name, material: 'Vest 0', positions: s.positions, uvs: s.uvs, indices: s.indices }])
    expect(glb.toString('latin1', 0, 4)).toBe('glTF')
    expect(glb.readUInt32LE(8)).toBe(glb.length)
    const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as { materials: Array<{ name: string }>; accessors: Array<{ count: number }> }
    expect(json.materials[0]!.name).toBe('Vest 0')
    expect(json.accessors[0]!.count).toBe(3)
  })

  it('finds a Fallout 4 material file’s textures', () => {
    const bgsm = Buffer.concat([Buffer.from('BGSM'), u32(2), Buffer.alloc(40), sized('Armor\\Vest_d.dds\0'), sized('Armor\\Vest_n.dds\0'), Buffer.alloc(20)])
    expect(materialTextures(bgsm)).toEqual(['Armor\\Vest_d.dds', 'Armor\\Vest_n.dds'])
  })
})
