import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { paths } from '../src/main/store'
import { listUnity, previewUnity } from '../src/main/unity'
import { Bundle } from '../src/main/unity/bundle'
import { lzma as unlzma } from '../src/main/unity/lzma'
import { parseDds } from '../src/renderer/src/lib/dds'
import { outfit, serialized, type Made, unityFs } from './unityBundle'

// The bundles here are made by tests/unityBundle.ts, laid out as Unity's. Real ones were read too,
// by hand (Unity's own test bundles, 2019.4 to 6000.0), but aren't kept here.

const dir = mkdtempSync(join(tmpdir(), 'himo-bundle-'))
const cache = join(dir, 'cache')
let made = 0
const bundle = (data: Buffer): string => { const f = join(dir, `b${made++}`); writeFileSync(f, data); return f }
const { objects, stream } = outfit()
const files = (o: Made[] = objects): Array<[string, Buffer]> => [['CAB-1', serialized(o)], ['CAB-1.resS', stream]]

beforeAll(() => { paths.data = join(dir, 'data') }) // no AssetStudio there

/** A .glb's meshes as numbers. */
function glb(file: string): Array<{ name: string; material: string; positions: number[]; normals: number[]; uvs: number[]; indices: number[] }> {
  const b = readFileSync(file)
  const n = b.readUInt32LE(12)
  const j = JSON.parse(b.toString('utf8', 20, 20 + n)) as { meshes: Array<{ name: string; primitives: Array<{ attributes: Record<string, number>; indices: number; material: number }> }>; materials: Array<{ name: string }>; accessors: Array<{ bufferView: number; count: number; type: string; componentType: number }>; bufferViews: Array<{ byteOffset: number }> }
  const read = (i: number): number[] => {
    const a = j.accessors[i]!
    const at = 28 + n + j.bufferViews[a.bufferView]!.byteOffset
    return Array.from({ length: a.count * ({ SCALAR: 1, VEC2: 2, VEC3: 3 } as Record<string, number>)[a.type]! }, (_, k) => (a.componentType === 5126 ? b.readFloatLE(at + k * 4) : a.componentType === 5125 ? b.readUInt32LE(at + k * 4) : b.readUInt16LE(at + k * 2)))
  }
  return j.meshes.map((m) => { const p = m.primitives[0]!; return { name: m.name, material: j.materials[p.material]!.name, positions: read(p.attributes.POSITION!), normals: read(p.attributes.NORMAL!), uvs: read(p.attributes.TEXCOORD_0!), indices: read(p.indices) } })
}

describe('LZMA', () => {
  it('unpacks what xz packed', async () => {
    let words = ''
    for (let i = 0; i < 4000; i++) words += ((i * i * 7919) % 1013).toString(36) + (i % 9 ? ' ' : ' the same words again and again, ')
    const packed = readFileSync(join('tests', 'fixtures', 'words.lzma'))
    // A .lzma file has the size after the settings; Unity's streams don't.
    const bare = Buffer.concat([packed.subarray(0, 5), packed.subarray(13)])
    expect((await unlzma(bare, words.length)).toString()).toBe(words)
    await expect(unlzma(bare.subarray(0, 900), words.length)).rejects.toThrow(/damaged/)
    await expect(unlzma(bare, words.length + 50)).rejects.toThrow(/damaged/)
  })
})

