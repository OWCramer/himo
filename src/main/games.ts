// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { Game, GameDetail, GameLinks, InstalledMod } from '@shared/types'
import { known } from './catalog'
import { engineOf, unmetRequirements } from './loaders'
import { deploy, deployState, purge } from './mods/deploy'
import { GameFolder, type GameState } from './mods/staging'
import { gamebanana } from './sources/gamebanana'
import { nexus } from './sources/nexus'
import { shioriIndex } from './sources/shiori'
import { thunderstore } from './sources/thunderstore'
import { modworkshop } from './sources/modworkshop'
import { findSteamRoots, gameId, installedGames, type SteamGame } from './steam/library'
import { readJson, paths, setGameLinks, settings, writeJson } from './store'
import { join } from 'node:path'

interface Entry { steam: SteamGame; folder: GameFolder }

const entries = new Map<string, Entry>()
let shiori: Record<string, unknown> = {}
let notify: (event: 'game-changed' | 'games-changed', gameId?: string) => void = () => {}

export function onGamesChanged(fn: typeof notify): void { notify = fn }

/** Rescans Steam. Cheap: manifests and a state.json per game. */
export async function scan(): Promise<Game[]> {
  const roots = await findSteamRoots()
  entries.clear()
  for (const steam of installedGames(roots)) {
    entries.set(gameId(steam), { steam, folder: GameFolder.for(steam.library, steam.appId, steam.installPath) })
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
  if (!e) throw new Error('That game isn’t installed in Steam any more.')
  return e
}

export function steamGame(id: string): SteamGame { return entry(id).steam }
export function folderOf(id: string): GameFolder { return entry(id).folder }

function links(e: Entry, id: string): GameLinks {
  const base = known(e.steam.appId)?.links ?? {}
  const user = settings().links[id] ?? {}
  return { ...base, ...user, shiori: String(e.steam.appId) in shiori }
}

export function toGame(id: string): Game {
  const e = entry(id)
  const state = e.folder.load()
  return {
    id,
    appId: e.steam.appId,
    name: e.steam.name,
    installPath: e.steam.installPath,
    library: e.steam.library,
    buildId: e.steam.buildId,
    windowsBuild: e.steam.windowsBuild,
    bottle: e.steam.bottle,
    links: links(e, id),
    profile: known(e.steam.appId)?.profile ?? {},
    mods: state.mods.length,
    enabled: state.mods.filter((m) => m.enabled).length,
  }
}

export function detail(id: string): GameDetail {
  const e = entry(id)
  const state = e.folder.load()
  const engine = engineOf(e.steam.installPath)
  return {
    game: toGame(id),
    mods: [...state.mods].sort((a, b) => b.priority - a.priority),
    deploy: deployState(e.folder, state),
    engine,
    unmet: unmetRequirements(e.folder, state.mods, engine),
  }
}

export function setLinks(id: string, value: GameLinks): Game {
  const { shiori: _ignored, ...rest } = value
  setGameLinks(id, { ...(settings().links[id] ?? {}), ...rest })
  notify('game-changed', id)
  return toGame(id)
}

/** Finds Nexus, GameBanana and Thunderstore pages for games Himo doesn't know, by name. Each game is
 *  asked about once (the answer, found or not, is kept), a few at a time. */
async function matchMissing(): Promise<void> {
  const tried = readJson<Record<string, number>>(join(paths.cache, 'matched-v3.json'), {})
  for (const [id, e] of entries) {
    if (tried[id] && Date.now() - tried[id]! < 30 * 86_400_000) continue
    const current = links(e, id)
    const found: Partial<GameLinks> = {}
    // mod.io is left to the picker: its keys allow 60 requests a minute, too few for a library.
    for (const source of [nexus, gamebanana, thunderstore, modworkshop]) {
      const key = source.id as 'nexus' | 'gamebanana' | 'thunderstore' | 'modworkshop'
      if (current[key] !== undefined) continue
      try { Object.assign(found, await source.match!({ appId: e.steam.appId, name: e.steam.name })) } catch { /* try again next time */ }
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
    let state = purge(folder, folder.load())
    state = { ...state, mods: state.mods.filter((m) => m.key !== key) }
    folder.save(state)
    folder.removeMod(key)
    if (state.mods.some((m) => m.enabled)) state = deploy(folder, state)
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

/** Adds (or updates) a staged mod in a game's record and deploys. */
export function addMod(id: string, mod: InstalledMod, replacing?: string): Promise<GameDetail> {
  return serial(id, () => {
    const folder = folderOf(id)
    let state = folder.load()
    const old = replacing ? state.mods.find((m) => m.key === replacing) : undefined
    if (old) {
      state = purge(folder, state)
      mod = { ...mod, enabled: old.enabled, priority: old.priority }
    } else {
      mod = { ...mod, priority: Math.max(0, ...state.mods.map((m) => m.priority)) + 1 }
    }
    state = { ...state, mods: [...state.mods.filter((m) => m.key !== replacing), mod] }
    folder.save(state)
    if (old && old.key !== mod.key) folder.removeMod(old.key)
    if (settings().autoDeploy) state = deploy(folder, state)
    notify('game-changed', id)
    return detail(id)
  })
}
