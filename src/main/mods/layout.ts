// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { GameProfile, SourceId } from '@shared/types'
import { reloadedDirs, reloadedIn } from './reloaded'
import { isBlueprintMod, isScriptMod, placeUnreal, type UnrealGame } from './unreal'

/** What the source says about where a mod's files go. */
export interface LayoutHints {
  /** The files are laid out as in the game already (a patch's installer said where they go). */
  exact?: boolean
  source: SourceId
  /** Thunderstore's Namespace-Name: the folder BepInEx plugins get. */
  packageName?: string
  /** Shiori's install rules: "root" or Ren'Py's "game", and a wrapper folder to step into. */
  into?: string
  strip?: string
  /** Everything goes under this folder of the game (UE4SS: <Project>/Binaries/Win64). */
  prefix?: string
  /** An Unreal game's script mods get a folder named after the mod, unless another mod (`takenScripts`, in lower case) has that. */
  modName?: string
  takenScripts?: Set<string>
  /** UE4SS's Mods folder, when a mod Himo has says where (it may not be in the game just now). */
  scripts?: string
}

/** Maps a file's path inside the unpacked archive to its path under the game's root (or null to skip). */
export type Layout = (relative: string) => string | null

const BEPINEX_DIRS = ['plugins', 'patchers', 'config', 'core', 'monomod']

/** Folders that mean something under a Bethesda game's Data/, whether or not the game has them yet. */
const DATA_DIRS = ['textures', 'meshes', 'scripts', 'interface', 'sound', 'music', 'video', 'strings', 'seq', 'materials', 'shadersfx', 'lodsettings', 'grass', 'dialogueviews', 'facegen', 'geometries', 'particles', 'planetdata', 'terrain', 'vis', 'menus', 'fonts', 'shaders', 'trees', 'distantlod', 'source', 'mcm', 'calientetools', 'skse', 'f4se', 'sfse', 'nvse', 'fose', 'obse']

/** The file that makes a folder one mod, for games that read each mod from a folder of its own
 *  (SMAPI's manifest.json, Bannerlord's SubModule.xml). */
const MOD_MARKER = /^(manifest\.json|submodule\.xml)$/i

function children(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.') && n !== '__MACOSX' && !/^(thumbs\.db|fomod)$/i.test(n))
  } catch { return [] }
}

function has(dir: string, name: string): string | undefined {
  return children(dir).find((n) => n.toLowerCase() === name.toLowerCase())
}

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

/** Folders that say where an Unreal mod's files go. */
const UNREAL_DIRS = ['Engine', 'Content', 'Binaries', 'Paks', '~mods', 'LogicMods', 'Win64', 'WinGDK', 'ue4ss', 'CPS']
const PAK = /\.(pak|utoc|ucas|sig)$/i
const DOCS = /\.(txt|md|pdf|png|jpe?g|webp|url|html?)$/i

/** A .pak mod's readme and pictures, which only say something to people: Unreal reads nothing but paks there.
 *  None when the mod has anything else (it might read a .txt itself). */
