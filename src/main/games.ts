// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { Game, GameDetail, GameLinks, InstalledMod, ModFolder, Requirement, VariantGroup } from '@shared/types'
import { known } from './catalog'
import { customArtPath } from './art'
import { engineOf, ue4ssFolder, unmetRequirements } from './loaders'
import { updatesFor } from './modUpdates'
import { afterDeploy, deploy, deployState, doneEditing, purge, resolveFiles, startEditing } from './mods/deploy'
import { bethesdaGame, userFolders, type BethesdaGame } from './bethesda/games'
import { enableLooseFiles, loadSaved, pluginList, pluginsFile, saveSaved, sortPlugins, syncPluginsFile } from './bethesda/plugins'
import { loadMasterlist, masterlist, sortWithLoot } from './bethesda/loot'
import { around, installerEnv, installerLeft, keepFitting, look, setupInfo } from './bethesda/setup'
import type { Env } from './mods/fomod'
import { GameFolder, newKey, type GameState } from './mods/staging'
import { couldBeVariants, goTogether, PICK_ONE, variantsToPick } from './mods/variants'
import { InstallerError, installersIn, openInstallers, patchLike } from './mods/patchInstaller'
import { ofPage, onePackage, replacedBy } from './mods/same'
import { besideExe, pakDocs, unrealExeFolder, unrealGame } from './mods/layout'
import { adopt, appIn, gameExe, plan, reloadedDirs, reloadedHome, reloadedInStep, startsWithGame, syncReloaded } from './mods/reloaded'
import { enabledFiles, isBlueprintMod, outfitIds, placeUnreal, strays } from './mods/unreal'
import { perFile } from './bethesda/versions'
import { isRunning, patiently, removeTree } from './files'
import { stagingRoot } from './mods/location'
import { gamebanana } from './sources/gamebanana'
import { nexus } from './sources/nexus'
import { dlcPatches, shioriIndex } from './sources/shiori'
import { thunderstore } from './sources/thunderstore'
import { dlcState, findSteamRoots, gameId, installedGames } from './steam/library'
import { otherLaunchers } from './launchers/others'
import { steamAppIdFor } from './launchers/steamMatch'
import { addProfile, applyProfile, currentProfiles, removeProfile, renameProfile } from './profiles'
import type { FoundGame, LocalGame } from './launchers/types'
import { creditsOf } from './studio/share'
import { devEnv, readJson, paths, setGameLinks, settings, sourceOn, updateSettings, writeJson } from './store'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

interface Entry { game: LocalGame; folder: GameFolder }

const entries = new Map<string, Entry>()
let shiori: Record<string, unknown> = {}
/** By app id: the Shiori patches that are Steam DLC, for the games here. */
const steamDlc = new Map<number, Array<{ dlc: number; adult: boolean }>>()
let notify: (event: 'game-changed' | 'games-changed', gameId?: string) => void = () => {}

export function onGamesChanged(fn: typeof notify): void { notify = fn }

/** Rescans every launcher (Steam, Epic, GOG, Heroic) and the user's own folders. */
export async function scan(): Promise<Game[]> {
  const roots = await findSteamRoots()
  const found: LocalGame[] = installedGames(roots).map((s) => ({
    id: gameId(s),
    store: 'steam',
    name: s.name,
    installPath: s.installPath,
    appId: s.appId,
    buildId: s.buildId,
    windowsBuild: s.windowsBuild,
    bottle: s.bottle,
    steamRoot: s.steamRoot,
    library: s.library,
    // On the game's drive (hardlinks need that), outside Steam's folders; see mods/location.ts.
    stagingRoot: stagingRoot({ library: s.library, steamRoot: s.steamRoot, appId: s.appId, id: gameId(s) }),
    launch: `steam://rungameid/${s.appId}`,
  }))
  // A made-up Steam library (the smoke test) stands alone: no real launchers' games.
  const launchers = devEnv('HIMO_STEAM_ROOT') ? [] : await otherLaunchers().catch(() => [])
  const others: FoundGame[] = [...launchers, ...customGames()]
  for (const g of others) {
    if (found.some((f) => f.installPath.toLowerCase() === g.installPath.toLowerCase())) continue
    found.push({ ...g, appId: g.appId ?? (await steamAppIdFor(g.name)), stagingRoot: join(paths.data, 'games', g.id.replace(/[^\w.-]+/g, '_')) })
  }
  entries.clear()
  for (const game of found.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))) {
    entries.set(game.id, { game, folder: new GameFolder(game.stagingRoot, game.installPath) })
  }
  try { shiori = await shioriIndex() } catch { /* offline: no Shiori links this time */ }
  void matchMissing()
  return [...entries.keys()].map(toGame)
}

export function games(): Game[] {
  return [...entries.keys()].map(toGame)
}

function entry(id: string): Entry {
  const e = entries.get(id)
  if (!e) throw new Error('That game isn’t installed any more.')
  return e
}

export function localGame(id: string): LocalGame { return entry(id).game }

/** Folders the user added as games (Add a game…). */
function customGames(): FoundGame[] {
  return (settings().customGames ?? []).map((c) => ({ id: c.id, store: 'custom' as const, name: c.name, installPath: c.path, buildId: '', windowsBuild: process.platform === 'win32' }))
    .filter((c) => { try { return statSync(c.installPath).isDirectory() } catch { return false } })
}

export async function addCustomGame(name: string, path: string): Promise<Game> {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error('That folder doesn’t exist.')
  if (games().some((g) => g.installPath.toLowerCase() === path.toLowerCase())) throw new Error('That game is already in Himo.')
  const id = `custom:${Math.random().toString(36).slice(2, 10)}`
  updateSettings({ customGames: [...(settings().customGames ?? []), { id, name: name.trim() || path.split(/[\\/]/).pop()!, path }] })
  await scan()
  notify('games-changed')
  return toGame(id)
}

/** Takes a folder the user added out of Himo, its mods out of the game first. */
export async function removeCustomGame(id: string): Promise<void> {
  if (!id.startsWith('custom:')) throw new Error('Only games you added can be removed.')
  await serial(id, () => {
    const f = folderOf(id)
    purge(f, f.load())
  })
  updateSettings({ customGames: (settings().customGames ?? []).filter((c) => c.id !== id) })
  await scan()
  notify('games-changed')
}
export function folderOf(id: string): GameFolder { return entry(id).folder }

