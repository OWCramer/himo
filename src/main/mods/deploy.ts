// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomUUID } from 'node:crypto'
import { appendFileSync, chmodSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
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
    for (const path of folder.activeFiles(mod)) {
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
 * A deploy writes down each step before taking it (deploying.log beside state.json): what folder
 * it made, which of the game's files it moved to backup/, which file it put in. If Himo stops
 * partway (killed, a crash, the power), the next deploy, purge or check first puts the game back
 * as it was from that list, so half a deploy is never mistaken for the game's own files.
 */
const journalOf = (folder: GameFolder): string => join(folder.root, 'deploying.log')
type Step = { op: 'dir' | 'backup' | 'file'; rel: string } | { op: 'done' }

function note(folder: GameFolder, step: Step): void {
  appendFileSync(journalOf(folder), `${JSON.stringify(step)}\n`)
}

/** Puts the game back from an unfinished deploy's list; true if there was one. */
export function recover(folder: GameFolder): boolean {
  const journal = journalOf(folder)
  if (!existsSync(journal)) return false
  const steps: Step[] = []
  for (const line of readFileSync(journal, 'utf8').split('\n')) { try { if (line.trim()) steps.push(JSON.parse(line) as Step) } catch { /* a line cut short */ } }
  if (!steps.some((s) => s.op === 'done')) {
    const backedUp = new Set(steps.filter((s) => s.op === 'backup').map((s) => (s as { rel: string }).rel))
    for (const step of [...steps].reverse()) {
      if (step.op === 'done') continue
      const target = join(folder.install, ...step.rel.split('/'))
      if (step.op === 'file') {
        // Put there by this deploy: the game's own file (if it had one) is in backup/.
        if (!backedUp.has(step.rel) || existsSync(join(folder.backupDir, ...step.rel.split('/')))) { try { unlinkSync(target) } catch { /* not there */ } }
      } else if (step.op === 'backup') {
        const backup = join(folder.backupDir, ...step.rel.split('/'))
        if (existsSync(backup) && !existsSync(target)) { mkdirSync(dirname(target), { recursive: true }); moveFile(backup, target) }
      } else {
        try { if (readdirSync(target).length === 0) rmdirSync(target) } catch { /* gone */ }
      }
    }
    // The state can't say anything is deployed now.
    const state = folder.load()
    if (state.deployment) folder.save({ ...state, deployment: null })
  }
  unlinkSync(journal)
  return true
}

/** A rename, or a copy and delete where the two places are on different drives. */
function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    copyFileSync(from, to)
    const s = statSync(from)
    try { utimesSync(to, s.atime, s.mtime) } catch { /* keep going */ }
    unlinkSync(from)
  }
}

/** Where a backup goes when another is in its place: kept, never written over. */
function setAside(folder: GameFolder, backup: string, rel: string): void {
  const aside = join(folder.root, 'backup-kept', `${rel}.${Date.now()}`)
  mkdirSync(dirname(aside), { recursive: true })
  moveFile(backup, aside)
}

/**
 * Puts the enabled mods into the game: each file a hardlink to the mod's staged copy (a copy
 * where the drive can't link), the game's own files it replaces moved to backup/ first.
 * Undoes the previous deploy first, so the result is exactly the enabled mods.
 */
export function deploy(folder: GameFolder, state: GameState): GameState {
  if (recover(folder)) state = { ...state, deployment: folder.load().deployment }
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
        note(folder, { op: 'dir', rel: portable(relative(folder.install, dir)) })
        mkdirSync(dir)
        deployment.dirs.push(portable(relative(folder.install, dir)))
        undo.push(() => rmdirSync(dir))
      }
      if (existsSync(target)) {
        // A mod's file where the game has a folder: replacing it would take the whole folder out.
        if (statSync(target).isDirectory()) throw new Error(`${modName(state, mod)} has a file at ${rel}, where the game has a folder.`)
        if (sameFile(target, source)) {
          // Already this mod's file (a deploy that didn't finish, from before the list above):
          // it's Himo's, not the game's, so it isn't backed up as the game's.
          unlinkSync(target)
        } else {
          const backup = join(folder.backupDir, ...rel.split('/'))
          mkdirSync(dirname(backup), { recursive: true })
          // A backup already there is never written over: it may be the game's real file.
          if (existsSync(backup)) setAside(folder, backup, rel)
          note(folder, { op: 'backup', rel })
          moveFile(target, backup)
          deployment.backups.push(rel)
          undo.push(() => { if (existsSync(backup)) moveFile(backup, target) })
        }
      }
      note(folder, { op: 'file', rel })
      let method: DeployedFile['method'] = 'hardlink'
      const link = (): boolean => { try { linkSync(source, target); return true } catch { return false } }
      if (editing.has(folder.modDir(mod)) || !link()) {
        // Being edited (below), FAT/exFAT drives, or a mod folder on another volume: a copy instead.
        copyFileSync(source, target)
        method = 'copy'
      }
      undo.push(() => unlinkSync(target))
      deployment.files.push({ path: rel, mod, method, ...stamp(target)! })
    }
  } catch (e) {
    for (const step of undo.reverse()) { try { step() } catch { /* best effort */ } }
    // Undone already; what's left of the list is put right by recover() next time if not.
    recover(folder)
    throw e
  }
  current = { ...current, deployment }
  folder.save(current)
  note(folder, { op: 'done' })
  try { unlinkSync(journalOf(folder)) } catch { /* recover() clears it */ }
  told(folder, current)
  return current
}

