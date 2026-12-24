// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview } from '@shared/types'
import { writeGlb } from './gltf'
import { previewName } from './previewName'
import { MissingTool, runDevTool, ToolBlocked } from './studio/devtools'
import { walk } from './studio/snapshots'
import { UnityError } from './unity/bundle'
import { asJson, textOf, UnityBundle } from './unity/scene'
import { fields, type UnityObject } from './unity/serialized'
import { textureDds } from './unity/texture'

/**
 * Unity asset bundles: a model with its materials and textures (or any of a game's assets) in one
 * file, often with no extension at all (MiSide's outfit mods). Himo reads them itself (unity/):
 * textures as .dds, meshes and whole models as glTF with their materials' main textures. What it
 * can't read (older bundles, Crunch textures, sounds…) goes to AssetStudioModCLI, when it's there:
 * it isn't signed, so Windows 11 may block it, and Himo only installs it on Windows.
 */

/** Unity's bundle formats start with their name. */
const SIGNATURES = ['UnityFS\0', 'UnityWeb', 'UnityRaw', 'UnityArc']
/** Names a bundle goes by: none at all, or one of these. */
const BUNDLE_NAME = /(^|\/)[^/.]+$|\.(bundle|unity3d|assetbundle|assets|ab|bytes|dat|pack)$/i

export function isUnityBundle(file: string, path = file): boolean {
  if (!BUNDLE_NAME.test(path.replace(/\\/g, '/'))) return false
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const head = Buffer.alloc(8)
    if (readSync(fd, head, 0, 8, 0) < 8) return false
    const text = head.toString('latin1')
    return SIGNATURES.some((s) => text.startsWith(s))
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** `n`: its place in Himo's own list of the bundle (none when AssetStudio made the list). */
interface UnityAsset { name: string; type: string; pathId: string; n?: number }

/** Where each kind of asset shows in the list, and the file it becomes (for its icon). */
const SHOWN_AS: Record<string, [string, string]> = {
  Model: ['Models', 'model'], Animator: ['Models', 'model'], Mesh: ['Meshes', 'mesh'], Texture2D: ['Textures', 'png'], Texture2DArray: ['Textures', 'png'],
  Sprite: ['Sprites', 'png'], Material: ['Materials', 'mat'], AudioClip: ['Sounds', 'wav'], VideoClip: ['Videos', 'mp4'],
  TextAsset: ['Text', 'txt'], Font: ['Fonts', 'ttf'], Shader: ['Shaders', 'shader'], MonoBehaviour: ['Data', 'json'],
  AnimationClip: ['Animations', 'anim'],
}
/** AssetStudioModCLI's -t name for exporting one asset of a type. */
const EXPORT_TYPE: Record<string, string> = {
  Texture2D: 'tex2d', Texture2DArray: 'tex2darray', Sprite: 'sprite', AudioClip: 'audio', VideoClip: 'video',
  TextAsset: 'textasset', Font: 'font', Shader: 'shader', MonoBehaviour: 'monobehaviour', Mesh: 'mesh',
}

const listings = new Map<string, Map<string, UnityAsset>>()
const stamp = (file: string): string => { const st = statSync(file); return [file, st.size, st.mtimeMs].join('|') }
const idOf = (...parts: string[]): string => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24)

/** The bundle's assets as list entries (Textures/Body.dds…), each tied to its asset. */
async function assetsOf(file: string, scratch: string): Promise<Map<string, UnityAsset>> {
  const key = stamp(file)
  const have = listings.get(key)
  if (have) return have
  let assets: UnityAsset[]
  try {
    assets = (await (await opened(file, key)).assets()).map(({ name, type, pathId }, n) => ({ name, type, pathId, n }))
  } catch (own) {
    try { assets = await studioAssets(file, key, scratch) } catch (e) { throw new NeitherReads(reason(own), e) }
  }
  const map = new Map<string, UnityAsset>()
  const used = new Map<string, number>()
  for (const a of assets) {
    const [folder, ext] = SHOWN_AS[a.type] ?? ['Other', a.type.toLowerCase()]
    const base = `${folder}/${a.name.replace(/[\\/]/g, '_') || `(unnamed ${a.pathId})`}`
    let path = `${base}.${ext}`
    let n = used.get(path) ?? 1
    const first = path
    while (map.has(path)) path = `${base} (${++n}).${ext}`
    used.set(first, n)
    map.set(path, a)
  }
  if (listings.size > 32) listings.clear()
  listings.set(key, map)
  return map
}

