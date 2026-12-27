// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { constants, copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { InstallerChoices, InstallerGroup, InstallerOption, InstallerStep } from '@shared/types'
import { all, child, decodeText, parseXml, type XmlNode } from './xml'

/**
 * Mods that ask what to install (FOMOD, the format Nexus Mods' managers share: fomod/ModuleConfig.xml).
 * The archive holds every option's files; the file says which steps to show, which options each has,
 * what depends on what, and where each option's files go. Nothing in it is run.
 *
 * Archives with numbered folders ("00 Core", "10 Blue Eyes"), an older way of doing the same, are
 * offered as one step with a tick for each.
 */

type State = InstallerOption['state']
interface FileRule { source: string; to: string | null; folder: boolean; priority: number; always: boolean; usable: boolean }
type Test = (env: Env, flags: Map<string, string>) => boolean
interface Option { id: string; name: string; description: string; image?: string; files: FileRule[]; flags: Array<[string, string]>; state(env: Env, flags: Map<string, string>): State }
interface Group { id: string; name: string; pick: InstallerGroup['pick']; options: Option[] }
interface Step { id: string; name: string; visible: Test; groups: Group[] }

export interface Installer {
  name: string
  /** The folder in the archive its paths start from. */
  root: string
  needs: Test
  required: FileRule[]
  steps: Step[]
  patterns: Array<{ test: Test; files: FileRule[] }>
}

/** What the installer can ask about the game as it is. */
export interface Env {
  gameVersion?: string
  /** A path under the game's mod folder (Data/). */
  file(path: string): 'Active' | 'Inactive' | 'Missing'
}

/** The ids chosen in each group, by group; a group that isn't here is as the mod's author suggests. */
export type Given = Record<string, string[]>

export interface Outcome {
  steps: InstallerStep[]
  /** Groups that still need an answer, in words. */
  problems: string[]
  /** There is something to decide. */
  asks: boolean
  choices: InstallerChoices
  files: FileRule[]
}

const entries = (dir: string) => { try { return readdirSync(dir, { withFileTypes: true }) } catch { return [] } }

/** The installer in an unpacked archive, if it has one. Wrapper folders above it are stepped into. */
export function findInstaller(unpacked: string, dataGame: boolean): Installer | null {
  let level = [unpacked]
  for (let depth = 0; depth < 4 && level.length; depth++) {
    for (const dir of level) {
      const fomod = entries(dir).find((e) => e.isDirectory() && e.name.toLowerCase() === 'fomod')
      if (!fomod) continue
      const inside = entries(join(dir, fomod.name))
      const config = inside.find((e) => e.isFile() && e.name.toLowerCase() === 'moduleconfig.xml')
      if (config) return read(join(dir, fomod.name, config.name), dir)
      if (inside.some((e) => /^script\.(cs|vbs)$/i.test(e.name)) && !entries(dir).some((e) => /\.(esp|esm|esl|ba2|bsa)$/i.test(e.name) || /^(data|textures|meshes|scripts)$/i.test(e.name))) {
        throw new Error('This mod’s installer is a program from an older mod manager (a FOMOD script), which Himo doesn’t run. See if its page has a manual download.')
      }
    }
    level = level.flatMap((dir) => entries(dir).filter((e) => e.isDirectory()).slice(0, 50).map((e) => join(dir, e.name)))
  }
  return dataGame ? numbered(unpacked) : null
}

/** "00 Core", "01 Option": each folder is a Data folder of its own. */
function numbered(unpacked: string): Installer | null {
  let root = unpacked
  for (let i = 0; i < 3; i++) {
    const inside = entries(root)
    if (inside.length !== 1 || !inside[0]!.isDirectory()) break
    root = join(root, inside[0]!.name)
  }
  const dirs = entries(root).filter((e) => e.isDirectory() && !e.name.startsWith('.'))
  const parts = dirs.filter((d) => /^\d{2,3}[ ._-]+\S/.test(d.name))
  if (parts.length < 2 || dirs.some((d) => !parts.includes(d) && !/^(docs?|documentation|readmes?|images?|screenshots?|fomod)$/i.test(d.name))) return null
  // Loose plugins beside them are the mod: the folders aren't all there is.
  if (entries(root).some((e) => e.isFile() && /\.(esp|esm|esl|ba2|bsa)$/i.test(e.name))) return null
  parts.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
  const options = parts.map((d, i): Option => ({
    id: `1.1.${i + 1}`, name: d.name.replace(/^\d+[ ._-]+/, ''), description: '', flags: [],
    files: [{ source: d.name, to: '', folder: true, priority: i, always: false, usable: false }],
    state: () => (/^0+\D/.test(d.name) ? 'recommended' : 'optional'),
  }))
  return { name: '', root, needs: () => true, required: [], patterns: [], steps: [{ id: '1', name: 'Parts of this mod', visible: () => true, groups: [{ id: '1.1', name: 'Choose what to install', pick: 'any', options }] }] }
}