function links(e: Entry, id: string): GameLinks {
  const base = known(e.game.appId)?.links ?? {}
  const user = settings().links[id] ?? {}
  return { ...base, ...user, shiori: e.game.appId > 0 && String(e.game.appId) in shiori }
}

/** How many of a game's Shiori patches Steam has installed (18+ ones only when those are shown). */
function steamPatches(game: LocalGame): number | undefined {
  const known = game.store === 'steam' && sourceOn('shiori') ? steamDlc.get(game.appId) : undefined
  return known?.filter((p) => (!p.adult || settings().showAdult) && dlcState(game.installPath, game.appId, p.dlc) === 'installed').length || undefined
}

/** Learns which patches of the games here are Steam DLC, from the Shiori list (kept for a while). */
export async function readSteamPatches(): Promise<void> {
  if (!sourceOn('shiori')) return
  const ids = new Set([...entries.values()].filter((e) => e.game.store === 'steam' && String(e.game.appId) in shiori).map((e) => e.game.appId))
  await Promise.all([...ids].map(async (appId) => { try { steamDlc.set(appId, await dlcPatches(appId)) } catch { /* offline: next time */ } }))
  if ([...ids].some((appId) => steamDlc.get(appId)?.length)) notify('games-changed')
}

export function toGame(id: string): Game {
  const e = entry(id)
  const state = e.folder.load()
  return {
    id,
    store: e.game.store,
    appId: e.game.appId,
    name: e.game.name,
    installPath: e.game.installPath,
    library: e.game.stagingRoot,
    buildId: e.game.buildId,
    windowsBuild: e.game.windowsBuild,
    bottle: e.game.bottle,
    launch: e.game.launch,
    artVersion: Math.max(0, ...(['capsule', 'header', 'hero'] as const).map((k) => statSync(customArtPath(id, k), { throwIfNoEntry: false })?.mtimeMs ?? 0)),
    links: links(e, id),
    // A folder the user chose for this game's mods wins over the one Himo knows.
    profile: { ...(known(e.game.appId)?.profile ?? {}), ...(settings().modRoots?.[id] !== undefined ? { modRoot: settings().modRoots[id] || undefined } : {}) },
    mods: state.mods.length,
    enabled: state.mods.filter((m) => m.enabled).length,
    steamPatches: steamPatches(e.game),
  }
}

const idsIn = perFile(outfitIds)

export function detail(id: string): GameDetail {
  const e = entry(id)
  const state = e.folder.load()
  const game = toGame(id)
  const engine = engineOf(e.game.installPath)
  const home = reloadedHome()
  const inReloaded = home && state.mods.some((m) => reloadedDirs(e.folder.files(m.key)).length) ? plan(e.folder, state, home) : undefined
  const locations = Object.fromEntries(state.mods.map((m) => [m.key, reloadedDirs(e.folder.files(m.key)).length ? 'Reloaded-II’s Mods' : commonFolder(e.folder.files(m.key))]))
  // Unreal games only load .pak mods from under Content/Paks, and .dll ones from beside the real .exe.
  const exeFolder = engine.unreal ? unrealExeFolder(e.game.installPath) : undefined
  const misplaced: Record<string, string> = {}
  if (engine.unreal) {
    for (const m of state.mods) {
      const files = e.folder.files(m.key)
      if (files.length && files.every((f) => /\.(pak|utoc|ucas|sig|txt|md|json)$/i.test(f)) && files.some((f) => /\.pak$/i.test(f)) && !/(^|\/)content\/paks(\/|$)/i.test(locations[m.key] ?? '')) {
        misplaced[m.key] = `${engine.unreal}/Content/Paks/~mods`
      } else if (exeFolder && besideExe(files, e.game.installPath)) misplaced[m.key] = exeFolder
    }
  }
  const unreal = engine.unreal ? unrealGame(e.game.installPath, toGame(id).profile, e.folder.scripts().scripts) : undefined
  const notLoaded: GameDetail['notLoaded'] = {}
  if (unreal) for (const m of state.mods) { const lost = m.enabled ? strays(e.folder.gameFiles(m), unreal) : []; if (lost.length) notLoaded[m.key] = lost }
  const profiles = currentProfiles(state)
  // Counted from the disk: the user may have added or deleted files in a mod's folder.
  const onDisk = new Map(state.mods.map((m) => [m.key, e.folder.files(m.key)]))
  const variants: Record<string, VariantGroup[]> = {}
  for (const m of state.mods) {
    const files = onDisk.get(m.key)!
    const groups = variantsToPick(m, files).filter((g) => !goTogether(files.filter((f) => /dekcns\.json$/i.test(f) && (!g.folder || f.startsWith(`${g.folder}/`))).map((f) => idsIn(join(e.folder.modDir(m.key), ...f.split('/'))) ?? [])))
    if (groups.length) variants[m.key] = groups
  }
  const b = bethesdaOf(id)
  const bethesda = b ? setupInfo(look(e.folder, state, b.game, b.file), b.file, b.ini) : undefined
  const updates = updatesFor(id, state.mods)
  const deployed = deployState(e.folder, state)
  const app = home && inReloaded ? appIn(home, e.game.installPath) : null
  return {
    game,
    mods: [...state.mods].map((m) => ({ ...m, files: onDisk.get(m.key)!.filter((f) => !(m.off ?? []).includes(f)).length })).sort((a, b) => b.priority - a.priority),
    variants,
    profiles: { active: profiles.active, list: profiles.list.map((p) => ({ id: p.id, name: p.name, enabled: p.mods.filter((m) => m.enabled).length })) },
    deploy: home && deployed.inSync && !reloadedInStep(e.folder, state, inReloaded ?? plan(e.folder, state, home), home) ? { ...deployed, inSync: false } : deployed,
    engine,
    unmet: unmetRequirements(e.folder, state.mods, engine, state),
    reloaded: inReloaded?.use.length ? { withGame: !!app && startsWithGame(app.exe) } : undefined,
    blocked: inReloaded?.blocked ?? {},
    locations,
    misplaced,
    notLoaded,
    updates: b && bethesda ? keepFitting(updates, state.mods, bethesda, b.game) : updates,
    bethesda,
    unopened: Object.fromEntries(state.mods.flatMap((m) => { const [exe] = unopened(e.folder, m, game, onDisk.get(m.key)!); return exe ? [[m.key, exe.split('/').pop()!]] : [] })),
    notSetUp: Object.fromEntries(state.mods.filter((m) => installerLeft(onDisk.get(m.key)!)).map((m) => [m.key, true])),
  }
}