/** Neither Himo nor AssetStudio could: why Himo couldn't, and what became of AssetStudio. */
class NeitherReads extends Error {
  constructor(readonly own: string, readonly studio: unknown) { super(own) }
}

/** Why Himo's own reader gave up, for the user. (Anything but its own words is a damaged file.) */
const reason = (e: unknown): string => (e instanceof UnityError ? e.message : 'Something in the bundle isn’t as Unity writes it: it may be damaged.')

/** What to say when AssetStudio didn't do it either. */
function neither(own: string, e: unknown): { missing?: 'assetstudio'; error: string } {
  if (e instanceof MissingTool) return { missing: 'assetstudio', error: own }
  if (e instanceof ToolBlocked) return { error: `${own} AssetStudioModCLI might, but it can’t run here. ${e.message}` }
  return { error: `${own} AssetStudio couldn’t either: ${(e as Error).message.replace(/^AssetStudioModCLI failed: /, '').slice(0, 400)}` }
}

// The last bundle read, kept a little while: looking at one asset after another in it, what's
// already unpacked is there (a big LZMA one takes seconds).
let last: { key: string; bundle: Promise<UnityBundle>; timer: NodeJS.Timeout } | undefined
function opened(file: string, key: string): Promise<UnityBundle> {
  if (last?.key !== key) {
    if (last) clearTimeout(last.timer)
    last = { key, bundle: UnityBundle.open(file), timer: setTimeout(() => {}, 0) }
  }
  const mine = last
  // One that failed isn't kept: asked again (Try Again), it's read again.
  mine.bundle.catch(() => { if (last === mine) { clearTimeout(mine.timer); last = undefined } })
  clearTimeout(mine.timer)
  mine.timer = setTimeout(() => { if (last === mine) last = undefined }, 90_000)
  mine.timer.unref()
  return mine.bundle
}

