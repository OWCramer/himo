// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { InstalledMod, VariantGroup } from '@shared/types'
import { reloadedDirs } from './reloaded'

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

/** A pak the others need, not a version of them (Kaine_CNS_P and Master_P). */
const SHARED_PART = /\b(master|shared|core|common|required?)\b/i

/**
 * Whether what looks like versions are parts that go together: Custom Nanosuit System lists every outfit by
 * its id, so paks whose .json files have ids of their own can all be used at once (a body, hair and a head;
 * eight masks). `ids` has the ids of each such file beside them.
 */
export function goTogether(ids: string[][]): boolean {
  const all = ids.filter((l) => l.length).map((l) => [...new Set(l.map((x) => x.toLowerCase()))])
  return all.length > 1 && new Set(all.flat()).size === all.flat().length
}

/** The versions a mod comes in, whichever are on. */
export function variantsOf(mod: InstalledMod, files: string[]): VariantGroup[] {
  // A loader's builds for different runtimes (MelonLoader's net35, net6…) are all needed.
  if (mod.loader) return []
  const groups = findVariants(files)
  // Its page said to pick one, and the names don't say which go together: every pak is an option.
  return !groups.length && mod.pickOne ? paksAsOptions(files) : groups
}

/** Everything in a file that could be versions to choose from, for someone who says there are some. */
export function versionsIn(files: string[]): VariantGroup[] {
  const groups = findVariants(files)
  return groups.length ? groups : paksAsOptions(files)
}

/** The files to leave out so only the version called `label` is used, in every choice that has it. */
export function othersOff(files: string[], label: string, groups = findVariants(files)): string[] {
  const is = (o: { label: string }): boolean => o.label.toLowerCase() === label.trim().toLowerCase()
  const chosen = groups.filter((g) => g.options.some(is))
  if (!chosen.length) {
    const has = [...new Set(groups.flatMap((g) => g.options.map((o) => o.label)))]
    throw new Error(has.length ? `It has no version “${label.slice(0, 80)}”. It comes in: ${has.join(', ')}.` : 'It doesn’t come in versions to choose from.')
  }
  return chosen.flatMap((g) => g.options.filter((o) => !is(o)).flatMap((o) => o.files))
}

/** The groups where more than one option is on: what to ask the user about. */
export function variantsToPick(mod: InstalledMod, files: string[]): VariantGroup[] {
  if (mod.allVariants) return []
  const off = new Set(mod.off ?? [])
  return variantsOf(mod, files).filter((g) => g.options.filter((o) => o.files.some((f) => !off.has(f))).length > 1)
}

/** A mod page telling you to use only one of the files ("Select one to install"). */
export const PICK_ONE = /\b(select|choose|pick|install|use|keep)\s+(only\s+)?(one|1)\b(?!\s+(more|of\s+my|mod\b))|\bonly\s+(use|install|choose|pick|keep)\s+(one|1)\b|\bone\s+of\s+(them|these|the\s+(versions|variants|options|colou?rs|files))\b|\bnot\s+(both|all\s+of\s+them)\b/i

/** Mods worth asking their page about: several paks in one folder, or sibling folders. */
export function couldBeVariants(files: string[]): boolean {
  return paksAsOptions(files).length > 0
}

function paksAsOptions(files: string[]): VariantGroup[] {
  const out: VariantGroup[] = []
  for (const [dir, bundles] of bundlesByDir(files)) {
    if (bundles.size < 2) continue
    out.push({ folder: dir, options: [...bundles].map(([base, fs]) => ({ label: base.replace(/_P$/i, '').replace(/[_\-.]+/g, ' ').trim() || base, files: fs })) })
  }
  return out
}

function bundlesByDir(files: string[]): Map<string, Map<string, string[]>> {
  const byDir = new Map<string, Map<string, string[]>>()
  for (const f of files.filter((x) => BUNDLE.test(x))) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
    const base = f.slice(dir ? dir.length + 1 : 0).replace(BUNDLE, '')
    const bundles = byDir.get(dir) ?? new Map<string, string[]>()
    bundles.set(base, [...(bundles.get(base) ?? []), f])
    byDir.set(dir, bundles)
  }
  return byDir
}

