// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BethesdaInfo, BethesdaPlugin } from '@shared/types'
import { resolveFiles } from '../mods/deploy'
import { resolveCaseInsensitive } from '../mods/layout'
import type { GameFolder, GameState } from '../mods/staging'
import { readJson, writeJson } from '../store'
import type { BethesdaGame } from './games'

/**
 * A Bethesda game's plugins: which of its mods' plugins are on, in what order, kept in the game's
 * plugins.txt. Himo writes only the lines for its own mods' plugins (others, the game's Creation
 * Club content or another manager's, are left as they are), and remembers which those are, so a
 * purge takes exactly them out again. The user's order and what they turned off are kept per game.
 */

const PLUGIN = /^data\/[^/]+\.(esp|esm|esl)$/i

interface Saved { managed: string[]; order: string[]; off: string[] }
const savedOf = (folder: GameFolder): string => join(folder.root, 'plugins.json')
export function loadSaved(folder: GameFolder): Saved {
  const s = readJson<Partial<Saved>>(savedOf(folder), {})
  return { managed: s.managed ?? [], order: s.order ?? [], off: s.off ?? [] }
}
export function saveSaved(folder: GameFolder, s: Saved): void {
  writeJson(savedOf(folder), s)
}

/** What a plugin's header says: its masters, and whether it's a master or a light plugin. */
export function readHeader(file: string, game: BethesdaGame): { masters: string[]; master: boolean; light: boolean } {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(64 * 1024)
    const n = readSync(fd, buf, 0, buf.length, 0)
    const data = buf.subarray(0, n)
    if (data.length < 24 || data.toString('latin1', 0, 4) !== 'TES4') return { masters: [], master: false, light: false }
    const size = data.readUInt32LE(4)
    const flags = data.readUInt32LE(8)
    const start = game.master === 'Oblivion.esm' ? 20 : 24
    const masters: string[] = []
    for (let at = start; at + 6 <= Math.min(data.length, start + size);) {
      const type = data.toString('latin1', at, at + 4)
      const len = data.readUInt16LE(at + 4)
      if (type === 'MAST') masters.push(data.toString('latin1', at + 6, at + 6 + len).replace(/\0.*$/s, ''))
      at += 6 + len
    }
    const ext = file.toLowerCase().split('.').pop()
    const starfield = game.master === 'Starfield.esm'
    return {
      masters,
      master: (flags & 0x1) !== 0 || ext === 'esm' || ext === 'esl',
      light: ext === 'esl' || (starfield ? (flags & 0x100) !== 0 : (flags & 0x200) !== 0 && game.stars),
    }
  } catch {
    return { masters: [], master: false, light: false }
  } finally {
    closeSync(fd)
  }
}

/** The plugins the enabled mods bring, in load order: the user's order, then the rest by mod
 *  priority. With what each needs, and which of those aren't there. */
export function pluginList(folder: GameFolder, state: GameState, game: BethesdaGame): BethesdaPlugin[] {
  const saved = loadSaved(folder)
  const { winners } = resolveFiles(folder, state)
  const found: BethesdaPlugin[] = []
  for (const { path, mod } of winners.values()) {
    if (!PLUGIN.test(path)) continue
    const name = path.split('/').pop()!
    const head = readHeader(join(folder.modDir(mod), ...path.split('/')), game)
    found.push({ name, mod, modName: state.mods.find((m) => m.key === mod)?.name ?? mod, on: !saved.off.includes(name.toLowerCase()), ...head, missing: [] })
  }
  const rank = (p: BethesdaPlugin): number => { const i = saved.order.indexOf(p.name.toLowerCase()); return i < 0 ? saved.order.length + found.indexOf(p) : i }
  const ordered = [...found].sort((a, b) => rank(a) - rank(b))
  // Masters a plugin needs that neither the game nor an earlier plugin provides.
  const here = (name: string): boolean => existsSync(resolveCaseInsensitive(folder.install, `Data/${name}`))
  for (const [i, p] of ordered.entries()) {
    p.missing = p.masters.filter((m) => {
      const ours = ordered.findIndex((q) => q.name.toLowerCase() === m.toLowerCase())
      if (ours >= 0) return ours > i || !ordered[ours]!.on
      return !here(m)
    })
  }
  return ordered
}

/** Masters before what needs them, keeping the order otherwise (like LOOT's first rule). */
export function sortPlugins(plugins: BethesdaPlugin[]): BethesdaPlugin[] {
  const byName = new Map(plugins.map((p) => [p.name.toLowerCase(), p]))
  const out: BethesdaPlugin[] = []
  const seen = new Set<string>()
  const visit = (p: BethesdaPlugin, path: Set<string>): void => {
    const key = p.name.toLowerCase()
    if (seen.has(key) || path.has(key)) return
    path.add(key)
    for (const m of p.masters) { const q = byName.get(m.toLowerCase()); if (q) visit(q, path) }
    seen.add(key)
    out.push(p)
  }
  // The game loads masters (ESM, ESL) before the rest whatever the list says: list them so.
  for (const p of plugins.filter((x) => x.master)) visit(p, new Set())
  for (const p of plugins) visit(p, new Set())
  return out
}

