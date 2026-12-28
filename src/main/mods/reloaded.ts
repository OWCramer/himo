// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, linkSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmdirSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { InstalledMod, Requirement } from '@shared/types'
import { perFile, programInfo } from '../bethesda/versions'
import { patiently, removeTree } from '../files'
import { devEnv, readJson, writeJson } from '../store'
import type { GameFolder, GameState } from './staging'

/**
 * Reloaded-II, the mod loader of many Japanese games (Granblue Fantasy: Relink, Persona, Yakuza, Sonic…). Its
 * mods aren't put in the game's folder: each is a folder with a ModConfig.json (which names it, and what it
 * needs), in Reloaded-II's own Mods folder, and Apps/<exe>/AppConfig.json says which are on, in load order.
 *
 * Himo keeps such a mod as it came, in its own folder for the mod, and gives Reloaded-II a link (a junction) to
 * it: Mods/<ModId> → <Himo's folder>/mods/<key>. So a link into a game's Himo folder is Himo's, and anything
 * else in there is the user's (or Reloaded-II's) own and never touched.
 */
export interface ReloadedMod {
  id: string
  name: string
  /** Its folder in the mod's own ('' for the mod's folder itself). */
  dir: string
  needs: string[]
  /** The games it's for, by .exe name, in lower case. */
  apps: string[]
  /** Where it says its dependencies come from: GitHub projects ("user/repository"), by ModId in lower case. */
  github: Record<string, string>
}

const MARKER = /(^|\/)modconfig\.json$/i
const dirOf = (f: string): string => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '')

/** The folders in a mod (or an archive) that are each a Reloaded-II mod, by their files' names. */
export function reloadedDirs(files: string[]): string[] {
  const dirs = files.filter((f) => MARKER.test(f)).map(dirOf)
  return dirs.filter((d) => !dirs.some((o) => o !== d && (o === '' || d.startsWith(`${o}/`))))
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])
/** Ids become folder names. */
const goodId = (id: unknown): id is string => typeof id === 'string' && id.length <= 200 && /^[^<>:"/\\|?*\x00-\x1f]*[^<>:"/\\|?*\x00-\x1f. ]$/.test(id)

type Config = Omit<ReloadedMod, 'dir'>
/** A ModConfig.json, or undefined when it isn't Reloaded-II's (other things have files of that name). */
export const readModConfig = perFile((path): Config => {
  const c = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>
  if (!goodId(c.ModId)) throw new Error('not a Reloaded-II mod')
  const from = ((c.PluginData as Record<string, Record<string, unknown>> | undefined)?.GitHubDependencies?.IdToConfigMap ?? {}) as Record<string, { Config?: { UserName?: unknown; RepositoryName?: unknown } }>
  const github = Object.entries(from).flatMap(([id, x]) => {
    const repo = `${String(x?.Config?.UserName ?? '')}/${String(x?.Config?.RepositoryName ?? '')}`
    return /^[\w-]+\/[\w.-]+$/.test(repo) ? [[id.toLowerCase(), repo]] : []
  })
  return { id: c.ModId, name: typeof c.ModName === 'string' && c.ModName ? c.ModName : c.ModId, needs: list(c.ModDependencies).filter(goodId), apps: list(c.SupportedAppId).map((a) => a.toLowerCase()), github: Object.fromEntries(github) as Record<string, string> }
})

/** The Reloaded-II mods in a folder with these files. */
export function reloadedIn(root: string, files: string[]): ReloadedMod[] {
  return reloadedDirs(files).flatMap((dir) => {
    const file = files.find((f) => MARKER.test(f) && dirOf(f) === dir)!
    const c = readModConfig(join(root, ...file.split('/')))
    return c ? [{ ...c, dir }] : []
  })
}

// Reloaded-II itself.

export interface ReloadedHome {
  /** Its folder. */
  dir: string
  mods: string
  apps: string
  launcher: string
}

