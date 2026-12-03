import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { parseDds } from '../src/renderer/src/lib/dds'
import { previewKind, studioUrl } from '../src/renderer/src/lib/preview'

/** A DDS header (and DX10 header) for a width×height picture, followed by `body`. */
function dds(width: number, height: number, opts: { fourCC?: string; dxgi?: number; bgra?: boolean }, body: Uint8Array): ArrayBuffer {
  const extra = opts.dxgi !== undefined ? 20 : 0
  const buf = new ArrayBuffer(128 + extra + body.length)
  const h = new Int32Array(buf, 0, 32)
  h[0] = 0x20534444
  h[1] = 124
  h[3] = height
  h[4] = width
  if (opts.fourCC) {
    h[20] = 0x4
    const c = opts.fourCC
    h[21] = c.charCodeAt(0) | (c.charCodeAt(1) << 8) | (c.charCodeAt(2) << 16) | (c.charCodeAt(3) << 24)
  } else {
    h[20] = 0x41
    h[22] = 32
    h[23] = opts.bgra ? 0xff0000 : 0xff
  }
  if (extra) new Uint32Array(buf, 128, 5)[0] = opts.dxgi!
  new Uint8Array(buf, 128 + extra).set(body)
  return buf
}

describe('texture previews', () => {
  it('reads BC7, DXT1 and uncompressed DDS files', () => {
    const bc7 = parseDds(dds(8, 4, { fourCC: 'DX10', dxgi: 98 }, new Uint8Array(32)))
    expect(bc7).toMatchObject({ width: 8, height: 4, format: THREE.RGBA_BPTC_Format, block: 16, label: 'BC7' })
    expect(bc7.data.length).toBe(32)
    const dxt1 = parseDds(dds(4, 4, { fourCC: 'DXT1' }, new Uint8Array(8)))
    expect(dxt1).toMatchObject({ format: THREE.RGBA_S3TC_DXT1_Format, block: 8 })
    const bgra = parseDds(dds(1, 1, { bgra: true }, new Uint8Array([1, 2, 3, 4])))
    expect([...bgra.data]).toEqual([3, 2, 1, 4])
    expect(() => parseDds(new ArrayBuffer(128))).toThrow(/not a DDS/)
    expect(() => parseDds(dds(4, 4, { fourCC: 'DX10', dxgi: 1 }, new Uint8Array(16)))).toThrow(/DXGI format 1/)
  })

  it('picks a viewer by file type and builds preview links', () => {
    expect(['a.PNG', 'b.dds', 'c.glb', 'd.ogg', 'e.esp'].map(previewKind)).toEqual(['image', 'texture', 'model', 'audio', null])
    expect(studioUrl('abc123abc123', 't1-b', 'Data/My File #1.png')).toBe('himo-studio://abc123abc123/t1-b/Data/My%20File%20%231.png')
  })
})

describe('looking inside a .pak', () => {
  it('folds an asset’s parts together and guesses its kind', async () => {
    const { pakAssets, assetSummary } = await import('../src/renderer/src/lib/assets')
    const assets = pakAssets([
      'Game/Characters/Hero/Outfit/SK_Hero_Dress.uasset', 'Game/Characters/Hero/Outfit/SK_Hero_Dress.uexp',
      'Game/Characters/Hero/Outfit/Textures/T_Dress_D.uasset', 'Game/Characters/Hero/Outfit/Textures/T_Dress_D.uexp', 'Game/Characters/Hero/Outfit/Textures/T_Dress_D.ubulk',
      'Game/Characters/Hero/Outfit/Textures/Dress_N.uasset',
      'Game/Characters/Hero/Outfit/MI_Dress.uasset',
      'Game/WwiseAudio/Media/12345.wem',
      'Game/Characters/Hero/Outfit/Thing.uasset',
    ])
    expect(assets.map((a) => [a.path.split('/').pop(), a.kind, a.parts.length])).toEqual([
      ['SK_Hero_Dress.uasset', 'mesh', 2],
      ['Dress_N.uasset', 'texture', 1],
      ['T_Dress_D.uasset', 'texture', 3],
      ['MI_Dress.uasset', 'material', 1],
      ['12345.wem', 'sound', 1],
      ['Thing.uasset', 'other', 1],
    ])
    expect(assetSummary(assets)).toBe('1 mesh · 2 textures · 1 material · 1 sound · 1 other file')
  })

  it('reads the paths out of repak’s and retoc’s listings, and keeps mod files inside the mod', async () => {
    const { archiveEntries } = await import('../src/main/inspect')
    expect(archiveEntries('../../../Game/Content/A.uasset\r\nGame/Content/A.uexp\n\n')).toEqual(['Game/Content/A.uasset', 'Game/Content/A.uexp'])
    expect(archiveEntries('  12  0x00ab  Game\\Content\\B.uasset')).toEqual(['Game/Content/B.uasset'])
    // retoc list --path: container, chunk id, type, then the path ("-" for chunks without one).
    expect(archiveEntries('z-300_BunnyGirls_P             0a1b2c3d4e5f60718293a4b5 ExportBundleData     ../../../ScarletNexus/Content/Character/Bunny.uasset\nz-300_BunnyGirls_P             ffeeddccbbaa998877665544 ContainerHeader      -\n')).toEqual(['ScarletNexus/Content/Character/Bunny.uasset'])
  })
})