function siblingPaks(files: string[]): VariantGroup[] {
  const out: VariantGroup[] = []
  for (const [dir, bundles] of bundlesByDir(files)) {
    // Paks that start the same way may be versions of one thing; others are separate mods.
    const byFirst = new Map<string, string[]>()
    for (const base of bundles.keys()) {
      const first = base.slice(0, 4).toLowerCase()
      byFirst.set(first, [...(byFirst.get(first) ?? []), base])
    }
    for (const bases of byFirst.values()) {
      if (bases.length < 2) continue
      const labels = differences(bases)
      if (!labels) continue
      const options = bases.map((b, i) => ({ label: labels[i]!, files: bundles.get(b)! })).filter((o) => !SHARED_PART.test(o.label))
      if (options.length > 1) out.push({ folder: dir, options })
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
  const ok = (ps: string[], shared: number): boolean => shared >= 3 && ps.every(Boolean) && new Set(ps.map((p) => p.toLowerCase())).size === ps.length
  if (ok(parts, words[0]!.slice(0, pre).join('').length)) return parts
  // Glued on, not a word of its own: Remielle1_P and Remielle2_P.
  const lower = names.map((n) => n.toLowerCase())
  let cp = 0
  while (lower.every((n) => cp < n.length && n[cp] === lower[0]![cp])) cp++
  let cs = 0
  const shortest2 = Math.min(...lower.map((n) => n.length))
  while (cs < shortest2 - cp && lower.every((n) => n[n.length - 1 - cs] === lower[0]![lower[0]!.length - 1 - cs])) cs++
  // Whole words at the end (the shared "_P"), so a name isn't cut mid-word there.
  while (cs > 0 && !SEP.test(names[0]![names[0]!.length - cs]!)) cs--
  const glued = names.map((n) => n.slice(cp, n.length - cs).replace(/^[_\-. ]+|[_\-. ]+$/g, '').replace(/[_\-.]+/g, ' ').trim())
  // Only short tags (numbers, a letter or two): longer differences are separate things.
  if (ok(glued, cp) && glued.every((g) => /^[\da-z]{1,3}$/i.test(g))) return glued
  return null
}

/** Folders for a runtime or platform: a program's builds, which it picks from itself. */
const BUILD_FOLDER = /^(net(standard|coreapp)?\d[\d.]*|net\d+-\w+|x86|x64|x86_64|amd64|arm64|aarch64|win(32|64|-x64|-x86|-arm64)?|linux(64|-x64)?|mac(os)?|osx|32-?bit|64-?bit|bin|lib|runtimes?|native|managed)$/i
/** How games name their own folders: levels of detail, and models by number (np1300, pl0100). */
const GAME_FOLDER = /^(lod_?\d+|[a-z]{1,3}\d{3,})$/i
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
  const whole = reloadedDirs(files)
  for (const [parent, kids] of tree) {
    if (kids.size < 2) continue
    // A Reloaded-II mod's own folders are how its game keeps things: 2k and 4k textures, one for each model.
    if (whole.some((d) => d === '' || parent === d || parent.startsWith(`${d}/`))) continue
    const names = [...kids.keys()].filter((n) => !BUILD_FOLDER.test(n) && !GAME_FOLDER.test(n))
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
  // Every UE4SS script mod has a Scripts/main.lua: that says nothing.
  const content = (s: Set<string>): string[] => [...s].filter((x) => !PROGRAM_FILE.test(x) && !/(^|\/)scripts\/main\.lua$/.test(x))
  const ca = content(a)
  const cb = new Set(content(b))
  if (!ca.length || !cb.size) return 0
  let same = 0
  for (const x of ca) if (cb.has(x)) same++
  return same / Math.min(ca.length, cb.size)
}