/** Where Reloaded-II keeps its settings: there's one for each user, whichever games it's for. */
export function settingsFile(): string | null {
  const fake = devEnv('HIMO_STEAM_ROOT')
  // A made-up Steam library (tests, the smoke test) never sees the user's own.
  const roaming = fake ? join(fake, 'user', 'Roaming') : process.platform === 'win32' ? process.env.APPDATA : undefined
  return roaming ? join(roaming, 'Reloaded-Mod-Loader-II', 'ReloadedII.json') : null
}

export function reloadedHome(): ReloadedHome | null {
  const file = settingsFile()
  if (!file || !existsSync(file)) return null
  const s = readJson<Record<string, unknown>>(file, {})
  const path = (k: string): string => (typeof s[k] === 'string' ? (s[k] as string) : '')
  const launcher = path('LauncherPath')
  if (!launcher || !existsSync(launcher)) return null
  const dir = dirname(launcher)
  return { dir, launcher, mods: path('ModConfigDirectory') || join(dir, 'Mods'), apps: path('ApplicationConfigDirectory') || join(dir, 'Apps') }
}

/** The .NET Desktop Runtime it runs on (its main version, 9), and whether that's here. */
export function runtimeNeeded(home: { dir: string }): { major: number; here: boolean } {
  const wants = readJson<{ runtimeOptions?: { frameworks?: Array<{ name?: string; version?: string }> } }>(join(home.dir, 'Loader', 'X64', 'Reloaded.Mod.Loader.runtimeconfig.json'), {})
  const major = Number(wants.runtimeOptions?.frameworks?.find((f) => f.name === 'Microsoft.WindowsDesktop.App')?.version?.split('.')[0]) || 9
  return { major, here: runtimeHere(major) }
}

export function runtimeHere(major: number): boolean {
  const fake = devEnv('HIMO_STEAM_ROOT')
  const shared = fake ? join(fake, 'user', 'dotnet') : join(process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files', 'dotnet', 'shared', 'Microsoft.WindowsDesktop.App')
  try { return readdirSync(shared).some((v) => v.startsWith(`${major}.`)) } catch { return false }
}

interface AppConfig { AppId?: string; AppLocation?: string; EnabledMods?: string[]; SortedMods?: string[]; PreserveDisabledModOrder?: boolean; DontInject?: boolean; [other: string]: unknown }
export interface ReloadedApp { file: string; config: AppConfig; exe: string }

const inside = (path: string, folder: string): boolean => {
  const [p, f] = [resolve(path).toLowerCase(), resolve(folder).toLowerCase()]
  return p === f || p.startsWith(f.endsWith(sep) ? f : f + sep)
}

/** The game, as Reloaded-II has it. */
export function appIn(home: ReloadedHome, install: string): ReloadedApp | null {
  let names: string[]
  try { names = readdirSync(home.apps) } catch { return null }
  for (const n of names) {
    const file = join(home.apps, n, 'AppConfig.json')
    const config = existsSync(file) ? readJson<AppConfig | null>(file, null) : null
    if (typeof config?.AppLocation === 'string' && config.AppLocation && inside(resolve(dirname(file), config.AppLocation), install)) return { file, config, exe: resolve(dirname(file), config.AppLocation) }
  }
  return null
}

/** The game's .exe: one the mods say they're for, else the biggest that isn't a helper. */
export function gameExe(install: string, wanted: string[]): string | null {
  const found: Array<{ path: string; size: number }> = []
  const walk = (dir: string, depth: number): void => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isDirectory()) { if (depth < 4) walk(path, depth + 1) }
      else if (/\.exe$/i.test(e.name)) { try { found.push({ path, size: statSync(path).size }) } catch { /* gone */ } }
    }
  }
  walk(install, 0)
  const named = found.find((f) => wanted.includes(basename(f.path).toLowerCase()))
  if (named) return named.path
  return found.filter((f) => !/crash|redist|setup|install|unins|launcher|report|helper|dotnet|vc_/i.test(basename(f.path))).sort((a, b) => b.size - a.size)[0]?.path ?? null
}

