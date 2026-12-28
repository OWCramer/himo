// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, copyFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import type { GameProfile, InstalledMod, Profiles } from '@shared/types'
import { writeJson } from '../store'
import { patiently, removeTree } from '../files'
import { planLayout, unrealGame, unrealProject, type LayoutHints } from './layout'
import { reloadedDirs } from './reloaded'
import { enabledFiles } from './unreal'

/**
 * A game's Himo folder, on the same drive as the game, which hardlinks need (where exactly:
 * mods/location.ts; e.g. D:\Himo\<appid> on Windows):
 *
 *     <root>/state.json      the mods and the last deploy
 *     <root>/mods/<key>/     each mod's files, laid out as in the game
 *     <root>/backup/         game files a mod replaced
 *     <root>/downloads/      partial downloads
 *
 * Every mod is a plain folder, so it can be opened, edited or forked as it is.
 */
export interface DeployedFile {
  /** Path under the game's root, as written there. */
  path: string
  mod: string
  method: 'hardlink' | 'copy'
  ino: string
  size: number
  mtimeMs: number
}

export interface Deployment {
  at: string
  /** What was deployed, to tell whether the mods have changed since. */
  signature: string
  files: DeployedFile[]
  /** Game files moved to backup/ (paths under the game's root). */
  backups: string[]
  /** Folders deploy created in the game, removed again when empty. */
  dirs: string[]
}

export interface GameState {
  mods: InstalledMod[]
  deployment: Deployment | null
  /** Set once the user makes a second profile. The mods' enabled and priority are always the
   *  active profile's; its saved copy is brought up to date when switching away. */
  profiles?: Profiles
  /** Which of Himo's ways of laying out an Unreal game's mods these have been through (games.ts, layAgain). */
  layout?: number
  /** Set once mods linked into Reloaded-II by hand were taken over (reloaded.ts, adopt). */
  reloaded?: boolean
}

export class GameFolder {
  constructor(
    readonly root: string,
    readonly install: string,
  ) {}

  /** A Steam game's folder beside its library (as for a made-up library in tests). */
  static for(library: string, appId: number, install: string): GameFolder {
    return new GameFolder(join(library, 'Himo', String(appId)), install)
  }

  get stateFile(): string { return join(this.root, 'state.json') }
  get backupDir(): string { return join(this.root, 'backup') }
  get downloadsDir(): string { return join(this.root, 'downloads') }
  modDir(key: string): string {
    // Keys come from the window: never let one point outside the mods folder.
    if (!/^[a-z0-9]{1,32}$/i.test(key)) throw new Error('That isn’t a mod Himo installed.')
    return join(this.root, 'mods', key)
  }

  load(): GameState {
    if (!existsSync(this.stateFile)) return { mods: [], deployment: null, reloaded: true }
    try {
      const state = JSON.parse(readFileSync(this.stateFile, 'utf8')) as GameState
      return { mods: state.mods ?? [], deployment: state.deployment ?? null, ...(state.profiles?.list?.length ? { profiles: state.profiles } : {}), ...(state.layout ? { layout: state.layout } : {}), ...(state.reloaded || !state.mods?.length ? { reloaded: true } : {}) }
    } catch {
      // Unreadable (a crash mid-write, a bad edit): set it aside rather than lose track of
      // every mod and the game files they replaced.
      renameSync(this.stateFile, `${this.stateFile}.broken-${Date.now()}`)
      return { mods: [], deployment: null }
    }
  }

  save(state: GameState): void {
    writeJson(this.stateFile, state)
  }

  /** The enabled mods, lowest priority first (later ones win). */
  enabledInOrder(state: GameState): InstalledMod[] {
    return state.mods.filter((m) => m.enabled).sort((a, b) => a.priority - b.priority)
  }

  /** What's deployed depends on: the enabled mods, their order, and the files in their folders
   *  now (read from the disk, so a file the user deleted there counts too). */
  signature(state: GameState): string {
    // The same text as before files could be turned off, so existing deployments still match.
    // Reloaded-II's mods don't go into the game (reloaded.ts looks after those).
    return this.enabledInOrder(state).map((m) => ({ m, files: this.files(m.key) })).filter(({ files }) => !reloadedDirs(files).length).map(({ m, files }) => `${m.key}:${this.activeFiles(m, files).length}:${m.installedAt}${m.off?.length ? `:off${m.off.length}` : ''}`).join('|')
  }