const PICKS: Record<string, InstallerGroup['pick']> = { selectexactlyone: 'one', selectatmostone: 'at_most_one', selectatleastone: 'at_least_one', selectall: 'all', selectany: 'any' }
const STATES: Record<string, State> = { required: 'required', recommended: 'recommended', optional: 'optional', notusable: 'unusable', couldbeusable: 'unsure' }

/** The children in the order the file asks for: by name, unless it says otherwise. */
function ordered(parent: XmlNode | undefined, name: string): XmlNode[] {
  const list = all(parent, name)
  const order = parent?.attrs.order?.toLowerCase() ?? 'ascending'
  if (order === 'explicit') return list
  const sorted = [...list].sort((a, b) => (a.attrs.name ?? '').localeCompare(b.attrs.name ?? '', 'en', { sensitivity: 'base' }))
  return order === 'descending' ? sorted.reverse() : sorted
}

function read(file: string, root: string): Installer {
  if (statSync(file).size > 32 * 1024 * 1024) throw new Error('This mod’s installer file is too big to read.')
  const config = child(parseXml(decodeText(readFileSync(file))), 'config')
  if (!config) throw new Error('This mod’s installer (fomod/ModuleConfig.xml) can’t be read.')
  return {
    name: child(config, 'modulename')?.text ?? '',
    root,
    needs: test(child(config, 'moduledependencies')),
    required: rules(child(config, 'requiredinstallfiles')),
    steps: ordered(child(config, 'installsteps'), 'installstep').map((s, si): Step => ({
      id: `${si + 1}`,
      name: s.attrs.name?.trim() ?? '',
      visible: test(child(s, 'visible')),
      groups: ordered(child(s, 'optionalfilegroups'), 'group').map((g, gi): Group => ({
        id: `${si + 1}.${gi + 1}`,
        name: g.attrs.name?.trim() ?? '',
        pick: PICKS[g.attrs.type?.toLowerCase() ?? ''] ?? 'any',
        options: ordered(child(g, 'plugins'), 'plugin').map((p, pi) => option(p, `${si + 1}.${gi + 1}.${pi + 1}`)),
      })),
    })),
    patterns: all(child(child(config, 'conditionalfileinstalls'), 'patterns'), 'pattern').map((p) => ({ test: test(child(p, 'dependencies')), files: rules(child(p, 'files')) })),
  }
}

function option(p: XmlNode, id: string): Option {
  const described = child(p, 'typedescriptor')
  const depends = child(described, 'dependencytype')
  const named = (n: XmlNode | undefined): State => STATES[n?.attrs.name?.toLowerCase() ?? ''] ?? 'optional'
  const otherwise = named(depends ? child(depends, 'defaulttype') : child(described, 'type'))
  const patterns = all(child(depends, 'patterns'), 'pattern').map((x) => ({ test: test(child(x, 'dependencies')), state: named(child(x, 'type')) }))
  return {
    id,
    name: p.attrs.name?.trim() || 'Option',
    description: child(p, 'description')?.text ?? '',
    image: child(p, 'image')?.attrs.path || undefined,
    files: rules(child(p, 'files')),
    flags: all(child(p, 'conditionflags'), 'flag').map((f) => [f.attrs.name ?? '', f.text]),
    state: (env, flags) => patterns.find((x) => x.test(env, flags))?.state ?? otherwise,
  }
}

const slashes = (path: string): string => path.replaceAll('\\', '/').split('/').map((s) => s.trim()).filter((s) => s && s !== '.').join('/')

