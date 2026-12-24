// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { constants, copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { readJson, writeJson } from '../store'

/**
 * A mod's history in AI Studio: a snapshot of its folder before and after each change, so any
 * earlier state can be shown (what changed) and brought back (Undo). Kept outside the mod (it'd
 * otherwise go into the game with it): each file's content once, by hash, and per snapshot a list
 * of paths and hashes. Copies are copy-on-write where the drive allows (APFS, Btrfs, ReFS).
 */
export interface SnapshotFile { hash: string; size: number; mtimeMs: number }
export interface Snapshot { id: string; at: string; files: Record<string, SnapshotFile> }
export interface FileChange { path: string; change: 'added' | 'changed' | 'removed' }

export class History {
  constructor(readonly dir: string, readonly modDir: string) {}

  private get objects(): string { return join(this.dir, 'objects') }
  private snapshotFile(id: string): string {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error('Unknown snapshot.')
    return join(this.dir, 'snapshots', `${id}.json`)
  }

  load(id: string): Snapshot | null { return readJson<Snapshot | null>(this.snapshotFile(id), null) }

  /** Records the folder as it is now. Files unchanged since `previous` (same size and time) aren't read again. */
  async take(id: string, previous?: Snapshot | null): Promise<Snapshot> {
    const files: Record<string, SnapshotFile> = {}
    for (const path of walk(this.modDir)) {
      const full = join(this.modDir, ...path.split('/'))
      const st = statSync(full)
      const before = previous?.files[path]
      if (before && before.size === st.size && before.mtimeMs === st.mtimeMs && existsSync(this.object(before.hash))) {
        files[path] = before
        continue
      }
      const hash = await hashFile(full)
      const object = this.object(hash)
      if (!existsSync(object)) {
        mkdirSync(dirname(object), { recursive: true })
        copyFileSync(full, `${object}.tmp`, constants.COPYFILE_FICLONE)
        renameSync(`${object}.tmp`, object)
      }
      files[path] = { hash, size: st.size, mtimeMs: st.mtimeMs }
    }
    const snapshot: Snapshot = { id, at: new Date().toISOString(), files }
    writeJson(this.snapshotFile(id), snapshot)
    return snapshot
  }

  /** Puts the folder back as it was in a snapshot: its files restored, files made since removed. */
  restore(id: string): Snapshot {
    const snapshot = this.load(id)
    if (!snapshot) throw new Error('That point in the history is gone.')
    // Everything it needs is there before anything in the mod is touched.
    if (Object.values(snapshot.files).some((f) => !existsSync(this.object(f.hash)))) throw new Error('Some of that point’s files are missing from Himo’s history, so it can’t be brought back. The mod is as it was.')
    const keep = new Set(Object.keys(snapshot.files))
    for (const path of walk(this.modDir)) if (!keep.has(path)) rmSync(join(this.modDir, ...path.split('/')), { force: true })
    for (const [path, f] of Object.entries(snapshot.files)) {
      const target = join(this.modDir, ...path.split('/'))
      if (existsSync(target)) {
        const st = statSync(target)
        if (st.size === f.size && st.mtimeMs === f.mtimeMs) continue
      }
      mkdirSync(dirname(target), { recursive: true })
      rmSync(target, { force: true })
      copyFileSync(this.object(f.hash), target, constants.COPYFILE_FICLONE)
    }
    pruneEmptyDirs(this.modDir)
    return snapshot
  }

  /** The text of a file in a snapshot ('' when it isn't in it); null when it isn't text. */
  text(id: string, path: string): string | null {
    const f = this.load(id)?.files[path]
    if (!f) return ''
    if (f.size > 2_000_000) return null
    const bytes = readFileSync(this.object(f.hash))
    return looksLikeText(bytes) ? bytes.toString('utf8') : null
  }

  /** Where a file of a snapshot is kept (to read, never to change); null if it isn't in it. */
  objectPath(id: string, path: string): string | null {
    const f = this.load(id)?.files[path]
    return f ? this.object(f.hash) : null
  }

  private object(hash: string): string { return join(this.objects, hash.slice(0, 2), hash) }

  /** Deletes the whole history. */
  clear(): void { rmSync(this.dir, { recursive: true, force: true }) }
}

export function changesBetween(before: Snapshot, after: Snapshot): FileChange[] {
  const out: FileChange[] = []
  for (const [path, f] of Object.entries(after.files)) {
    const b = before.files[path]
    if (!b) out.push({ path, change: 'added' })
    else if (b.hash !== f.hash) out.push({ path, change: 'changed' })
  }
  for (const path of Object.keys(before.files)) if (!after.files[path]) out.push({ path, change: 'removed' })
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export function looksLikeText(bytes: Buffer): boolean {
  const head = bytes.subarray(0, 8000)
  if (head.includes(0)) return false
  return !new TextDecoder('utf-8', { fatal: false }).decode(head).includes('�')
}

/** Files under a folder, relative with forward slashes. */
export function walk(root: string): string[] {
  const out: string[] = []
  const go = (dir: string): void => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) go(full)
      else if (e.isFile()) out.push(relative(root, full).split(sep).join('/'))
    }
  }
  go(root)
  return out.sort()
}

export function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')))
  })
}

function pruneEmptyDirs(root: string): void {
  const go = (dir: string): boolean => {
    let empty = true
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && go(join(dir, e.name))) rmSync(join(dir, e.name), { recursive: true, force: true })
      else empty = false
    }
    return empty
  }
  if (existsSync(root)) go(root)
}
