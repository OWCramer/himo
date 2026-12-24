// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { SourceError } from './http'
import { partKey } from './types'

/** One of the files on a mod's page, the page's main one first in a list of them. */
export interface PageFile {
  id: string
  name: string
  /** An old version, or one the author took down. */
  old?: boolean
  /** Files the site itself links as versions of one another share this (Nexus's file updates). */
  group?: string
  /** When it was uploaded (any unit, the same for all). */
  at?: number
}

/**
 * The newest version of the file the user has, or undefined when that can't be told:
 *   part, file   its name without its version (see partKey); none for the page's main file
 *   from         its id
 *   others       ids of the mod's other files that are installed: never an update to this one
 * What the site links as an update comes first, then the same name, then the page's only file.
 */
export function newestOf<T extends PageFile>(files: T[], have: { part?: string; file?: string; from?: string; others?: string[] }): T | undefined {
  const own = files.find((f) => f.id === have.from)
  const latest = (list: T[]): T | undefined => list.reduce<T | undefined>((best, f) => (!best || (f.at ?? 0) > (best.at ?? 0) ? f : best), undefined)
  const current = files.filter((f) => !f.old && (own?.at === undefined || f.at === undefined || f.at >= own.at))
  if (own?.group) {
    const next = latest(current.filter((f) => f.group === own.group))
    if (next) return next
  }
  const kept = have.part || have.file
  const key = kept || (own && partKey(own.name))
  const same = key ? latest(current.filter((f) => partKey(f.name) === key)) : undefined
  if (same) return same
  if (own && !own.old) return own
  if (!own && kept) return undefined
  const free = current.filter((f) => !have.others?.includes(f.id))
  // It was the page's main file, and is gone: the main one now. One that's still there, as an old
  // version, is only followed when there's no question which file took its place.
  if (own) return free.length === 1 ? free[0] : undefined
  const main = files.find((f) => !f.old)
  return main && !have.others?.includes(main.id) ? main : undefined
}

/** Which of a mod's files to install: the page's main one, or for an update the newest version of the one
 *  the user has (a 2K version stays the 2K version). When Himo can't tell which that is, the user picks. */
export function pickFile<T extends PageFile>(files: T[], extra: Record<string, string>): T | undefined {
  if (!extra.part && !extra.file && !extra.from) return files.find((f) => !f.old) ?? files[0]
  if (!files.length) return undefined
  const found = newestOf(files, { part: extra.part, file: extra.file, from: extra.from, others: extra.others?.split(',') })
  if (!found) throw new SourceError('The file you have isn’t on the mod’s page under that name any more. Open the page and pick the one you want.')
  return found
}

/** What to remember of the chosen file: its name, unless it's the page's main one. */
export function chosenFile(files: PageFile[], file: PageFile): string | undefined {
  return file.id === files[0]?.id ? undefined : partKey(file.name) || undefined
}

/**
 * The files `file` is a newer version of. Another file of the same mod isn't one just for being on
 * the same page: the site has to link them (Nexus's file updates), or, where a site has no such
 * links (`byName`), they have the same name but for the version, and this one was uploaded later.
 * Oldest first.
 */
export function olderThan(files: PageFile[], file: PageFile, byName = false): string[] {
  const key = byName ? partKey(file.name) : ''
  return files.filter((f) => f.id !== file.id && f.at !== undefined && file.at !== undefined && f.at < file.at
    && ((!!file.group && f.group === file.group) || (!!key && partKey(f.name) === key)))
    .sort((a, b) => a.at! - b.at!).map((f) => f.id)
}