  /** The mod's files that are in use: all but those the user turned off. */
  activeFiles(mod: InstalledMod, files = this.files(mod.key)): string[] {
    const off = new Set(mod.off ?? [])
    return files.filter((f) => !off.has(f))
  }

  /** The mod's files that go into the game's folder: none of a Reloaded-II mod's, which it loads from a folder of its own. */
  gameFiles(mod: InstalledMod): string[] {
    const files = this.files(mod.key)
    return reloadedDirs(files).length ? [] : this.activeFiles(mod, files)
  }

  /** Files of a mod's folder, relative to it with forward slashes. */
  files(key: string): string[] {
    const base = this.modDir(key)
    const out: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.isFile()) out.push(relative(base, path).split(sep).join('/'))
      }
    }
    if (existsSync(base)) walk(base)
    return out
  }

  /**
   * Moves an unpacked archive's files into a new mod folder, placed as they go in the game.
   * Returns the new folder's key and the number of files.
   */
  stage(unpacked: string, profile: GameProfile, hints: LayoutHints, key = newKey(), replacing?: string): { key: string; files: number } {
    const own: { scripts?: string; takenScripts?: Set<string> } = unrealProject(this.install) ? this.scripts(replacing) : {}
    const { root, map } = planLayout(unpacked, this.install, profile, { ...own, ...hints })
    const placed: string[] = []
    const target = this.modDir(key)
    const temp = target + '.incoming'
    rmSync(temp, { recursive: true, force: true })
    let count = 0
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) { walk(path); continue }
        if (!entry.isFile()) continue
        const rel = relative(root, path).split(sep).join('/')
        const to = map(rel)
        if (!to) continue
        const dest = join(temp, ...to.split('/'))
        mkdirSync(dirname(dest), { recursive: true })
        try { renameSync(path, dest) } catch { copyFileSync(path, dest) }
        placed.push(to)
        count++
      }
    }
    walk(root)
    if (count === 0) {
      rmSync(temp, { recursive: true, force: true })
      throw new Error('The download had no files to install.')
    }
    // The prefix is UE4SS's own release, which has a list of the mods it starts.
    const unreal = hints.prefix ? undefined : unrealGame(this.install, profile, own.scripts)
    if (unreal) for (const f of enabledFiles(placed, unreal.scripts)) { writeFileSync(join(temp, ...f.split('/')), ''); count++ }
    removeTree(target)
    // A virus scanner may still be looking at what was just unpacked.
    patiently(() => renameSync(temp, target))
    return { key, files: count }
  }

  /** Where the UE4SS among the mods reads scripts from, and the script folders mods other than `but` have. */
  scripts(but?: string): { scripts?: string; takenScripts: Set<string> } {
    const takenScripts = new Set<string>()
    let scripts: string | undefined
    for (const m of this.load().mods) {
      for (const f of this.files(m.key)) {
        const mod = /\/mods\/([^/]+)\/(?:scripts\/main\.lua|dlls\/main\.dll)$/i.exec(f)
        if (mod && m.key !== but) takenScripts.add(mod[1]!.toLowerCase())
        const loader = /^(.+\/binaries\/[^/]+)\/(ue4ss\/)?ue4ss\.dll$/i.exec(f)
        if (loader && (m.enabled || !scripts)) scripts = `${loader[1]}/${loader[2] ?? ''}Mods`
      }
    }
    return { scripts, takenScripts }
  }

  /** A new mod folder filled by `fill`, which says how many files it put in (a mod's own installer's choices). */
  stageWith(fill: (target: string) => number, key = newKey()): { key: string; files: number } {
    const target = this.modDir(key)
    const temp = target + '.incoming'
    rmSync(temp, { recursive: true, force: true })
    mkdirSync(temp, { recursive: true })
    try {
      const files = fill(temp)
      removeTree(target)
      patiently(() => renameSync(temp, target))
      return { key, files }
    } catch (e) { rmSync(temp, { recursive: true, force: true }); throw e }
  }

  /** A real copy of a mod's folder (not hardlinks: editing the fork mustn't change the original). */
  fork(key: string): string {
    const copy = newKey()
    cpSync(this.modDir(key), this.modDir(copy), { recursive: true })
    return copy
  }

  removeMod(key: string): void {
    removeTree(this.modDir(key))
  }

  size(key: string): number {
    return this.files(key).reduce((sum, f) => sum + statSync(join(this.modDir(key), ...f.split('/'))).size, 0)
  }
}

export function newKey(): string {
  return randomUUID().slice(0, 8)
}