describe('Himo’s own Unity bundle reader', () => {
  it.each([['stored', 0], ['LZMA', 1], ['LZ4', 2]] as const)('lists a bundle’s assets (%s), without any tool', async (_, method) => {
    const { entries, error, missing } = await listUnity(bundle(unityFs(files(), method)), cache)
    expect({ error, missing }).toEqual({ error: undefined, missing: undefined })
    expect(entries).toEqual(['Models/Outfit.model', 'Meshes/Square.mesh', 'Materials/Cloth.mat', 'Materials/Skin.mat', 'Textures/Body_D.png', 'Textures/Body_N.png', 'Textures/Phone.png', 'Text/read me.txt', 'Data/Settings.json', 'Sprites/Icon.png'])
  })

  it('shows a texture from the bundle’s .resS, and one in the object itself', async () => {
    const f = bundle(unityFs(files()))
    const p = await previewUnity(f, 'Textures/Body_D.png', cache)
    expect(p.files).toEqual(['Body_D.dds'])
    const file = readFileSync(join(cache, p.id!, 'Body_D.dds'))
    const d = parseDds(new Uint8Array(file).buffer)
    expect(d).toMatchObject({ width: 2, height: 2, label: 'RGBA8', bottomUp: true })
    expect([...d.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128])
    const n = await previewUnity(f, 'Textures/Body_N.png', cache)
    expect(parseDds(new Uint8Array(readFileSync(join(cache, n.id!, 'Body_N.dds'))).buffer)).toMatchObject({ width: 4, height: 4, label: 'BC1', bottomUp: true })
    // Again: from the cache.
    expect(await previewUnity(f, 'Textures/Body_D.png', cache)).toEqual(p)
  })

  it('puts the plain formats in RGBA order', async () => {
    const cases: Array<[number, number[], number[]]> = [
      [1, [7], [255, 255, 255, 7]], [3, [1, 2, 3], [1, 2, 3, 255]], [5, [4, 1, 2, 3], [1, 2, 3, 4]], [14, [3, 2, 1, 4], [1, 2, 3, 4]],
      [7, [0x00, 0xf8], [255, 0, 0, 255]], [13, [0x34, 0x12], [17, 34, 51, 68]], [2, [0x34, 0x12], [34, 51, 68, 17]], [63, [9], [9, 9, 9, 255]], [62, [5, 6], [5, 6, 0, 255]],
    ]
    const list: Made[] = cases.map(([format, data], n) => ({ id: n + 1, classId: 28, value: { m_Name: `t${format}`, m_Width: 1, m_Height: 1, m_TextureFormat: format, 'image data': Buffer.from(data) } }))
    const f = bundle(unityFs(files(list)))
    for (const [format, , want] of cases) {
      const p = await previewUnity(f, `Textures/t${format}.png`, cache)
      expect([format, ...parseDds(new Uint8Array(readFileSync(join(cache, p.id!, p.files[0]!))).buffer).data]).toEqual([format, ...want])
    }
  })

  it('shows a mesh’s submeshes in their materials, with the main texture (not the bump map)', async () => {
    const p = await previewUnity(bundle(unityFs(files())), 'Meshes/Square.mesh', cache)
    expect(p.files).toEqual(['model.glb', 'tex/Body_D.dds'])
    expect(p.materials).toEqual({ Cloth: { color: 'tex/Body_D.dds' } })
    const [a, b] = glb(join(cache, p.id!, 'model.glb'))
    // Where the prefab puts it (10 along, twice the size), X the other way as glTF's is, and each
    // triangle turned to match. UVs as Unity's: from the bottom, like the texture's rows.
    expect(a).toMatchObject({ name: 'Square', material: 'Cloth', positions: [-10, 0, 0, -10, 2, 0, -12, 0, 0], uvs: [0, 0, 0, 1, 1, 0], indices: [2, 1, 0] })
    expect(a!.normals.slice(0, 3).map((x) => x + 0)).toEqual([0, 0, -1])
    // The second starts at vertex 3 (baseVertex).
    expect(b).toMatchObject({ material: 'Skin', positions: [-12, 0, 0, -10, 2, 0, -12, 2, 0] })
  })

  it('shows a whole model, what’s on a skeleton where its bones take it', async () => {
    const p = await previewUnity(bundle(unityFs(files())), 'Models/Outfit.model', cache)
    const parts = glb(join(cache, p.id!, 'model.glb'))
    expect(parts.map((m) => m.material)).toEqual(['Cloth', 'Skin', 'Cloth', 'Cloth'])
    // The bone is 7 up, and its bind pose 5 down: 2 up.
    expect(parts[2]!.positions.slice(0, 3).map((x) => x + 0)).toEqual([0, 2, 0])
  })

  it('shows text, data and a sprite’s picture', async () => {
    const f = bundle(unityFs(files()))
    const read = async (entry: string): Promise<string> => { const p = await previewUnity(f, entry, cache); return readFileSync(join(cache, p.id!, p.files[0]!), 'utf8') }
    expect(await read('Text/read me.txt')).toBe('Hello.')
    expect(JSON.parse(await read('Data/Settings.json'))).toMatchObject({ m_Name: 'Settings', big: '1099511627776', numbers: [1, 2.5], blob: '(3 bytes)' })
    expect(await previewUnity(f, 'Sprites/Icon.png', cache)).toMatchObject({ files: ['Icon.dds'], note: expect.stringMatching(/cut from/) as string })
  })

  it('says why, and which tool may do it, when it can’t', async () => {
    expect(await previewUnity(bundle(unityFs(files())), 'Textures/Phone.png', cache)).toMatchObject({ files: [], missing: 'assetstudio', error: expect.stringMatching(/ASTC, for phones/) as string })
    expect(await listUnity(bundle(unityFs([['CAB-1', serialized(objects, { trees: false })]])), cache)).toMatchObject({ entries: [], missing: 'assetstudio', error: expect.stringMatching(/type trees/) as string })
    expect(await listUnity(bundle(unityFs([['CAB-1', serialized(objects, { version: 23 })]])), cache)).toMatchObject({ entries: [], error: expect.stringMatching(/newer Unity/) as string })
    expect(await listUnity(bundle(Buffer.from('UnityWeb\0\0\0\x03 an old one, from Unity 4 or so, long enough to look at')), cache)).toMatchObject({ entries: [], error: expect.stringMatching(/older kinds/) as string })
  })
})