/** Adds the game to Reloaded-II, if it isn't there. */
export function addApp(home: ReloadedHome, install: string, name: string, wanted: string[]): ReloadedApp | null {
  const there = appIn(home, install)
  if (there) return there
  const exe = gameExe(install, wanted)
  if (!exe) return null
  const id = basename(exe).toLowerCase()
  let folder = join(home.apps, id)
  // The same .exe name in another folder: another game (or another copy of it).
  for (let i = 2; existsSync(folder); i++) folder = join(home.apps, `${id}-${i}`)
  const config: AppConfig = {
    AppId: id, AppName: name, AppLocation: exe, AppArguments: '', AppIcon: 'Icon.png', AutoInject: false, EnabledMods: [], WorkingDirectory: dirname(exe),
    PluginData: {}, SortedMods: [], PreserveDisabledModOrder: true, DontInject: false, IsMsStore: false,
  }
  const file = join(folder, 'AppConfig.json')
  writeJson(file, config)
  return { file, config, exe }
}

// Starting with the game: Reloaded-II's bootstrapper as an .asi file, which an ASI loader (a .dll the game
// loads by itself) starts. The same folders and names as Reloaded-II's own "Deploy ASI Loader".

const ASI_DIRS = ['', 'scripts', 'plugins']
export const BOOTSTRAPPER = 'Reloaded.Mod.Loader.Bootstrapper.asi'
const ASI_NAMES = { 64: ['version.dll', 'winmm.dll', 'wininet.dll', 'dsound.dll', 'dinput8.dll'], 32: ['version.dll', 'winmm.dll', 'wininet.dll', 'dsound.dll', 'dinput8.dll', 'd3d11.dll', 'd3d9.dll', 'ddraw.dll'] }

const names = (dir: string): string[] => { try { return readdirSync(dir) } catch { return [] } }

/** Whether the game starts Reloaded-II by itself, however it's started. */
export function startsWithGame(exe: string): boolean {
  return ASI_DIRS.some((d) => names(join(dirname(exe), d)).some((n) => n.toLowerCase() === BOOTSTRAPPER.toLowerCase()))
}

/** What to put beside the game's .exe so it starts Reloaded-II: null when the game takes no ASI loader. */
export function starter(exe: string): { bits: 32 | 64; asiDir: string; loader?: string } | null {
  const info = programInfo(exe)
  if (!info) return null
  const bits = info.bits64 ? 64 : 32
  // With .asi mods there already, so is what loads them.
  const asi = ASI_DIRS.find((d) => names(join(dirname(exe), d)).some((n) => /\.asi$/i.test(n)))
  if (asi !== undefined) return { bits, asiDir: asi }
  const taken = new Set(names(dirname(exe)).map((n) => n.toLowerCase()))
  const loader = ASI_NAMES[bits].find((n) => info.imports.includes(n) && !taken.has(n))
  return loader ? { bits, asiDir: '', loader } : null
}

// What it needs, and where Himo gets that.

/** Libraries many mods need, from their projects' own releases, checked by hash (as the mod loaders are). */
export const LIBRARIES: Record<string, { name: string; repo: string; tag: string; asset: string; sha256: string; version: string }> = {
  'reloaded.sharedlib.hooks': { name: 'Reloaded Shared Library: Hooks', repo: 'Sewer56/Reloaded.SharedLib.Hooks.ReloadedII', tag: '1.16.3', version: '1.16.3', asset: 'Reloaded.Hooks.ReloadedII1.16.3.7z', sha256: '2b7c2e6118a3f1eb00a2e1e9105397b0d17a118a84596308c3a6a9ff3cb14b1b' },
  'reloaded.memory.sigscan.reloadedii': { name: 'Reloaded Library: SigScan', repo: 'Reloaded-Project/Reloaded.Memory.SigScan', tag: '3.1.16', version: '1.2.14', asset: 'Reloaded.Memory.SigScan.ReloadedII1.2.14.7z', sha256: '52d48abcef5c3aa8c8cdc19666936e7cced19c92c6e71e1896bf0dfc75c23a2a' },
  'reloaded.universal.redirector': { name: 'Reloaded File Redirector', repo: 'Reloaded-Project/Reloaded.Universal.Redirector', tag: '1.2.9', version: '1.2.9', asset: 'Reloaded.Universal.Redirector1.2.9.7z', sha256: '7d9fcb75ee88622602a0e3ef0f40b1ec982da3158eddf1a041e0ded676bd0d09' },
}

