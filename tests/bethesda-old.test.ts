import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readArchive, readEntry } from '../src/main/bethesda/archives'
import { readNif } from '../src/main/bethesda/nif'
import { normalOf, previewBeth } from '../src/main/bethesda/preview'

const u32 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }))
const u16 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }))
const f32 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b }))
const sized = (s: string): Buffer => Buffer.concat([u32(s.length), Buffer.from(s, 'latin1')])
const NONE = 0xffffffff

type Game = 'oblivion' | 'fallout3' | 'skyrim'
const BS = { oblivion: 11, fallout3: 34, skyrim: 83 }

/** An older game's mesh: a node 10 up, holding a square (as triangles or as one strip) with a texture. */
function oldNif(game: Game, strips: boolean): Buffer {
  const oblivion = game === 'oblivion'
  const names: string[] = []
  const name = (s: string): Buffer => (oblivion ? sized(s) : u32(names.push(s) - 1))
  const net = (s: string): Buffer => Buffer.concat([name(s), u32(0, NONE)])
  const place = (s: string, z: number, properties: number[]): Buffer => Buffer.concat([net(s), oblivion ? u16(14) : u32(14), f32(0, 0, z, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1), ...(game === 'skyrim' ? [] : [u32(properties.length, ...properties)]), u32(NONE)])
  const data = Buffer.concat([
    u32(0), u16(4), Buffer.from([0, 0, 1]), f32(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0), u16(1), ...(game === 'skyrim' ? [u32(0)] : []),
    Buffer.from([1]), f32(...Array.from({ length: 4 }, () => [0, 0, 1]).flat()), f32(0, 0, 0, 2), Buffer.from([0]), f32(0, 0, 1, 0, 0, 1, 1, 1), u16(0), u32(NONE), u16(2),
    strips ? Buffer.concat([u16(1, 4), Buffer.from([1]), u16(0, 1, 2, 3)]) : Buffer.concat([u32(6), Buffer.from([1]), u16(0, 1, 2, 2, 1, 3), u16(0)]),
  ])
  const shape = Buffer.concat([place('Vest', 0, [4]), u32(2, NONE), oblivion ? Buffer.from([0]) : Buffer.concat([u32(0, NONE), Buffer.from([0])]), ...(game === 'skyrim' ? [u32(4, NONE)] : [])])
  const looks = oblivion ? Buffer.concat([net(''), u32(2, 7), Buffer.from([1]), u32(5, 3, 2, 0), Buffer.alloc(9)])
    : game === 'fallout3' ? Buffer.concat([net(''), u16(1), u32(1, 0, 0), f32(1), u32(3, 5), f32(0), u32(0)])
      : Buffer.concat([u32(0), net(''), u32(0, 0), f32(0, 0, 1, 1), u32(5)])
  const pictures = oblivion ? Buffer.concat([net(''), Buffer.from([1]), sized('textures\\armor\\vest.dds'), u32(NONE), u32(6, 1, 3), Buffer.from([1, 1])])
    : Buffer.concat([u32(2), sized('textures\\armor\\vest_d.dds'), sized('textures\\armor\\vest_n.dds')])
  const blocks: Array<[string, Buffer]> = [
    ['NiNode', Buffer.concat([place('Root', 10, []), u32(1, 1), u32(0)])], [strips ? 'NiTriStrips' : 'NiTriShape', shape], [strips ? 'NiTriStripsData' : 'NiTriShapeData', data],
    ['bhkRigidBody', Buffer.alloc(77, 0x41)], // one Himo knows nothing of, in between
    [oblivion ? 'NiTexturingProperty' : game === 'fallout3' ? 'BSShaderPPLightingProperty' : 'BSLightingShaderProperty', looks],
    [oblivion ? 'NiSourceTexture' : 'BSShaderTextureSet', pictures],
  ]
  const version = oblivion ? 0x14000005 : 0x14020007
  const short = Buffer.from([1, 0])
  return Buffer.concat([
    Buffer.from(`Gamebryo File Format, Version ${oblivion ? '20.0.0.5' : '20.2.0.7'}\n`), u32(version), Buffer.from([1]), u32(game === 'skyrim' ? 12 : 11, blocks.length, BS[game]), short, short, short,
    u16(blocks.length), ...blocks.map(([t]) => sized(t)), u16(...blocks.keys()), ...(oblivion ? [] : [u32(...blocks.map(([, b]) => b.length)), u32(names.length, 10), ...names.map(sized)]), u32(0), ...blocks.map(([, b]) => b),
  ])
}