/** The Bethesda game this is, if it is one. */
export const bethesdaHere = (id: string): BethesdaGame | undefined => bethesdaOf(id)?.game

/** Gets LOOT's list for the game, if it has one and it isn't here yet. */
export async function readyLoot(id: string): Promise<void> {
  const game = bethesdaHere(id)
  if (!game || masterlist(game)) return
  if (await loadMasterlist(game)) notify('game-changed', id)
}

/** What a mod's own installer may ask about the game, without the copy it would replace. */
export function envFor(id: string, replacing?: string): Env {
  const { folder } = entry(id)
  const now = folder.load()
  const state = { ...now, mods: now.mods.filter((m) => m.key !== replacing) }
  const b = bethesdaOf(id)
  if (b) return installerEnv(look(folder, state, b.game, b.file))
  const root = toGame(id).profile.modRoot
  return { file: (path) => (existsSync(join(folder.install, ...[root, path].filter(Boolean).join('/').split('/').filter((p) => p !== '..'))) ? 'Active' : 'Missing') }
}

/** The game as a Bethesda game (Fallout 4, Skyrim…), with where its plugins.txt and custom .ini are. */
function bethesdaOf(id: string): { game: BethesdaGame; file: string | null; ini: string | null } | null {
  const e = entry(id)
  const game = bethesdaGame(e.game.installPath, e.game.appId)
  if (!game) return null
  // A made-up Steam library (tests, the smoke test) has made-up user folders: never the user's own
  // plugins.txt and .ini files.
  const fake = devEnv('HIMO_STEAM_ROOT')
  const folders = fake ? { local: join(fake, 'user', 'Local'), documents: join(fake, 'user', 'Documents') } : userFolders(e.game, paths.documents)
  return {
    game,
    file: pluginsFile(game, folders),
    ini: folders && game.looseIni ? join(folders.documents, 'My Games', game.looseIni.dir, game.looseIni.file) : null,
  }
}

// So does Reloaded-II, which has its mods in a folder of its own.
afterDeploy.push((folder, state) => {
  const e = [...entries.values()].find((x) => x.folder.root === folder.root)
  if (e) syncReloaded(folder, state, e.game.name)
})

// plugins.txt follows every deploy and purge.
afterDeploy.push((folder, state) => {
  const e = [...entries.values()].find((x) => x.folder.root === folder.root)
  const b = e && bethesdaOf(e.game.id)
  if (b) syncPluginsFile(folder, state, b.game, b.file)
})

/** Changes the plugins' load order, on/off or sorts them, then writes plugins.txt if deployed. */
export async function changePlugins(id: string, change: { order?: string[]; on?: { name: string; on: boolean }; sort?: boolean }): Promise<GameDetail> {
  // Without LOOT's list (offline, say), Sort still puts masters first.
  if (change.sort) await readyLoot(id).catch(() => {})
  return serial(id, () => {
    const e = entry(id)
    const b = bethesdaOf(id)
    if (!b) throw new Error('This isn’t a game with plugins.')
    const saved = loadSaved(e.folder)
    const state = e.folder.load()
    if (change.order) saved.order = change.order.map((n) => n.toLowerCase())
    if (change.sort) {
      const list = masterlist(b.game)
      const view = look(e.folder, state, b.game, b.file)
      const now = pluginList(e.folder, state, b.game)
      const sorted = list ? sortWithLoot(now, list, around(view), b.game, (p) => view.find(`Data/${p.name}`) ?? '') : now
      // What a plugin needs comes before it whatever else is said.
      saved.order = sortPlugins(sorted).map((p) => p.name.toLowerCase())
    }
    if (change.on) {
      const key = change.on.name.toLowerCase()
      saved.off = change.on.on ? saved.off.filter((n) => n !== key) : [...new Set([...saved.off, key])]
    }
    saveSaved(e.folder, saved)
    syncPluginsFile(e.folder, state, b.game, b.file)
    notify('game-changed', id)
    return detail(id)
  })
}

/** Adds the two lines loose files need to the game's custom .ini (Fallout 4, Starfield). */
export function allowLooseFiles(id: string): GameDetail {
  const b = bethesdaOf(id)
  if (!b?.ini) throw new Error('Himo can’t find this game’s settings folder.')
  enableLooseFiles(b.ini, entry(id).folder.root)
  return detail(id)
}

/** The script extender's loader, to start the game with it. */
export function extenderLoader(id: string): string {
  const b = bethesdaOf(id)
  const ext = b?.game.extender
  const path = ext && join(entry(id).game.installPath, ext.loader)
  if (!path || !existsSync(path)) throw new Error(`${ext?.name ?? 'The script extender'} isn’t installed in the game’s folder.`)
  return path
}

export function setLinks(id: string, value: GameLinks): Game {
  const { shiori: _ignored, ...rest } = value
  setGameLinks(id, { ...(settings().links[id] ?? {}), ...rest })
  notify('game-changed', id)
  return toGame(id)
}

/** Finds Nexus, GameBanana and Thunderstore pages for games Himo doesn't know, by name. Each game is
 *  asked about once (the answer, found or not, is kept), a few at a time. */