function rules(node: XmlNode | undefined): FileRule[] {
  return (node?.children ?? []).filter((n) => n.name === 'file' || n.name === 'folder').map((n) => {
    const source = slashes(n.attrs.source ?? '')
    const given = n.attrs.destination
    const folder = n.name === 'folder'
    let to = given === undefined ? source : slashes(given)
    // A file sent to "" or to a folder ("Textures\") keeps its name.
    if (!folder && given !== undefined && (!to || /[\\/]\s*$/.test(given))) to = [to, source.split('/').pop()!].filter(Boolean).join('/')
    const yes = (v?: string): boolean => v === 'true' || v === '1'
    return { source, to: `${source}/${to}`.split('/').includes('..') ? null : to, folder, priority: Number(n.attrs.priority) || 0, always: yes(n.attrs.alwaysinstall), usable: yes(n.attrs.installifusable) }
  })
}

/** Whether a dotted version is at least another. */
export function atLeast(have: string, want: string): boolean {
  const a = have.split('.').map(Number)
  const b = want.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0)
    if (d) return d > 0
  }
  return true
}

/** A <dependencies> element as a question; none is always yes. */
function test(node: XmlNode | undefined): Test {
  if (!node) return () => true
  const parts = node.children.flatMap((n): Test[] => {
    switch (n.name) {
      case 'dependencies': return [test(n)]
      case 'flagdependency': return [(_env, flags) => (flags.get(n.attrs.flag ?? '') ?? '') === (n.attrs.value ?? '')]
      case 'filedependency': return [(env) => env.file(slashes(n.attrs.file ?? '')).toLowerCase() === (n.attrs.state ?? 'Active').toLowerCase()]
      // A version Himo can't read doesn't stand in the way.
      case 'gamedependency': return [(env) => !env.gameVersion || atLeast(env.gameVersion, n.attrs.version ?? '0')]
      // About the mod manager or the script extender of old: Himo does what they ask for.
      default: return []
    }
  })
  if (!parts.length) return () => true
  return node.attrs.operator?.toLowerCase() === 'or' ? (e, f) => parts.some((t) => t(e, f)) : (e, f) => parts.every((t) => t(e, f))
}

const WORDS: Record<InstallerGroup['pick'], string> = { one: 'choose one', at_most_one: 'choose one at most', at_least_one: 'choose at least one', all: '', any: '' }

/** What the installer shows and installs with these choices. */
export function decide(plan: Installer, env: Env, given: Given): Outcome {
  const flags = new Map<string, string>()
  const steps: InstallerStep[] = []
  const problems: string[] = []
  const choices: InstallerChoices = []
  const chosen: FileRule[] = []
  let asks = false
  if (!plan.needs(env, flags)) problems.push('The mod says it needs something this game doesn’t have (another mod, or a newer game version).')
  for (const step of plan.steps) {
    const shown = step.visible(env, flags)
    const groups: InstallerGroup[] = []
    for (const group of step.groups) {
      const states = group.options.map((o) => o.state(env, flags))
      if (!shown) {
        for (const [i, o] of group.options.entries()) chosen.push(...o.files.filter((f) => f.always || (f.usable && states[i] !== 'unusable')))
        continue
      }
      const usable = group.options.filter((_, i) => states[i] !== 'unusable')
      const fixed = group.options.filter((_, i) => states[i] === 'required' || (group.pick === 'all' && states[i] !== 'unusable'))
      const single = group.pick === 'one' || group.pick === 'at_most_one'
      let on: Option[]
      if (given[group.id]) on = usable.filter((o) => given[group.id]!.includes(o.id))
      else {
        on = group.options.filter((_, i) => states[i] === 'recommended')
        if (single) on = on.slice(0, 1)
        if (!on.length && !fixed.length && (group.pick === 'one' || group.pick === 'at_least_one')) on = [group.options.find((_, i) => states[i] === 'optional') ?? usable[0]].filter((o) => !!o)
      }
      // What's required stays, whatever was said; in a group for one, it's the one.
      on = single && fixed.length ? fixed.slice(0, 1) : group.options.filter((o) => fixed.includes(o) || on.includes(o))
      const wrong = (group.pick === 'one' && usable.length > 0 && on.length !== 1) || (group.pick === 'at_most_one' && on.length > 1) || (group.pick === 'at_least_one' && usable.length > 0 && !on.length)
      if (wrong) problems.push(`${group.name || step.name || 'One of the choices'}: ${WORDS[group.pick]}.`)
      const free = usable.filter((o) => !fixed.includes(o)).length
      const open = group.pick !== 'all' && free > 0 && !(single && fixed.length) && !((group.pick === 'one' || group.pick === 'at_least_one') && usable.length === 1)
      if (open) {
        asks = true
        choices.push({ step: step.name, group: group.name, options: on.map((o) => o.name) })
      }
      for (const o of on) for (const [k, v] of o.flags) flags.set(k, v)
      for (const [i, o] of group.options.entries()) chosen.push(...o.files.filter((f) => on.includes(o) || f.always || (f.usable && states[i] !== 'unusable')))
      groups.push({ id: group.id, name: group.name, pick: group.pick, open, options: group.options.map((o, i): InstallerOption => ({ id: o.id, name: o.name, description: o.description || undefined, image: !!o.image, state: states[i]!, on: on.includes(o) })) })
    }
    if (groups.some((g) => g.options.length)) steps.push({ id: step.id, name: step.name, groups })
  }
  const files = [...plan.required, ...chosen, ...plan.patterns.filter((p) => p.test(env, flags)).flatMap((p) => p.files)]
  return { steps, problems, asks, choices, files }
}

