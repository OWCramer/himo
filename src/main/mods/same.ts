// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { InstalledMod, SourceId } from '@shared/types'
import { partKey } from '../sources/types'

/** Sites where a mod is one package: another version of it takes its place. On Nexus Mods and GameBanana a
 *  mod's page can have many files meant to be used together, each installed as a mod of its own. */
const ONE_PACKAGE: ReadonlySet<SourceId> = new Set<SourceId>(['thunderstore', 'shiori', 'link'])
export const onePackage = (source: SourceId): boolean => ONE_PACKAGE.has(source)

type Piece = Pick<InstalledMod, 'source' | 'sourceId' | 'fileId' | 'part' | 'name'> & { file?: string; fileName?: string }

const samePage = (a: Pick<Piece, 'source' | 'sourceId'>, b: Pick<Piece, 'source' | 'sourceId'>): boolean =>
  a.source === b.source && a.source !== 'local' && a.source !== 'fork' && (a.source === 'link' ? a.sourceId === b.sourceId : a.sourceId.toLowerCase() === b.sourceId.toLowerCase())

/** The installed files of one mod's page. */
export function ofPage(mods: InstalledMod[], source: SourceId, sourceId: string): InstalledMod[] {
  return mods.filter((m) => samePage(m, { source, sourceId }))
}

/**
 * The installed mod a file takes the place of: the same file, or one it's a newer version of
 * (`older`: ids the site says so of, see olderThan). A different file of the same mod is left alone.
 */
export function replacedBy(mods: InstalledMod[], file: { source: SourceId; sourceId: string; fileId?: string }, older: string[] = []): InstalledMod | undefined {
  const page = ofPage(mods, file.source, file.sourceId)
  if (onePackage(file.source)) return page[0]
  const same = page.find((m) => m.fileId === file.fileId)
  if (same) return same
  // Two older versions side by side: the newest of them (the site lists them oldest first).
  return page.filter((m) => m.fileId !== undefined && older.includes(m.fileId)).sort((a, b) => older.indexOf(b.fileId!) - older.indexOf(a.fileId!))[0]
}

/** Ids of the other files of a mod's page that are installed: each has updates of its own. */
export function othersOf(mods: InstalledMod[], mod: InstalledMod): string[] {
  return ofPage(mods, mod.source, mod.sourceId).flatMap((m) => (m.key !== mod.key && m.fileId ? [m.fileId] : []))
}

const nameOf = (m: Piece): string => m.part || m.file || partKey(m.fileName ?? (m.source === 'nexus' ? m.name : ''))

/** Which installed mod each of `wanted` (an account's list, from another PC) is, by its place in the list.
 *  Another PC may have an older or newer version of a file, but each file is matched once. */
export function pairUp(wanted: Piece[], have: InstalledMod[]): Map<number, InstalledMod> {
  const found = new Map<number, InstalledMod>()
  const free = new Set(have)
  const pass = (fits: (w: Piece, h: InstalledMod) => boolean): void => {
    for (const [i, w] of wanted.entries()) {
      if (found.has(i)) continue
      const h = [...free].find((x) => samePage(w, x) && fits(w, x))
      if (h) { found.set(i, h); free.delete(h) }
    }
  }
  pass((w, h) => onePackage(w.source) || (w.fileId !== undefined && w.fileId === h.fileId))
  pass((w, h) => !!nameOf(w) && nameOf(w) === nameOf(h))
  // Lists from before Himo kept files' names; or the page's main file on both, renamed since.
  pass((w, h) => !nameOf(w) || !nameOf(h) || (!w.part && !w.file && !h.part && !h.file))
  return found
}
