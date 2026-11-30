// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary } from '@shared/types'
import { normalizeName } from '../catalog'
import { settings } from '../store'
import { getJson, SourceError } from './http'
import type { ModSource, ResolvedInstall } from './types'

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

async function profile(modId: string): Promise<GbRecord> {
  if (!/^\d+$/.test(modId)) throw new SourceError('Not a GameBanana mod id.')
  return getJson<GbRecord>(`${API}/Mod/${modId}/ProfilePage`)
}

export const gamebanana: ModSource = {
  id: 'gamebanana',

  async match(game) {
    const list = await getJson<GbList>(`${API}/Util/Search/Results?_sModelName=Game&_sSearchString=${encodeURIComponent(game.name)}&_nPage=1`)
    const wanted = normalizeName(game.name)
    const hit = list._aRecords.find((r) => r._sModelName === 'Game' && normalizeName(r._sName) === wanted)
    return hit ? { gamebanana: hit._idRow } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    const id = game.links.gamebanana
    if (!id) return { items: [], hasMore: false, unavailable: 'This game isn’t linked to a GameBanana game. Link it from the game’s page.' }
    const page = (query.page ?? 0) + 1
    const list = query.query?.trim()
      ? await getJson<GbList>(`${API}/Util/Search/Results?_sModelName=Mod&_sSearchString=${encodeURIComponent(query.query.trim())}&_idGameRow=${id}&_nPage=${page}`)
      : await getJson<GbList>(`${API}/Game/${id}/Subfeed?_nPage=${page}&_sSort=${query.sort === 'new' ? 'new' : query.sort === 'updated' ? 'updated' : 'default'}`)
    return {
      items: list._aRecords.filter((r) => r._sModelName === 'Mod').map(summary).filter((m) => settings().showAdult || !m.adult),
      hasMore: !list._aMetadata._bIsComplete,
    }
  },

  async detail(_game: Game, modId: string): Promise<ModDetail> {
    const r = await profile(modId)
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
      })),
      dependencies: [],
    }
  },

  async resolve(_game: Game, modId: string, fileId?: string): Promise<ResolvedInstall> {
    const r = await profile(modId)
    const files = r._aFiles ?? []
    const file = fileId ? files.find((f) => String(f._idRow) === fileId) : files[0]
    if (!file) throw new SourceError('This mod has no files to download.')
    return {
      sourceId: modId,
      fileId: String(file._idRow),
      name: r._sName,
      version: r._sVersion || undefined,
      author: r._aSubmitter?._sName,
      url: r._sProfileUrl,
      downloads: [{ host: 'direct', url: file._sDownloadUrl, name: file._sFile, size: file._nFilesize, md5: file._sMd5Checksum }],
      hints: {},
    }
  },
}
