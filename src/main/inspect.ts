// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ArchiveListing, AssetPreview, StudioFile } from '@shared/types'
import { folderOf, localGame } from './games'
import { MissingTool, runDevTool, runDevToolOutput } from './studio/devtools'
import { walk } from './studio/snapshots'
import { paths, settings } from './store'
import { inside } from './studio/studio'
import { readRpa, readRpaFile } from './rpa'
import { readXp3, readXp3File, xp3Encrypted } from './xp3'
import { readBgi, readBgiFile } from './bgi'
import { isUnityBundle, listUnity, previewUnity } from './unity'
import { cyberpunkRoot, isRedArchive, listRed, previewRed } from './redengine'
import { isBethArchive, listBeth, previewBeth } from './bethesda/preview'
import { unrealProject } from './mods/layout'

/**
 * Looking inside an installed mod without changing it: its files (pictures, models and sounds
 * open in Studio's viewers) and what an Unreal .pak or .utoc in it holds. Only the mod's own
 * files; the game's aren't read.
 */

function modRoot(gameId: string, key: string): string {
  const folder = folderOf(gameId)
  if (!folder.load().mods.some((m) => m.key === key)) throw new Error('That mod isn’t installed.')
  return folder.modDir(key)
}

export function modFiles(gameId: string, key: string): StudioFile[] {
  const root = modRoot(gameId, key)
  return folderOf(gameId).files(key).slice(0, 20_000).map((path) => {
    const full = join(root, ...path.split('/'))
    // A Unity asset bundle is an archive like a .pak, but known by what's in it (it often has no extension).
    const st = statSync(full)
    return { path, size: st.size, changed: st.mtimeMs, ...(isUnityBundle(full, path) ? { unity: true } : {}) }
  })
}

/** A file of an installed mod, for the himo-mod:// previews; null if there's no such file. */
export function modFilePath(gameId: string, key: string, path: string): string | null {
  const f = inside(modRoot(gameId, key), path)
  return existsSync(f) && statSync(f).isFile() ? f : null
}

/** What's in a .pak (repak) or .utoc (retoc) of the mod: the paths inside it. */
export async function listArchive(gameId: string, key: string, path: string): Promise<ArchiveListing> {
  const file = modFilePath(gameId, key, path)
  if (!file) throw new Error('No such file.')
  if (/\.rpa$/i.test(file)) {
    try { return { entries: readRpa(file).map((e) => e.path) } } catch (e) { return { entries: [], error: (e as Error).message } }
  }
  if (/\.xp3$/i.test(file)) {
    try {
      const entries = readXp3(file)
      return { entries: entries.map((e) => e.path), ...(xp3Encrypted(file, entries) ? { note: 'The game encrypts what’s in this archive: Himo can list its files, but not show them.' } : {}) }
    } catch (e) { return { entries: [], error: (e as Error).message } }
  }
  if (/\.arc$/i.test(file)) {
    try { return { entries: readBgi(file).map((e) => e.path) } } catch (e) { return { entries: [], error: (e as Error).message } }
  }
  if (isUnityBundle(file)) return listUnity(file, exportsDir())
  if (isRedArchive(file)) return listRed(file)
  if (isBethArchive(file)) return listBeth(file)
  if (!/\.(pak|utoc)$/i.test(file)) throw new Error('Only .pak, .utoc, .rpa, .xp3, .arc, .archive, .ba2, .bsa and Unity bundle files list their contents.')
  return listUnreal(file)
}

export async function listUnreal(file: string): Promise<ArchiveListing> {
  const utoc = /\.utoc$/i.test(file)
  try {
    // retoc lists chunks (container, id, type), with each one's file path only when asked.
    // All of what it printed (runDevTool keeps only the end, enough for an error but not for a list).
    const { stdout } = await runDevToolOutput(utoc ? 'retoc' : 'repak', utoc ? ['list', '--path', file] : ['list', file], dirname(file), 2 * 60_000)
    const entries = archiveEntries(stdout)
    // An IoStore mod's .pak is a stub the game needs to load the .utoc beside it: nothing in it.
    if (!utoc && entries.length === 0 && existsSync(file.replace(/\.pak$/i, '.utoc'))) {
      return { entries, note: 'This .pak is only a marker: the game needs it to load the .utoc beside it, which is where this mod’s files are.' }
    }
    return { entries }
  } catch (e) {
    if (e instanceof MissingTool) return { entries: [], missing: e.tool }
    const message = (e as Error).message
    return { entries: [], error: /aes|encrypt/i.test(message) ? 'This file is encrypted, so Himo can’t list what’s in it.' : message.slice(0, 500) }
  }
}

