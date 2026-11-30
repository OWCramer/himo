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
  /** ModWorkshop's type for the file ("blt", "beardlib"…), looked up in the game's modTypes. */
  modType?: string
}

/** Maps a file's path inside the unpacked archive to its path under the game's root (or null to skip). */
export type Layout = (relative: string) => string | null

const BEPINEX_DIRS = ['plugins', 'patchers', 'config', 'core', 'monomod']

function children(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.') && n !== '__MACOSX' && n.toLowerCase() !== 'thumbs.db')
  } catch { return [] }
}

function has(dir: string, name: string): string | undefined {
  return children(dir).find((n) => n.toLowerCase() === name.toLowerCase())
}

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory() } catch { return false }
}

/** Whether one of `names` is in `dir` or its subfolders, up to `depth` deep. */
function hasFileWithin(dir: string, names: string[], depth: number): boolean {
  for (const n of children(dir)) {
    const path = join(dir, n)
    if (isDir(path)) { if (depth > 1 && hasFileWithin(path, names, depth - 1)) return true }
    else if (names.some((x) => x.toLowerCase() === n.toLowerCase())) return true
  }
  return false
}

/** Steps into lone wrapper folders (MyMod-v2/), but not into one the game itself has. */
function contentRoot(unpacked: string, install: string, keep: string[]): string {
  let root = unpacked
  while (true) {
    const items = children(root)
    if (items.length !== 1 || !isDir(join(root, items[0]!))) return root
    const name = items[0]!
    if (has(install, name) || keep.some((k) => k.toLowerCase() === name.toLowerCase())) return root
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
  const keep = ['game', 'BepInEx', ...(profile.modRoot ? [profile.modRoot] : [])]
  let root = contentRoot(unpacked, install, keep)
  if (hints.strip) {
    const inner = has(root, hints.strip)
    if (inner && isDir(join(root, inner))) root = join(root, inner)
  }
  const top = children(root)
  const join2 = (prefix: string, rel: string): string => (prefix ? `${prefix}/${rel}` : rel)
  const skip = (rel: string): boolean => rel.split('/').some((p) => p.startsWith('.') || p === '__MACOSX')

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

  // A ModWorkshop type with its own folder (PAYDAY 2's mods/, assets/mod_overrides/): each mod
  // keeps a folder of its own in there, named by the archive's folder or else by the mod.
  // Whatever its label, a mod with a mod.txt or supermod.xml is a BLT mod (BeardLib itself is one).
  const blt = profile.modTypes?.blt && hasFileWithin(root, ['mod.txt', 'supermod.xml'], 2) ? profile.modTypes.blt : undefined
  const typeRoot = blt ?? (hints.modType ? profile.modTypes?.[hints.modType] : undefined)
  // Unless the archive brings that folder itself (mods/…), the mod goes inside it, even when it
  // has folders that share a name with the game's (BeardLib's own Assets/).
  if (typeRoot && !top.some((n) => n.toLowerCase() === typeRoot.split('/')[0]!.toLowerCase())) {
    const raw = children(unpacked)
    const single = raw.length === 1 && isDir(join(unpacked, raw[0]!))
    const base = single ? unpacked : root
    const folder = single ? '' : `${(hints.packageName ?? 'mod').replace(/[<>:"/\\|?*]/g, '')}/`
    return { root: base, map: (rel) => (skip(rel) ? null : `${typeRoot}/${folder}${rel}`) }
  }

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