/** Mods other mods need that have a page on Nexus Mods, by their ModId. */
const ON_NEXUS: Record<string, { domain: string; modId: string; name: string; repo: string }> = {
  'gbfrelink.utility.manager': { domain: 'granbluefantasyrelink', modId: '526', name: 'Granblue Fantasy Relink Mod Loader (gbfrelink.utility.manager)', repo: 'WistfulHopes/gbfrelink.utility.manager' },
}

/** Something a mod's page says it needs that's Reloaded-II itself. */
export const isReloadedII = (r: { name: string; url?: string }): boolean =>
  /^reloaded[\s._-]*(ii|2)\b(?!.*\b(librar|hooks|redirector))/i.test(r.name.trim()) || /github\.com\/Reloaded-Project\/Reloaded-II(\/releases.*)?\/?$/i.test(r.url ?? '')

/** A page's link to a mod's GitHub project, as the page Himo can install it from. */
export function knownPage(r: Requirement, nexus: string | undefined): Requirement {
  if (r.source || r.loader || !r.url) return r
  const k = Object.values(ON_NEXUS).find((x) => x.domain === nexus && new RegExp(`github\\.com/${x.repo.replace(/[.]/g, '\\.')}(/|$)`, 'i').test(r.url!))
  return k ? { ...r, source: 'nexus', modId: k.modId, url: `https://www.nexusmods.com/${k.domain}/mods/${k.modId}` } : r
}

/** The ModId a mod's page is known by, if it's one others need. */
export const idOfPage = (r: Requirement): string | undefined => (r.source === 'nexus' ? Object.entries(ON_NEXUS).find(([, k]) => k.modId === r.modId && (r.url ?? '').toLowerCase().includes(`/${k.domain}/`))?.[0] : undefined)

function asRequirement(id: string, by: ReloadedMod, status: Requirement['status']): Requirement {
  const page = ON_NEXUS[id.toLowerCase()]
  if (page) return { name: page.name, source: 'nexus', modId: page.modId, url: `https://www.nexusmods.com/${page.domain}/mods/${page.modId}`, status }
  const repo = LIBRARIES[id.toLowerCase()]?.repo ?? by.github[id.toLowerCase()]
  return { name: id, url: repo && `https://github.com/${repo}`, status }
}

// A game's mods in Reloaded-II.

interface Link { path: string; name: string; target: string }

function linkTarget(path: string): string | null {
  try { return lstatSync(path).isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : null } catch { return null }
}

/** The links in Reloaded-II's Mods folder that lead into this game's Himo folder. */
export function linksOf(home: ReloadedHome, folder: GameFolder): Link[] {
  return names(home.mods).flatMap((name) => {
    const path = join(home.mods, name)
    const target = linkTarget(path)
    return target && inside(target, folder.root) ? [{ path, name, target }] : []
  })
}

/** The mods in Reloaded-II that aren't this game's of Himo's: the user's own, and other games'. */
function othersIn(home: ReloadedHome, folder: GameFolder): Map<string, Config> {
  const out = new Map<string, Config>()
  for (const name of names(home.mods)) {
    const path = join(home.mods, name)
    const target = linkTarget(path)
    if (target && inside(target, folder.root)) continue
    const c = readModConfig(join(path, 'ModConfig.json'))
    if (c) out.set(c.id.toLowerCase(), c)
  }
  return out
}