describe('Unity bundles made to do harm', () => {
  const refused = async (data: Buffer): Promise<void> => { const l = await listUnity(bundle(data), cache); expect(l.entries).toEqual([]); expect(l.error).toBeTruthy() }

  it('refuses blocks that say they unpack to far more than they can', async () => {
    const alloc = vi.spyOn(Buffer, 'alloc')
    try {
      for (const method of [0, 1, 2] as const) await refused(unityFs(files(), method, 1 << 20, 400 << 20))
      expect(Math.max(...alloc.mock.calls.map(([n]) => n))).toBeLessThan(1 << 20)
    } finally { alloc.mockRestore() }
  })

  it('refuses objects that share their bytes, to be read over and over', async () => {
    const many = Array.from({ length: 200 }, (_, n) => ({ ...objects[0]!, id: n + 1 }))
    await refused(unityFs([['CAB-1', serialized(many, { claim: 300 })]]))
  })

  it('never writes outside its folder, whatever an asset is called', async () => {
    const f = bundle(unityFs(files([{ id: 1, classId: 49, value: { m_Name: '../../../evil', m_Script: 'x' } }, { id: 2, classId: 49, value: { m_Name: 'con', m_Script: 'x' } }])))
    const { entries } = await listUnity(f, cache)
    for (const e of entries) {
      const p = await previewUnity(f, e, cache)
      expect(readdirSync(join(cache, p.id!)).sort()).toEqual([...p.files, 'preview.json'].sort())
      expect(p.files[0]).toMatch(/^_/)
    }
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false)
  })

  it('gives up cleanly on damaged ones, wherever the damage is', async () => {
    const good = unityFs(files(), 0)
    let seed = 7
    const random = (n: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n }
    for (let n = 0; n < 250; n++) {
      const bad = Buffer.from(good)
      for (let k = 0; k <= n % 4; k++) bad[random(bad.length)] = [0, 1, 0x7f, 0x80, 0xff][random(5)]!
      const f = bundle(n % 5 ? bad : bad.subarray(0, random(bad.length)))
      const { entries } = await listUnity(f, cache)
      for (const e of entries.filter((x) => /^(Models|Meshes|Textures|Data)/.test(x))) {
        const p = await previewUnity(f, e, cache)
        expect(p.files.length > 0 || !!p.error).toBe(true)
      }
    }
  }, 60_000)

  it('reads only what a read asks for, inside the file it’s of', async () => {
    const b = await Bundle.open(bundle(unityFs([['a', Buffer.from('0123456789')], ['b', Buffer.from('abcdefghij')]], 2, 7)))
    expect((await b.read(b.files[1]!, 2, 5)).toString()).toBe('cdefg')
    await expect(b.read(b.files[0]!, 5, 6)).rejects.toThrow(/outside/)
    await expect(b.read(b.files[0]!, -1, 2)).rejects.toThrow(/outside/)
    expect(b.named('archive:/x/B')?.path).toBe('b')
  })
})
