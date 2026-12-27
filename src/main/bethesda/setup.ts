// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BethesdaInfo, BethesdaPlugin, GameDetail, SetupProblem } from '@shared/types'
import { resolveFiles } from '../mods/deploy'
import { atLeast, type Env } from '../mods/fomod'
import { resolveCaseInsensitive } from '../mods/layout'
import type { GameFolder, GameState } from '../mods/staging'
import type { BethesdaGame } from './games'
import { masterlist, namesIn, notesOn, type Around } from './loot'
import { looseFilesReady, nameIn, pluginList, readHeader } from './plugins'
import { ba2Version, checkDll, extenderVersions, fileVersion, perFile } from './versions'

/**
 * A Bethesda game as it will be once its mods are in it: the game's folder with the mods' files
 * over it. From that, what will go wrong: a script extender or .dll mods for another version of the
 * game, archives it can't read, too many plugins.
 */
interface View {
  folder: GameFolder
  state: GameState
  game: BethesdaGame
  version?: string
  winners: Map<string, { path: string; mod: string }>
  plugins: BethesdaPlugin[]
  /** Plugins the game loads, ours and others, by name in lower case. */
  active: Map<string, { light: boolean; master: boolean }>
  /** Where a file is: a mod's, or the game's. Undefined for one that a mod that's off left there. */
  find(rel: string): string | undefined
}

const headerOf = new Map<string, (path: string) => ReturnType<typeof readHeader> | undefined>()
/** A plugin's header, kept until the file changes (there can be hundreds, asked about on every look). */
export function header(path: string, game: BethesdaGame): ReturnType<typeof readHeader> {
  let read = headerOf.get(game.name)
  if (!read) headerOf.set(game.name, read = perFile((p) => readHeader(p, game)))
  return read(path) ?? { masters: [], master: false, light: false }
}

export function look(folder: GameFolder, state: GameState, game: BethesdaGame, pluginsTxt: string | null): View {
  const resolved = resolveFiles(folder, state)
  const { winners } = resolved
  // Himo's files that are in the game but won't be after the next deploy aren't the game's.
  const leaving = new Set((state.deployment?.files ?? []).map((f) => f.path.toLowerCase()).filter((p) => !winners.has(p)))
  const find = (rel: string): string | undefined => {
    const w = winners.get(rel.toLowerCase())
    if (w) return join(folder.modDir(w.mod), ...w.path.split('/'))
    if (leaving.has(rel.toLowerCase())) return undefined
    const here = resolveCaseInsensitive(folder.install, rel)
    return existsSync(here) ? here : undefined
  }
  const plugins = pluginList(folder, state, game, resolved)
  const ours = new Set(plugins.map((p) => p.name.toLowerCase()))
  const active: View['active'] = new Map()
  for (const p of plugins) if (p.on) active.set(p.name.toLowerCase(), { light: p.light, master: p.master })
  const others = [game.master, ...game.dlc ?? [], ...(game.creations ? lines(join(folder.install, game.creations)) : []), ...(pluginsTxt ? lines(pluginsTxt).filter((l) => !game.stars || l.startsWith('*')) : [])]
  for (const line of others) {
    const name = nameIn(line)
    if (ours.has(name) || active.has(name)) continue
    const at = find(`Data/${name}`)
    if (at) { const h = header(at, game); active.set(name, { light: h.light, master: h.master }) }
  }
  return { folder, state, game, version: fileVersion(resolveCaseInsensitive(folder.install, game.exe)), winners, plugins, active, find }
}

const lines = (file: string): string[] => { try { return readFileSync(file, 'latin1').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) } catch { return [] } }

export function around(v: View): Around {
  const dirs = new Map<string, string[]>()
  return {
    install: v.folder.install,
    active: (name) => v.active.has(name),
    isMaster: (name) => { const p = v.active.get(name); if (p) return p.master; const at = v.find(`Data/${name}`); return !!at && header(at, v.game).master },
    staged: (rel) => (v.winners.has(rel.toLowerCase()) ? v.find(rel) : undefined),
    names(dir) {
      const key = dir.toLowerCase()
      let names = dirs.get(key)
      if (!names) {
        const under = key ? `${key}/` : ''
        const mods = [...v.winners.values()].filter((w) => w.path.toLowerCase().startsWith(under) && !w.path.slice(under.length).includes('/')).map((w) => w.path.slice(under.length))
        dirs.set(key, names = [...new Map([...namesIn(v.folder.install, dir), ...mods].map((n) => [n.toLowerCase(), n])).values()])
      }
      return names
    },
  }
}