async function studioAssets(file: string, key: string, scratch: string): Promise<UnityAsset[]> {
  const out = join(scratch, `list-${idOf(key)}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  try {
    const log = await runDevTool('assetstudio', [file, '-m', 'info', '--export-asset-list', 'xml', '-o', out], dirname(file), 3 * 60_000)
    const xml = join(out, 'assets.xml')
    if (!existsSync(xml)) throw new Error(lastLines(log) || 'It listed nothing.')
    return parseAssetList(readFileSync(xml, 'utf8'))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

/** AssetStudio's assets.xml: an <Asset> with <Name>, <Type> and <PathID> for each. */
export function parseAssetList(xml: string): UnityAsset[] {
  const text = (block: string, tag: string): string => decode(block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1] ?? '').trim()
  const out: UnityAsset[] = []
  for (const m of xml.matchAll(/<Asset>([\s\S]*?)<\/Asset>/g)) {
    const block = m[1]!
    const type = text(block, 'Type')
    const pathId = text(block, 'PathID')
    if (type && /^-?\d+$/.test(pathId)) out.push({ name: text(block, 'Name'), type, pathId })
  }
  return out
}

function decode(s: string): string {
  return s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (_, e: string) =>
    e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : e === 'amp' ? '&'
      : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))))
}

const lastLines = (log: string): string => log.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\[?(info|debug)/i.test(l)).slice(-3).join(' ').slice(0, 300)

export async function listUnity(file: string, scratch: string): Promise<ArchiveListing> {
  try {
    return { entries: [...(await assetsOf(file, scratch)).keys()] }
  } catch (e) {
    return { entries: [], ...(e instanceof NeitherReads ? neither(e.own, e.studio) : { error: reason(e) }) }
  }
}

/** One asset of the bundle as something to show: by Himo itself, or else by AssetStudio. */
export async function previewUnity(file: string, entry: string, scratch: string): Promise<AssetPreview> {
  let asset: UnityAsset | undefined
  try { asset = (await assetsOf(file, scratch)).get(entry) } catch (e) {
    return { files: [], ...(e instanceof NeitherReads ? neither(e.own, e.studio) : { error: reason(e) }) }
  }
  if (!asset) return { files: [], error: 'That isn’t in the bundle any more.' }
  // AssetStudio's list: it's the one that can read this bundle.
  if (asset.n === undefined) {
    try { return await previewStudio(file, asset, scratch) } catch (e) { return { files: [], ...(e instanceof MissingTool ? { missing: e.tool } : { error: (e as Error).message.slice(0, 500) }) } }
  }
  // AssetStudio cuts a sprite out of its picture, which Himo doesn't: that first, where it's installed.
  if (asset.type === 'Sprite') {
    try { const cut = await previewStudio(file, asset, scratch); if (cut.files.length) return cut } catch { /* the whole picture, then */ }
  }
  try {
    return await previewOwn(file, asset, scratch)
  } catch (own) {
    if (!STUDIO_SHOWS.has(asset.type)) return { files: [], error: reason(own) }
    try {
      const made = await previewStudio(file, asset, scratch)
      return made.files.length ? made : { files: [], error: `${reason(own)} ${made.error ?? ''}`.trim() }
    } catch (e) {
      return { files: [], ...neither(reason(own), e) }
    }
  }
}

/** Read by Himo, into the preview cache. */
async function previewOwn(file: string, asset: UnityAsset, scratch: string): Promise<AssetPreview> {
  const key = stamp(file)
  const id = idOf('unity-own1', key, String(asset.n), asset.pathId)
  const out = join(scratch, id)
  // Written last, so a preview cut short (Himo closed meanwhile) isn't taken for a whole one.
  const saved = join(out, 'preview.json')
  if (existsSync(saved)) return { id, ...(JSON.parse(readFileSync(saved, 'utf8')) as Omit<AssetPreview, 'id'>) }
  const unity = await opened(file, key)
  const found = (await unity.assets())[asset.n!]
  if (!found?.object) throw new UnityError('That isn’t in the bundle any more.')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  try {
    const made = await make(unity, { ...found, object: found.object }, out)
    writeFileSync(saved, JSON.stringify(made))
    return { id, ...made }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    throw e
  }
}

async function make(unity: UnityBundle, asset: { name: string; type: string; pathId: string; object: UnityObject }, out: string): Promise<AssetPreview> {
  const one = (ext: string, data: Buffer | string): AssetPreview => {
    const name = previewName(asset.name, ext)
    writeFileSync(join(out, name), data)
    return { files: [name] }
  }
  switch (asset.type) {
    case 'Texture2D': return one('dds', await textureDds(unity.bundle, await unity.read(asset.object)))
    case 'TextAsset': return one('txt', textOf(await unity.read(asset.object)))
    case 'MonoBehaviour': return one('json', asJson(await unity.read(asset.object)))
    case 'Sprite': {
      const texture = unity.follow(fields((await unity.read(asset.object)).m_RD).texture, asset.object.file)
      if (texture?.classId !== 28) throw new UnityError('This sprite’s picture isn’t in this bundle (or it’s in a sprite atlas, which Himo doesn’t read by itself).')
      return { ...one('dds', await textureDds(unity.bundle, await unity.read(texture))), note: 'This is the whole picture the sprite is cut from.' }
    }
    case 'Mesh': case 'Model': break
    default: throw new UnityError(`Himo doesn’t read this kind of asset (${asset.type}) by itself.`)
  }
  // Each material once, by a name of its own, with its main texture beside the model.
  const materials = new Map<string, { color?: string }>()
  const worn = new Map<UnityObject | undefined, string>()
  const pictures = new Map<UnityObject, string | undefined>()
  const names = new Set<string>()
  let room = MAX_TEXTURES
  const picture = async (o: UnityObject): Promise<string | undefined> => {
    if (pictures.has(o)) return pictures.get(o)
    let made: string | undefined
    try {
      const texture = await unity.read(o)
      const dds = room > 0 ? await textureDds(unity.bundle, texture) : undefined
      if (dds && (room -= dds.length) >= 0) {
        made = `tex/${previewName(typeof texture.m_Name === 'string' ? texture.m_Name : '', 'dds', names)}`
        mkdirSync(join(out, 'tex'), { recursive: true })
        writeFileSync(join(out, made), dds)
      }
    } catch { /* one Himo can't read: the model shows plain there */ }
    pictures.set(o, made)
    return made
  }
  const pieces = await unity.pieces(asset, async (m) => {
    const have = worn.get(m)
    if (have !== undefined) return have
    let name = 'No material'
    let color: string | undefined
    if (m?.classId === 21) {
      try {
        const raw = await unity.read(m)
        name = (typeof raw.m_Name === 'string' && raw.m_Name) || 'Material'
        const main = await unity.mainTexture(m)
        if (main) color = await picture(main)
      } catch { /* plain */ }
    }
    // Names are how the viewer finds them (any case), so no two alike.
    const taken = new Set([...worn.values()].map((x) => x.toLowerCase()))
    const base = name
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} (${n})`
    worn.set(m, name)
    if (color) materials.set(name, { color })
    return name
  })
  writeFileSync(join(out, 'model.glb'), writeGlb(pieces))
  return { files: ['model.glb', ...[...pictures.values()].filter((f) => f !== undefined)], materials: Object.fromEntries(materials) }
}

