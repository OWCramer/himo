// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary, SiteGame } from '@shared/types'
import { AUTO_LINK, pick, searchTerms } from '../match'
import { requirementFromLink } from './requirements'
import { adultOk, settings } from '../store'
import { getJson, SourceError } from './http'
import { chosenFile, olderThan, pickFile, type PageFile } from './files'
import { partKey, type ModSource, type ResolvedInstall } from './types'

/** GameBanana's public API (apiv11): no key, files checked against their MD5. */
const API = 'https://gamebanana.com/apiv11'

interface GbImage { _sBaseUrl?: string; _sFile?: string; _sFile220?: string; _sFile530?: string; _sUrl?: string }
interface GbRecord {
  _idRow: number
  _sModelName: string
  _sName: string
  _sProfileUrl: string
  _tsDateModified?: number
  _tsDateAdded?: number
  _sVersion?: string
  _nLikeCount?: number
  _nViewCount?: number
  _nDownloadCount?: number
  _aSubmitter?: { _sName: string }
  _aPreviewMedia?: { _aImages?: GbImage[] }
  _aGame?: { _idRow: number; _sName: string }
  _sDescription?: string
  _sText?: string
  /** "show", or "warn" (suggestive) / "hide" (nudity): GameBanana's own 18+ marking. */
  _sInitialVisibility?: string
  _aFiles?: GbFile[]
  /** [name, link] pairs the author lists as needed. */
  /** [name, link, …status labels and colours GameBanana shows next to it]. */
  _aRequirements?: Array<[string, string, ...string[]]>
}
interface GbFile { _idRow: number; _sFile: string; _nFilesize?: number; _sDownloadUrl: string; _sMd5Checksum?: string; _tsDateAdded?: number; _sDescription?: string; _sVersion?: string }
interface GbList { _aMetadata: { _nRecordCount: number; _nPerpage: number; _bIsComplete: boolean }; _aRecords: GbRecord[] }

function image(i: GbImage | undefined, size: '220' | '530' | 'full' = '220'): string | undefined {
  if (!i) return undefined
  if (i._sUrl) return i._sUrl
  const file = size === 'full' ? i._sFile : size === '530' ? (i._sFile530 ?? i._sFile) : (i._sFile220 ?? i._sFile)
  return i._sBaseUrl && file ? `${i._sBaseUrl}/${file}` : undefined
}

function summary(r: GbRecord): ModSummary {
  const ts = r._tsDateModified ?? r._tsDateAdded
  return {
    source: 'gamebanana',
    id: String(r._idRow),
    name: r._sName,
    author: r._aSubmitter?._sName ?? '',
    summary: r._sDescription ?? '',
    thumbnail: image(r._aPreviewMedia?._aImages?.[0]),
    downloads: r._nDownloadCount ?? r._nViewCount,
    likes: r._nLikeCount,
    updated: ts ? new Date(ts * 1000).toISOString() : undefined,
    version: r._sVersion || undefined,
    url: r._sProfileUrl,
    adult: r._sInitialVisibility !== undefined && r._sInitialVisibility !== 'show',
  }
}

/** GameBanana doesn't link a file's versions: the name and the upload date tell. */
export const gbFile = (f: { _idRow: number; _sFile?: string; _tsDateAdded?: number }): PageFile => ({ id: String(f._idRow), name: f._sFile ?? '', at: f._tsDateAdded })

async function profile(modId: string): Promise<GbRecord> {
  if (!/^\d+$/.test(modId)) throw new SourceError('Not a GameBanana mod id.')
  return getJson<GbRecord>(`${API}/Mod/${modId}/ProfilePage`)
}

