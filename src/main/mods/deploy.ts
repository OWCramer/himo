// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import type { Conflict, DeployState } from '@shared/types'
import { resolveCaseInsensitive } from './layout'
import type { DeployedFile, Deployment, GameFolder, GameState } from './staging'

const portable = (path: string): string => path.split(sep).join('/')

function stamp(path: string): { ino: string; size: number; mtimeMs: number } | null {
  try {
    const s = statSync(path, { bigint: true })
    return { ino: s.ino.toString(), size: Number(s.size), mtimeMs: Number(s.mtimeMs) }
  } catch { return null }
}

/** Which mod wins each file: the enabled mods in priority order, later ones over earlier. */
export function resolveFiles(folder: GameFolder, state: GameState): { winners: Map<string, { path: string; mod: string }>; conflicts: Conflict[] } {
  const winners = new Map<string, { path: string; mod: string }>()
  const losers = new Map<string, string[]>()
  for (const mod of folder.enabledInOrder(state)) {
    for (const path of folder.files(mod.key)) {
      // Windows games expect case-insensitive names, on every platform.
      const id = path.toLowerCase()
      const previous = winners.get(id)
      if (previous) losers.set(id, [...(losers.get(id) ?? []), previous.mod])
      winners.set(id, { path, mod: mod.key })
    }
  }
  const conflicts = [...losers].map(([id, ls]) => ({ path: winners.get(id)!.path, winner: winners.get(id)!.mod, losers: ls }))
  return { winners, conflicts }
}

function modName(state: GameState, key: string): string {
  return state.mods.find((m) => m.key === key)?.name ?? key
}

/** Whether a deployed file is still the one Himo put there (not replaced by Steam or the user). */
function stillOurs(folder: GameFolder, file: DeployedFile, target: string): boolean {
  const now = stamp(target)
  if (!now) return false
  if (file.method === 'hardlink') return now.ino === file.ino
  return now.size === file.size && Math.abs(now.mtimeMs - file.mtimeMs) < 2000
}

/**
 * Puts the enabled mods into the game: each file a hardlink to the mod's staged copy (a copy
 * where the drive can't link), the game's own files it replaces moved to backup/ first.
 * Undoes the previous deploy first, so the result is exactly the enabled mods.
 */
export function deploy(folder: GameFolder, state: GameState): GameState {
  let current = state.deployment ? purge(folder, state) : state
  const { winners } = resolveFiles(folder, current)
  const deployment: Deployment = { at: new Date().toISOString(), signature: folder.signature(current), files: [], backups: [], dirs: [] }
  const undo: Array<() => void> = []
  try {
    for (const { path, mod } of winners.values()) {
      const source = join(folder.modDir(mod), ...path.split('/'))
      const target = resolveCaseInsensitive(folder.install, path)
      const rel = portable(relative(folder.install, target))
      const missing: string[] = []
      for (let parent = dirname(target); parent.length > folder.install.length && !existsSync(parent); parent = dirname(parent)) missing.unshift(parent)
      for (const dir of missing) {
        mkdirSync(dir)
        deployment.dirs.push(portable(relative(folder.install, dir)))
        undo.push(() => rmdirSync(dir))
      }
      if (existsSync(target)) {
        // A mod's file where the game has a folder: replacing it would take the whole folder out.
        if (statSync(target).isDirectory()) throw new Error(`${mod === undefined ? 'A mod' : `The mod ${modName(state, mod)}`} has a file at ${rel}, where the game has a folder.`)
        const backup = join(folder.backupDir, ...rel.split('/'))
        mkdirSync(dirname(backup), { recursive: true })
        renameSync(target, backup) // Replaces a stale backup with the game's file as it is now.
        deployment.backups.push(rel)
        undo.push(() => { if (existsSync(backup)) renameSync(backup, target) })
      }
      let method: DeployedFile['method'] = 'hardlink'
      try {
        linkSync(source, target)
      } catch {
        // FAT/exFAT drives, or a mod folder on another volume: copy instead.
        copyFileSync(source, target)
        method = 'copy'
      }
      undo.push(() => unlinkSync(target))
      deployment.files.push({ path: rel, mod, method, ...stamp(target)! })
    }
  } catch (e) {
    for (const step of undo.reverse()) { try { step() } catch { /* best effort */ } }
    throw e
  }
  current = { ...current, deployment }
  folder.save(current)
  return current
}

/** Takes every deployed file out of the game and puts the game's own files back. Files that
 *  aren't Himo's any more (Steam updated or verified the game) are left alone. */
export function purge(folder: GameFolder, state: GameState): GameState {
  const deployment = state.deployment
  if (!deployment) return state
  for (const file of deployment.files) {
    const target = join(folder.install, ...file.path.split('/'))
    if (stillOurs(folder, file, target)) unlinkSync(target)
  }
  for (const rel of deployment.backups) {
    const backup = join(folder.backupDir, ...rel.split('/'))
    const target = join(folder.install, ...rel.split('/'))
    if (!existsSync(backup)) continue
    if (existsSync(target)) unlinkSync(backup) // Steam already put its own file back.
    else { mkdirSync(dirname(target), { recursive: true }); renameSync(backup, target) }
  }
  for (const rel of [...deployment.dirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    const dir = join(folder.install, ...rel.split('/'))
    try { if (readdirSync(dir).length === 0) rmdirSync(dir) } catch { /* gone already */ }
  }
  const next = { ...state, deployment: null }
  folder.save(next)
  return next
}

export function deployState(folder: GameFolder, state: GameState): DeployState {
  const { conflicts } = resolveFiles(folder, state)
  const d = state.deployment
  const enabled = folder.enabledInOrder(state)
  if (!d) return { inSync: enabled.length === 0, deployedFiles: 0, method: 'none', conflicts, replaced: 0 }
  const methods = new Set(d.files.map((f) => f.method))
  const replaced = d.files.filter((f) => !stillOurs(folder, f, join(folder.install, ...f.path.split('/')))).length
  return {
    inSync: d.signature === folder.signature(state) && replaced === 0,
    deployedFiles: d.files.length,
    method: methods.size === 0 ? 'none' : methods.size > 1 ? 'mixed' : [...methods][0]!,
    conflicts,
    replaced,
  }
}