/** What a mod's installer may ask about the game: which plugins are on, which files are there. */
export function installerEnv(v: View): Env {
  return {
    gameVersion: v.version,
    file(path) {
      const rel = path.replace(/^data\//i, '')
      if (!v.find(`Data/${rel}`)) return 'Missing'
      return /\.(esp|esm|esl)$/i.test(rel) && !v.active.has(rel.toLowerCase()) ? 'Inactive' : 'Active'
    },
  }
}

/** Licences, readmes and a mod's own installer: the game never opens them. */
const READING = /^data\/([^/]+\.(txt|md|pdf|html?|rtf|docx?)|[^/]*(licen[cs]e|readme|changelog)[^/]*|(licen[cs]es?|docs?|documentation|readmes?|fomod)\/.+)$/i
/** A loose file the game would load: anything in Data/ that isn't a plugin, an archive, a script extender's own or only for people to read. */
export const isLoose = (p: string): boolean => /^data\/.+/i.test(p) && !/^data\/[^/]+\.(esp|esm|esl)$/i.test(p) && !READING.test(p) && !/\.(ba2|bsa)$/i.test(p) && !/^data\/(f4se|skse|sfse|nvse|fose|obse)\//i.test(p)

const short = (version: string): string => version.split('.').slice(0, 3).join('.')
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`

export function setupInfo(v: View, pluginsTxt: string | null, ini: string | null): BethesdaInfo {
  const { game, version } = v
  const l = masterlist(game)
  const a = around(v)
  const plugins = v.plugins.map((p) => ({ ...p, notes: l && p.on ? notesOn(l, p.name, a) : [] }))
  const paths = [...v.winners.values()]
  const problems: SetupProblem[] = []
  const mods = (keys: string[]): string[] => [...new Set(keys)]

  // The script extender.
  const ext = game.extender
  const extenderDlls = ext ? paths.filter((w) => w.path.toLowerCase().startsWith(`${ext.plugins.toLowerCase()}/`)) : []
  const installed = !!ext && !!v.find(ext.loader)
  const made = ext ? extenderVersions([...namesIn(v.folder.install, ''), ...paths.map((w) => w.path)].filter((n) => !n.includes('/') && v.find(n))) : []
  const works = installed && (!version || !made.length || made.includes(short(version)))
  const needed = extenderDlls.length > 0
  if (ext && needed && !installed) {
    problems.push({ kind: 'extender-missing', level: 'error', title: `Some mods need ${ext.name}, the script extender`, text: `It isn’t in the game’s folder, so those mods won’t do anything.`, fix: game.extenderMod ? 'extender' : undefined, mods: mods(extenderDlls.map((w) => w.mod)) })
  } else if (ext && installed && !works) {
    problems.push({ kind: 'extender-version', level: 'error', title: `${ext.name} is for another version of the game`, text: `The game is ${short(version!)}, and this ${ext.name} is for ${made.join(' and ')}. It has to be the one made for your version, or it won’t start the game.`, fix: game.extenderMod ? 'extender' : undefined })
  }

  // The .dll mods it loads.
  if (ext && version) {
    const wrong = new Map<string, { mod: string; why: string }>()
    const library: string[] = []
    for (const w of extenderDlls.filter((x) => /\.dll$/i.test(x.path) && x.path.split('/').length === ext.plugins.split('/').length + 1)) {
      const check = checkDll(v.find(w.path)!, game, version)
      if (check?.wrong) wrong.set(w.path, { mod: w.mod, why: check.wrong === 'newer' ? 'made for a newer version of the game' : 'made for an older version of the game' })
      if (check?.library && !check.wrong) library.push(w.mod)
    }
    if (wrong.size) {
      const list = [...wrong].map(([path, x]) => `${path.split('/').pop()} (${v.state.mods.find((m) => m.key === x.mod)?.name ?? 'a mod'}, ${x.why})`)
      problems.push({ kind: 'dll', level: 'error', title: `${count(wrong.size, `${ext.name} mod`)} won’t load in game version ${short(version)}`, text: `${list.slice(0, 6).join('; ')}${list.length > 6 ? `; and ${list.length - 6} more` : ''}. Look on ${wrong.size === 1 ? 'its page' : 'their pages'} for a file made for your version, or turn ${wrong.size === 1 ? 'it' : 'them'} off.`, mods: mods([...wrong.values()].map((x) => x.mod)) })
    }
    if (library.length && game.library) {
      const file = `${game.library.file(version)}-${version.split('.').join('-')}.bin`
      if (!v.find(`${ext.plugins}/${file}`)) problems.push({ kind: 'address-library', level: 'error', title: 'Some mods need Address Library', text: `They look things up in its file for game version ${short(version)} (${file}), which isn’t here. Without it they don’t load, or the game closes.`, fix: 'address-library', mods: mods(library) })
    }
  }

  // Archives a version of Fallout 4 from before its 2024 update can't read.
  if (game.name === 'Fallout 4' && version && !atLeast(version, '1.10.980')) {
    const late = paths.filter((w) => /^data\/[^/]+\.ba2$/i.test(w.path) && (ba2Version(v.find(w.path)!) ?? 1) > 1)
    if (late.length) problems.push({ kind: 'archive', level: 'error', title: `${count(late.length, 'archive')} can’t be read by game version ${short(version)}`, text: `${late.slice(0, 5).map((w) => w.path.split('/').pop()).join(', ')}${late.length > 5 ? '…' : ''}: packed for the 2024 update or later. Look for an older file on the mod’s page, or install Backported Archive2 Support.`, mods: mods(late.map((w) => w.mod)) })
  }

  const loose = paths.some((w) => isLoose(w.path))
  const looseFiles = game.looseIni ? { needed: loose, ready: !!ini && looseFilesReady(ini), ini } : undefined
  if (looseFiles?.needed && !looseFiles.ready) problems.push({ kind: 'loose-files', level: 'warn', title: `Some mods replace ${game.name}’s files with loose ones`, text: `${game.name} ignores those unless its ${game.looseIni!.file} says otherwise: two lines under [Archive] (bInvalidateOlderFiles=1, sResourceDataDirsFinal=). Himo keeps a copy of the file first.`, fix: ini ? 'loose-files' : undefined })

  // Plugins.
  const unmet = plugins.filter((p) => p.on && p.missing.length)
  const misplaced = unmet.filter((p) => p.missing.every((m) => plugins.some((q) => q.on && q.name.toLowerCase() === m.toLowerCase())))
  const lacking = unmet.filter((p) => !misplaced.includes(p))
  if (lacking.length) problems.push({ kind: 'masters', level: 'error', title: `${count(lacking.length, 'plugin')} need${lacking.length === 1 ? 's' : ''} one that isn’t there`, text: `The game closes at the start when a plugin’s master is missing or off: ${lacking.slice(0, 5).map((p) => `${p.name} needs ${p.missing.join(', ')}`).join('; ')}${lacking.length > 5 ? '…' : ''}.`, mods: mods(lacking.map((p) => p.mod)) })
  if (misplaced.length) problems.push({ kind: 'masters', level: 'error', title: 'Some plugins load before what they need', text: `${misplaced.slice(0, 5).map((p) => p.name).join(', ')}${misplaced.length > 5 ? '…' : ''}. Sort puts them after it.`, fix: 'sort' })
  let counts: BethesdaInfo['counts']
  if (game.name !== 'Starfield') {
    const light = [...v.active.values()].filter((p) => p.light).length
    counts = { full: v.active.size - light, fullMax: 254, light, lightMax: game.stars ? 4096 : 0 }
    if (counts.full > counts.fullMax) problems.push({ kind: 'limit', level: 'error', title: `Too many plugins: ${counts.full} of ${counts.fullMax}`, text: `The game can’t load more than ${counts.fullMax}${game.stars ? ' (light ones, marked ESL, don’t count)' : ''}. Turn some off, or look for light versions.` })
    else if (counts.full > counts.fullMax - 20) problems.push({ kind: 'limit', level: 'warn', title: `Nearly at the plugin limit: ${counts.full} of ${counts.fullMax}`, text: `The game can’t load more than ${counts.fullMax}${game.stars ? '. Light plugins (ESL) don’t count' : ''}.` })
    if (counts.lightMax && counts.light > counts.lightMax) problems.push({ kind: 'limit', level: 'error', title: `Too many light plugins: ${counts.light} of ${counts.lightMax}`, text: 'Turn some off.' })
  }
  return {
    game: game.name, plugins, pluginsFile: pluginsTxt, stars: game.stars, looseFiles, version: version && short(version), counts, problems, loot: !!l,
    extender: ext ? { name: ext.name, needed, installed, url: ext.url, loader: ext.loader, works, launcher: game.launcher } : undefined,
  }
}

/** Updates to the extender and Address Library are for the newest game: not offered while the ones here fit this one. */
export function keepFitting(updates: GameDetail['updates'], mods: GameDetail['mods'], info: BethesdaInfo, game: BethesdaGame): GameDetail['updates'] {
  const fits = (id: string): boolean => (id === game.extenderMod ? !!info.version && !!info.extender?.works : id === game.library?.mod && !!info.version && !info.problems.some((p) => p.kind === 'address-library'))
  return Object.fromEntries(Object.entries(updates).filter(([key]) => { const m = mods.find((x) => x.key === key); return !(m?.source === 'nexus' && fits(m.sourceId)) }))
}

/** Whether a mod's folder still has its installer in it: Himo put every option's files in as they came. */
export const installerLeft = (files: string[]): string | undefined => files.find((f) => /(^|\/)fomod\/moduleconfig\.xml$/i.test(f))
