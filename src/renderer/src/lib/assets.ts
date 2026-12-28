/**
 * What the files in an Unreal .pak probably are. A cooked asset is a .uasset with its .uexp
 * (and .ubulk for big data): one asset, listed once. Its kind comes from Unreal's naming habits
 * (SK_ for a skeletal mesh, T_ for a texture…) and its folder, so it's a good guess, not a reading.
 */
export type AssetKind = 'mesh' | 'texture' | 'material' | 'animation' | 'sound' | 'blueprint' | 'data' | 'other'

export interface PakAsset { path: string; kind: AssetKind; parts: string[] }

export const KIND_LABELS: Record<AssetKind, [string, string]> = {
  mesh: ['mesh', 'meshes'], texture: ['texture', 'textures'], material: ['material', 'materials'], animation: ['animation', 'animations'],
  sound: ['sound', 'sounds'], blueprint: ['blueprint', 'blueprints'], data: ['data file', 'data files'], other: ['other file', 'other files'],
}

const PARTS = /\.(uasset|uexp|ubulk|uptnl|umap)$/i

export function assetKind(path: string): AssetKind {
  const name = path.split('/').pop()!.replace(PARTS, '')
  const dirs = `/${path.toLowerCase()}`
  if (/\.(wem|bnk|wav|ogg|opus|mp3|flac)$/i.test(path)) return 'sound'
  if (/\.(ini|json|txt|csv|xml|locres|uplugin|rpy|rpym|yaml|yml|ks|tjs)$/i.test(path)) return 'data'
  if (/\.(webp|gif|xbm)$/i.test(path)) return 'texture'
  if (/\.(png|jpe?g|tga|dds|bmp|tlg)$/i.test(path)) return 'texture'
  if (/\.(fbx|obj|gltf|glb|mesh|model)$/i.test(path)) return 'mesh'
  // A Unity bundle's assets, as Himo names them in its list.
  if (/\.(mat|mi|mt|remt)$/i.test(path)) return 'material'
  // Cyberpunk's: entities and appearances (what makes up a character or item).
  if (/\.(ent|app)$/i.test(path)) return 'blueprint'
  if (/\.(anim|anims)$/i.test(path)) return 'animation'
  if (!PARTS.test(path)) return 'other'
  if (/^(SKM?|SM|SK_?Mesh|Mesh)_/i.test(name)) return 'mesh'
  if (/^(T|TX|Tex)_/i.test(name) || /_(D|N|ORM|BC|Normal|Albedo|Diffuse|Mask|Emissive|Roughness)$/i.test(name)) return 'texture'
  if (/^(M|MI|MIC|MM|MF|Mat)_/i.test(name)) return 'material'
  if (/^(A|AS|AM|Anim|BS|ABP)_/i.test(name)) return 'animation'
  if (/^(SC|SW|S|Snd|Sound|MS)_/i.test(name)) return 'sound'
  if (/^(BP|WBP|W|GA|GE|B)_/i.test(name)) return 'blueprint'
  if (/^(DT|DA|CT|CU)_/i.test(name)) return 'data'
  if (/\/(meshes|mesh|models?|skeletalmesh|staticmesh)\//.test(dirs)) return 'mesh'
  if (/\/(textures?|tex)\//.test(dirs)) return 'texture'
  if (/\/(materials?|mats?)\//.test(dirs)) return 'material'
  if (/\/(anims?|animations?)\//.test(dirs)) return 'animation'
  if (/\/(sounds?|audio|sfx|music|wwiseaudio)\//.test(dirs)) return 'sound'
  if (/\/(blueprints?|ui|widgets?)\//.test(dirs)) return 'blueprint'
  return 'other'
}

/** A .pak's listing as assets: a .uasset's other parts folded into it, sorted by kind and path. */
export function pakAssets(entries: string[]): PakAsset[] {
  const byBase = new Map<string, PakAsset>()
  for (const e of entries) {
    const base = PARTS.test(e) ? e.replace(PARTS, '') : e
    const have = byBase.get(base)
    if (have) { have.parts.push(e); if (/\.(uasset|umap)$/i.test(e)) have.path = e }
    else byBase.set(base, { path: e, kind: assetKind(e), parts: [e] })
  }
  const order = Object.keys(KIND_LABELS)
  return [...byBase.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.path.localeCompare(b.path))
}

/** "3 meshes · 12 textures". */
export function assetSummary(assets: PakAsset[]): string {
  const counts = new Map<AssetKind, number>()
  for (const a of assets) counts.set(a.kind, (counts.get(a.kind) ?? 0) + 1)
  return [...counts.entries()].map(([k, n]) => `${n} ${KIND_LABELS[k][n === 1 ? 0 : 1]}`).join(' · ')
}

/** The mod's files as they are now, in short: different after any change to one, so what was read before it isn't shown after. */
export function filesVersion(files: Array<{ path: string; size: number; changed?: number }>): string {
  let h = 5381
  for (const f of files) { const s = `${f.path}|${f.size}|${f.changed ?? 0}`; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0 }
  return `${files.length}-${h.toString(36)}`
}
