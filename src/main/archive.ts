// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { spawn } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { path7za } from '7zip-bin'
import { createExtractorFromFile } from 'node-unrar-js'

export class ArchiveError extends Error {}

const EXTENSIONS = ['zip', '7z', 'rar']

/** The archive type of a file name, split sets (name.7z.001) included. */
export function archiveType(name: string): string {
  const lower = name.toLowerCase()
  for (const ext of EXTENSIONS) if (new RegExp(`\\.${ext}\\.\\d+$`).test(lower)) return ext
  return lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
}

export function isArchive(name: string): boolean {
  return EXTENSIONS.includes(archiveType(name))
}

/** Parts after the first of a split archive, which unpack along with the first. */
export function isLaterPart(name: string): boolean {
  const lower = name.toLowerCase()
  const m = /\.part0*(\d+)\.rar$/.exec(lower) ?? /\.(?:7z|zip|rar)\.0*(\d+)$/.exec(lower)
  if (m) return Number(m[1]) > 1
  return /\.r\d\d$/.test(lower) || /\.z\d\d$/.test(lower)
}

/** 7-Zip inside the packaged app lives outside app.asar, where it can run. */
export function sevenZip(): string {
  const path = path7za.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
  if (process.platform !== 'win32') { try { chmodSync(path, 0o755) } catch { /* read-only install */ } }
  return path
}

/** Unpacks `source` (the first part of a set) into `target`; returns the files written,
 *  relative to it, with forward slashes. Nothing is left outside `target`. */
export async function extract(source: string, target: string, progress?: (fraction: number) => void, signal?: AbortSignal): Promise<string[]> {
  mkdirSync(target, { recursive: true })
  if (archiveType(source) === 'rar') await unrar(source, target)
  else await run7z(source, target, progress, signal)
  return sanitize(target)
}

function run7z(source: string, target: string, progress?: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    // -p- refuses password prompts; -bsp1 prints progress; -y answers yes to overwrites.
    const child = spawn(sevenZip(), ['x', source, `-o${target}`, '-y', '-p-', '-bsp1', '-bb0'], { windowsHide: true, signal })
    let errors = ''
    child.stdout.on('data', (data: Buffer) => {
      const pct = [...data.toString().matchAll(/(\d+)%/g)].pop()
      if (pct) progress?.(Number(pct[1]) / 100)
    })
    child.stderr.on('data', (data: Buffer) => { errors += data.toString() })
    child.on('error', (e) => fail(signal?.aborted ? e : new ArchiveError(`Couldn't start 7-Zip: ${e.message}`)))
    child.on('close', (code) => {
      if (code === 0) return done()
      if (/wrong password|encrypted/i.test(errors)) return fail(new ArchiveError('The archive is password-protected.'))
      fail(new ArchiveError(`Couldn't unpack the archive (7-Zip exit ${code}): ${errors.trim().split('\n').pop() ?? ''}`))
    })
  })
}

async function unrar(source: string, target: string): Promise<void> {
  try {
    const extractor = await createExtractorFromFile({ filepath: source, targetPath: target })
    const { files } = extractor.extract()
    for (const file of files) void file // Extraction happens as the list is read.
  } catch (e) {
    const message = (e as Error).message ?? String(e)
    throw new ArchiveError(/password/i.test(message) ? 'The archive is password-protected.' : `Couldn't unpack the RAR archive: ${message}`)
  }
}

/** Removes links and anything that escaped `root`; returns the regular files left. */
function sanitize(root: string): string[] {
  const base = resolve(root)
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      const info = lstatSync(path)
      if (info.isSymbolicLink() || !resolve(path).startsWith(base + sep)) { rmSync(path, { force: true }); continue }
      if (info.isDirectory()) walk(path)
      else if (info.isFile()) files.push(relative(base, path).split(sep).join('/'))
    }
  }
  if (existsSync(base)) walk(base)
  return files
}
