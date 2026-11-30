// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { spawn } from 'node:child_process'
import { openSync, readSync, closeSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

/** inno, nsis or other, from the markers each setup builder leaves in the .exe. */
export function installerType(path: string): 'inno' | 'nsis' | 'other' {
  const markers: Array<[Buffer, 'inno' | 'nsis']> = [[Buffer.from('Inno Setup Setup Data'), 'inno'], [Buffer.from('NullsoftInst'), 'nsis']]
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(8 << 20)
    let tail = Buffer.alloc(0)
    let read: number
    while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      const data = Buffer.concat([tail, buffer.subarray(0, read)])
      for (const [bytes, kind] of markers) if (data.includes(bytes)) return kind
      tail = data.subarray(Math.max(0, data.length - 32))
    }
    return 'other'
  } finally {
    closeSync(fd)
  }
}

/** Every file under `folder` (relative, forward slashes) with its size and modified time. */
export function snapshot(folder: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        const s = statSync(path)
        out.set(relative(folder, path).split(sep).join('/'), `${s.size}:${s.mtimeMs}`)
      }
    }
  }
  walk(folder)
  return out
}

/** Runs a Windows patch installer. Inno Setup and NSIS run silently into the game's folder;
 *  others open their own window. Windows shows its own permission prompt if one is needed. */
export function runInstaller(exe: string, gameFolder: string, signal: AbortSignal): Promise<number> {
  const kind = installerType(exe)
  const args = kind === 'inno'
    ? ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', `/DIR=${gameFolder}`]
    : kind === 'nsis' ? ['/S', `/D=${gameFolder}`] : [] // NSIS wants /D= last and unquoted.
  return new Promise((done, fail) => {
    // Through cmd's start /wait, so an installer that asks for elevation still gets its prompt.
    const child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '""', '/wait', exe, ...args], { cwd: dirname(exe), windowsHide: true, windowsVerbatimArguments: false, signal })
    child.on('error', fail)
    child.on('close', (code) => done(code ?? 0))
  })
}