/** The game's plugins.txt, for this game here (null where Himo can't tell where it is). */
export function pluginsFile(game: BethesdaGame, folders: { local: string } | null): string | null {
  return folders ? join(folders.local, game.localDir, 'plugins.txt') : null
}

/**
 * Brings plugins.txt in line with what's deployed: Himo's lines for the plugins now in the game,
 * in order, on or off; none for the ones that aren't any more. Everything else in the file stays.
 */
export function syncPluginsFile(folder: GameFolder, state: GameState, game: BethesdaGame, file: string | null): void {
  if (!file) return
  const saved = loadSaved(folder)
  const deployed = new Set((state.deployment?.files ?? []).filter((f) => PLUGIN.test(f.path)).map((f) => f.path.split('/').pop()!.toLowerCase()))
  const list = state.deployment ? pluginList(folder, state, game).filter((p) => deployed.has(p.name.toLowerCase())) : []
  const ours = new Set([...saved.managed, ...list.map((p) => p.name.toLowerCase())])
  if (!ours.size && !existsSync(file)) return
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []
  // The user's own file as it was before Himo first changed it.
  const original = join(folder.root, 'plugins.txt.before-himo')
  if (existsSync(file) && !existsSync(original)) copyFileSync(file, original)
  const kept = lines.filter((l) => l.trim() && !ours.has(l.trim().replace(/^\*/, '').toLowerCase()))
  const added = list.filter((p) => game.stars || p.on).map((p) => `${game.stars && p.on ? '*' : ''}${p.name}`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${[...kept, ...added].join('\r\n')}\r\n`)
  saveSaved(folder, { ...saved, managed: list.map((p) => p.name.toLowerCase()) })
}

/** Whether the custom .ini has what loose files need: [Archive] bInvalidateOlderFiles=1 and an
 *  empty sResourceDataDirsFinal (so files in Data/ win over the game's archives). */
export function looseFilesReady(ini: string): boolean {
  if (!existsSync(ini)) return false
  const text = readFileSync(ini, 'utf8')
  const section = /\[Archive\]([\s\S]*?)(?=^\s*\[|$(?![\s\S]))/im.exec(text)?.[1] ?? ''
  return /^\s*bInvalidateOlderFiles\s*=\s*1\s*$/im.test(section) && /^\s*sResourceDataDirsFinal\s*=\s*$/im.test(section)
}

/** Adds those two lines to the custom .ini (made if there's none), keeping a copy of it first. */
export function enableLooseFiles(ini: string, backupDir: string): void {
  let text = existsSync(ini) ? readFileSync(ini, 'utf8') : ''
  if (existsSync(ini)) { mkdirSync(backupDir, { recursive: true }); copyFileSync(ini, join(backupDir, `${ini.split(/[\\/]/).pop()}.before-himo`)) }
  const set = (key: string, value: string): void => {
    const line = `${key}=${value}`
    const section = /^\[Archive\][^\S\r\n]*\r?$/im.exec(text)
    if (!section) { text = `${text.trimEnd()}${text.trim() ? '\r\n\r\n' : ''}[Archive]\r\n${line}\r\n`; return }
    const start = section.index + section[0].length
    const next = /^\s*\[/m.exec(text.slice(start))
    const end = next ? start + next.index : text.length
    const body = text.slice(start, end)
    const existing = new RegExp(`^\\s*${key}\\s*=.*$`, 'im')
    const nextBody = existing.test(body) ? body.replace(existing, line) : `${body.replace(/\s*$/, '')}\r\n${line}\r\n`
    text = text.slice(0, start) + nextBody + text.slice(end)
  }
  set('bInvalidateOlderFiles', '1')
  set('sResourceDataDirsFinal', '')
  mkdirSync(dirname(ini), { recursive: true })
  writeFileSync(ini, text)
}

/** The whole picture for the game page. */
export function bethesdaInfo(folder: GameFolder, state: GameState, game: BethesdaGame, file: string | null, ini: string | null): BethesdaInfo {
  const plugins = pluginList(folder, state, game)
  const { winners } = resolveFiles(folder, state)
  const paths = [...winners.values()].map((w) => w.path)
  // Loose files: anything in Data/ that isn't a plugin, an archive or a script extender's own.
  const loose = paths.some((p) => /^data\//i.test(p) && !PLUGIN.test(p) && !/\.(ba2|bsa)$/i.test(p) && !/^data\/(f4se|skse|sfse|nvse|fose|obse)\//i.test(p))
  const ext = game.extender
  const needsExtender = !!ext && paths.some((p) => p.toLowerCase().startsWith(`${ext.plugins.toLowerCase()}/`))
  return {
    game: game.name,
    plugins,
    pluginsFile: file,
    stars: game.stars,
    looseFiles: game.looseIni ? { needed: loose, ready: !!ini && looseFilesReady(ini), ini } : undefined,
    extender: ext ? { name: ext.name, needed: needsExtender, installed: existsSync(resolveCaseInsensitive(folder.install, ext.loader)), url: ext.url, loader: ext.loader } : undefined,
  }
}
