// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { load } from 'js-yaml'
import type { BethesdaPlugin, PluginNote } from '@shared/types'
import { atLeast } from '../mods/fomod'
import { resolveCaseInsensitive } from '../mods/layout'
import { cached, SourceError } from '../sources/http'
import type { BethesdaGame } from './games'
import { fileVersion, perFile } from './versions'

/**
 * Load order by LOOT's masterlist: the rules the LOOT project (loot.github.io) keeps for each game,
 * about which plugins load after which, what doesn't go together, and what needs cleaning. The list
 * is public domain (CC0) and fetched from GitHub once a day; the sorting here is Himo's own, by the
 * same rules in the same order of importance: masters, the list's rules, its groups, then which of
 * two that change the same things changes more.
 */
const LISTS: Record<string, string> = {
  'Fallout 4': 'fallout4', 'Fallout 4 VR': 'fallout4', 'Skyrim Special Edition': 'skyrimse', 'Skyrim VR': 'skyrimse',
  Starfield: 'starfield', Skyrim: 'skyrim', 'Fallout: New Vegas': 'falloutnv', 'Fallout 3': 'fallout3', Oblivion: 'oblivion',
}
/** The masterlists' format: a newer one could change what rules mean. */
const FORMAT = 'v0.29'

interface Ref { name: string; condition?: string; display?: string }
interface Note { type: string; text: string; condition?: string }
interface Entry { name: string; group?: string; after: Ref[]; req: Ref[]; inc: Ref[]; msg: Note[]; dirty: Array<{ crc: number; util: string }> }
export interface Masterlist { groups: Record<string, string[]>; plugins: Entry[] }

const lists = new Map<string, Masterlist>()
const loading = new Map<string, Promise<Masterlist | null>>()

export const masterlist = (game: BethesdaGame): Masterlist | undefined => lists.get(LISTS[game.name] ?? '')

/** Gets the game's list (from the disk when it's a day old at most); null when there's none to be had. */
export function loadMasterlist(game: BethesdaGame): Promise<Masterlist | null> {
  const name = LISTS[game.name]
  if (!name) return Promise.resolve(null)
  const going = loading.get(name)
  if (going) return going
  const next = cached(`loot-${name}-${FORMAT}`, 86_400_000, async () => {
    const r = await fetch(`https://raw.githubusercontent.com/loot/${name}/${FORMAT}/masterlist.yaml`, { signal: AbortSignal.timeout(30_000) })
    if (!r.ok) throw new SourceError(`LOOT’s list couldn’t be fetched (${r.status}).`)
    return readMasterlist(await r.text())
  }).then((l) => { lists.set(name, l); return l }, () => null).finally(() => {
    // Asked for again later: a new day's list, or one that couldn't be had now.
    setTimeout(() => loading.delete(name), lists.has(name) ? 3_600_000 : 60_000).unref()
  })
  loading.set(name, next)
  return next
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const words = (v: unknown): string => {
  if (typeof v === 'string') return v
  const langs = list(v) as Array<{ lang?: string; text?: string }>
  return String((langs.find((l) => l?.lang === 'en') ?? langs[0])?.text ?? '')
}
const ref = (v: unknown): Ref => (typeof v === 'string' ? { name: v } : { name: String((v as Ref)?.name ?? ''), condition: (v as Ref)?.condition, display: words((v as { display?: unknown })?.display) || undefined })
/** The list's text has links in Markdown: only their words are kept. */
const unlinked = (s: string): string => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]{1,2}(\S[^*_`]*)[*_`]{1,2}/g, '$1').trim()

export function readMasterlist(yaml: string): Masterlist {
  const doc = load(yaml) as { groups?: Array<{ name: string; after?: string[] }>; plugins?: Array<Record<string, unknown>> }
  if (!doc || !Array.isArray(doc.plugins)) throw new Error('LOOT’s list can’t be read.')
  return {
    groups: Object.fromEntries((doc.groups ?? []).map((g) => [g.name, list(g.after).map(String)])),
    plugins: doc.plugins.map((p): Entry => ({
      name: String(p.name),
      group: typeof p.group === 'string' ? p.group : undefined,
      after: list(p.after).map(ref), req: list(p.req).map(ref), inc: list(p.inc).map(ref),
      msg: (list(p.msg) as Array<Record<string, unknown>>).map((m) => ({ type: String(m.type ?? 'say'), condition: m.condition as string | undefined, text: list(m.subs).reduce<string>((s, sub, i) => s.replaceAll(`{${i}}`, String(sub)), words(m.content)) })),
      dirty: (list(p.dirty) as Array<Record<string, unknown>>).map((d) => ({ crc: Number(d.crc) >>> 0, util: unlinked(String(d.util ?? '')) })),
    })),
  }
}