/**
 * Mods an agent is editing now (their folders). A hardlink is one file with two names, so an edit
 * made in place would change the game at once, before the user has seen it (and while it may be
 * running). For the length of the edit the mod's files are its own copies, and a deploy meanwhile copies.
 */
const editing = new Set<string>()

export async function startEditing(folder: GameFolder, key: string): Promise<void> {
  const dir = folder.modDir(key)
  editing.add(dir)
  // Beside the mods (the same drive); cleared at the next start if Himo stops partway.
  const work = join(folder.root, `.work-${randomUUID().slice(0, 8)}`)
  try {
    for (const rel of folder.files(key)) {
      const file = join(dir, ...rel.split('/'))
      const s = statSync(file)
      if (s.nlink < 2) continue
      mkdirSync(work, { recursive: true })
      const copy = join(work, 'copy')
      await copyFile(file, copy, constants.COPYFILE_FICLONE)
      try {
        utimesSync(copy, s.atimeMs / 1000, s.mtimeMs / 1000)
        renameSync(copy, file)
      } catch {
        // Windows won't replace a read-only file.
        try { chmodSync(copy, 0o666); chmodSync(file, 0o666); utimesSync(copy, s.atimeMs / 1000, s.mtimeMs / 1000); renameSync(copy, file) } catch {
          throw new Error(`${rel} is in use. Close the game and try again.`)
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** The edit is over: files it didn't change are one with the game's again. */
export function doneEditing(folder: GameFolder, state: GameState, key: string): void {
  const dir = folder.modDir(key)
  if (!editing.delete(dir)) return
  for (const f of state.deployment?.files ?? []) {
    if (f.mod !== key || f.method !== 'hardlink') continue
    const staged = join(dir, ...f.path.split('/'))
    const live = join(folder.install, ...f.path.split('/'))
    if (!stillOurs(folder, f, live) || changedSince(staged, live) !== false) continue
    const link = `${staged}.himo-link`
    try { linkSync(live, link); renameSync(link, staged) } catch { rmSync(link, { force: true }) }
  }
}

/** Whether a mod's file differs from its copy in the game: undefined when they're one file (or one is gone). */
function changedSince(staged: string, live: string): boolean | undefined {
  const a = stamp(staged)
  const b = stamp(live)
  if (!a || !b || a.ino === b.ino) return undefined
  return a.size !== b.size || Math.abs(a.mtimeMs - b.mtimeMs) > 2
}

function sameFile(a: string, b: string): boolean {
  const x = stamp(a)
  const y = stamp(b)
  return !!x && !!y && x.ino === y.ino && x.ino !== '0'
}

/** Told after every deploy and purge (a Bethesda game's plugins.txt follows what's deployed). */
export const afterDeploy: Array<(folder: GameFolder, state: GameState) => void> = []
function told(folder: GameFolder, state: GameState): void {
  for (const f of afterDeploy) { try { f(folder, state) } catch (e) { console.warn('After deploy:', (e as Error).message) } }
}

/** Takes every deployed file out of the game and puts the game's own files back. Files that
 *  aren't Himo's any more (Steam updated or verified the game) are left alone. */
export function purge(folder: GameFolder, state: GameState): GameState {
  if (recover(folder)) state = { ...state, deployment: folder.load().deployment }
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
    // Something is there that isn't Himo's: Steam put its own file back, or the game rewrote the
    // mod's. Which, Himo can't tell, so the original is kept aside rather than deleted.
    if (existsSync(target)) setAside(folder, backup, rel)
    else { mkdirSync(dirname(target), { recursive: true }); moveFile(backup, target) }
  }
  for (const rel of [...deployment.dirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    const dir = join(folder.install, ...rel.split('/'))
    try { if (readdirSync(dir).length === 0) rmdirSync(dir) } catch { /* gone already */ }
  }
  const next = { ...state, deployment: null }
  folder.save(next)
  told(folder, next)
  return next
}

export function deployState(folder: GameFolder, state: GameState): DeployState {
  if (recover(folder)) state = { ...state, deployment: folder.load().deployment }
  const { conflicts } = resolveFiles(folder, state)
  const d = state.deployment
  const enabled = folder.enabledInOrder(state)
  if (!d) return { inSync: enabled.length === 0, deployedFiles: 0, method: 'none', conflicts, replaced: 0 }
  const methods = new Set(d.files.map((f) => f.method))
  // Edited since (AI Studio, or an editor that saves a new file): the game still has the old one.
  const edited = d.files.some((f) => f.method === 'hardlink' && changedSince(join(folder.modDir(f.mod), ...f.path.split('/')), join(folder.install, ...f.path.split('/'))) === true)
  const replaced = d.files.filter((f) => !stillOurs(folder, f, join(folder.install, ...f.path.split('/')))).length
  return {
    inSync: d.signature === folder.signature(state) && replaced === 0 && !edited,
    deployedFiles: d.files.length,
    method: methods.size === 0 ? 'none' : methods.size > 1 ? 'mixed' : [...methods][0]!,
    conflicts,
    replaced,
  }
}
