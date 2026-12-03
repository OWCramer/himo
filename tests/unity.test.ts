import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isUnityBundle, parseAssetList, pickModel } from '../src/main/unity'
import { assetKind } from '../src/renderer/src/lib/assets'

describe('Unity bundles', () => {
  it('knows a bundle by what it starts with, whatever its name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'himo-unity-'))
    const head = Buffer.concat([Buffer.from('UnityFS\0\0\0\0\x085.x.x\x002021.3.35f1\0', 'latin1'), Buffer.alloc(64)])
    writeFileSync(join(dir, 'bfufu'), head)
    writeFileSync(join(dir, 'outfit.bundle'), head)
    writeFileSync(join(dir, 'readme'), 'Just some text, not a bundle at all.')
    writeFileSync(join(dir, 'model.png'), head)
    expect(isUnityBundle(join(dir, 'bfufu'))).toBe(true)
    expect(isUnityBundle(join(dir, 'outfit.bundle'))).toBe(true)
    expect(isUnityBundle(join(dir, 'readme'))).toBe(false)
    expect(isUnityBundle(join(dir, 'model.png'))).toBe(false) // a picture is a picture
  })
  it('reads AssetStudio’s asset list', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Assets filename="assets.xml" createdAt="2026-12-03T00:00:00">
  <Asset><Name>Mita &amp; Fufu</Name><Container>assets/fufu.prefab</Container><Type id="137">Mesh</Type><PathID>-4211</PathID><Source>bfufu</Source><TreeNode></TreeNode><Size>123</Size></Asset>
  <Asset><Name>Body_D</Name><Container /><Type id="28">Texture2D</Type><PathID>98</PathID><Source>bfufu</Source><TreeNode /><Size>4</Size></Asset>
</Assets>`
    expect(parseAssetList(xml)).toEqual([{ name: 'Mita & Fufu', type: 'Mesh', pathId: '-4211' }, { name: 'Body_D', type: 'Texture2D', pathId: '98' }])
  })
  it('finds the model a mesh belongs to', () => {
    const models = ['Fufu/Fufu.fbx', 'Hat/Hat.fbx']
    expect(pickModel(models, 'Hat')).toBe('Hat/Hat.fbx')
    expect(pickModel(models, 'Fufu_Body')).toBe('Fufu/Fufu.fbx')
    expect(pickModel(models, 'Something')).toBe('Fufu/Fufu.fbx')
    expect(pickModel([], 'x')).toBeUndefined()
  })
  it('sorts a bundle’s list into kinds', () => {
    expect(assetKind('Meshes/Body.mesh')).toBe('mesh')
    expect(assetKind('Models/Fufu.model')).toBe('mesh')
    expect(assetKind('Textures/Body_D.png')).toBe('texture')
    expect(assetKind('Materials/Skin.mat')).toBe('material')
    expect(assetKind('Sounds/Hi.wav')).toBe('sound')
  })
})