// What the list's conditions can ask.

export interface Around {
  install: string
  /** A plugin the game loads, by name in lower case. */
  active(name: string): boolean
  isMaster(name: string): boolean
  /** A file the mods bring that isn't in the game yet: where it is now. */
  staged(rel: string): string | undefined
  /** Names in a folder under the game's, the mods' included. */
  names(dir: string): string[]
}

const isPattern = (path: string): boolean => /[:\\*?|]/.test(path)
const patterns = new Map<string, RegExp | null>()
function pattern(text: string): RegExp | null {
  let r = patterns.get(text)
  if (r === undefined) { try { r = new RegExp(`^(?:${text})$`, 'i') } catch { r = null } patterns.set(text, r) }
  return r
}

/** Under Data/ unless it steps out of it ("../f4se_loader.exe"); never out of the game's folder. */
function under(path: string): string | null {
  const parts = ['Data']
  for (const p of path.split('/')) { if (p === '..') { if (!parts.length) return null; parts.pop() } else if (p && p !== '.') parts.push(p) }
  return parts.join('/')
}
function find(a: Around, path: string): string | undefined {
  const rel = under(path)
  if (!rel) return undefined
  const staged = a.staged(rel)
  if (staged) return staged
  const here = resolveCaseInsensitive(a.install, rel)
  return existsSync(here) ? here : undefined
}
/** The files a condition's path means: one, or in a pattern's folder all that match its last part. */
function matching(a: Around, path: string): string[] {
  const cut = path.lastIndexOf('/')
  const [dir, last] = [path.slice(0, cut + 1), path.slice(cut + 1)]
  if (!isPattern(last)) return find(a, path) ? [path] : []
  const folder = under(dir)
  const re = pattern(last)
  return folder === null || !re ? [] : a.names(folder).filter((n) => re.test(n)).map((n) => dir + n)
}

const crcOf = perFile((path) => (statSync(path).size > 512 * 1024 * 1024 ? 0 : crc32(readFileSync(path))))

/** "1.2.3" from a plugin's description. */
const pluginVersion = perFile((path): string | undefined => {
  const head = readFileSync(path).subarray(0, 64 * 1024)
  const at = head.indexOf('SNAM')
  if (at < 0) return undefined
  const text = head.toString('latin1', at + 6, at + 6 + head.readUInt16LE(at + 4)).replace(/\0.*$/s, '')
  return (/(?:version|ver|v)[:. ]*(\d+(?:\.\d+)*)/i.exec(text) ?? /\b(\d+(?:\.\d+)+)\b/.exec(text))?.[1]
})
const versionOf = (path: string): string | undefined => (/\.(exe|dll)$/i.test(path) ? fileVersion(path) : /\.(esp|esm|esl)$/i.test(path) ? pluginVersion(path) : undefined)

/** Whether a condition holds; undefined when it asks something Himo can't answer. */
export function holds(condition: string | undefined, a: Around): boolean | undefined {
  if (!condition) return true
  const tokens = condition.match(/"[^"]*"|\w+|[<>=!]=|[<>(),]|\S/g) ?? []
  let i = 0
  const text = (): string => { const t = tokens[i++]; if (!t?.startsWith('"')) throw new Error('text'); return t.slice(1, -1) }
  const expect = (t: string): void => { if (tokens[i++] !== t) throw new Error(t) }
  const compare = (): ((have: string | undefined) => boolean) => {
    let want: string | undefined
    let op: string | undefined
    for (let n = 0; n < 2; n++) { expect(','); if (tokens[i]?.startsWith('"')) want = text(); else op = tokens[i++] }
    return (have) => {
      // LOOT takes no version (or no file) as the lowest there is.
      const [h, w] = [(have ?? '0').replace(/[^\d.].*$/, '') || '0', want!.replace(/[^\d.].*$/, '') || '0']
      const up = atLeast(h, w)
      const down = atLeast(w, h)
      switch (op) { case '==': return up && down; case '!=': return !(up && down); case '<': return !up; case '>': return !down; case '<=': return down; case '>=': return up; default: throw new Error('op') }
    }
  }
  const call = (name: string): boolean => {
    expect('(')
    const path = text()
    const actives = (): string[] => a.names('Data').filter((n) => /\.(esp|esm|esl)$/i.test(n) && a.active(n.toLowerCase()) && pattern(path)?.test(n))
    let out: boolean
    switch (name) {
      case 'file': out = matching(a, path).length > 0; break
      case 'readable': { const f = find(a, path); try { out = !!f && (statSync(f), true) } catch { out = false } break }
      case 'active': out = isPattern(path) ? actives().length > 0 : a.active(path.toLowerCase()); break
      case 'many': out = matching(a, path).length > 1; break
      case 'many_active': out = actives().length > 1; break
      case 'is_master': out = a.isMaster(path.toLowerCase()); break
      case 'checksum': { expect(','); const want = parseInt(tokens[i++] ?? '', 16); const f = find(a, path); out = !!f && crcOf(f) === want >>> 0; break }
      case 'version': case 'product_version': { const ok = compare(); const f = find(a, path); out = ok(f && versionOf(f)); break }
      default: throw new Error(name)
    }
    expect(')')
    return out
  }
  const one = (): boolean => {
    const t = tokens[i++]
    if (t === 'not') return !one()
    if (t === '(') { const v = either(); expect(')'); return v }
    if (!t) throw new Error('end')
    return call(t)
  }
  const both = (): boolean => { let v = one(); while (tokens[i] === 'and') { i++; v = one() && v } return v }
  const either = (): boolean => { let v = both(); while (tokens[i] === 'or') { i++; v = both() || v } return v }
  try { const v = either(); return i === tokens.length ? v : undefined } catch { return undefined }
}