export async function matchMissing(): Promise<void> {
  // Nothing is asked of a site before the user chose which they use.
  if (!settings().onboarded) return
  void readSteamPatches()
  const tried = readJson<Record<string, number>>(join(paths.cache, 'matched-v3.json'), {})
  for (const [id, e] of entries) {
    if (tried[id] && Date.now() - tried[id]! < 30 * 86_400_000) continue
    const current = links(e, id)
    const found: Partial<GameLinks> = {}
    for (const source of [nexus, gamebanana, thunderstore]) {
      const key = source.id as 'nexus' | 'gamebanana' | 'thunderstore'
      if (current[key] !== undefined || !sourceOn(key)) continue
      try { Object.assign(found, await source.match!({ appId: e.game.appId, name: e.game.name })) } catch { /* try again next time */ }
    }
    tried[id] = Date.now()
    writeJson(join(paths.cache, 'matched-v3.json'), tried)
    if (Object.keys(found).length > 0) {
      setGameLinks(id, { ...found, ...(settings().links[id] ?? {}) })
      notify('game-changed', id)
    }
  }
  notify('games-changed')
}

// Every change to a game's mods goes through its queue, one at a time.
const queues = new Map<string, Promise<unknown>>()

export function serial<T>(id: string, work: () => Promise<T> | T): Promise<T> {
  const previous = queues.get(id) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(work)
  queues.set(id, next)
  return next
}

function change(id: string, edit: (state: GameState, folder: GameFolder) => GameState, redeploy: boolean): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    let state = edit(folder.load(), folder)
    folder.save(state)
    if (redeploy && settings().autoDeploy) state = deploy(folder, state)
    notify('game-changed', id)
    return detail(id)
  })
}

/** Installers a patch brought that were put in the game as they came (from before Himo could open them). */
const unopened = (folder: GameFolder, m: InstalledMod, game: Game, files = folder.files(m.key)): string[] =>
  patchLike(m.source, game) ? installersIn(folder.modDir(m.key), files.filter((f) => !(m.off ?? []).includes(f))) : []

/**
 * Completes such a patch from the installer it has: what's inside goes into the patch's own folder and
 * from there into the game, like any mod's files. Nothing the patch has is replaced, and the installer
 * stays in its folder, turned off. If it can't be done, nothing has changed.
 */
export function repairPatch(id: string, key: string): Promise<GameDetail> {
  return serial(id, async () => {
    const folder = folderOf(id)
    const state = folder.load()
    const mod = state.mods.find((m) => m.key === key)
    if (!mod) throw new Error('That mod isn’t installed.')
    const files = folder.files(key)
    const exes = unopened(folder, mod, toGame(id), files)
    if (!exes.length) return detail(id)
    const work = join(folder.root, `.work-${newKey()}`)
    const unpacked = join(work, 'unpacked')
    try {
      for (const f of exes) { const to = join(unpacked, ...f.split('/')); mkdirSync(dirname(to), { recursive: true }); copyFileSync(join(folder.modDir(key), ...f.split('/')), to) }
      await openInstallers(unpacked, exes, folder.install, work, true, undefined, files)
      const had = new Set(files.map((f) => f.toLowerCase()))
      const added = readdirSync(unpacked, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => relative(unpacked, join(x.parentPath, x.name)).split(sep).join('/')).filter((f) => !had.has(f.toLowerCase()))
      for (const f of added) {
        const to = join(folder.modDir(key), ...f.split('/'))
        mkdirSync(dirname(to), { recursive: true })
        patiently(() => renameSync(join(unpacked, ...f.split('/')), to))
      }
      settle(folder, { ...state, mods: state.mods.map((m) => (m.key === key ? { ...m, files: files.length + added.length, off: [...new Set([...(m.off ?? []), ...exes])] } : m)) }, !!state.deployment)
    } catch (e) {
      if (e instanceof InstallerError) throw new Error(`${mod.name} couldn’t be completed: ${e.installer} can’t be unpacked (${e.why}). Run it yourself from the mod’s folder, and choose the game’s folder: ${folder.install}`)
      throw e
    } finally { removeTree(work) }
    notify('game-changed', id)
    return detail(id)
  })
}

export function setEnabled(id: string, key: string, enabled: boolean): Promise<GameDetail> {
  return change(id, (s) => ({ ...s, mods: s.mods.map((m) => (m.key === key ? { ...m, enabled } : m)) }), true)
}

/** `keys` from highest priority to lowest, as the list shows them. */
export function reorder(id: string, keys: string[]): Promise<GameDetail> {
  return change(id, (s) => ({
    ...s,
    mods: s.mods.map((m) => (keys.includes(m.key) ? { ...m, priority: keys.length - keys.indexOf(m.key) } : m)),
  }), true)
}

export function uninstall(id: string, key: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const before = folder.load()
    // Put back into the game only what was there before (or with auto-deploy on): removing one
    // mod mustn't deploy the rest when the user hadn't.
    const redeploy = !!before.deployment || settings().autoDeploy
    let state = purge(folder, before)
    state = { ...state, mods: state.mods.filter((m) => m.key !== key) }
    folder.save(state)
    // UE4SS goes with what Himo's mappings script left beside it.
    const ue4ss = before.mods.find((m) => m.key === key)?.loader === 'ue4ss' ? ue4ssFolder(localGame(id).installPath) : null
    if (ue4ss) rmSync(join(folder.install, ...ue4ss.split('/'), 'ue4ss', 'Mods', 'HimoMappings'), { recursive: true, force: true })
    folder.removeMod(key)
    if (redeploy && state.mods.some((m) => m.enabled)) state = deploy(folder, state)
    notify('game-changed', id)
    return detail(id)
  })
}

export function deployGame(id: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    deploy(folder, folder.load())
    notify('game-changed', id)
    return detail(id)
  })
}

export function purgeGame(id: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    purge(folder, folder.load())
    notify('game-changed', id)
    return detail(id)
  })
}

// Profiles (see profiles.ts).

/** Puts the state's mods into the game when they were in it before, or Himo deploys by itself. */
function settle(folder: GameFolder, state: GameState, wasDeployed: boolean): GameState {
  folder.save(state)
  return wasDeployed || settings().autoDeploy ? deploy(folder, state) : state
}

export function switchProfile(id: string, profileId: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const before = folder.load()
    if (currentProfiles(before).active !== profileId) settle(folder, applyProfile(before, profileId), !!before.deployment)
    notify('game-changed', id)
    return detail(id)
  })
}