describe('older Bethesda games’ meshes', () => {
  it.each([['oblivion', false], ['oblivion', true], ['fallout3', false], ['fallout3', true], ['skyrim', false], ['skyrim', true]] as const)('reads %s’s (in strips: %s)', (game, strips) => {
    const shapes = readNif(oldNif(game, strips))
    expect(shapes).toHaveLength(1)
    const s = shapes[0]!
    expect(s.name).toBe('Vest')
    expect([...s.positions]).toEqual([0, 0, 10, 1, 0, 10, 0, 1, 10, 1, 1, 10])
    expect([...s.normals!.slice(0, 3)]).toEqual([0, 0, 1])
    expect([...s.uvs!]).toEqual([0, 0, 1, 0, 0, 1, 1, 1])
    expect([...s.indices]).toEqual([0, 1, 2, 2, 1, 3])
    expect(s.textures).toEqual(game === 'oblivion' ? ['textures\\armor\\vest.dds', 'textures\\armor\\vest_n.dds'] : ['textures\\armor\\vest_d.dds', 'textures\\armor\\vest_n.dds'])
  })

  it('gives up cleanly on damaged ones', () => {
    let seed = 3
    const random = (n: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n }
    for (const game of ['oblivion', 'fallout3', 'skyrim'] as const) {
      const good = oldNif(game, true)
      for (let n = 0; n < 400; n++) {
        const bad = Buffer.from(good)
        for (let k = 0; k <= n % 3; k++) bad[random(bad.length)] = [0, 1, 0x7f, 0xff][random(4)]!
        try { for (const s of readNif(bad)) expect(Math.max(0, ...s.indices)).toBeLessThan(s.positions.length / 3) } catch (e) { expect(e).toBeInstanceOf(Error) }
      }
    }
  })
})

describe('a Bethesda mesh’s textures', () => {
  it('come with its normal map, and are read again once the mod changes', () => {
    const root = mkdtempSync(join(tmpdir(), 'himo-old-'))
    const places = { mod: join(root, 'mod'), game: join(root, 'game') }
    for (const d of ['mod/meshes', 'mod/textures/armor', 'game/Data/textures/armor']) mkdirSync(join(root, d), { recursive: true })
    writeFileSync(join(places.mod, 'meshes', 'vest.nif'), oldNif('fallout3', false))
    writeFileSync(join(places.mod, 'textures', 'armor', 'vest_d.dds'), 'colour')
    writeFileSync(join(places.game, 'Data', 'textures', 'armor', 'vest_n.dds'), 'the game’s normal map')
    const cache = join(root, 'cache')
    const p = previewBeth(places, null, 'meshes/vest.nif', cache)
    expect(p.files).toEqual(['model.glb', 'tex/vest_d.dds', 'tex/vest_n.dds'])
    expect(p.materials).toEqual({ 'Vest 0': { color: 'tex/vest_d.dds', normal: 'tex/vest_n.dds' } })
    expect(previewBeth(places, null, 'meshes/vest.nif', cache).id).toBe(p.id)
    writeFileSync(join(places.mod, 'textures', 'armor', 'vest_d.dds'), 'another colour')
    const again = previewBeth(places, null, 'meshes/vest.nif', cache)
    expect(readFileSync(join(cache, again.id!, 'tex', 'vest_d.dds'), 'utf8')).toBe('another colour')
  })

  it('tells a normal map from the others', () => {
    expect(normalOf(['a_d.dds', 'a_n.dds'])).toBe('a_n.dds')
    expect(normalOf(['a.dds', 'normals.dds'])).toBe('normals.dds')
    expect(normalOf(['body.dds', 'body_msn.dds', 'body_sk.dds'])).toBeUndefined()
    expect(normalOf(['a_d.dds', 'a_s.dds'])).toBeUndefined()
    expect(normalOf(['a_d.dds', ''])).toBeUndefined()
  })
})

describe('Bethesda files made to do harm', () => {
  it('won’t unpack the same bytes over and over (a .ba2 texture’s chunks)', () => {
    const packed = deflateSync(Buffer.alloc(8 << 20))
    const chunks = 200
    const at = 24 + 24 + chunks * 24
    const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
    const chunk = Buffer.concat([u64(at), u32(packed.length, 8 << 20), u16(0, 0), u32(0xbaadf00d)])
    const small = Buffer.concat([u64(at), u32(packed.length, 1 << 20), u16(0, 0), u32(0xbaadf00d)])
    for (const c of [chunk, small]) {
      const file = join(mkdtempSync(join(tmpdir(), 'himo-ba2-')), 'x.ba2')
      writeFileSync(file, Buffer.concat([Buffer.from('BTDX'), u32(1), Buffer.from('DX10'), u32(1), u64(0), u32(0), Buffer.from('dds\0'), u32(0), Buffer.from([0, chunks]), u16(24, 4, 4), Buffer.from([1, 71]), u16(0), ...Array.from({ length: chunks }, () => c), packed]))
      const a = readArchive(file)
      expect(() => readEntry(a, a.entries[0]!)).toThrow(/too big|damaged/)
    }
  })

  it('won’t read shapes that share their vertices, or run past the end', () => {
    const good = oldNif('skyrim', false)
    expect(() => readNif(good.subarray(0, good.length - 4))).toThrow(/cut short/)
    // The blocks' sizes come after their types' names and numbers: all 0, every block at the same place.
    const none = Buffer.from(good)
    const sizes = none.indexOf(Buffer.concat([u16(0, 1, 2, 3, 4, 5)])) + 12
    none.fill(0, sizes, sizes + 24)
    expect(() => readNif(none)).toThrow(/no shapes/)
  })
})