export interface Placed { key: string; mod: ReloadedMod; target: string }
export interface ReloadedPlan {
  /** What goes in, lowest priority first (Reloaded-II loads the later ones over the earlier). */
  use: Placed[]
  /** What each of a mod's folders lacks, by the mod's key: such a mod is left out, as one stops all the others. */
  lacks: Record<string, Requirement[]>
  /** Why a mod that's on isn't the one used, by key. */
  blocked: Record<string, string>
  /** Every Reloaded-II mod the game has in Himo, on or off. */
  all: Map<string, ReloadedMod[]>
}

/** Which of a game's mods Reloaded-II should have, and what keeps the others out. */
export function plan(folder: GameFolder, state: GameState, home: ReloadedHome): ReloadedPlan {
  const all = new Map<string, ReloadedMod[]>()
  for (const m of state.mods) { const r = reloadedIn(folder.modDir(m.key), folder.files(m.key)); if (r.length) all.set(m.key, r) }
  const blocked: Record<string, string> = {}
  const lacks: Record<string, Requirement[]> = {}
  if (!all.size) return { use: [], lacks, blocked, all }

  const others = othersIn(home, folder)
  let use = new Map<string, { m: InstalledMod; mod: ReloadedMod }>()
  for (const m of folder.enabledInOrder(state)) {
    const off = new Set(m.off ?? [])
    const files = folder.files(m.key)
    for (const mod of all.get(m.key) ?? []) {
      // Turned off with the rest of its folder: another of the versions it comes in was chosen.
      if (files.some((f) => MARKER.test(f) && dirOf(f) === mod.dir && off.has(f))) continue
      const id = mod.id.toLowerCase()
      const own = others.get(id)
      if (own && !linkTarget(join(home.mods, mod.id))) { blocked[m.key] = `Reloaded-II has its own copy of ${mod.name}, and uses that one. To use Himo’s, delete it in Reloaded-II.`; continue }
      const before = use.get(id)
      if (before) blocked[before.m.key] = `${m.modName ?? m.name} is the same mod (${mod.id}) and is higher in the list, so that one is used.`
      use.delete(id) // to the end: the later one's place
      use.set(id, { m, mod })
    }
  }
  // One mod that lacks something stops all of them, so it's left out, and then those that need it.
  for (let again = true; again;) {
    again = false
    for (const [id, { m, mod }] of use) {
      const missing = mod.needs.filter((n) => !use.has(n.toLowerCase()) && !others.has(n.toLowerCase()))
      if (!missing.length) continue
      for (const n of missing) {
        const mine = [...all].some(([k, l]) => l.some((x) => x.id.toLowerCase() === n.toLowerCase()) && !state.mods.find((x) => x.key === k)!.enabled)
        const list = lacks[m.key] ??= []
        if (!list.some((r) => r.name === n)) list.push(asRequirement(n, mod, mine ? 'disabled' : 'missing'))
      }
      use = new Map([...use].filter(([k]) => k !== id))
      again = true
    }
  }
  return { use: [...use.values()].map(({ m, mod }) => ({ key: m.key, mod, target: targetOf(folder, m, mod) })), lacks, blocked, all }
}

/** The folder Reloaded-II is led to: the mod's own, or with files turned off, one with only the rest in it. */
function targetOf(folder: GameFolder, m: InstalledMod, mod: ReloadedMod): string {
  const own = join(folder.modDir(m.key), ...mod.dir.split('/').filter(Boolean))
  const some = (m.off ?? []).some((f) => !mod.dir || f.startsWith(`${mod.dir}/`))
  return some ? join(folder.root, 'reloaded', m.key, mod.id) : own
}