export function createProfile(id: string, name: string, copyCurrent: boolean): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const before = folder.load()
    const made = addProfile(before, name, copyCurrent)
    settle(folder, applyProfile(made.state, made.id), !!before.deployment)
    notify('game-changed', id)
    return detail(id)
  })
}

export function renameGameProfile(id: string, profileId: string, name: string): Promise<GameDetail> {
  return change(id, (s) => renameProfile(s, profileId, name), false)
}

export function deleteProfile(id: string, profileId: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    let state = folder.load()
    const profiles = currentProfiles(state)
    if (profiles.list.length <= 1) throw new Error('A game always has one profile.')
    if (profiles.active === profileId) {
      const other = profiles.list.find((p) => p.id !== profileId)!
      state = settle(folder, applyProfile(state, other.id), !!state.deployment)
    }
    folder.save(removeProfile(state, profileId))
    notify('game-changed', id)
    return detail(id)
  })
}

// AI Studio's mods: forks (or new, empty mods) that an agent edits.

/** A mod for AI Studio to work on: a copy of `from` (turned on in its place), or a new empty
 *  mod. A mod that's already the user's own copy (a fork) is worked on as it is, unless
 *  `newCopy`. Returns its key. */
export function studioMod(id: string, name: string, from?: string, newCopy = false, withMod?: string): Promise<string> {
  return serial(id, () => {
    const folder = folderOf(id)
    const s = folder.load()
    const original = from ? s.mods.find((m) => m.key === from) : undefined
    if (from && !original) throw new Error('That mod isn’t installed.')
    // A mashup: a second mod's files go into the copy too, where the first doesn't have them.
    const second = withMod ? s.mods.find((m) => m.key === withMod) : undefined
    if (withMod && (!second || !original || second === original)) throw new Error('Pick two different installed mods to combine.')
    if (original?.source === 'fork' && !newCopy && !second) {
      if (!original.enabled) folder.save({ ...s, mods: s.mods.map((m) => (m.key === original.key ? { ...m, enabled: true } : m.key === original.forkedFrom ? { ...m, enabled: false } : m)) })
      notify('game-changed', id)
      return original.key
    }
    let key: string
    if (original) key = folder.fork(original.key)
    else { key = newKey(); mkdirSync(folder.modDir(key), { recursive: true }) }
    if (second) {
      const has = new Set(folder.files(key).map((f) => f.toLowerCase()))
      for (const f of folder.activeFiles(second)) {
        if (has.has(f.toLowerCase())) continue
        const to = join(folder.modDir(key), ...f.split('/'))
        mkdirSync(dirname(to), { recursive: true })
        copyFileSync(join(folder.modDir(second.key), ...f.split('/')), to)
      }
    }
    const mod: InstalledMod = {
      ...(original ?? {}),
      key,
      source: 'fork',
      sourceId: key,
      fileId: undefined,
      part: undefined,
      url: original?.url,
      name: name.trim().slice(0, 80) || (original ? `${original.name} (fork)` : 'New mod'),
      forkedFrom: original?.key,
      enabled: true,
      priority: Math.max(0, ...s.mods.map((m) => m.priority)) + 1,
      installedAt: new Date().toISOString(),
      files: second ? folder.files(key).length : original?.files ?? 0,
      dependency: undefined,
      loader: undefined,
      requires: second?.requires ? [...(original?.requires ?? []), ...second.requires] : original?.requires,
      credits: [original, second].flatMap((m) => (m ? creditsOf(s.mods, m) : [])),
    }
    const mods = [...s.mods.map((m) => (m.key === from || m === second ? { ...m, enabled: false } : m)), mod]
    folder.save({ ...s, mods })
    notify('game-changed', id)
    return key
  })
}

/** Lists `requirement` as one the mod needs (once). */
export function addRequirement(id: string, key: string, requirement: Requirement): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const s = folder.load()
    const same = (r: Requirement): boolean => (!!r.modId && r.modId === requirement.modId && r.source === requirement.source) || (!!r.url && r.url === requirement.url && !r.modId)
    folder.save({ ...s, mods: s.mods.map((m) => (m.key === key && !(m.requires ?? []).some(same) ? { ...m, requires: [...(m.requires ?? []), requirement] } : m)) })
    notify('game-changed', id)
    return detail(id)
  })
}

/** Mods with several paks side by side whose names don't say they're versions of one thing:
 *  asks each one's page, once, whether it says to use only one ("Select one to install"). */
const askingPages = new Map<string, Promise<void>>()
/** Waits for the one going, then looks again (a mod may have been installed since it began). */
export async function checkPickOne(id: string): Promise<void> {
  await askingPages.get(id)?.catch(() => {})
  if (askingPages.has(id)) return askingPages.get(id)
  const going = askPages(id).finally(() => askingPages.delete(id))
  askingPages.set(id, going)
  return going
}

async function askPages(id: string): Promise<void> {
  const folder = folderOf(id)
  const pages = { nexus, gamebanana, thunderstore } as const
  const candidates = folder.load().mods.filter((m) => !m.pickOneChecked && !m.loader && m.source in pages && couldBeVariants(folder.files(m.key)))
  for (const m of candidates) {
    let says: boolean
    try {
      const d = await pages[m.source as keyof typeof pages].detail(toGame(id), m.sourceId)
      says = PICK_ONE.test(`${d.summary ?? ''} ${d.description.replace(/<[^>]+>|\[[^\]]*\]/g, ' ')}`)
    } catch { continue } // offline: try again next time
    await serial(id, () => {
      const s = folder.load()
      folder.save({ ...s, mods: s.mods.map((x) => (x.key === m.key ? { ...x, pickOne: says || undefined, pickOneChecked: true } : x)) })
    })
    if (says) notify('game-changed', id)
  }
}

/** Turns some of a mod's files off (they stay in its folder) and the rest on; puts the game in step. */
export function setFilesOff(id: string, key: string, off: string[], allVariants?: boolean): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const s = folder.load()
    const mod = s.mods.find((m) => m.key === key)
    if (!mod) throw new Error('That mod isn’t installed.')
    const files = new Set(folder.files(key))
    const keep = [...new Set(off.filter((f) => files.has(f)))]
    const next = { ...s, mods: s.mods.map((m) => (m.key === key ? { ...m, off: keep.length ? keep : undefined, allVariants: allVariants ?? m.allVariants } : m)) }
    settle(folder, next, !!s.deployment)
    notify('game-changed', id)
    return detail(id)
  })
}

