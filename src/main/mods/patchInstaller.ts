// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, posix } from 'node:path'
import type { Game, SourceId } from '@shared/types'
import { extract, listing } from '../archive'
import { installerType } from '../installer'

/**
 * Visual novel patches whose files are inside an installer (.exe) made with NSIS, alone or beside
 * the patch's other files: 7-Zip opens those, so Himo takes the files out and never runs them.
 * NekoNyan's Steam patches, for one, have their archives beside the installer and the signatures
 * the game wants for them inside it.
 */

/** A patch's installer Himo can't take the files out of, or not with certainty. */
export class InstallerError extends Error {
  constructor(readonly installer: string, readonly why: string) { super(why) }
}

/** Patches come from the Shiori list, or from the user's own file or link for a game on it. */
export function patchLike(source: SourceId, game: Pick<Game, 'links'>): boolean {
  return source === 'shiori' || ((source === 'local' || source === 'link') && !!game.links.shiori)
}

const UNINSTALLER = /^unins(\d*|t(all)?(er)?)([\s._-][^/]*)?\.exe$/i
/** Where an installer keeps its own things, or makes shortcuts: nothing of the game's. */
const ITS_OWN = /^\$(PLUGINSDIR|TEMP|SMPROGRAMS|STARTMENU|SMSTARTUP|DESKTOP|QUICKLAUNCH)(\/|$)/i
/** Variables the installer fills in while it runs, as 7-Zip writes them: $_17_, $R0, $0. */
const VARIABLE = /\$(_\d+_|R\d|\d)/g

/**
 * Where a file in an NSIS installer goes in the game, from its path as 7-Zip has it
 * ("$INSTDIR$_17_\$_18_adult.xp3.sig" is "adult.xp3.sig"): 'skip' for the installer's own files,
 * null when it can't be told. The variables are taken as empty, which is what they are unless the
 * installer finds a reason while it runs, so a path that had any isn't `sure`.
 */