describe('showing a mod’s assets', () => {
  it('only serves what it made, and needs its tool', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { paths } = await import('../src/main/store')
    paths.data = mkdtempSync(join(tmpdir(), 'himo-inspect-'))
    const { exportFilePath, ENGINES } = await import('../src/main/inspect')
    expect(exportFilePath('../../etc', 'passwd')).toBeNull()
    expect(exportFilePath('a'.repeat(24), 'nothing.glb')).toBeNull()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(paths.data, 'inspect', 'a'.repeat(24)), { recursive: true })
    expect(() => exportFilePath('a'.repeat(24), '../../x')).toThrow()
    expect(ENGINES.test('GAME_UE4_27')).toBe(true)
    expect(ENGINES.test('GAME_UE4_27 -o C:\\')).toBe(false)
    const { devTools } = await import('../src/main/studio/devtools')
    const cue = devTools().find((t) => t.id === 'cue4parse')!
    expect(cue).toMatchObject({ installed: false, canInstall: process.platform === 'win32' && process.arch !== 'ia32' })
    expect(cue.note).toMatch(/Oodle/)
  })
})

describe('finding an asset by CUE4Parse’s name for it', () => {
  it('matches the same path, the same ending, or the same name', async () => {
    const { matchAsset } = await import('../src/main/inspect')
    const known = ['Pal/Content/Pal/Texture/PlayerSkin/T_Remielle_D.uasset', 'Pal/Content/Pal/Model/SK_Remielle.uasset', 'Other/Content/SK_Remielle.uasset']
    expect(matchAsset('Pal/Content/Pal/Model/SK_Remielle.uasset', known)).toBe('Pal/Content/Pal/Model/SK_Remielle.uasset')
    expect(matchAsset('../../../Pal/Content/Pal/Texture/PlayerSkin/T_Remielle_D.uexp', known)).toBe('Pal/Content/Pal/Texture/PlayerSkin/T_Remielle_D.uasset')
    expect(matchAsset('pal/content/pal/model/sk_remielle.uasset', known)).toBe('Pal/Content/Pal/Model/SK_Remielle.uasset')
    expect(matchAsset('Game/Characters/Missing.uasset', known)).toBeUndefined()
  })
})

describe('Unreal version from a game executable', () => {
  it('finds the engine build in the file, ASCII or UTF-16', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { engineIn } = await import('../src/main/inspect')
    const dir = mkdtempSync(join(tmpdir(), 'himo-exe-'))
    const pad = Buffer.alloc(3000, 0x90)
    writeFileSync(join(dir, 'a.exe'), Buffer.concat([pad, Buffer.from('++UE4+Release-4.25-CL-0', 'latin1'), pad]))
    writeFileSync(join(dir, 'b.exe'), Buffer.concat([pad, Buffer.from('x'), Buffer.from('++UE5+Release-5.1', 'utf16le'), pad]))
    writeFileSync(join(dir, 'c.exe'), Buffer.concat([pad, Buffer.from('++UE4+Release-4.18', 'latin1')]))
    writeFileSync(join(dir, 'd.exe'), pad)
    expect(engineIn(join(dir, 'a.exe'))).toBe('GAME_UE4_25')
    expect(engineIn(join(dir, 'b.exe'))).toBe('GAME_UE5_1')
    expect(engineIn(join(dir, 'c.exe'))).toBe('GAME_UE4_LATEST')
    expect(engineIn(join(dir, 'd.exe'))).toBeNull()
  })
})

describe('Cyberpunk .archive listings', () => {
  it('takes WolvenKit’s paths and unnamed hashes, not its log lines', async () => {
    const { redEntries } = await import('../src/main/redengine')
    const out = '[12:00:01 INF] Loading hashes...\nbase\\characters\\garment\\player_equipment\\torso\\t1_001_shirt.mesh\nbase\\characters\\garment\\textures\\shirt_d01.xbm\n1234567890123456789\n\nFinished in 0.4s\n'
    expect(redEntries(out)).toEqual(['base/characters/garment/player_equipment/torso/t1_001_shirt.mesh', 'base/characters/garment/textures/shirt_d01.xbm', '1234567890123456789'])
  })
})
