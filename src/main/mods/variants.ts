// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { InstalledMod, VariantGroup } from '@shared/types'

/**
 * Mods that come with versions of the same thing, meant to be used one at a time ("includes
 * white and black versions, select one"). Two shapes are recognised:
 *   - look-alike Unreal paks side by side: Remielle_White_P.pak and Remielle_Black_P.pak (a .pak
 *     with its .utoc, .ucas and .sig counts as one);
 *   - sibling folders holding the same files: White/Remielle_P.pak and Black/Remielle_P.pak.
 * It's a guess from names, so the user can say "use them all".
 */

const BUNDLE = /\.(pak|utoc|ucas|sig)$/i
const SEP = /[_\-. ]+/

export function findVariants(files: string[]): VariantGroup[] {
  return [...siblingPaks(files), ...siblingFolders(files)]
}

/** The groups where more than one option is on: what to ask the user about. */
export function variantsToPick(mod: InstalledMod, files: string[]): VariantGroup[] {
  // A loader's builds for different runtimes (MelonLoader's net35, net6…) are all needed.
  if (mod.allVariants || mod.loader) return []
  const off = new Set(mod.off ?? [])
  return findVariants(files).filter((g) => g.options.filter((o) => o.files.some((f) => !off.has(f))).length > 1)
}

function siblingPaks(files: string[]): VariantGroup[] {
  const byDir = new Map<string, Map<string, string[]>>()
  for (const f of files.filter((x) => BUNDLE.test(x))) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
    const base = f.slice(dir ? dir.length + 1 : 0).replace(BUNDLE, '')
    const bundles = byDir.get(dir) ?? new Map<string, string[]>()
    bundles.set(base, [...(bundles.get(base) ?? []), f])
    byDir.set(dir, bundles)
  }
  const out: VariantGroup[] = []
  for (const [dir, bundles] of byDir) {
    // Paks that start with the same word may be versions of one thing; others are separate mods.
    const byFirst = new Map<string, string[]>()
    for (const base of bundles.keys()) {
      const first = base.split(SEP)[0]!.toLowerCase()
      byFirst.set(first, [...(byFirst.get(first) ?? []), base])
    }
    for (const bases of byFirst.values()) {
      if (bases.length < 2) continue
      const labels = differences(bases)
      if (!labels) continue
      out.push({ folder: dir, options: bases.map((b, i) => ({ label: labels[i]!, files: bundles.get(b)! })) })
    }
  }
  return out
}

/** What tells names apart, once what they share at the start and end is taken off; null when
 *  one of them is just the shared part (Outfit_P and Outfit_Hair_P: an add-on, not a version). */
export function differences(names: string[]): string[] | null {
  const words = names.map((n) => n.split(SEP).filter(Boolean))
  const same = (i: number, at: (w: string[]) => string | undefined): boolean => words.every((w) => at(w)?.toLowerCase() === at(words[0]!)?.toLowerCase())
  const shortest = Math.min(...words.map((w) => w.length))
  let pre = 0
  while (pre < shortest && same(pre, (w) => w[pre])) pre++
  let suf = 0
  while (suf < shortest - pre && same(suf, (w) => w[w.length - 1 - suf])) suf++
  const parts = words.map((w) => w.slice(pre, w.length - suf).join(' '))
  if (words[0]!.slice(0, pre).join('').length < 3 || parts.some((p) => !p) || new Set(parts.map((p) => p.toLowerCase())).size !== parts.length) return null
  return parts
}

/** Folders for a runtime or platform: a program's builds, which it picks from itself. */
const BUILD_FOLDER = /^(net(standard|coreapp)?\d[\d.]*|net\d+-\w+|x86|x64|x86_64|amd64|arm64|aarch64|win(32|64|-x64|-x86|-arm64)?|linux(64|-x64)?|mac(os)?|osx|32-?bit|64-?bit|bin|lib|runtimes?|native|managed)$/i
/** Files a program is made of, rather than a mod's content: the same names in two folders don't
 *  make them versions of each other. */
const PROGRAM_FILE = /\.(dll|so|dylib|exe|pdb|xml|json|config|deps|runtimeconfig|ini|txt|md|log|cfg|toml|yaml|yml)$/i

function siblingFolders(files: string[]): VariantGroup[] {
  // parent folder → child folder → the files under it, relative to the child.
  const tree = new Map<string, Map<string, Set<string>>>()
  for (const f of files) {
    const parts = f.split('/')
    for (let i = 0; i < parts.length - 1; i++) {
      const parent = parts.slice(0, i).join('/')
      const child = parts[i]!
      const rest = parts.slice(i + 1).join('/').toLowerCase()
      const kids = tree.get(parent) ?? new Map<string, Set<string>>()
      kids.set(child, (kids.get(child) ?? new Set()).add(rest))
      tree.set(parent, kids)
    }
  }
  const out: VariantGroup[] = []
  for (const [parent, kids] of tree) {
    if (kids.size < 2) continue
    const names = [...kids.keys()].filter((n) => !BUILD_FOLDER.test(n))
    // Folders are versions of each other when most of what's in them has the same names.
    const alike = names.filter((a) => names.some((b) => b !== a && overlap(kids.get(a)!, kids.get(b)!) >= 0.5))
    if (alike.length < 2) continue
    const prefix = parent ? `${parent}/` : ''
    out.push({ folder: parent, options: alike.map((name) => ({ label: name, files: files.filter((f) => f.startsWith(`${prefix}${name}/`)) })) })
  }
  // A group inside another group's option is the same choice seen deeper down.
  return out.filter((g) => !out.some((o) => o !== g && o.options.some((x) => x.files.length && g.folder.startsWith(`${o.folder ? `${o.folder}/` : ''}${x.label}`))))
}

function overlap(a: Set<string>, b: Set<string>): number {
  const content = (s: Set<string>): string[] => [...s].filter((x) => !PROGRAM_FILE.test(x))
  const ca = content(a)
  const cb = new Set(content(b))
  if (!ca.length || !cb.size) return 0
  let same = 0
  for (const x of ca) if (cb.has(x)) same++
  return same / Math.min(ca.length, cb.size)
}