export function placeOf(path: string): { to: string; sure: boolean } | 'skip' | null {
  let p = path.replace(/\\/g, '/')
  // 7-Zip's own additions: the installer's script and licence.
  if (ITS_OWN.test(p) || /^\[[^\]/]+\]\.\w+$/.test(p)) return 'skip'
  p = p.replace(/^\$INSTDIR/i, '')
  const plain = p.replace(VARIABLE, '')
  const to = plain.split('/').filter(Boolean).join('/')
  if (!to || to.split('/').some((s) => s === '..' || s === '.') || /\$[A-Z_({]/i.test(to) || /^[a-z]:/i.test(to)) return null
  if (UNINSTALLER.test(posix.basename(to))) return 'skip'
  return { to, sure: plain === p }
}

const has = (root: string, rel: string): boolean => existsSync(join(root, ...rel.split('/')))
const namesIn = (root: string, rel: string): string[] => { try { return readdirSync(join(root, ...rel.split('/').filter(Boolean))) } catch { return [] } }

/** Whether the game or the patch bears out a path that had variables in it: the game has that file,
 *  the patch has the file it's the signature of, or the game keeps files of that kind there. */
function borneOut(to: string, patch: Set<string>, install: string): boolean {
  if (has(install, to) || patch.has(to.toLowerCase().replace(/\.[^./]+$/, ''))) return true
  const ext = posix.extname(to).toLowerCase()
  return !!ext && namesIn(install, posix.dirname(to) === '.' ? '' : posix.dirname(to)).some((n) => n.toLowerCase().endsWith(ext))
}

/** What to take out of an installer, by the path 7-Zip gives it. `beside` are the patch's other files
 *  (relative to the installer). Throws what's wrong when any of it is in doubt. */
export function payload(paths: string[], beside: string[], install: string): Map<string, string> {
  const out = new Map<string, string>()
  const guessed: string[] = []
  for (const path of paths) {
    const at = placeOf(path)
    if (at === 'skip') continue
    if (!at) throw new Error(`it doesn’t say where ${path.split(/[\\/]/).pop()} goes`)
    if ([...out.values()].some((x) => x.toLowerCase() === at.to.toLowerCase())) throw new Error(`it has more than one ${at.to}, and picks one when it runs`)
    out.set(path, at.to)
    if (!at.sure) guessed.push(at.to)
  }
  if (!out.size) throw new Error('none of the patch’s files are in it')
  const patch = new Set([...beside, ...out.values()].map((f) => f.toLowerCase()))
  const lost = guessed.find((to) => !borneOut(to, patch, install))
  if (lost) throw new Error(`it only decides where ${posix.basename(lost)} goes when it runs`)
  return out
}

/** KiriKiri games that check their archives have a .sig beside each: the patch's archives without one. */
export function unsigned(files: string[], install: string): string[] {
  const all = new Set(files.map((f) => f.toLowerCase()))
  return files.filter((f) => /\.xp3$/i.test(f) && !all.has(`${f.toLowerCase()}.sig`)
    && namesIn(install, posix.dirname(f) === '.' ? '' : posix.dirname(f)).some((n) => /\.xp3\.sig$/i.test(n)))
}

const MAGIC = Buffer.concat([Buffer.from([0xef, 0xbe, 0xad, 0xde]), Buffer.from('NullsoftInst')])
const seen = new Map<string, { stamp: string; nsis: boolean }>()

/** Whether a program is an NSIS installer, from the mark at the start of its data, just after its own code. */
export function isNsis(path: string): boolean {
  try {
    const s = statSync(path)
    const stamp = `${s.size}:${s.mtimeMs}`
    const before = seen.get(path)
    if (before?.stamp === stamp) return before.nsis
    const fd = openSync(path, 'r')
    try {
      const head = Buffer.alloc(Math.min(s.size, 4 << 20))
      readSync(fd, head, 0, head.length, 0)
      const nsis = head.subarray(0, 2).toString('latin1') === 'MZ' && head.includes(MAGIC)
      seen.set(path, { stamp, nsis })
      return nsis
    } finally { closeSync(fd) }
  } catch { return false }
}

/** The NSIS installers among a patch's files. */
export function installersIn(root: string, files: string[]): string[] {
  return files.filter((f) => /\.exe$/i.test(f) && !UNINSTALLER.test(posix.basename(f)) && isNsis(join(root, ...f.split('/'))))
}

/** Takes the patch's files out of one installer into `target`, as they go beside it in the game. Runs nothing of it. */
export async function unpackInstaller(exe: string, beside: string[], install: string, target: string, work: string, signal?: AbortSignal): Promise<string[]> {
  const raw = join(work, 'installer')
  rmSync(raw, { recursive: true, force: true })
  try {
    const take = payload((await listing(exe, signal)).map((e) => e.path), beside, install)
    const got = new Map((await extract(exe, raw, undefined, signal)).map((f) => [placeKey(f), f]))
    for (const [path, to] of take) {
      const from = got.get(placeKey(path))
      if (!from) throw new Error(`${posix.basename(to)} didn’t come out of it`)
      const dest = join(target, ...to.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      renameSync(join(raw, ...from.split('/')), dest)
    }
    return [...take.values()]
  } catch (e) {
    if (signal?.aborted) throw e
    throw new InstallerError(basename(exe), (e as Error).message)
  } finally { rmSync(raw, { recursive: true, force: true }) }
}
const placeKey = (p: string): string => p.replace(/\\/g, '/').toLowerCase()

/**
 * Opens the installers in an unpacked patch, leaving their files where each was and the installer out.
 * `whole` are all the patch's files, when `unpacked` has only its installers.
 * Returns the folder that stands for the game's, when there was one to open and nothing but readmes is
 * outside it.
 * `expected`: the download is known to be (or have) an installer, so one that isn't opened is an error.
 */
export async function openInstallers(unpacked: string, files: string[], install: string, work: string, expected: boolean, signal?: AbortSignal, whole = files): Promise<string | undefined> {
  const exes = files.filter((f) => /\.exe$/i.test(f) && !UNINSTALLER.test(posix.basename(f)))
  const nsis = installersIn(unpacked, exes)
  for (const f of exes) {
    // Not an installer: the game's own program, patched.
    if (nsis.includes(f) || has(install, posix.basename(f))) continue
    const inno = installerType(join(unpacked, ...f.split('/'))) === 'inno'
    if (inno || (expected && !nsis.length)) throw new InstallerError(posix.basename(f), inno ? 'it was made with Inno Setup, which Himo can’t unpack' : 'Himo doesn’t know its kind')
  }
  for (const f of nsis) {
    const dir = posix.dirname(f) === '.' ? '' : `${posix.dirname(f)}/`
    const beside = whole.filter((x) => x.startsWith(dir) && x !== f).map((x) => x.slice(dir.length))
    const exe = join(unpacked, ...f.split('/'))
    const out = join(work, 'payload')
    rmSync(out, { recursive: true, force: true })
    const added = await unpackInstaller(exe, beside, install, out, work, signal)
    const missing = unsigned([...beside, ...added], install)
    if (missing.length) throw new InstallerError(posix.basename(f), `the signature of ${missing.join(' and ')} isn’t in it, and the game asks for one`)
    for (const to of added) {
      const dest = join(dirname(exe), ...to.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      rmSync(dest, { force: true })
      renameSync(join(out, ...to.split('/')), dest)
    }
    rmSync(exe, { force: true })
  }
  const dirs = new Set(nsis.map((f) => posix.dirname(f)))
  const [dir] = dirs
  if (dirs.size !== 1 || (dir !== '.' && files.some((f) => !f.startsWith(`${dir}/`) && !/\.(txt|md|rtf|pdf|url|html?|png|jpe?g)$/i.test(f)))) return undefined
  return dir === '.' ? unpacked : join(unpacked, ...dir!.split('/'))
}

/** What to do by hand, when Himo can't put a patch in. */
export function byHand(e: InstallerError, install: string, page?: string): string {
  return `This patch comes in an installer Himo couldn’t unpack (${e.installer}: ${e.why}), so nothing was installed. Himo doesn’t run it for you. To install it yourself, download the patch${page ? ` from ${page}` : ''}, run ${e.installer}, and choose the game’s folder: ${install}`
}