/** The paths in a tool's listing: one per line, the part that looks like a path. */
export function archiveEntries(output: string): string[] {
  const out: string[] = []
  for (const line of output.split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    const path = t.split(/\s+/).reverse().find((x) => /[/\\]|\.\w{2,10}$/.test(x))
    if (path) out.push(path.replace(/\\/g, '/').replace(/^\.\.\/\.\.\/\.\.\//, ''))
    if (out.length >= 200_000) break
  }
  return out
}

// Seeing an asset: CUE4Parse.CLI turns it into glTF (meshes) or PNG (textures), from the mod's
// .pak alone. Kept per pak, asset and settings, so looking again is instant.

const exportsDir = (): string => join(paths.data, 'inspect')
export const ENGINES = /^GAME_[A-Za-z0-9_]{2,60}$/

const previewing = new Map<string, Promise<AssetPreview>>()

/**
 * One asset as something to show. Asked twice at once (the window asks again when what it knows
 * changes), the second waits for the first: two exports into one folder would clear each other's.
 */
export function previewAsset(gameId: string, key: string, archive: string, asset: string, withGame = false): Promise<AssetPreview> {
  const opts = settings().inspect?.[gameId] ?? {}
  const id = [gameId, key, archive, asset, opts.engine ?? '', opts.mappings ?? '', opts.aes ?? '', withGame].join('|')
  const running = previewing.get(id)
  if (running) return running
  const work = (withGame || /\.utoc$/i.test(archive) ? previewWithGame(gameId, key, archive, asset) : previewOnce(gameId, key, archive, asset)).finally(() => previewing.delete(id))
  previewing.set(id, work)
  return work
}

async function previewOnce(gameId: string, key: string, archive: string, asset: string): Promise<AssetPreview> {
  const file = modFilePath(gameId, key, archive)
  if (!file) throw new Error('No such file.')
  if (/\.rpa$/i.test(file)) return previewRpaFile(file, asset)
  if (/\.xp3$/i.test(file)) return previewXp3File(file, asset)
  if (/\.arc$/i.test(file)) return previewBgiFile(file, asset)
  if (isUnityBundle(file)) return previewUnity(file, asset, exportsDir())
  if (isRedArchive(file)) return previewRed(file, asset, cyberpunkRoot(localGame(gameId).installPath), exportsDir())
  // Bethesda's: an archive's file, or a loose mesh (the mod's own path as both).
  if (isBethArchive(file) || /\.nif$/i.test(file)) return previewBeth({ mod: modRoot(gameId, key), game: localGame(gameId).installPath }, isBethArchive(file) ? file : null, isBethArchive(file) ? asset : archive, exportsDir())
  if (!/\.pak$/i.test(file)) throw new Error('Only .pak files.')
  if (!/^[^\0\r\n]{1,400}$/.test(asset) || asset.includes('..')) throw new Error('That isn’t an asset in the pak.')
  const opts = settings().inspect?.[gameId] ?? {}
  const engine = opts.engine && ENGINES.test(opts.engine) ? opts.engine : detectEngine(gameId) ?? 'GAME_UE5_LATEST'
  const mappings = (opts.mappings && /\.usmap$/i.test(opts.mappings) && existsSync(opts.mappings) ? opts.mappings : undefined) ?? gameMappings(gameId)
  const st = statSync(file)
  const id = createHash('sha256').update(['3', file, st.size, st.mtimeMs, asset, engine, mappings ?? ''].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const shown = (): string[] => walk(out).filter((f) => /\.(glb|gltf|png)$/i.test(f)).sort((a, b) => rank(a) - rank(b))
  if (existsSync(out) && shown().length) return { id, files: shown(), materials: savedMaterials(out) }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const settingsArgs = ['-g', engine, ...(mappings ? ['-m', mappings] : [])]
  try {
    // The asset by the name the tool knows it by (its paths can start differently from repak's).
    // The pak on its own first; if that finds nothing, the folder it's in (the mod's own files).
    let read = ['--pak', file, ...settingsArgs]
    // Read from repak's unpacked copy: CUE4Parse can't open this pak, with the game's files or without.
    let viaUnpack = false
    const first = await assetNames(file, read)
    let known = first.names
    let said = first.said
    // A pak CUE4Parse can't open (some tools that make paks leave out the index it looks things up
    // in, "No path hash index", though the game and repak don't need it): the folder won't open
    // either, so straight to unpacking.
    if (!known.length && !first.unopenable) {
      const inFolder = ['-i', dirname(file), ...settingsArgs]
      const again = await assetNames(file, inFolder)
      if (again.names.length) { read = inFolder; known = again.names } else said = again.said || said
    }
    if (!known.length) {
      // repak, which listed the pak, unpacks it; CUE4Parse reads the files loose, without the pak.
      const loose = await unpacked(file)
      if ('dir' in loose) {
        const fromLoose = ['-i', loose.dir, ...settingsArgs]
        const third = await assetNames(file, fromLoose)
        if (third.names.length) { read = fromLoose; known = third.names; viaUnpack = true } else said = third.said || said
      } else said = `${said} Unpacking it with repak didn’t work either: ${loose.error}`.trim()
    }
    const key = matchAsset(asset, known)
    if (!key) {
      rmSync(out, { recursive: true, force: true })
      const ioStore = existsSync(file.replace(/\.pak$/i, '.utoc'))
      return {
        files: [],
        error: known.length ? `CUE4Parse didn’t find ${asset.split('/').pop()} in this pak.`
          : ioStore ? 'This mod keeps its assets in its .utoc (Unreal 5’s IoStore), which can only be read with the game’s own files, so Himo can’t show them.'
          : `CUE4Parse found no assets it can read in this pak.${said ? ` It said: ${said}` : ''}${/repak/.test(said) ? '' : ` Try another Unreal version${mappings ? '' : ', or a mappings file'} under Options.`}`,
      }
    }
    const log = await runDevTool('cue4parse', [...read, '-p', key, '-o', out, '--mesh-format', 'Gltf2', '--texture-format', 'Png', '-y'], dirname(file), 3 * 60_000)
    if (!shown().length) {
      rmSync(out, { recursive: true, force: true })
      const why = log.split(/\r?\n/).filter((l) => /error|exception|fail|unsupported|mapping/i.test(l) && !/culture/i.test(l)).slice(-3).join(' ')
      const said = log.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/culture|^loading|^output format|^total assets/i.test(l)).slice(-2).join(' ').slice(0, 300)
      return { files: [], error: why ? `Couldn’t turn it into something to show: ${why.slice(0, 400)}` : `There was nothing in it to show (it may not be a mesh or a texture).${said ? ` CUE4Parse said: ${said}` : ''}` }
    }
    // A mesh comes out with its materials' names but no pictures on them: which textures go where.
    const materials = shown().some((f) => /\.(glb|gltf)$/i.test(f)) ? await meshMaterials(out, read, key, file) : undefined
    return { id, files: shown(), materials, ...(viaUnpack ? { modUnreadable: true } : {}) }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    if (e instanceof MissingTool) return { files: [], missing: e.tool }
    const message = (e as Error).message
    return { files: [], error: /mapping|unversioned/i.test(message) ? 'This game’s assets need a mappings file (.usmap) to read. Pick one under Options.' : message.slice(0, 500) }
  }
}

type Materials = NonNullable<AssetPreview['materials']>

function savedMaterials(out: string): Materials | undefined {
  try { return JSON.parse(readFileSync(join(out, MATERIALS_FILE), 'utf8')) as Materials } catch { return undefined }
}

const MATERIALS_FILE = 'himo-materials.json'
/** Unreal's names for a material's colour and normal textures (as CUE4Parse guesses them). */
const COLOR_PARAM = /diff|_?tex$|albedo|base_?colou?r|^bc$|^color$|maintex|^texture$/i
const NORMAL_PARAM = /norm|^nm$/i
const COLOR_NAME = /_(d|b|bc|c|cm|col|color|colour|albedo|basecolor|diffuse)$/i
const NORMAL_NAME = /_(n|nm|nrm|normal)$/i
const OTHER_NAME = /_(m|mask|orm|rma|mra|s|spec|e|emissive|ao|r|rough(ness)?|h|height|id)$/i

/**
 * Which exported textures belong on which of the mesh's materials. CUE4Parse writes each material
 * as a .json (its texture parameters) beside the pictures, and the mesh's own properties say which
 * material is in which slot, the name its glTF gives the material. A guess where names say less.
 */
export async function meshMaterials(out: string, read: string[], key: string, file: string): Promise<Materials | undefined> {
  const pictures = new Map<string, string>()
  for (const f of walk(out)) if (/\.png$/i.test(f)) pictures.set(f.split('/').pop()!.replace(/\.png$/i, '').toLowerCase(), f)
  if (!pictures.size) return undefined
  const nameOf = (ref: string): string => ref.replace(/^.*[/']/, '').replace(/'$/, '').split('.')[0]!.toLowerCase()
  // Each material's colour and normal, from its parameters, then from the textures' names.
  const byMaterial = new Map<string, { color?: string; normal?: string }>()
  for (const f of walk(out)) {
    if (!/\.json$/i.test(f) || f.startsWith('_props/') || f === MATERIALS_FILE) continue
    let textures: Record<string, string> | undefined
    try { textures = (JSON.parse(readFileSync(join(out, f), 'utf8')) as { Textures?: Record<string, string> }).Textures } catch { continue }
    if (!textures) continue
    const entries = Object.entries(textures).map(([param, ref]) => ({ param, name: nameOf(ref) })).filter((t) => pictures.has(t.name))
    const pick = (test: (t: { param: string; name: string }) => boolean): string | undefined => { const t = entries.find(test); return t && pictures.get(t.name) }
    const normal = pick((t) => NORMAL_PARAM.test(t.param)) ?? pick((t) => NORMAL_NAME.test(t.name))
    const color = pick((t) => COLOR_PARAM.test(t.param) && !NORMAL_NAME.test(t.name)) ?? pick((t) => COLOR_NAME.test(t.name))
      ?? pick((t) => !NORMAL_NAME.test(t.name) && !OTHER_NAME.test(t.name) && !NORMAL_PARAM.test(t.param))
    if (color || normal) byMaterial.set(f.split('/').pop()!.replace(/\.json$/i, '').toLowerCase(), { color, normal })
  }
  const result: Materials = {}
  if (!byMaterial.size) {
    // CUE4Parse couldn't read the materials (they build on the game's own, which isn't loaded, so
    // their files come out empty) but still wrote the pictures they use. One colour picture among
    // them is, all but surely, the model's: a converter's atlas, say. Normal maps stay off: with
    // nothing saying which is which, they may be another model's.
    const colours = [...pictures.entries()].filter(([name]) => !NORMAL_NAME.test(name) && !OTHER_NAME.test(name))
    if (colours.length !== 1) return undefined
    result['*'] = { color: colours[0]![1] }
    writeFileSync(join(out, MATERIALS_FILE), JSON.stringify(result))
    return result
  }
  // The mesh's slots: its slot names are what its glTF calls the materials.
  try {
    await runDevTool('cue4parse', [...read, '-p', key, '-o', join(out, '_props'), '-f', 'json', '-y'], dirname(file), 2 * 60_000)
    for (const f of walk(join(out, '_props')).filter((x) => /\.json$/i.test(x))) {
      const exports = JSON.parse(readFileSync(join(out, '_props', f), 'utf8')) as unknown
      for (const e of Array.isArray(exports) ? exports : [exports]) {
        const props = (e as { SkeletalMaterials?: unknown[]; StaticMaterials?: unknown[]; Properties?: Record<string, unknown[]> }) ?? {}
        const slots = props.SkeletalMaterials ?? props.StaticMaterials ?? props.Properties?.SkeletalMaterials ?? props.Properties?.StaticMaterials ?? []
        for (const slot of slots as { MaterialSlotName?: string; MaterialInterface?: { ObjectName?: string; ObjectPath?: string } }[]) {
          const mi = slot.MaterialInterface?.ObjectPath ?? slot.MaterialInterface?.ObjectName
          const found = mi && byMaterial.get(nameOf(mi))
          if (slot.MaterialSlotName && found) result[slot.MaterialSlotName] = found
        }
      }
    }
  } catch { /* no properties: the names below */ }
  // Slots named after their materials, and one material that's the only one.
  for (const [name, m] of byMaterial) result[name] ??= m
  if (byMaterial.size === 1) result['*'] = [...byMaterial.values()][0]!
  writeFileSync(join(out, MATERIALS_FILE), JSON.stringify(result))
  return result
}

/**
 * The pak's files, unpacked by repak into the preview cache (kept while the pak is the same).
 * Read from the project's folder (Pal/, holding Content/…) when the pak has one, so the names
 * CUE4Parse gives them are the game's own (Pal/Content/…).
 */
async function unpacked(file: string): Promise<{ dir: string } | { error: string }> {
  const st = statSync(file)
  // Short names: Unreal's paths are long, and Windows can't use paths over 260 characters.
  const dir = join(exportsDir(), `u-${createHash('sha256').update([file, st.size, st.mtimeMs].join('|')).digest('hex').slice(0, 12)}`)
  const into = join(dir, 'p')
  const done = join(dir, '.himo-done')
  const root = (): string => {
    const top = readdirSync(into, { withFileTypes: true })
    return top.length === 1 && top[0]!.isDirectory() ? join(into, top[0]!.name) : into
  }
  if (existsSync(done)) return { dir: root() }
  rmSync(dir, { recursive: true, force: true })
  // repak makes the folder it's given, not the ones above it.
  mkdirSync(dir, { recursive: true })
  try {
    await runDevTool('repak', ['unpack', '--output', into, file], dirname(file), 5 * 60_000)
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    if (e instanceof MissingTool) throw e
    const message = (e as Error).message
    console.warn('repak unpack failed', file, message)
    return { error: message.split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 200) || 'it stopped without saying why.' }
  }
  writeFileSync(done, '')
  return { dir: root() }
}

/**
 * An asset read along with the game's own files: CUE4Parse opens the game's Paks folder (the mod
 * deployed in it, so the mod's version wins) and exports just this asset. What IoStore mods
 * (.utoc) need, as their assets point into the game's; and what gives a mod's meshes the game's
 * textures they use. Slower: the game's whole index is read each time. Only the mod's assets are
 * shown; the game's are only read.
 */
async function previewWithGame(gameId: string, key: string, archive: string, asset: string): Promise<AssetPreview> {
  const file = modFilePath(gameId, key, archive)
  if (!file) throw new Error('No such file.')
  if (!/\.(pak|utoc)$/i.test(file)) throw new Error('Only .pak and .utoc files.')
  if (!/^[^\0\r\n]{1,400}$/.test(asset) || asset.includes('..')) throw new Error('That isn’t an asset in the mod.')
  const install = localGame(gameId).installPath
  const project = unrealProject(install)
  const paks = project ? join(install, ...project.split('/'), 'Content', 'Paks') : null
  if (!paks || !existsSync(paks)) return { files: [], error: 'Himo couldn’t find this game’s Paks folder, which it reads along with the mod.' }
  // Read from the game, so the mod has to be there: deployed, turned on.
  if (!existsSync(join(install, ...archive.split('/')))) return { files: [], error: 'Turn this mod on (and deploy it) to look inside: Himo reads it from the game’s folder, along with the game’s own files.' }
  const opts = settings().inspect?.[gameId] ?? {}
  const engine = opts.engine && ENGINES.test(opts.engine) ? opts.engine : detectEngine(gameId) ?? 'GAME_UE5_LATEST'
  const mappings = (opts.mappings && /\.usmap$/i.test(opts.mappings) && existsSync(opts.mappings) ? opts.mappings : undefined) ?? gameMappings(gameId)
  const aes = opts.aes && AES.test(opts.aes) ? opts.aes : undefined
  const st = statSync(file)
  const id = createHash('sha256').update(['game1', file, st.size, st.mtimeMs, asset, engine, mappings ?? '', aes ?? ''].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const shown = (): string[] => walk(out).filter((f) => /\.(glb|gltf|png)$/i.test(f)).sort((a, b) => rank(a) - rank(b))
  if (existsSync(out) && shown().length) return { id, files: shown(), materials: savedMaterials(out) }
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const read = ['-i', paks, '-g', engine, ...(mappings ? ['-m', mappings] : []), ...(aes ? ['-k', aes] : [])]
  try {
    // The asset by the name CUE4Parse gives it: only names like this one, not the whole game's list.
    const base = asset.split('/').pop()!.replace(/\.(uasset|umap|uexp|ubulk)$/i, '')
    const { stdout, stderr } = await runDevToolOutput('cue4parse', [...read, '-p', `*${base}*`, '-l', '-v'], dirname(file), 10 * 60_000)
    const known = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[^[\s][^\s]*\/[^\s]+\.[a-z0-9]+$/i.test(l))
    const all = `${stderr}\n${stdout}`
    // The tool failed on the game's own settings once it could read them (a bug in it, seen with
    // Scarlet Nexus's key): without the key, the mod's own assets still show.
    if (aes && /InternationalizationDictionary|Unhandled exception/i.test(all)) {
      rmSync(out, { recursive: true, force: true })
      return { files: [], error: 'With the AES key, CUE4Parse.CLI fails reading this game’s own settings (a bug in the tool). Clear the key under Options: the mod’s own files can still be shown without it.' }
    }
    // The mod's own file didn't open (some tools that make paks leave out an index CUE4Parse needs):
    // what it would show is the game's original, not the mod's. Never that.
    const name = basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(exception|error)[^\\n]*loading pak file[^\\n]*${name}`, 'i').test(all)) {
      rmSync(out, { recursive: true, force: true })
      return { files: [], error: 'CUE4Parse can’t open this mod’s .pak together with the game’s files (it was packed without an index CUE4Parse needs), so it would show the game’s original instead. The mod’s own preview, without the game’s textures, still works.', modUnreadable: true }
    }
    const match = matchAsset(asset, known)
    if (!match) {
      rmSync(out, { recursive: true, force: true })
      const locked = /encrypt|aes|key/i.test(all) && !aes
      return { files: [], error: locked
        ? 'This game’s files are encrypted, so CUE4Parse needs the game’s AES key to read them. Modding communities usually share it: add it under Options below.'
        : `CUE4Parse didn’t find ${base} among the game’s files.${aes ? ' Check the AES key under Options.' : ''} Try another Unreal version under Options.` }
    }
    const log = await runDevTool('cue4parse', [...read, '-p', match, '-o', out, '--mesh-format', 'Gltf2', '--texture-format', 'Png', '-y'], dirname(file), 10 * 60_000)
    if (!shown().length) {
      rmSync(out, { recursive: true, force: true })
      const why = log.split(/\r?\n/).filter((l) => /error|exception|fail|unsupported|mapping/i.test(l) && !/culture/i.test(l)).slice(-3).join(' ')
      return { files: [], error: why ? `Couldn’t turn it into something to show: ${why.slice(0, 400)}` : 'There was nothing in it to show (it may not be a mesh or a texture).' }
    }
    const materials = shown().some((f) => /\.(glb|gltf)$/i.test(f)) ? await meshMaterials(out, read, match, file) : undefined
    return { id, files: shown(), materials, withGame: true }
  } catch (e) {
    rmSync(out, { recursive: true, force: true })
    if (e instanceof MissingTool) return { files: [], missing: e.tool }
    return { files: [], error: (e as Error).message.slice(0, 500) }
  }
}

const engines = new Map<string, string | null>()
/**
 * The game's Unreal version, from its executable: Unreal writes its build into it as text
 * ("++UE4+Release-4.25", in the version info and elsewhere). Read once per game; used unless the
 * user picked a version under Options.
 */
export function detectEngine(gameId: string): string | undefined {
  if (engines.has(gameId)) return engines.get(gameId) ?? undefined
  let found: string | null = null
  try {
    const install = localGame(gameId).installPath
    const project = unrealProject(install)
    for (const bin of project ? ['Win64', 'WinGDK'].map((b) => join(install, project, 'Binaries', b)) : []) {
      if (!existsSync(bin)) continue
      const exe = readdirSync(bin).find((f) => /-(Win64|WinGDK)-Shipping\.exe$/i.test(f)) ?? readdirSync(bin).find((f) => /\.exe$/i.test(f))
      const version = exe ? engineIn(join(bin, exe)) : null
      if (version) { found = version; break }
    }
  } catch { /* not found: the default */ }
  engines.set(gameId, found)
  return found ?? undefined
}

/** "GAME_UE4_25" from the "++UE4+Release-4.25" in an executable (ASCII or UTF-16), read in chunks. */
export function engineIn(file: string): string | null {
  const ascii = /\+\+UE([45])\+Release-([45])\.(\d{1,2})/
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const chunk = Buffer.alloc(8 << 20)
    for (let at = 0; at < size; at += chunk.length - 128) {
      const n = readSync(fd, chunk, 0, chunk.length, at)
      if (n <= 0) break
      const part = chunk.subarray(0, n)
      const m = ascii.exec(part.toString('latin1')) ?? ascii.exec(part.toString('utf16le')) ?? ascii.exec(part.subarray(1).toString('utf16le'))
      if (m) {
        const id = `GAME_UE${m[2]}_${m[3]}`
        return ENGINE_IDS.has(id) ? id : m[2] === '5' ? 'GAME_UE5_LATEST' : 'GAME_UE4_LATEST'
      }
      if (n < chunk.length) break
    }
  } finally {
    closeSync(fd)
  }
  return null
}

/** The versions CUE4Parse knows (the ones Options offers). */
const ENGINE_IDS = new Set(['GAME_UE4_20', 'GAME_UE4_21', 'GAME_UE4_22', 'GAME_UE4_23', 'GAME_UE4_24', 'GAME_UE4_25', 'GAME_UE4_26', 'GAME_UE4_27', 'GAME_UE5_0', 'GAME_UE5_1', 'GAME_UE5_2', 'GAME_UE5_3', 'GAME_UE5_4', 'GAME_UE5_5', 'GAME_UE5_6'])

/** An AES key as CUE4Parse takes it: 64 hex digits, with or without 0x. */
export const AES = /^(0x)?[0-9a-f]{64}$/i

const names = new Map<string, string[]>()
/** The assets in a pak as CUE4Parse names them (its list mode), kept per pak and settings. */
async function assetNames(file: string, read: string[]): Promise<{ names: string[]; said: string; unopenable?: boolean }> {
  const st = statSync(file)
  const id = [file, st.size, st.mtimeMs, ...read].join('|')
  const have = names.get(id)
  if (have) return { names: have, said: '' }
  // -v: why a pak didn't open is only said in its detailed log (and it still exits as if fine).
  const { stdout, stderr } = await runDevToolOutput('cue4parse', [...read, '-l', '-v'], dirname(file), 3 * 60_000)
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // Its list is one asset path a line; the detailed log's lines start "[time level]".
  const list = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[^[\s][^\s]*\/[^\s]+\.[a-z0-9]+$/i.test(l))
  if (list.length) names.set(id, list)
  const failed = lines.filter((l) => /no path hash index|exception while loading pak|ParserException/i.test(l))
  const unopenable = failed.length > 0
  // What it complained about, for the message: why a pak didn't open, else its last real lines.
  const said = unopenable
    ? `${failed[0]!.replace(/^\[[^\]]*\]\s*/, '').slice(0, 200)}`
    : lines.filter((l) => !/^\[/.test(l) && !/culture|^loading|^output format|^total assets: \d+$|^no matches|^added wildcard/i.test(l)).slice(-3).join(' ').slice(0, 300)
  return { names: list, said, unopenable }
}

/** A mappings file in the game's folder: UE4SS writes Mappings.usmap there when asked to
 *  (its "generate .usmap" key), and some games or mods ship one. */
export function gameMappings(gameId: string): string | undefined {
  let root: string
  try { root = localGame(gameId).installPath } catch { return undefined }
  const found: string[] = []
  let visited = 0
  const look = (dir: string, depth: number): void => {
    if (depth > 5 || found.length || ++visited > 3000) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    const usmap = entries.find((e) => e.isFile() && /\.usmap$/i.test(e.name))
    if (usmap) { found.push(join(dir, usmap.name)); return }
    // Not the folders of a game's assets and videos: thousands of files, never a mappings file.
    for (const e of entries) if (e.isDirectory() && !/^(content|movies|splash|localization|shaders|\..*)$/i.test(e.name)) look(join(dir, e.name), depth + 1)
  }
  look(root, 0)
  return found[0]
}

/** The tool's name for an asset repak listed: the same path, or the same ending (paths can differ
 *  at the start), or else the same file name. */
export function matchAsset(asset: string, known: string[]): string | undefined {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\.(uasset|umap|uexp|ubulk)$/i, '').toLowerCase()
  const want = norm(asset)
  const parts = want.split('/')
  const exact = known.find((k) => norm(k) === want)
  if (exact) return exact
  for (let drop = 1; drop < parts.length; drop++) {
    const tail = parts.slice(drop).join('/')
    const hits = known.filter((k) => norm(k).endsWith(`/${tail}`) || norm(k) === tail)
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) return hits.find((k) => /\.uasset$/i.test(k)) ?? hits[0]
  }
  return undefined
}

/** A file out of a Ren'Py archive, to show as it is (pictures, sounds, scripts). */
function previewRpaFile(file: string, path: string): AssetPreview {
  const st = statSync(file)
  const id = createHash('sha256').update(['rpa', file, st.size, st.mtimeMs, path].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const entry = readRpa(file).find((e) => e.path === path)
  if (!entry) return { files: [], error: 'That file isn’t in the archive.' }
  const name = path.split('/').filter((p) => p && p !== '..' && p !== '.').pop() || 'file'
  if (!existsSync(join(out, name))) {
    if (entry.length > 512 << 20) return { files: [], error: 'That file is too big to show here.' }
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name), readRpaFile(file, entry))
  }
  return { id, files: [name] }
}

/** A file out of a KiriKiri archive, as it is: pictures, sounds and scripts, unless the game encrypts them. */
function previewXp3File(file: string, path: string): AssetPreview {
  const st = statSync(file)
  const id = createHash('sha256').update(['xp3', file, st.size, st.mtimeMs, path].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const name = safeName(path)
  if (existsSync(join(out, name))) return { id, files: [name] }
  if (/\.tlg$/i.test(path)) return { files: [], error: 'This is a picture in KiriKiri’s own format (.tlg), which Himo can’t show yet.' }
  try {
    const entry = readXp3(file).find((e) => e.path === path)
    if (!entry) return { files: [], error: 'That file isn’t in the archive.' }
    const data = readXp3File(file, entry)
    if (!data) return { files: [], error: 'The game encrypts this file, so Himo can’t show what’s in it.' }
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name), data)
    return { id, files: [name] }
  } catch (e) { return { files: [], error: (e as Error).message } }
}

/** A file out of a BGI (Ethornell) archive: its pictures as .png, its sounds as .ogg. */
function previewBgiFile(file: string, path: string): AssetPreview {
  const st = statSync(file)
  const id = createHash('sha256').update(['bgi', file, st.size, st.mtimeMs, path].join('|')).digest('hex').slice(0, 24)
  const out = join(exportsDir(), id)
  const name = safeName(path)
  if (existsSync(join(out, name))) return { id, files: [name] }
  try {
    const entry = readBgi(file).find((e) => e.path === path)
    if (!entry) return { files: [], error: 'That file isn’t in the archive.' }
    if (entry.kind === 'script') return { files: [], error: 'This is one of the game’s scripts, compiled for its engine, so there’s no plain text to show.' }
    const data = readBgiFile(file, entry)
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, name), data)
    return { id, files: [name] }
  } catch (e) { return { files: [], error: (e as Error).message } }
}

/** A file's name for the disk: an archive's can have what Windows doesn't take in one. */
const safeName = (path: string): string => path.split('/').pop()!.replace(/[<>:"|?*\x00-\x1f]/g, '_').slice(-120).replace(/^\.+/, '') || 'file'

/** Models first, then pictures. */
const rank = (f: string): number => (/\.glb$/i.test(f) ? 0 : /\.gltf$/i.test(f) ? 1 : 2)

/** A file the tool made, for the himo-mod://x/<id>/ previews. */
export function exportFilePath(id: string, path: string): string | null {
  if (!/^[a-f0-9]{24}$/.test(id) || !existsSync(join(exportsDir(), id))) return null
  const f = inside(join(exportsDir(), id), path)
  return existsSync(f) && statSync(f).isFile() ? f : null
}

/** Old previews go after a while (they're only a cache). */
export function pruneExports(maxAgeDays = 14): void {
  try {
    for (const d of readdirSync(exportsDir())) {
      const full = join(exportsDir(), d)
      if (Date.now() - statSync(full).mtimeMs > maxAgeDays * 86_400_000) rmSync(full, { recursive: true, force: true })
    }
  } catch { /* none yet */ }
}