/** Deletes files from a mod's folder (a reinstall or update brings them back). */
export function deleteFiles(id: string, key: string, paths: string[]): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    const s = folder.load()
    if (!s.mods.some((m) => m.key === key)) throw new Error('That mod isn’t installed.')
    const root = folder.modDir(key)
    const existing = new Set(folder.files(key))
    for (const p of paths) {
      if (!existing.has(p)) continue
      rmSync(join(root, ...p.split('/')), { force: true })
    }
    // Folders left empty go too.
    for (const p of paths) {
      let dir = dirname(join(root, ...p.split('/')))
      while (dir.length > root.length && existsSync(dir) && readdirSync(dir).length === 0) { rmSync(dir, { recursive: true, force: true }); dir = dirname(dir) }
    }
    const left = new Set(folder.files(key))
    const next = { ...s, mods: s.mods.map((m) => (m.key === key ? { ...m, files: left.size, off: m.off?.filter((f) => left.has(f)) } : m)) }
    settle(folder, next, !!s.deployment)
    notify('game-changed', id)
    return detail(id)
  })
}

/** An agent is about to edit a mod in its folder: until editEnds, that can't change the game (see deploy.ts). */
export function editStarts(id: string, key: string): Promise<void> {
  return serial(id, () => startEditing(folderOf(id), key))
}

export function editEnds(id: string, key: string): Promise<void> {
  return serial(id, () => { const folder = folderOf(id); doneEditing(folder, folder.load(), key) })
}

/** After an agent changed a mod's files: its file count, and the game redeployed if Himo deploys by
 *  itself, or the user said to put the changes in (`put`). */
export function modEdited(id: string, key: string, put = false): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    let s = folder.load()
    s = { ...s, mods: s.mods.map((m) => (m.key === key ? { ...m, files: folder.files(key).length } : m)) }
    folder.save(s)
    if ((put || (s.deployment && settings().autoDeploy)) && s.mods.find((m) => m.key === key)?.enabled) s = deploy(folder, s)
    notify('game-changed', id)
    return detail(id)
  })
}

/** Copies a mod into a new, editable local mod, turned on in place of the original. */
export function forkMod(id: string, key: string): Promise<GameDetail> {
  return change(id, (s, folder) => {
    const original = s.mods.find((m) => m.key === key)
    if (!original) throw new Error('That mod isn’t installed.')
    const copy = folder.fork(key)
    const fork: InstalledMod = {
      ...original,
      key: copy,
      source: 'fork',
      sourceId: copy,
      fileId: undefined,
      name: `${original.name} (fork)`,
      forkedFrom: key,
      enabled: true,
      priority: Math.max(...s.mods.map((m) => m.priority)) + 1,
      installedAt: new Date().toISOString(),
      dependency: false,
    }
    return { ...s, mods: [...s.mods.map((m) => (m.key === key ? { ...m, enabled: false } : m)), fork] }
  }, true)
}

const SITES: ReadonlySet<string> = new Set(['nexus', 'gamebanana', 'thunderstore', 'shiori'])

/** Keeps the names a site has for mods installed before Himo kept them. */
export function nameMods(id: string, names: Map<string, { modName?: string; fileName?: string }>): Promise<void> {
  return serial(id, () => {
    const folder = folderOf(id)
    const s = folder.load()
    folder.save({ ...s, mods: s.mods.map((m) => { const n = names.get(m.key); return n ? { ...m, modName: m.modName ?? n.modName, fileName: m.fileName ?? n.fileName } : m }) })
    notify('game-changed', id)
  })
}

/**
 * Adds a staged mod to a game's record and deploys. It takes the place of `replacing`, the same file, or a file
 * it's a newer version of (`older`), keeping that one's order and whether it's on; any other file of
 * the same mod stays beside it. `placed` is told what it replaced.
 */
export function addMod(id: string, mod: InstalledMod, replacing?: string, older: string[] = [], placed: (old?: InstalledMod) => void = () => {}): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    let state = folder.load()
    const wasDeployed = !!state.deployment
    // The same mod may have been installed by another job since this one began (a shared dependency).
    const old = (replacing ? state.mods.find((m) => m.key === replacing) : undefined)
      ?? (SITES.has(mod.source) ? replacedBy(state.mods, mod, older) : undefined)
    // Updating one to a file that's installed on its own already: the two become one.
    const twins = old && SITES.has(mod.source) && !onePackage(mod.source) && mod.fileId ? ofPage(state.mods, mod.source, mod.sourceId).filter((m) => m.key !== old.key && m.fileId === mod.fileId) : []
    const gone = [...(old ? [old] : []), ...twins].map((m) => m.key).filter((k) => k !== mod.key)
    if (old) {
      state = purge(folder, state)
      // An update keeps what the user turned off (the files that are still there) and their choice of variants.
      const now = new Set(folder.files(mod.key))
      const off = [...new Set([...(old.off ?? []), ...(mod.off ?? [])])].filter((f) => now.has(f))
      mod = { ...mod, enabled: old.enabled || twins.some((m) => m.enabled), priority: old.priority, off: off.length ? off : undefined, allVariants: old.allVariants }
    } else {
      mod = { ...mod, priority: Math.max(0, ...state.mods.map((m) => m.priority)) + 1 }
    }
    const key = mod.key
    const renamed = (k: string): string => (gone.includes(k) ? key : k)
    const once = <T extends { key: string }>(list: T[]): T[] => list.filter((m, i) => list.findIndex((x) => x.key === m.key) === i)
    state = {
      ...state,
      mods: [...state.mods.filter((m) => m.key !== old?.key && !gone.includes(m.key)).map((m) => (m.forkedFrom ? { ...m, forkedFrom: renamed(m.forkedFrom) } : m)), mod],
      // The new copy has a key of its own: every profile's settings for the mod go with it.
      ...(state.profiles ? { profiles: { ...state.profiles, list: state.profiles.list.map((p) => ({ ...p, mods: once(p.mods.map((m) => ({ ...m, key: renamed(m.key) }))) })) } } : {}),
    }
    folder.save(state)
    for (const k of gone) folder.removeMod(k)
    placed(old)
    // An update takes the old copy out of the game: what was in it goes back in, whatever auto-deploy says.
    if (settings().autoDeploy || (old && wasDeployed)) state = deploy(folder, state)
    notify('game-changed', id)
    return detail(id)
  })
}