/** Fills the folder for a mod some of whose files are off. */
function fillPart(folder: GameFolder, m: InstalledMod, mod: ReloadedMod, target: string): void {
  removeTree(target)
  for (const f of folder.activeFiles(m)) {
    if (mod.dir && !f.startsWith(`${mod.dir}/`)) continue
    const to = join(target, ...f.slice(mod.dir ? mod.dir.length + 1 : 0).split('/'))
    mkdirSync(dirname(to), { recursive: true })
    const from = join(folder.modDir(m.key), ...f.split('/'))
    try { linkSync(from, to) } catch { copyFileSync(from, to) }
  }
}

/** The app's lists with Himo's mods in them: the user's own keep their places, and Himo's take theirs in Himo's order. */
export function lists(config: AppConfig, mine: string[], known: Set<string>): { EnabledMods: string[]; SortedMods: string[] } {
  const enabled = list(config.EnabledMods)
  const sorted = list(config.SortedMods)
  const low = (l: string[]): Set<string> => new Set(l.map((x) => x.toLowerCase()))
  const [on, wasOn] = [low(mine), low(enabled)]
  // Himo's fill the places its mods have in the list, in Himo's order; what's left of them goes last.
  const merge = (base: string[]): string[] => {
    const queue = [...mine]
    return [...base.flatMap((x) => (on.has(x.toLowerCase()) ? queue.splice(0, 1) : [x])), ...queue]
  }
  const SortedMods = merge(sorted)
  // The list of all of them remembers the places of those that are off. Where Reloaded-II doesn't keep it
  // (older setups), the list of those that are on is all there is.
  const at = enabled.map((x) => sorted.indexOf(x))
  const follows = at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]!))
  return {
    EnabledMods: (follows ? SortedMods : merge(enabled)).filter((x) => on.has(x.toLowerCase()) || (wasOn.has(x.toLowerCase()) && !known.has(x.toLowerCase()))),
    SortedMods,
  }
}

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** What Reloaded-II has against what it should have. */
function differences(folder: GameFolder, p: ReloadedPlan, home: ReloadedHome, app: ReloadedApp | null): { drop: Link[]; add: Placed[]; lists: ReturnType<typeof lists> | null } {
  const have = linksOf(home, folder)
  const wanted = new Map(p.use.map((u) => [u.mod.id.toLowerCase(), u]))
  const right = (l: Link): boolean => { const u = wanted.get(l.name.toLowerCase()); return !!u && resolve(u.target).toLowerCase() === l.target.toLowerCase() }
  const good = new Set(have.filter(right).map((l) => l.name.toLowerCase()))
  // Ids that are Himo's to turn off: those of its mods, and of links to ones that are gone.
  const known = new Set([...[...p.all.values()].flat().map((m) => m.id), ...have.map((l) => l.name)].map((x) => x.toLowerCase()).filter((id) => !(names(home.mods).some((n) => n.toLowerCase() === id) && !have.some((l) => l.name.toLowerCase() === id))))
  const next = app && lists(app.config, p.use.map((u) => u.mod.id), known)
  return {
    drop: have.filter((l) => !right(l)),
    add: p.use.filter((u) => !good.has(u.mod.id.toLowerCase())),
    lists: next && !(same(next.EnabledMods, list(app.config.EnabledMods)) && same(next.SortedMods, list(app.config.SortedMods))) ? next : null,
  }
}

