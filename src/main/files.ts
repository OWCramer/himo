// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { chmodSync, closeSync, existsSync, lstatSync, openSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const HELD = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'])

/** Does something to files, trying again for a second or so when another program (a virus scanner, the
 *  search index) has one open just then. */
export function patiently<T>(work: () => T): T {
  for (let wait = 25; ; wait *= 2) {
    try { return work() } catch (e) {
      if (wait > 800 || !HELD.has((e as NodeJS.ErrnoException).code ?? '')) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
    }
  }
}

/** Takes "read-only" off a folder and everything in it: archives can bring it along, and Windows won't
 *  move or delete such files and folders. */
export function makeWritable(path: string): void {
  let info
  try { info = lstatSync(path) } catch { return }
  if (info.isSymbolicLink()) return
  const want = info.isDirectory() ? 0o700 : 0o600
  // On Windows a folder's mode always looks writable, whatever its attribute says.
  if (process.platform === 'win32' ? info.isDirectory() || !(info.mode & 0o200) : (info.mode & want) !== want) { try { chmodSync(path, (info.mode & 0o777) | want) } catch { /* said when it's moved */ } }
  if (info.isDirectory()) for (const name of readdirSync(path)) makeWritable(join(path, name))
}

/** Whether a program is running (Windows doesn't let its .exe be written to meanwhile). */
export function isRunning(exe: string): boolean {
  try { closeSync(openSync(exe, 'r+')); return false } catch (e) { return ['EBUSY', 'ETXTBSY'].includes((e as NodeJS.ErrnoException).code ?? '') }
}

/** Deletes a folder and what's in it, read-only or not. */
export function removeTree(path: string): void {
  if (!existsSync(path)) return
  try { rmSync(path, { recursive: true, force: true }); return } catch { makeWritable(path) }
  patiently(() => rmSync(path, { recursive: true, force: true }))
}