const indexes = new WeakMap<Masterlist, { exact: Map<string, Entry[]>; patterns: Entry[] }>()
/** All the list says about a plugin. */
function about(l: Masterlist, name: string): Entry[] {
  let x = indexes.get(l)
  if (!x) {
    x = { exact: new Map(), patterns: [] }
    for (const p of l.plugins) {
      if (isPattern(p.name)) x.patterns.push(p)
      else x.exact.set(p.name.toLowerCase(), [...(x.exact.get(p.name.toLowerCase()) ?? []), p])
    }
    indexes.set(l, x)
  }
  return [...(x.exact.get(name.toLowerCase()) ?? []), ...x.patterns.filter((p) => pattern(p.name)?.test(name))]
}

/** What to tell the user about a plugin: what it lacks, what it doesn't go with, and the list's own notes. */
export function notesOn(l: Masterlist, name: string, a: Around): PluginNote[] {
  const out: PluginNote[] = []
  const entries = about(l, name)
  const label = (r: Ref): string => unlinked(r.display ?? r.name.split('/').pop()!)
  for (const e of entries) {
    for (const r of e.req) if (holds(r.condition, a) === true && !matching(a, r.name).length) out.push({ level: 'error', text: `Needs ${label(r)}, which isn’t here.` })
    for (const r of e.inc) if (holds(r.condition, a) === true && (/\.(esp|esm|esl)$/i.test(r.name) && !isPattern(r.name) ? a.active(r.name.toLowerCase()) : matching(a, r.name).length > 0)) out.push({ level: 'error', text: `Doesn’t go with ${label(r)}.` })
    for (const m of e.msg) if (m.text && holds(m.condition, a) === true) out.push({ level: m.type === 'error' ? 'error' : m.type === 'warn' ? 'warn' : 'say', text: unlinked(m.text) })
  }
  const dirty = entries.flatMap((e) => e.dirty)
  if (dirty.length) {
    const file = find(a, name)
    const crc = file && crcOf(file)
    const hit = crc ? dirty.find((d) => d.crc === crc) : undefined
    if (hit) out.push({ level: 'say', text: `Has leftover edits its author didn’t mean to keep. ${hit.util || 'xEdit'} can clean it; most players can leave it.` })
  }
  return out.filter((n, i) => out.findIndex((x) => x.text === n.text) === i)
}

/** The records of its masters a plugin changes, as "master|id" (none when it's too large to read). */
const overrides = perFile((path): Set<string> => {
  const out = new Set<string>()
  if (statSync(path).size > 200 * 1024 * 1024) return out
  const b = readFileSync(path)
  if (b.toString('latin1', 0, 4) !== 'TES4') return out
  const end = 24 + b.readUInt32LE(4)
  const masters: string[] = []
  for (let at = 24; at + 6 <= end;) { const len = b.readUInt16LE(at + 4); if (b.toString('latin1', at, at + 4) === 'MAST') masters.push(b.toString('latin1', at + 6, at + 6 + len).replace(/\0.*$/s, '').toLowerCase()); at += 6 + len }
  for (let at = end; at + 24 <= b.length;) {
    // A group's own records follow its header, so stepping over the header goes into it.
    if (b.readUInt32LE(at) === 0x50555247) { at += 24; continue }
    const id = b.readUInt32LE(at + 12)
    const master = masters[id >>> 24]
    if (master) out.add(`${master}|${id & 0xffffff}`)
    at += 24 + b.readUInt32LE(at + 4)
  }
  return out
})