/** The deepest folder all of a mod's files share ('' when they start in the game's own folder). */
export function commonFolder(files: string[]): string {
  if (files.length === 0) return ''
  const dirs = files.map((f) => f.split('/').slice(0, -1))
  const first = dirs[0]!
  let n = 0
  while (n < first.length && dirs.every((d) => d[n]?.toLowerCase() === first[n]!.toLowerCase())) n++
  return first.slice(0, n).join('/')
}

/** A folder path under the game's, tidied: forward slashes, no leading or trailing slash. */
function cleanFolder(folder: string): string {
  const parts = folder.replaceAll('\\', '/').split('/').filter((p) => p && p !== '.')
  if (parts.includes('..')) throw new Error('That folder is outside the game’s folder.')
  return parts.join('/')
}

/**
 * Moves a mod's files to another folder under the game's: its staged copy is laid out again
 * (everything below the folder its files share moves along), then deployed where it now goes.
 * With `remember`, the game's new mods go there too.
 */
export function moveMod(id: string, key: string, folder: string, remember: boolean): Promise<GameDetail> {
  return serial(id, () => {
    const target = cleanFolder(folder)
    const f = folderOf(id)
    let state = f.load()
    if (!state.mods.some((m) => m.key === key)) throw new Error('That mod isn’t installed.')
    const deployed = !!state.deployment
    if (deployed) state = purge(f, state)
    const files = f.files(key)
    if (reloadedDirs(files).length) throw new Error('Reloaded-II loads this mod from its own folder, so it can’t be moved.')
    const base = commonFolder(files)
    const dir = f.modDir(key)
    // In an order where no file lands on one that hasn't moved yet (Foo/a to Foo/Foo/a, where the mod
    // has both): the deepest first going down, the shallowest first coming up.
    const depth = (path: string): number => path.split('/').filter(Boolean).length
    const down = depth(target) > depth(base)
    const moves = new Map<string, string>()
    for (const rel of [...files].sort((a, b) => (down ? depth(b) - depth(a) : depth(a) - depth(b)))) {
      const rest = base ? rel.slice(base.length + 1) : rel
      const to = target ? `${target}/${rest}` : rest
      if (to.toLowerCase() === rel.toLowerCase()) continue
      moves.set(rel, to)
      const dest = join(dir, ...to.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      renameSync(join(dir, ...rel.split('/')), dest)
    }
    pruneEmpty(dir)
    // Files the user turned off stay off where they are now.
    state = { ...state, mods: state.mods.map((m) => (m.key === key && m.off ? { ...m, off: m.off.map((p) => moves.get(p) ?? p) } : m)) }
    f.save(state)
    if (remember) updateSettings({ modRoots: { ...settings().modRoots, [id]: target } })
    if (deployed || settings().autoDeploy) state = deploy(f, state)
    notify('game-changed', id)
    return detail(id)
  })
}

function pruneEmpty(dir: string): void {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      pruneEmpty(path)
      if (readdirSync(path).length === 0) rmdirSync(path)
    }
  }
}

/** The newest of Himo's ways of laying out an Unreal game's mods. */
const LAYOUT = 1

/**
 * Puts an Unreal game's installed mods where they'd go if they were installed now: Himo once left many
 * where the game doesn't look (paks with a .json beside them, UE4SS scripts, blueprint mods…). Once for
 * each game. Says how many mods it moved, or 'later' while the game is running.
 */
export function layAgain(id: string): Promise<number | 'later'> {
  return serial(id, () => {
    const f = folderOf(id)
    let state = f.load()
    if ((state.layout ?? 0) >= LAYOUT) return 0
    const { profile } = toGame(id)
    const own = f.scripts()
    const unreal = unrealGame(f.install, profile, own.scripts)
    if (!unreal || !state.mods.length) return 0

    const taken = own.takenScripts
    const plan = new Map<string, Map<string, string>>()
    for (const m of state.mods.filter((x) => !x.loader)) {
      const files = f.files(m.key)
      if (reloadedDirs(files).length) continue
      const has = new Set(files.map((x) => x.toLowerCase()))
      let to: Map<string, string> | null
      try { to = placeUnreal(files, unreal, { name: m.modName ?? m.name, taken, blueprint: (x) => isBlueprintMod(join(f.modDir(m.key), ...x.split('/'))) }) } catch { continue }
      const moves = new Map([...(to ?? [])].filter(([a, b]) => a.toLowerCase() !== b.toLowerCase()))
      // Only a readme would move, or something is in the way: left as it is.
      if (![...moves.keys()].some((x) => !/\.(txt|md|pdf|url|html?|png|jpe?g|webp)$/i.test(x)) || [...moves.values()].some((x) => has.has(x.toLowerCase()))) continue
      plan.set(m.key, moves)
      for (const x of moves.values()) { const s = /\/mods\/([^/]+)\/(?:scripts\/main\.lua|dlls\/main\.dll)$/i.exec(x); if (s) taken.add(s[1]!.toLowerCase()) }
    }
    if (!plan.size) { f.save({ ...state, layout: LAYOUT }); return 0 }

    const wasDeployed = !!state.deployment
    const exes = (() => { try { return readdirSync(join(f.install, ...unreal.exe.split('/'))).filter((n) => /shipping\.exe$/i.test(n)) } catch { return [] } })()
    if (wasDeployed && exes.some((n) => isRunning(join(f.install, ...unreal.exe.split('/'), n)))) return 'later'
    if (wasDeployed) state = purge(f, state)
    for (const [key, moves] of plan) {
      const dir = f.modDir(key)
      for (const [from, to] of moves) {
        const dest = join(dir, ...to.split('/'))
        mkdirSync(dirname(dest), { recursive: true })
        patiently(() => renameSync(join(dir, ...from.split('/')), dest))
      }
      pruneEmpty(dir)
      for (const x of enabledFiles(f.files(key), unreal.scripts)) writeFileSync(join(dir, ...x.split('/')), '')
      const files = f.files(key)
      // What the user turned off stays off where it is now, and readmes stay out of the game.
      state = { ...state, mods: state.mods.map((m) => { if (m.key !== key) return m; const off = [...new Set([...(m.off ?? []).map((p) => moves.get(p) ?? p), ...pakDocs(files)])]; return { ...m, files: files.length, off: off.length ? off : undefined } }) }
      f.save(state)
    }
    state = { ...state, layout: LAYOUT }
    f.save(state)
    if (wasDeployed) {
      clearDoubles(f, state, new Set(plan.keys()), [`${unreal.project}/Content/Paks/~mods`, `${unreal.project}/Content/Paks/LogicMods`, unreal.scripts])
      deploy(f, state)
    }
    notify('game-changed', id)
    return plan.size
  })
}