export const gamebanana: ModSource = {
  id: 'gamebanana',

  async findGames(steamName: string, query?: string): Promise<SiteGame[]> {
    // GameBanana's search finds nothing for "NieR:Automata" but both NieR games for "NieR":
    // try the name, then its main title and first words, until something turns up.
    const found = new Map<number, GbRecord>()
    for (const term of query?.trim() ? [query.trim()] : searchTerms(steamName)) {
      const list = await getJson<GbList>(`${API}/Util/Search/Results?_sModelName=Game&_sSearchString=${encodeURIComponent(term)}&_nPage=1`)
      for (const r of list._aRecords) if (r._sModelName === 'Game') found.set(r._idRow, r)
      if (found.size >= 5) break
    }
    return pick(query?.trim() || steamName, [...found.values()].map((r) => ({ id: String(r._idRow), name: r._sName, url: r._sProfileUrl })))
  },

  async match(game) {
    const [best] = await gamebanana.findGames!(game.name)
    return best && best.score >= AUTO_LINK ? { gamebanana: Number(best.id) } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    const id = game.links.gamebanana
    if (!id) return { items: [], hasMore: false, unavailable: 'Not linked to GameBanana. Use Link sites on the game page.' }
    const page = (query.page ?? 0) + 1
    const list = query.query?.trim()
      ? await getJson<GbList>(`${API}/Util/Search/Results?_sModelName=Mod&_sSearchString=${encodeURIComponent(query.query.trim())}&_idGameRow=${id}&_nPage=${page}`)
      : await getJson<GbList>(`${API}/Game/${id}/Subfeed?_nPage=${page}&_sSort=${query.sort === 'new' ? 'new' : query.sort === 'updated' ? 'updated' : 'default'}`)
    return {
      items: list._aRecords.filter((r) => r._sModelName === 'Mod').map(summary).filter((m) => adultOk(query) || !m.adult),
      hasMore: !list._aMetadata._bIsComplete,
    }
  },

  async detail(_game: Game, modId: string): Promise<ModDetail> {
    const r = await profile(modId)
    const page = (r._aFiles ?? []).map(gbFile)
    return {
      ...summary(r),
      description: r._sText ?? '',
      descriptionFormat: 'html',
      images: (r._aPreviewMedia?._aImages ?? []).map((i) => image(i, '530')).filter((u): u is string => !!u),
      files: (r._aFiles ?? []).map((f) => ({
        id: String(f._idRow),
        name: f._sFile,
        version: f._sVersion || undefined,
        size: f._nFilesize,
        description: f._sDescription || undefined,
        uploaded: f._tsDateAdded ? new Date(f._tsDateAdded * 1000).toISOString() : undefined,
        older: olderThan(page, gbFile(f), true),
      })),
      requirements: (r._aRequirements ?? []).map(([name, url]) => requirementFromLink(name, url)),
    }
  },

  async resolve(_game: Game, modId: string, fileId?: string, extra: Record<string, string> = {}): Promise<ResolvedInstall> {
    const r = await profile(modId)
    const files = r._aFiles ?? []
    const named = files.map(gbFile)
    const wanted = fileId ?? pickFile(named, extra)?.id
    const file = files.find((f) => String(f._idRow) === wanted)
    const part = extra.separate || extra.part ? partKey(file?._sFile ?? '') : undefined
    if (!file) throw new SourceError(fileId ? 'That file isn’t on the mod’s page any more. Open the page and pick another.' : 'This mod has no files to download.')
    const chosen = chosenFile(named, gbFile(file))
    return {
      sourceId: modId,
      fileId: String(file._idRow),
      older: olderThan(named, gbFile(file), true),
      modName: r._sName,
      fileName: file._sFile,
      // Its other files are mods of their own, told apart by the file's name.
      name: part || chosen ? `${r._sName} — ${file._sFile.replace(/\.(zip|7z|rar)$/i, '')}` : r._sName,
      part,
      file: chosen,
      version: r._sVersion || undefined,
      author: r._aSubmitter?._sName,
      url: r._sProfileUrl,
      downloads: [{ host: 'direct', url: file._sDownloadUrl, name: file._sFile, size: file._nFilesize, md5: file._sMd5Checksum }],
      hints: {},
      requirements: (r._aRequirements ?? []).map(([name, url]) => requirementFromLink(name, url)),
    }
  },
}

/**
 * A GameBanana 1-Click link: "<scheme>:https://gamebanana.com/mmdl/<file id>,<item type>,<item id>",
 * which GameBanana's 1-Click Install buttons open in the mod manager set up for the game. Only
 * mods (item type "Mod") are installable.
 */
export function parseGameBananaLink(url: string): { fileId: string; modId: string } | null {
  const m = /^[a-z][\w+.-]*:(?:\/\/)?https?:\/\/(?:files\.)?gamebanana\.com\/mmdl\/(\d+),(\w+),(\d+)\/?$/i.exec(url.trim())
  if (!m || m[2]!.toLowerCase() !== 'mod') return null
  return { fileId: m[1]!, modId: m[3]! }
}