/** Earlier choices, by name, as ids in this (perhaps newer) installer. `whole`: every one of them is
 *  still there, and nothing new is asked. */
export function recall(plan: Installer, env: Env, saved: InstallerChoices): { given: Given; whole: boolean } {
  const given: Given = {}
  const left = [...saved]
  let whole = true
  for (const step of plan.steps) {
    for (const group of step.groups) {
      const at = left.findIndex((c) => c.group === group.name && c.step === step.name)
      if (at < 0) continue
      const [was] = left.splice(at, 1)
      const ids = was!.options.map((n) => group.options.find((o) => o.name === n)?.id)
      if (ids.includes(undefined)) { whole = false; if (ids.every((i) => !i)) continue }
      given[group.id] = ids.filter((i) => i !== undefined)
    }
  }
  const now = decide(plan, env, given)
  const known = (c: InstallerChoices[number]): boolean => saved.some((s) => s.step === c.step && s.group === c.group)
  return { given, whole: whole && !now.problems.length && now.choices.every(known) }
}

/** An option's picture, as its path on the disk. */
export function optionImage(plan: Installer, id: string): string | null {
  const image = plan.steps.flatMap((s) => s.groups.flatMap((g) => g.options)).find((o) => o.id === id)?.image
  if (!image) return null
  const path = slashes(image)
  return path.split('/').includes('..') ? null : filesUnder(plan.root).get(path.toLowerCase())?.path ?? null
}

/** Every file in a folder by its path in lower case (links are left out). */
function filesUnder(root: string): Map<string, { path: string; rel: string }> {
  const out = new Map<string, { path: string; rel: string }>()
  const walk = (dir: string, prefix: string): void => {
    for (const e of entries(dir)) {
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`)
      else if (e.isFile()) out.set(`${prefix}${e.name}`.toLowerCase(), { path: join(dir, e.name), rel: `${prefix}${e.name}` })
    }
  }
  walk(root, '')
  return out
}

/** Puts the chosen files into `target`, laid out as they go in the game: under `modRoot` (Data), unless they say so themselves. */
export function lay(plan: Installer, files: FileRule[], target: string, modRoot: string): number {
  const here = filesUnder(plan.root)
  const place = (to: string): string => (modRoot && !to.toLowerCase().startsWith(`${modRoot.toLowerCase()}/`) ? `${modRoot}/${to}` : to)
  const out = new Map<string, { from: string; to: string }>()
  const put = (from: string, to: string): void => { const path = place(to); out.set(path.toLowerCase(), { from, to: path }) }
  // Of two that bring the same file, the higher priority wins; then the later one.
  for (const f of [...files].sort((a, b) => a.priority - b.priority)) {
    if (f.to === null) continue
    if (!f.folder) { const one = here.get(f.source.toLowerCase()); if (one) put(one.path, f.to); continue }
    const under = f.source ? `${f.source.toLowerCase()}/` : ''
    for (const [key, one] of here) {
      if (!key.startsWith(under) || (!under && key.startsWith('fomod/'))) continue
      put(one.path, [f.to, one.rel.slice(under.length)].filter(Boolean).join('/'))
    }
  }
  if (!out.size) throw new Error('With those choices the mod installs nothing. Choose at least one part of it.')
  const uses = new Map<string, number>()
  for (const { from } of out.values()) uses.set(from, (uses.get(from) ?? 0) + 1)
  for (const { from, to } of out.values()) {
    const dest = join(target, ...to.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    const more = uses.get(from)! - 1
    uses.set(from, more)
    if (more > 0) copyFileSync(from, dest, constants.COPYFILE_FICLONE)
    else renameSync(from, dest)
  }
  return out.size
}
