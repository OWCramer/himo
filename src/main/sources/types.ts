// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, GameLinks, ModDetail, RemoteSource, Requirement, SiteGame } from '@shared/types'
import type { LayoutHints } from '../mods/layout'

/** One file to download for an install. */
export interface Download {
  host: string
  url: string
  /** Other links for the same file, tried in order. */
  mirrors?: Array<{ host: string; url: string }>
  name?: string
  size?: number
  sha256?: string
  md5?: string
  headers?: Record<string, string>
}

/** What installing a mod takes: its files, and where they go. */
export interface ResolvedInstall {
  sourceId: string
  fileId?: string
  /** Ids of the mod's files this one is a newer version of (see olderThan in files.ts). */
  older?: string[]
  name: string
  /** The mod's name on its page, and the file's own. */
  modName?: string
  fileName?: string
  version?: string
  author?: string
  url?: string
  downloads: Download[]
  hints: Omit<LayoutHints, 'source'>
  /** What the site says the mod needs (kept with it, to warn when one goes missing). */
  requirements?: Requirement[]
  /** Other mods this one needs (Thunderstore dependencies), installed first. */
  dependencies?: Array<{ modId: string; fileId?: string }>
  /** The download is a Windows installer (.exe) that may be run, once the user agrees, if Himo can't unpack it (Shiori patches). */
  installer?: boolean
  /** The patch is known to come in an installer, alone or in its archive. */
  patcher?: boolean
  /** The file's name without its version, when it isn't the page's main one (see files.ts). */
  file?: string
  /** Which of the mod's files this is, when several are installed side by side (see partKey). */
  part?: string
}

/** A file's name without its version or extension: "Equipment Plus - Hardcore v1.8.zip" and
 *  "Equipment Plus - Hardcore v1.9.zip" are the same file of a mod, a version apart. */
export function partKey(name: string): string {
  return name.toLowerCase()
    .replace(/\.(zip|7z|rar|pak|exe)$/i, '')
    .replace(/\bv?\d+(?:[._]\d+)+[a-z]?\b|\bv\d+\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** The user has to do something in the browser first (Nexus's free download button). */
export class NeedsBrowser extends Error {
  constructor(readonly url: string, message: string, readonly waitKey: string) { super(message) }
}

export interface ModSource {
  id: RemoteSource
  /** The site's games that match a Steam game's name (or `query`), best first. */
  findGames?(steamName: string, query?: string): Promise<SiteGame[]>
  /** This site's link for a game Himo doesn't know: its best match, if that's the same name. */
  match?(game: Pick<Game, 'appId' | 'name'>): Promise<Partial<GameLinks>>
  browse(game: Game, query: BrowseQuery): Promise<BrowseResult>
  detail(game: Game, modId: string): Promise<ModDetail>
  /** The paths inside each of a mod's files, by file id, for sites that list them. */
  contents?(game: Game, modId: string): Promise<Record<string, string[]>>
  /** `extra` for an update: the file the user has (see pickFile). */
  resolve(game: Game, modId: string, fileId?: string, extra?: Record<string, string>): Promise<ResolvedInstall>
}