/** Brings Reloaded-II in step with a game's mods: those that are deployed and on are in, the rest of Himo's are out. */
export function syncReloaded(folder: GameFolder, state: GameState, gameName: string): void {
  const home = reloadedHome()
  // Mods someone linked by hand are first taken for on (adopt), or this would take them all out.
  if (!home || (!state.reloaded && linksOf(home, folder).length)) return
  const p = plan(folder, state.deployment ? state : { ...state, mods: state.mods.map((m) => ({ ...m, enabled: false })) }, home)
  const app = p.use.length ? addApp(home, folder.install, gameName, p.use.flatMap((u) => u.mod.apps)) : appIn(home, folder.install)
  const d = differences(folder, p, home, app)
  // Off in the list first, so there's never one on that isn't there.
  const before = d.lists && app && d.drop.length ? app : null
  if (before) writeJson(before.file, { ...before.config, ...d.lists!, EnabledMods: d.lists!.EnabledMods.filter((id) => !d.add.some((u) => u.mod.id === id)) })
  for (const l of d.drop) patiently(() => unlink(l.path))
  mkdirSync(home.mods, { recursive: true })
  for (const u of p.use) {
    const m = state.mods.find((x) => x.key === u.key)!
    if (u.target.startsWith(join(folder.root, 'reloaded') + sep)) fillPart(folder, m, u.mod, u.target)
  }
  for (const u of d.add) patiently(() => symlinkSync(u.target, join(home.mods, u.mod.id), 'junction'))
  const parts = join(folder.root, 'reloaded')
  for (const k of names(parts)) if (!p.use.some((u) => u.key === k && u.target.startsWith(join(parts, k) + sep))) removeTree(join(parts, k))
  if (app && d.lists) writeJson(app.file, { ...app.config, ...d.lists })
}

/** Takes away a link, never what it leads to. */
function unlink(path: string): void {
  if (!lstatSync(path).isSymbolicLink()) throw new Error(`${path} isn’t a link.`)
  try { unlinkSync(path) } catch { rmdirSync(path) }
}

/** Whether Reloaded-II has what it should of a game's deployed mods. */
export function reloadedInStep(folder: GameFolder, state: GameState, p: ReloadedPlan, home: ReloadedHome): boolean {
  if (!p.use.length && !linksOf(home, folder).length) return true
  const app = appIn(home, folder.install)
  if (p.use.length && (!app || !state.deployment)) return false
  const d = differences(folder, p, home, app)
  return !d.drop.length && !d.add.length && !d.lists
}

/**
 * Mods someone linked into Reloaded-II by hand, from Himo's folders, while Himo couldn't do it itself (and had
 * them off, or they'd be in the game's folder): on in Himo as they are there, in the same order. Changes only
 * Himo's own list. Undefined when there's nothing to take over.
 */
export function adopt(folder: GameFolder, state: GameState): GameState | undefined {
  const home = reloadedHome()
  const links = home ? linksOf(home, folder) : []
  if (!home || !links.length) return undefined
  const order = list(appIn(home, folder.install)?.config.EnabledMods).map((x) => x.toLowerCase())
  const place = new Map<string, number>()
  for (const m of state.mods) {
    for (const r of reloadedIn(folder.modDir(m.key), folder.files(m.key))) {
      const at = order.indexOf(r.id.toLowerCase())
      if (at >= 0 && links.some((l) => l.name.toLowerCase() === r.id.toLowerCase() && inside(l.target, folder.modDir(m.key)))) place.set(m.key, Math.min(place.get(m.key) ?? Infinity, at))
    }
  }
  if (!place.size) return undefined
  // Their own places in Himo's order, dealt out again: no other mod's changes.
  const slots = state.mods.filter((m) => place.has(m.key)).map((m) => m.priority).sort((a, b) => a - b)
  const keys = [...place].sort((a, b) => a[1] - b[1]).map(([k]) => k)
  return { ...state, mods: state.mods.map((m) => (place.has(m.key) ? { ...m, enabled: true, priority: slots[keys.indexOf(m.key)]! } : m)) }
}

/** Libraries a game's mods that are on need and Reloaded-II doesn't have, which Himo knows where to get. */
export function librariesMissing(folder: GameFolder, state: GameState): string[] {
  const home = reloadedHome()
  if (!home) return []
  const p = plan(folder, state, home)
  const have = new Set([...p.all.values()].flat().map((m) => m.id.toLowerCase()))
  return [...new Set(Object.values(p.lacks).flat().map((r) => r.name.toLowerCase()))].filter((id) => id in LIBRARIES && !have.has(id))
}
