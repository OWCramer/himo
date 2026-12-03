import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// CUE4Parse's property dump of the mesh: which material is in which slot.
vi.mock('../src/main/studio/devtools', () => ({
  MissingTool: class extends Error {},
  runDevToolOutput: vi.fn(),
  runDevTool: vi.fn(async (_id: string, args: string[]) => {
    const out = args[args.indexOf('-o') + 1]!
    mkdirSync(join(out, 'Pal'), { recursive: true })
    writeFileSync(join(out, 'Pal', 'SK_Outfit.json'), JSON.stringify([{ Type: 'SkeletalMesh', SkeletalMaterials: [
      { MaterialSlotName: 'Body', MaterialInterface: { ObjectName: "MaterialInstanceConstant'MI_Body'", ObjectPath: '/Game/Pal/Model/MI_Body.0' } },
    ] }]))
    return ''
  }),
}))

describe('mesh materials', () => {
  it('puts each material’s colour and normal pictures on its slot', async () => {
    const { meshMaterials } = await import('../src/main/inspect')
    const out = mkdtempSync(join(tmpdir(), 'himo-mat-'))
    const dir = join(out, 'Pal', 'Model')
    mkdirSync(dir, { recursive: true })
    for (const t of ['t00', 'T_Body_N', 'T_Body_M']) writeFileSync(join(dir, `${t}.png`), '')
    writeFileSync(join(dir, 'MI_Body.json'), JSON.stringify({ Textures: { MainTex: '/Game/Pal/Model/t00.t00', NormalMap: '/Game/Pal/Model/T_Body_N.T_Body_N', Mask: '/Game/Pal/Model/T_Body_M.T_Body_M' } }))
    const m = await meshMaterials(out, ['-i', 'x'], 'Pal/SK_Outfit.uasset', join(out, 'x.pak'))
    expect(m?.Body).toEqual({ color: 'Pal/Model/t00.png', normal: 'Pal/Model/T_Body_N.png' })
    expect(m?.['*']).toEqual(m?.Body)
  })
})

describe('mesh materials without readable material files', () => {
  it('puts the one colour picture on the whole model, and no normal maps', async () => {
    const { meshMaterials } = await import('../src/main/inspect')
    const out = mkdtempSync(join(tmpdir(), 'himo-mat-'))
    const dir = join(out, 'Pal', 'Model')
    mkdirSync(dir, { recursive: true })
    for (const t of ['t00', 'T_Other_M02_M', 'T_Other_M02_N']) writeFileSync(join(dir, `${t}.png`), '')
    writeFileSync(join(dir, 'MI_Outfit_M01.json'), '{}')
    const m = await meshMaterials(out, ['-i', 'x'], 'Pal/SK_Outfit.uasset', join(out, 'x.pak'))
    expect(m).toEqual({ '*': { color: 'Pal/Model/t00.png' } })
  })
})