/** A model's textures together, uncompressed ones being big: past this it's plain where they'd go. */
const MAX_TEXTURES = 512 << 20
/** The kinds of asset AssetStudio may show when Himo can't. */
const STUDIO_SHOWS = new Set([...Object.keys(EXPORT_TYPE), 'Model', 'Animator'])

/**
 * One asset, exported by AssetStudio. A model (a mesh, or the object it's part of) comes out as
 * FBX with its textures beside it, all the bundle's objects at once (it's one outfit, usually);
 * anything else on its own.
 */
async function previewStudio(file: string, asset: UnityAsset, scratch: string): Promise<AssetPreview> {
  const key = stamp(file)
  if (asset.type === 'Mesh' || asset.type === 'Animator' || asset.type === 'Model') {
    const id = idOf('unity-objects', key)
    const out = join(scratch, id)
    let models = fbxIn(out)
    if (!models.length) {
      rmSync(out, { recursive: true, force: true })
      mkdirSync(out, { recursive: true })
      await runDevTool('assetstudio', [file, '-m', 'splitObjects', '-o', out], dirname(file), 5 * 60_000)
      models = fbxIn(out)
    }
    const model = pickModel(models, asset.name)
    if (model) {
      const folder = model.includes('/') ? model.slice(0, model.lastIndexOf('/') + 1) : ''
      return { id, files: [model, ...walk(out).filter((f) => f !== model && f.startsWith(folder) && /\.(png|jpe?g|tga)$/i.test(f))] }
    }
    rmSync(out, { recursive: true, force: true })
    if (asset.type !== 'Mesh') return { files: [], error: 'AssetStudio found no model to export in this bundle.' }
  }
  const type = EXPORT_TYPE[asset.type]
  if (!type) return { files: [], error: `Himo can’t show a Unity ${asset.type} yet.` }
  const id = idOf('unity', key, asset.pathId)
  const out = join(scratch, id)
  const ready = (): string[] => walk(out).sort((a, b) => rank(a, asset.name) - rank(b, asset.name))
  if (!ready().length) {
    rmSync(out, { recursive: true, force: true })
    mkdirSync(out, { recursive: true })
    const log = await runDevTool('assetstudio', [file, '-t', type, '--filter-by-pathid', asset.pathId, '-o', out], dirname(file), 3 * 60_000)
    if (!ready().length) {
      rmSync(out, { recursive: true, force: true })
      return { files: [], error: `AssetStudio didn’t export it.${lastLines(log) ? ` It said: ${lastLines(log)}` : ''}` }
    }
  }
  return { id, files: ready() }
}

const fbxIn = (out: string): string[] => (existsSync(out) ? walk(out).filter((f) => /\.fbx$/i.test(f)) : [])

/** The exported model a mesh belongs to: named like it, else the only (or first) one. */
export function pickModel(models: string[], name: string): string | undefined {
  const base = (f: string): string => f.split('/').pop()!.replace(/\.fbx$/i, '').replace(/ \(\d+\)$/, '').toLowerCase()
  const n = name.toLowerCase()
  return models.find((m) => base(m) === n) ?? models.find((m) => m.toLowerCase().includes(n) || n.includes(base(m))) ?? models[0]
}

/** The asset's own file first (filtering by PathID can match others whose ids contain it). */
function rank(f: string, name: string): number {
  const base = f.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase()
  return base === name.toLowerCase() ? 0 : base.startsWith(name.toLowerCase()) ? 1 : 2
}