export function pakDocs(files: string[]): string[] {
  if (!files.length || !files.every((f) => /(^|\/)content\/paks\//i.test(f) && (PAK.test(f) || DOCS.test(f) || /\.json$/i.test(f))) || !files.some((f) => PAK.test(f))) return []
  // Custom Nanosuit System's .json files can name a picture; nothing reads a readme.
  const outfits = files.some((f) => /\.json$/i.test(f))
  return files.filter((f) => (outfits ? /\.(txt|md|pdf|url|html?)$/i : DOCS).test(f))
}

const DOC_NAME = /(^|[\s._-])(read[\s._-]?me|licen[cs]es?|copying|install(ation)?([\s._-]?(guide|instructions?|notes?))?|change[\s._-]?logs?|release[\s._-]?notes|third[\s._-]?party([\s._-]?\w+)*|notices?)([\s._-].*)?$/i

/** A mod's readme, licences and the like, beside its own files: they'd only litter the game's folder. */
export function strayDocs(files: string[]): string[] {
  if (reloadedDirs(files).length) return []
  const top = Math.min(...files.map((f) => f.split('/').length))
  const docs = files.filter((f) => {
    const parts = f.split('/')
    const name = parts.at(-1)!
    return parts.length === top && (/\.(txt|md|rtf|pdf)$/i.test(name) || !name.includes('.')) && DOC_NAME.test(name.replace(/\.(txt|md|rtf|pdf)$/i, ''))
  })
  return docs.length < files.length ? docs : []
}

/** An Unreal Engine game's project folder: the one with Content/Paks (not Engine/). */
export function unrealProject(install: string): string | undefined {
  return children(install).find((n) => n.toLowerCase() !== 'engine' && isDir(join(install, n, 'Content', 'Paks')))
}

/**
 * The folder of an Unreal game's real .exe (<Project>/Binaries/Win64, or WinGDK for Game Pass).
 * The .exe in the game's own folder only starts that one, so a .dll beside it is never loaded.
 */
export function unrealExeFolder(install: string): string | undefined {
  const project = unrealProject(install)
  return project && ['Win64', 'WinGDK'].map((b) => `${project}/Binaries/${b}`)
    .find((dir) => children(resolveCaseInsensitive(install, dir)).some((n) => /\.exe$/i.test(n)))
}

/** An Unreal game's folders for mods (see unreal.ts); undefined for other games, and where the user chose a folder that isn't for paks. */
export function unrealGame(install: string, profile: GameProfile = {}, scripts?: string): UnrealGame | undefined {
  if (profile.modRoot && !/(^|\/)content\/paks(\/|$)/i.test(profile.modRoot)) return undefined
  const project = unrealProject(install)
  if (!project) return undefined
  const there = (dir: string): boolean => existsSync(resolveCaseInsensitive(install, dir))
  const exe = unrealExeFolder(install) ?? (there(`${project}/Binaries/WinGDK`) && !there(`${project}/Binaries/Win64`) ? `${project}/Binaries/WinGDK` : `${project}/Binaries/Win64`)
  const found = scripts ?? (there(`${exe}/ue4ss/UE4SS.dll`) ? `${exe}/ue4ss/Mods` : there(`${exe}/UE4SS.dll`) ? `${exe}/Mods` : undefined)
  return { project, exe, scripts: found ?? `${exe}/ue4ss/Mods`, scriptsKnown: !!found, paks: profile.modRoot || `${project}/Content/Paks/~mods` }
}

/** Whether a mod is one the game loads as a .dll beside its .exe (xinput1_3.dll, dxgi.dll, an ASI
 *  loader's .asi…): it has one loose, and no folder that says where the rest goes. */
export function besideExe(files: string[], install: string): boolean {
  return files.some((f) => /^[^/]+\.(dll|asi)$/i.test(f)) && !files.some((f) => f.includes('/') && has(install, f.split('/')[0]!))
}

function allFiles(dir: string, prefix = ''): string[] {
  const out: string[] = []
  for (const n of children(dir)) {
    const path = join(dir, n)
    if (isDir(path)) out.push(...allFiles(path, `${prefix}${n}/`))
    else out.push(`${prefix}${n}`)
  }
  return out
}

/** Steps into lone wrapper folders (MyMod-v2/), but not into one that says where its files go:
 *  one the game (or its mod folder) has, one that's known, or a mod's own folder. */
function contentRoot(unpacked: string, install: string, keep: string[], modRoot?: string, unreal?: UnrealGame): string {
  let root = unpacked
  while (true) {
    const items = children(root)
    if (items.length !== 1 || !isDir(join(root, items[0]!))) return root
    const name = items[0]!
    // A script mod's folder is its name, and a pak's place isn't told by a folder the game happens to have.
    if (unreal && (isScriptMod(allFiles(root)) || isScriptMod(allFiles(join(root, name))))) return root
    if ((has(install, name) && !(unreal && allFiles(root).some((f) => PAK.test(f)))) || keep.some((k) => k.toLowerCase() === name.toLowerCase())) return root
    if (modRoot && (has(join(install, modRoot), name) || children(join(root, name)).some((n) => MOD_MARKER.test(n)))) return root
    root = join(root, name)
  }
}

/**
 * Decides where an unpacked mod's files go, the way people expect a mod manager to:
 * an archive whose top folders the game has (Data/, BepInEx/, mods/) goes in at the root;
 * BepInEx plugins get their own folder under BepInEx/plugins; otherwise the game's mod
 * folder (Bethesda's Data, Stardew's Mods) or the root.
 * Returns the folder inside `unpacked` the mod starts at, and the mapping.
 */
export function planLayout(unpacked: string, install: string, profile: GameProfile, hints: LayoutHints): { root: string; map: Layout } {
  if (hints.exact) return { root: unpacked, map: (rel) => (rel.split('/').some((p) => p.startsWith('.') || p === '__MACOSX') ? null : rel) }
  const bepinex = profile.loader === 'bepinex' || hints.source === 'thunderstore'
  const unreal = bepinex || hints.source === 'shiori' ? undefined : unrealGame(install, profile, hints.scripts)
  const keep = ['game', 'BepInEx', ...(profile.modRoot ? [profile.modRoot] : []), ...(profile.modRoot?.toLowerCase() === 'data' ? DATA_DIRS : []), ...(bepinex ? BEPINEX_DIRS : []), ...(unreal ? [unreal.project, ...UNREAL_DIRS] : [])]
  // Reloaded-II's mods stay as they are: one with its ModConfig.json at the top, several each in its folder.
  if (!hints.prefix) {
    const files = allFiles(unpacked)
    if (reloadedDirs(files).length && reloadedIn(unpacked, files).length) {
      const dirs = reloadedDirs(files).map((d) => d.split('/').filter(Boolean))
      const above = dirs.length === 1 ? dirs[0]! : dirs[0]!.slice(0, dirs[0]!.findIndex((p, i) => dirs.some((d) => d[i] !== p)))
      return { root: join(unpacked, ...above), map: (rel) => (rel.split('/').some((p) => p === '__MACOSX' || p === '.git') || rel.startsWith('../') ? null : rel) }
    }
  }
  let root = contentRoot(unpacked, install, keep, bepinex ? undefined : profile.modRoot, unreal)
  if (hints.strip) {
    const inner = has(root, hints.strip)
    if (inner && isDir(join(root, inner))) root = join(root, inner)
  }
  if (hints.prefix) {
    const prefix = hints.prefix
    return { root, map: (rel) => (rel.split('/').some((p) => p.startsWith('.') || p === '__MACOSX') ? null : `${prefix}/${rel}`) }
  }
  const top = children(root)
  const join2 = (prefix: string, rel: string): string => (prefix ? `${prefix}/${rel}` : rel)
  // fomod/ is for mod managers (the mod's name, its installer): nothing the game reads.
  const skip = (rel: string): boolean => /^fomod\//i.test(rel) || rel.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')

  if (bepinex) {
    // BepInEx itself (BepInExPack): its contents go to the game's root, beside the .exe.
    const pack = top.find((n) => /^bepinexpack/i.test(n) && isDir(join(root, n)) && has(join(root, n), 'BepInEx'))
    if (pack) {
      root = join(root, pack)
      return { root, map: (rel) => (skip(rel) ? null : rel) }
    }
    // A BepInEx loader without the BepInExPack folder: it goes beside the game's .exe.
    if (top.some((n) => /^(winhttp\.dll|doorstop_config\.ini)$/i.test(n))) {
      return { root, map: (rel) => (skip(rel) ? null : rel) }
    }
    // Plugins, as r2modman lays them out: each package's plugins and patchers in a folder of
    // its own (so packages never collide), config shared, anything loose with the plugins.
    const pkg = hints.packageName ?? 'mod'
    const place = (dir: string, rest: string[]): string =>
      dir === 'plugins' || dir === 'patchers' || dir === 'monomod' ? `BepInEx/${dir}/${pkg}/${rest.join('/')}` : `BepInEx/${dir}/${rest.join('/')}`
    return {
      root,
      map: (rel) => {
        if (skip(rel)) return null
        const parts = rel.split('/')
        if (parts[0]!.toLowerCase() === 'bepinex' && parts.length > 2) {
          const dir = BEPINEX_DIRS.find((d) => d === parts[1]!.toLowerCase()) ?? parts[1]!
          return place(dir, parts.slice(2))
        }
        const dir = BEPINEX_DIRS.find((d) => d === parts[0]!.toLowerCase())
        if (dir && parts.length > 1) return place(dir, parts.slice(1))
        return `BepInEx/plugins/${pkg}/${rel}`
      },
    }
  }

  // Ren'Py patches from the Shiori list: into game/ when the game has it and the patch doesn't.
  if (hints.source === 'shiori') {
    const intoGame = hints.into === 'game' ? !has(root, 'game') : hints.into === 'root' ? false : !has(root, 'game') && !!has(install, 'game')
    if (intoGame && !top.some((n) => has(install, n) && n.toLowerCase() !== 'game')) {
      return { root, map: (rel) => (skip(rel) ? null : `game/${rel}`) }
    }
    return { root, map: (rel) => (skip(rel) ? null : rel) }
  }

  // Unreal Engine games: each kind of file has a place of its own (unreal.ts).
  if (unreal) {
    const from = root
    const files = allFiles(from)
    const to = placeUnreal(files.filter((f) => !skip(f)), unreal, { name: hints.modName ?? '', taken: hints.takenScripts, blueprint: (f) => isBlueprintMod(join(from, f)) })
    if (to) return { root, map: (rel) => to.get(rel) ?? null }
    const exe = unrealExeFolder(install)
    if (exe && besideExe(files, install)) return { root, map: (rel) => (skip(rel) ? null : `${exe}/${rel}`) }
  }

  // A script extender: beside the game's .exe, without its source code.
  if (top.some((n) => /^(f4se|f4sevr|skse|skse64|sksevr|sfse|nvse|fose|obse)_loader\.exe$/i.test(n))) return { root, map: (rel) => (skip(rel) || /^src\//i.test(rel) ? null : rel) }

  // The archive mirrors the game's folders: it goes in at the root.
  const matchesRoot = top.some((n) => has(install, n) && isDir(join(root, n)))
  if (matchesRoot || !profile.modRoot) return { root, map: (rel) => (skip(rel) ? null : rel) }

  // Otherwise into the game's mod folder (Data/, Mods/), with the case the game uses.
  const modRoot = has(install, profile.modRoot) ?? profile.modRoot
  return { root, map: (rel) => (skip(rel) ? null : join2(modRoot, rel)) }
}

/** `relative` under `root`, matching existing names whatever their case (Windows games on Linux). */
export function resolveCaseInsensitive(root: string, relative: string): string {
  let current = root
  for (const part of relative.split('/').filter(Boolean)) {
    if (part === '.') continue
    if (part === '..') throw new Error(`${relative} points outside the game's folder.`)
    let next = join(current, part)
    if (!existsSync(next) && isDir(current)) {
      const match = readdirSync(current).find((n) => n.toLowerCase() === part.toLowerCase())
      if (match) next = join(current, match)
    }
    current = next
  }
  return current
}
