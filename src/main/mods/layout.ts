// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { GameProfile, SourceId } from '@shared/types'

/** What the source says about where a mod's files go. */
export interface LayoutHints {
  source: SourceId
  /** Thunderstore's Namespace-Name: the folder BepInEx plugins get. */
  packageName?: string
  /** Shiori's install rules: "root" or Ren'Py's "game", and a wrapper folder to step into. */
  into?: string
  strip?: string
  /** Everything goes under this folder of the game (UE4SS: <Project>/Binaries/Win64). */
  prefix?: string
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

const PAK = /\.(pak|utoc|ucas|sig)$/i
const DOCS = /\.(txt|md|pdf|png|jpe?g|webp|url|html?)$/i

/** A .pak mod's readme and pictures, which only say something to people: Unreal reads nothing but paks there.
 *  None when the mod has anything else (it might read a .txt itself). */
export function pakDocs(files: string[]): string[] {
  if (!files.length || !files.every((f) => /(^|\/)content\/paks\//i.test(f) && (PAK.test(f) || DOCS.test(f))) || !files.some((f) => PAK.test(f))) return []
  return files.filter((f) => DOCS.test(f))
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
function contentRoot(unpacked: string, install: string, keep: string[], modRoot?: string): string {
  let root = unpacked
  while (true) {
    const items = children(root)
    if (items.length !== 1 || !isDir(join(root, items[0]!))) return root
    const name = items[0]!
    if (has(install, name) || keep.some((k) => k.toLowerCase() === name.toLowerCase())) return root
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
  const bepinex = profile.loader === 'bepinex' || hints.source === 'thunderstore'
  const keep = ['game', 'BepInEx', ...(profile.modRoot ? [profile.modRoot] : []), ...(profile.modRoot?.toLowerCase() === 'data' ? DATA_DIRS : []), ...(bepinex ? BEPINEX_DIRS : [])]
  let root = contentRoot(unpacked, install, keep, bepinex ? undefined : profile.modRoot)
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

  // Unreal Engine games load .pak mods from <Project>/Content/Paks/~mods/ (and its subfolders).
  const unreal = profile.modRoot ? undefined : unrealProject(install)
  if (unreal) {
    const paks = `${unreal}/Content/Paks`
    const lower = top.map((n) => n.toLowerCase())
    const under = (prefix: string): { root: string; map: Layout } => ({ root, map: (rel) => (skip(rel) ? null : `${prefix}/${rel}`) })
    if (lower.includes('~mods')) return under(paks)
    if (lower.includes('paks')) return under(`${unreal}/Content`)
    if (lower.includes('content')) return under(unreal)
    const files = allFiles(root)
    if (!lower.includes(unreal.toLowerCase()) && files.some((f) => PAK.test(f)) && files.every((f) => PAK.test(f) || DOCS.test(f))) {
      return under(`${paks}/~mods`)
    }
    const exe = unrealExeFolder(install)
    if (exe && besideExe(files, install)) return under(exe)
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
