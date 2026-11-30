// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModFile, ModSummary, Requirement, SiteGame } from '@shared/types'
import { serviceKeys } from '../keys'
import { AUTO_LINK, pick, searchTerms } from '../match'
import { settings } from '../store'
import { getJson, SourceError } from './http'
import type { ModSource, ResolvedInstall } from './types'

/**
 * mod.io, with the user's own read-only API key (mod.io/me/access). User keys are limited to 60
 * requests a minute, so Himo asks for a page at a time and never in the background. Mods marked
 * EXPLICIT (maturity bit 8) count as 18+. Files are asked for as Windows files, which is what
 * Steam games (Proton and Wine ones included) run.
 */
const API = 'https://api.mod.io/v1'
const PAGE = 24
const EXPLICIT = 8

interface Thumbs { original?: string; thumb_320x180?: string; thumb_640x360?: string; thumb_1280x720?: string }
interface ModioGame { id: number; name: string; name_id: string; profile_url: string; stats?: { mods_count_total?: number } }
interface ModioFile { id: number; filename: string; filesize?: number; version?: string | null; changelog?: string | null; date_added?: number; filehash?: { md5?: string }; download: { binary_url: string } }
interface ModioMod {
  id: number
  name: string
  summary?: string
  description?: string
  profile_url: string
  logo?: Thumbs
  submitted_by?: { username?: string }
  date_updated?: number
  maturity_option?: number
  stats?: { downloads_total?: number; ratings_positive?: number }
  media?: { images?: Thumbs[] }
  modfile?: ModioFile | null
}
interface ModioPage<T> { data: T[]; result_offset: number; result_count: number; result_total: number }

function key(): string {
  const k = serviceKeys.get('modio')
  if (!k) throw new SourceError('mod.io needs your read-only API key: add it in Settings.')
  return k
}

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const q = new URLSearchParams({ ...params, api_key: key() })
  try {
    return await getJson<T>(`${API}${path}?${q}`, { headers: { 'X-Modio-Platform': 'windows' } })
  } catch (e) {
    if (e instanceof SourceError && e.status === 429) throw new SourceError('mod.io asks Himo to slow down: try again in a minute.', 429)
    throw e
  }
}

function summary(m: ModioMod): ModSummary {
  return {
    source: 'modio',
    id: String(m.id),
    name: m.name,
    author: m.submitted_by?.username ?? '',
    summary: m.summary ?? '',
    thumbnail: m.logo?.thumb_320x180 ?? m.logo?.original,
    downloads: m.stats?.downloads_total,
    likes: m.stats?.ratings_positive,
    updated: m.date_updated ? new Date(m.date_updated * 1000).toISOString() : undefined,
    version: m.modfile?.version ?? undefined,
    url: m.profile_url,
    adult: ((m.maturity_option ?? 0) & EXPLICIT) !== 0,
  }
}

function gameOf(game: Game): number {
  if (!game.links.modio) throw new SourceError('This game isn’t linked to a mod.io game.')
  return game.links.modio
}

function asFile(f: ModioFile): ModFile {
  return { id: String(f.id), name: f.filename, version: f.version ?? undefined, size: f.filesize, description: f.changelog ?? undefined, uploaded: f.date_added ? new Date(f.date_added * 1000).toISOString() : undefined }
}

async function modFiles(gameId: number, mod: ModioMod): Promise<ModioFile[]> {
  try {
    return (await get<ModioPage<ModioFile>>(`/games/${gameId}/mods/${mod.id}/files`, { _sort: '-date_added', _limit: '20' })).data
  } catch {
    return mod.modfile ? [mod.modfile] : []
  }
}

/** A mod's dependencies on mod.io: other mods for the same game. */
async function modioRequirements(gameId: number, modId: number): Promise<Requirement[]> {
  try {
    const r = await get<ModioPage<{ mod_id: number; name: string; profile_url?: string }>>(`/games/${gameId}/mods/${modId}/dependencies`)
    return r.data.map((d) => ({ name: d.name, source: 'modio' as const, modId: String(d.mod_id), url: d.profile_url }))
  } catch { return [] }
}

export const modio: ModSource = {
  id: 'modio',

  async findGames(steamName: string, query?: string): Promise<SiteGame[]> {
    if (!serviceKeys.get('modio')) return []
    const found = new Map<number, ModioGame>()
    for (const term of query?.trim() ? [query.trim()] : searchTerms(steamName).slice(0, 2)) {
      for (const g of (await get<ModioPage<ModioGame>>('/games', { _q: term, _limit: '20' })).data) found.set(g.id, g)
      if (found.size >= 5) break
    }
    return pick(query?.trim() || steamName, [...found.values()].map((g) => ({ id: String(g.id), name: g.name, mods: g.stats?.mods_count_total, url: g.profile_url })))
  },

  async match(game) {
    const [best] = await modio.findGames!(game.name)
    return best && best.score >= AUTO_LINK ? { modio: Number(best.id) } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    if (!serviceKeys.get('modio')) return { items: [], hasMore: false, unavailable: 'Browsing mod.io needs your free read-only API key (mod.io → Account → API Access). Add it in Settings.' }
    if (!game.links.modio) return { items: [], hasMore: false, unavailable: 'This game isn’t linked to a mod.io game. Link it from the game’s page.' }
    const params: Record<string, string> = {
      _limit: String(PAGE),
      _offset: String((query.page ?? 0) * PAGE),
      _sort: query.sort === 'updated' ? '-date_updated' : query.sort === 'new' ? '-date_live' : '-downloads_total',
    }
    if (query.query?.trim()) params._q = query.query.trim()
    const r = await get<ModioPage<ModioMod>>(`/games/${game.links.modio}/mods`, params)
    return {
      items: r.data.map(summary).filter((m) => settings().showAdult || !m.adult),
      hasMore: r.result_offset + r.result_count < r.result_total,
    }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const g = gameOf(game)
    const m = await get<ModioMod>(`/games/${g}/mods/${encodeURIComponent(modId)}`)
    return {
      ...summary(m),
      description: m.description || m.summary || '',
      descriptionFormat: 'html',
      images: [m.logo?.thumb_1280x720 ?? m.logo?.original, ...(m.media?.images ?? []).map((i) => i.thumb_1280x720 ?? i.original)].filter((u): u is string => !!u),
      files: (await modFiles(g, m)).map(asFile),
      requirements: await modioRequirements(g, m.id),
    }
  },

  async resolve(game: Game, modId: string, fileId?: string): Promise<ResolvedInstall> {
    const g = gameOf(game)
    const m = await get<ModioMod>(`/games/${g}/mods/${encodeURIComponent(modId)}`)
    // Download links can carry an expiring signature, so they're asked for right before downloading.
    const file = fileId && fileId !== String(m.modfile?.id) ? await get<ModioFile>(`/games/${g}/mods/${m.id}/files/${fileId}`) : m.modfile
    if (!file) throw new SourceError('This mod has no file for Windows to download.')
    return {
      sourceId: modId,
      fileId: String(file.id),
      name: m.name,
      version: file.version ?? undefined,
      author: m.submitted_by?.username,
      url: m.profile_url,
      downloads: [{ host: 'direct', url: file.download.binary_url, name: file.filename, size: file.filesize, md5: file.filehash?.md5 }],
      hints: { packageName: m.name },
      requirements: await modioRequirements(g, m.id),
    }
  },
}