/**
 * The plugins in the order to load them. What the user has now decides wherever the rules don't.
 * A rule that would go against a more important one (a circle) is left out.
 */
export function sortWithLoot(plugins: BethesdaPlugin[], l: Masterlist, a: Around, game: BethesdaGame, fileOf: (p: BethesdaPlugin) => string): BethesdaPlugin[] {
  // The game loads masters before the rest whatever the list says.
  return [...arrange(plugins.filter((p) => p.master), l, a, game, fileOf), ...arrange(plugins.filter((p) => !p.master), l, a, game, fileOf)]
}

function arrange(plugins: BethesdaPlugin[], l: Masterlist, a: Around, game: BethesdaGame, fileOf: (p: BethesdaPlugin) => string): BethesdaPlugin[] {
  const n = plugins.length
  if (n < 2) return plugins
  const size = Math.ceil(n / 32)
  // reach[i] has a bit for every plugin that comes after i.
  const reach = plugins.map(() => new Uint32Array(size))
  const before = (x: number, y: number): boolean => (reach[x]![y >>> 5]! & (1 << (y & 31))) !== 0
  const add = (x: number, y: number): void => {
    if (x === y || before(x, y) || before(y, x)) return
    for (let i = 0; i < n; i++) {
      if (i !== x && !before(i, x)) continue
      const r = reach[i]!
      for (let k = 0; k < size; k++) r[k]! |= reach[y]![k]!
      r[y >>> 5]! |= 1 << (y & 31)
    }
  }
  const index = new Map(plugins.map((p, i) => [p.name.toLowerCase(), i]))
  for (const [i, p] of plugins.entries()) for (const m of p.masters) { const j = index.get(m.toLowerCase()); if (j !== undefined) add(j, i) }
  const entries = plugins.map((p) => about(l, p.name))
  for (const [i, list] of entries.entries()) {
    for (const r of list.flatMap((e) => [...e.req, ...e.after])) {
      if (holds(r.condition, a) === false) continue
      if (!isPattern(r.name)) { const j = index.get(r.name.toLowerCase()); if (j !== undefined) add(j, i); continue }
      const re = pattern(r.name)
      if (re) for (const [j, p] of plugins.entries()) if (re.test(p.name)) add(j, i)
    }
  }
  // Groups: everything in one that comes earlier, straight or by way of others.
  const earlier = new Map<string, Set<string>>()
  const collect = (g: string, seen = new Set<string>()): Set<string> => { for (const x of l.groups[g] ?? []) if (!seen.has(x)) { seen.add(x); collect(x, seen) } return seen }
  const groupOf = entries.map((list) => list.findLast((e) => e.group)?.group ?? 'default')
  for (const g of new Set(groupOf)) earlier.set(g, collect(g))
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (groupOf[i] !== groupOf[j] && earlier.get(groupOf[j]!)!.has(groupOf[i]!)) add(i, j)
  // Two that change the same records: the one that changes more first, so the smaller one's changes show.
  if (game.stars && game.name !== 'Starfield') {
    const sets = plugins.map((p) => overrides(fileOf(p)) ?? new Set<string>())
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const [x, y] = [sets[i]!, sets[j]!]
        if (x.size === y.size || !x.size || !y.size || before(i, j) || before(j, i)) continue
        const [small, large] = x.size < y.size ? [x, y] : [y, x]
        let shared = false
        for (const r of small) if (large.has(r)) { shared = true; break }
        if (shared) add(x.size > y.size ? i : j, x.size > y.size ? j : i)
      }
    }
  }
  // The earliest in the order there is now, of those nothing left has to come before.
  const left = new Set(plugins.keys())
  const out: BethesdaPlugin[] = []
  while (left.size) {
    let next = -1
    for (const i of left) { let free = true; for (const j of left) if (j !== i && before(j, i)) { free = false; break } if (free) { next = i; break } }
    if (next < 0) next = left.values().next().value!
    left.delete(next)
    out.push(plugins[next]!)
  }
  return out
}

/** A folder's names, for conditions (none when it isn't there). */
export function namesIn(install: string, dir: string): string[] {
  try { return readdirSync(dir ? resolveCaseInsensitive(install, dir) : join(install)) } catch { return [] }
}
