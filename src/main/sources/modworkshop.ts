// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary, Requirement, SiteGame } from '@shared/types'
import { AUTO_LINK, pick } from '../match'
import { settings } from '../store'
import { cached, getJson, SourceError } from './http'
import type { ModSource, ResolvedInstall } from './types'

/**
 * ModWorkshop (modworkshop.net): an open API, no key. Big for PAYDAY 2 and 3 and a few dozen
 * other games. Each game lists the tags it hides by default (its 18+ tags); each file says
 * which of the game's mod types it is, which decides its folder (PAYDAY 2: BLT mods go in
 * mods/, BeardLib and override mods in assets/mod_overrides/; see data/games.json).
 */
const API = 'https://api.modworkshop.net'
const SITE = 'https://modworkshop.net'
const IMAGES = 'https://storage.modworkshop.net/mods/images/'
const PAGE = 24

interface MwsGame { id: number; name: string; mods_count?: number; mod_count?: number; hidden_tag_ids?: number[] }
interface MwsMod {
  id: number
  name: string
  short_desc?: string
  desc?: string
  downloads?: number
  likes?: number
  updated_at?: string
  bumped_at?: string
  version?: string
  thumbnail?: { file: string } | null
  banner?: { file: string } | null
  images?: Array<{ file: string }>
  user?: { name: string }
  tags?: Array<{ id: number; name: string }>
  dependencies?: Array<{ name?: string | null; url?: string | null; offsite?: boolean; mod_id?: number | null; optional?: boolean; mod?: { id: number; name: string; game_id: number } | null }>
}

/** A ModWorkshop mod's dependencies: mods for the same game Himo installs; the rest are links. */
function requirementsOf(m: MwsMod, gameId: number | undefined): Requirement[] {
  return (m.dependencies ?? []).map((d): Requirement => {
    if (d.offsite || !d.mod_id) return { name: d.name ?? 'Another mod', url: d.url ?? undefined, optional: d.optional }
    const name = d.mod?.name ?? d.name ?? `Mod ${d.mod_id}`
    const same = gameId === undefined || d.mod?.game_id === gameId
    return same
      ? { name, source: 'modworkshop', modId: String(d.mod_id), url: `${SITE}/mod/${d.mod_id}`, optional: d.optional }
      : { name, url: `${SITE}/mod/${d.mod_id}`, optional: d.optional }
  })
}
interface MwsFile { id: number; name: string; file: string; size?: number; version?: string; label?: string; desc?: string; created_at?: string; download_url: string; mod_type?: string }
interface Page<T> { data: T[]; meta: { current_page: number; last_page: number; total: number } }

function allGames(): Promise<MwsGame[]> {
  return cached('modworkshop-games', 7 * 86_400_000, async () => {
    const found: MwsGame[] = []
    for (let page = 1; page <= 10; page++) {
      const r = await getJson<Page<MwsGame>>(`${API}/games?limit=50&page=${page}`)
      found.push(...r.data.map(({ id, name, mods_count, mod_count, hidden_tag_ids }) => ({ id, name, mods_count: mods_count ?? mod_count, hidden_tag_ids })))
      if (page >= r.meta.last_page) break
    }
    return found
  })
}

/** The tags a game hides unless asked: what ModWorkshop treats as 18+ for it. */
async function hiddenTags(gameId: number): Promise<number[]> {
  return (await allGames()).find((g) => g.id === gameId)?.hidden_tag_ids ?? []
}

function summary(m: MwsMod, hidden: number[]): ModSummary {
  return {
    source: 'modworkshop',
    id: String(m.id),
    name: m.name,
    author: m.user?.name ?? '',
    summary: m.short_desc ?? '',
    thumbnail: m.thumbnail?.file ? IMAGES + m.thumbnail.file : undefined,
    downloads: m.downloads,
    likes: m.likes,
    updated: m.bumped_at ?? m.updated_at,
    version: m.version || undefined,
    url: `${SITE}/mod/${m.id}`,
    adult: (m.tags ?? []).some((t) => hidden.includes(t.id)),
  }
}

function gameOf(game: Game): number {
  if (!game.links.modworkshop) throw new SourceError('This game isn’t linked to a ModWorkshop game.')
  return game.links.modworkshop
}

async function files(modId: string): Promise<MwsFile[]> {
  return (await getJson<Page<MwsFile>>(`${API}/mods/${encodeURIComponent(modId)}/files?limit=50`)).data
}

export const modworkshop: ModSource = {
  id: 'modworkshop',

  async findGames(steamName: string, query?: string): Promise<SiteGame[]> {
    const games = await allGames()
    return pick(query?.trim() || steamName, games.map((g) => ({ id: String(g.id), name: g.name, mods: g.mods_count, url: `${SITE}/g/${g.id}` })))
  },

  async match(game) {
    const [best] = await modworkshop.findGames!(game.name)
    return best && best.score >= AUTO_LINK ? { modworkshop: Number(best.id) } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    if (!game.links.modworkshop) return { items: [], hasMore: false, unavailable: 'This game isn’t linked to a ModWorkshop game. Link it from the game’s page.' }
    const id = game.links.modworkshop
    const params = new URLSearchParams({
      limit: String(PAGE),
      page: String((query.page ?? 0) + 1),
      sort: query.sort === 'updated' ? 'bumped_at' : query.sort === 'new' ? 'published_at' : 'downloads',
    })
    if (query.query?.trim()) params.set('query', query.query.trim())
    const [r, hidden] = await Promise.all([getJson<Page<MwsMod>>(`${API}/games/${id}/mods?${params}`), hiddenTags(id)])
    return {
      items: r.data.map((m) => summary(m, hidden)).filter((m) => settings().showAdult || !m.adult),
      hasMore: r.meta.current_page < r.meta.last_page,
    }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const [m, list, hidden] = await Promise.all([getJson<MwsMod>(`${API}/mods/${encodeURIComponent(modId)}`), files(modId), hiddenTags(gameOf(game))])
    return {
      ...summary(m, hidden),
      description: m.desc ?? '',
      descriptionFormat: 'markdown',
      images: [m.banner?.file, ...(m.images ?? []).map((i) => i.file)].filter((f): f is string => !!f).map((f) => IMAGES + f),
      files: list.map((f) => ({ id: String(f.id), name: f.label || f.name || f.file, version: f.version || undefined, size: f.size, description: f.desc || undefined, uploaded: f.created_at })),
      requirements: requirementsOf(m, game.links.modworkshop),
    }
  },

  async resolve(game: Game, modId: string, fileId?: string): Promise<ResolvedInstall> {
    const [m, list] = await Promise.all([getJson<MwsMod>(`${API}/mods/${encodeURIComponent(modId)}`), files(modId)])
    const file = fileId ? list.find((f) => String(f.id) === fileId) : list[0]
    if (!file) throw new SourceError('This mod has no files to download (it may link to another site).')
    return {
      sourceId: modId,
      fileId: String(file.id),
      name: m.name,
      version: file.version || m.version || undefined,
      author: m.user?.name,
      url: `${SITE}/mod/${modId}`,
      downloads: [{ host: 'direct', url: file.download_url, name: new URL(file.download_url).searchParams.get('filename') ?? file.file, size: file.size }],
      hints: { modType: file.mod_type, packageName: m.name.replace(/[<>:"/\\|?*]/g, '').trim() },
      requirements: requirementsOf(m, game.links.modworkshop),
    }
  },
}
