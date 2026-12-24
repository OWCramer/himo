// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { InstalledMod, Requirement, StudioCredit } from '@shared/types'
import { sevenZip } from '../archive'
import { hashFile, walk, type FileChange } from './snapshots'

/** Exporting a mod to share: a zip of its folder, and a readme in it saying what changed and
 *  whose mod it was. Uploading it stays with the user. */

/** The mods this one was made from. Noted on the copy when it's made; older copies are followed
 *  back to the mod they came from, while it's installed. */
export function creditsOf(mods: InstalledMod[], mod: InstalledMod): StudioCredit[] {
  if (mod.credits?.length) return mod.credits
  if (mod.source !== 'fork') return [{ name: mod.name, author: mod.author, version: mod.version, url: mod.url }]
  const parent = mods.find((m) => m.key === mod.forkedFrom && m.key !== mod.key)
  if (parent) return creditsOf(mods, parent)
  return mod.url || mod.author ? [{ name: 'The original mod', author: mod.author, version: mod.version, url: mod.url }] : []
}

/** How a folder differs from another (by content). */
export async function compareFolders(before: string, after: string): Promise<FileChange[]> {
  const [old, now] = [new Set(walk(before)), new Set(walk(after))]
  const at = (root: string, path: string): string => join(root, ...path.split('/'))
  const out: FileChange[] = []
  for (const path of now) {
    if (!old.has(path)) out.push({ path, change: 'added' })
    else if (statSync(at(before, path)).size !== statSync(at(after, path)).size || await hashFile(at(before, path)) !== await hashFile(at(after, path))) out.push({ path, change: 'changed' })
  }
  for (const path of old) if (!now.has(path)) out.push({ path, change: 'removed' })
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export interface ReadmeInfo {
  name: string
  game: string
  agent: string
  credits: StudioCredit[]
  /** What each change does, in the agent's words. */
  summaries: string[]
  files: FileChange[]
  /** The files are compared with where the project started, which wasn't the original mod. */
  partial?: boolean
  requires: Requirement[]
}

const MAX_LISTED = 200

export function readme(info: ReadmeInfo): string {
  // Names and links come from mod sites and the agent: one line each, and web links only.
  const line = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 400)
  const link = (url?: string): string[] => (url && /^https?:\/\//i.test(url) ? [`  ${line(url)}`] : [])
  const out = [line(info.name), `A mod for ${line(info.game)}`, '']
  if (info.credits.length) {
    out.push(info.credits.length > 1 ? 'MADE FROM' : 'BASED ON')
    for (const c of info.credits) {
      out.push(`- ${line(c.name)}${c.version ? ` ${line(c.version)}` : ''}${c.author ? `, by ${line(c.author)}` : ''}`, ...link(c.url))
    }
    const one = info.credits.length === 1
    out.push('', `This is a changed version, not ${one ? 'the original mod' : 'the original mods'}. Credit for the original work goes to ${one ? 'its author' : 'their authors'}.`, `Before sharing it, check that ${one ? 'the original’s page allows' : 'the originals’ pages allow'} changed versions.`, '')
  }
  if (info.summaries.length) out.push('WHAT IT CHANGES', ...info.summaries.map((s) => `- ${line(s)}`), '')
  if (info.credits.length && info.files.length) {
    out.push(info.partial ? 'FILES CHANGED IN THE LATEST EDITING (earlier changes to the original aren’t listed)' : 'FILES CHANGED')
    for (const [change, title] of [['added', 'Added'], ['changed', 'Changed'], ['removed', 'Removed']] as const) {
      const files = info.files.filter((f) => f.change === change)
      if (!files.length) continue
      out.push(`${title}:`, ...files.slice(0, MAX_LISTED).map((f) => `  ${line(f.path)}`))
      if (files.length > MAX_LISTED) out.push(`  and ${files.length - MAX_LISTED} more`)
    }
    out.push('')
  }
  if (info.requires.length) {
    out.push('NEEDS')
    for (const r of info.requires) out.push(`- ${line(r.name)}`, ...link(r.url))
    out.push('')
  }
  out.push(`Made with Himo’s AI Studio, using ${info.agent}.`, '')
  return out.join('\r\n')
}

const zip = (out: string, what: string): Promise<void> => new Promise((done, fail) => {
  execFile(sevenZip(), ['a', '-tzip', '-y', out, what], { windowsHide: true, maxBuffer: 16 << 20 }, (err, _o, stderr) => (err ? fail(new Error(`Couldn’t make the zip: ${stderr.trim().split('\n').pop() || err.message}`)) : done()))
})

/** Zips a mod's folder with the readme beside its files (the folder itself isn't touched). */
export async function zipMod(modDir: string, text: string, out: string): Promise<void> {
  const top = readdirSync(modDir).map((n) => n.toLowerCase())
  if (!walk(modDir).length) throw new Error('The mod has no files yet, so there’s nothing to export.')
  // A mod's own readme keeps its name.
  const name = ['README.txt', 'README (this version).txt'].find((n) => !top.includes(n.toLowerCase())) ?? `README ${randomUUID().slice(0, 8)}.txt`
  const temp = mkdtempSync(join(tmpdir(), 'himo-export-'))
  // Beside the zip it becomes, so an earlier export stays until the new one is whole.
  const part = join(dirname(out), `.himo-${randomUUID().slice(0, 8)}.zip`)
  try {
    writeFileSync(join(temp, name), text)
    await zip(part, join(modDir, '*'))
    await zip(part, join(temp, name))
    renameSync(part, out)
  } finally {
    rmSync(part, { force: true })
    rmSync(temp, { recursive: true, force: true })
  }
}