/**
 * Reloaded-II mods from before Himo knew them: ones linked into Reloaded-II by hand are taken over as they are,
 * and ones an older Himo put loose in the game's folder come out of it, to where they're loaded. Once for each
 * game; says how many came out, or 'later' while the game is running.
 */
export function settleReloaded(id: string): Promise<number | 'later'> {
  return serial(id, () => {
    const f = folderOf(id)
    let state = f.load()
    if (!state.reloaded) {
      state = { ...(adopt(f, state) ?? state), reloaded: true }
      f.save(state)
      notify('game-changed', id)
    }
    const theirs = new Set(state.mods.filter((m) => reloadedDirs(f.files(m.key)).length).map((m) => m.key))
    const loose = new Set((state.deployment?.files ?? []).filter((x) => theirs.has(x.mod)).map((x) => x.mod))
    if (!loose.size) return 0
    const home = reloadedHome()
    const exe = (home && appIn(home, f.install)?.exe) ?? gameExe(f.install, [])
    if (exe && isRunning(exe)) return 'later'
    deploy(f, state)
    notify('game-changed', id)
    return loose.size
  })
}

/** Puts Reloaded-II in step with a game's mods, once it's been set up. */
export function redeploy(id: string): Promise<void> {
  return serial(id, () => {
    const f = folderOf(id)
    const state = f.load()
    if (state.deployment || settings().autoDeploy) deploy(f, state)
    notify('game-changed', id)
  })
}

/**
 * Before mods go in where they belong: what someone put there by hand meanwhile, so nothing is loaded twice
 * or taken for the game's own. Only a second name for Himo's own copy of a file (a hardlink, the same file
 * name), or the very same contents at the very same place.
 */
function clearDoubles(f: GameFolder, state: GameState, keys: Set<string>, dirs: string[]): void {
  const idOf = (path: string): string | undefined => { try { const s = statSync(path, { bigint: true }); return s.ino ? `${s.dev}:${s.ino}` : undefined } catch { return undefined } }
  const mine = new Map<string, string>()
  const { winners } = resolveFiles(f, state)
  for (const m of state.mods) {
    if (!m.enabled || !keys.has(m.key)) continue
    for (const rel of f.activeFiles(m)) { const i = idOf(join(f.modDir(m.key), ...rel.split('/'))); if (i) mine.set(i, rel.split('/').pop()!.toLowerCase()) }
  }
  for (const root of dirs) {
    const top = join(f.install, ...root.split('/'))
    // Says whether it took something out, so only folders it emptied go too.
    const walk = (dir: string): boolean => {
      let took = false
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name)
        if (e.isDirectory()) { if (walk(path)) { took = true; if (!readdirSync(path).length) rmdirSync(path) } continue }
        if (!e.isFile()) continue
        const i = idOf(path)
        const win = winners.get(relative(f.install, path).split(sep).join('/').toLowerCase())
        const staged = win && keys.has(win.mod) ? join(f.modDir(win.mod), ...win.path.split('/')) : undefined
        if ((i && mine.get(i) === e.name.toLowerCase()) || (staged && sameContents(path, staged))) { unlinkSync(path); took = true }
      }
      return took
    }
    if (existsSync(top)) { try { walk(top) } catch (e) { console.warn('Doubles:', (e as Error).message) } }
  }
}

function sameContents(a: string, b: string): boolean {
  const [x, y] = [statSync(a), statSync(b)]
  // Paks can be huge: those are only known by being one file.
  return x.size === y.size && x.size < 256 * 1024 * 1024 && readFileSync(a).equals(readFileSync(b))
}

/** Folders worth offering when moving one of a game's mods. */
export function modFolders(id: string): ModFolder[] {
  const e = entry(id)
  const install = e.game.installPath
  const engine = engineOf(install)
  const found: ModFolder[] = [{ path: '', label: 'The game’s folder' }]
  const add = (path: string, label: string): void => { if (!found.some((x) => x.path.toLowerCase() === path.toLowerCase())) found.push({ path, label }) }
  if (engine.unreal) add(`${engine.unreal}/Content/Paks/~mods`, 'Unreal Engine mods (.pak files)')
  const exe = unrealExeFolder(install)
  if (exe) add(exe, 'Beside the game’s .exe (.dll mods)')
  const profile = toGame(id).profile
  if (profile.modRoot) add(profile.modRoot, 'The game’s mods folder')
  if (engine.bepinex || profile.loader === 'bepinex') add('BepInEx/plugins', 'BepInEx plugins')
  if (engine.melonloader) add('Mods', 'MelonLoader mods')
  for (const loc of Object.values(detail(id).locations)) if (loc) add(loc, 'Where another mod is')
  for (const name of ['Mods', 'mods', 'Data', 'plugins']) if (existsSync(join(install, name))) add(name, 'A folder the game has')
  return found
}

/** The folder the user picked, relative to the game's, or null when it isn't inside it. */
export function relativeToGame(id: string, picked: string): string | null {
  const rel = relative(entry(id).game.installPath, picked)
  if (rel.startsWith('..') || /^[a-z]:/i.test(rel)) return null
  return rel.split(sep).join('/')
}
