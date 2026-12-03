// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview } from '@shared/types'
import { MissingTool, runDevTool, ToolBlocked } from './studio/devtools'
import { walk } from './studio/snapshots'

/**
 * Unity asset bundles: a model with its materials and textures (or any of a game's assets) in one
 * file, often with no extension at all (MiSide's outfit mods). Read with AssetStudioModCLI, which
 * lists a bundle's assets and exports them: textures as PNG, a model with its textures as FBX.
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

interface UnityAsset { name: string; type: string; pathId: string }

/** Where each kind of asset shows in the list, and the file it becomes (for its icon). */
const SHOWN_AS: Record<string, [string, string]> = {
  Animator: ['Models', 'model'], Mesh: ['Meshes', 'mesh'], Texture2D: ['Textures', 'png'], Texture2DArray: ['Textures', 'png'],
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

/** The bundle's assets as list entries (Textures/Body.png…), each tied to its asset. */
async function assetsOf(file: string, scratch: string): Promise<Map<string, UnityAsset>> {
  const key = stamp(file)
  const have = listings.get(key)
  if (have) return have
  const out = join(scratch, `list-${idOf(key)}`)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  try {
    const log = await runDevTool('assetstudio', [file, '-m', 'info', '--export-asset-list', 'xml', '-o', out], dirname(file), 3 * 60_000)
    const xml = join(out, 'assets.xml')
    if (!existsSync(xml)) throw new Error(lastLines(log) || 'It listed nothing.')
    const map = new Map<string, UnityAsset>()
    for (const a of parseAssetList(readFileSync(xml, 'utf8'))) {
      const [folder, ext] = SHOWN_AS[a.type] ?? ['Other', a.type.toLowerCase()]
      const base = `${folder}/${a.name.replace(/[\\/]/g, '_') || `(unnamed ${a.pathId})`}`
      let path = `${base}.${ext}`
      for (let n = 2; map.has(path); n++) path = `${base} (${n}).${ext}`
      map.set(path, a)
    }
    listings.set(key, map)
    return map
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
    if (e instanceof MissingTool) return { entries: [], missing: e.tool }
    if (e instanceof ToolBlocked) return { entries: [], error: e.message }
    return { entries: [], error: `AssetStudio couldn’t read this bundle: ${(e as Error).message.replace(/^AssetStudioModCLI failed: /, '').slice(0, 400)}` }
  }
}

/**
 * One asset of the bundle, exported. A model (a mesh, or the object it's part of) comes out as
 * FBX with its textures beside it, all the bundle's objects at once (it's one outfit, usually);
 * anything else on its own.
 */
export async function previewUnity(file: string, entry: string, scratch: string): Promise<AssetPreview> {
  try {
    const asset = (await assetsOf(file, scratch)).get(entry)
    if (!asset) return { files: [], error: 'That isn’t in the bundle any more.' }
    const key = stamp(file)
    if (asset.type === 'Mesh' || asset.type === 'Animator') {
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
      if (asset.type === 'Animator') return { files: [], error: 'AssetStudio found no model to export in this bundle.' }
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
  } catch (e) {
    if (e instanceof MissingTool) return { files: [], missing: e.tool }
    return { files: [], error: (e as Error).message.slice(0, 500) }
  }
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
