// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary } from '@shared/types'
import { serviceKeys } from '../keys'
import { settings } from '../store'
import { getJson, SourceError } from './http'
import type { ModSource, ResolvedInstall } from './types'

/**
 * Steam Workshop. Steam installs Workshop items itself (the game finds them in
 * steamapps/workshop), so Himo only browses: with the user's Steam Web API key it searches the
 * game's Workshop, and Subscribe opens the item in Steam. Items Steam marks for nudity or
 * sexual content count as 18+.
 */
const API = 'https://api.steampowered.com'
const PAGE = 24
/** Steam's content descriptors: 1 some nudity or sexual content, 3 adult-only sexual content, 4 frequent nudity or sexual content. */
const SEXUAL = [1, 3, 4]

interface Item {
  publishedfileid: string
  result?: number
  title?: string
  short_description?: string
  file_description?: string
  preview_url?: string
  previews?: Array<{ url?: string; preview_type?: number }>
  time_updated?: number
  subscriptions?: number
  lifetime_subscriptions?: number
  favorited?: number
  vote_data?: { votes_up?: number }
  maybe_inappropriate_sex?: boolean
  content_descriptorids?: number[]
  file_size?: string
}

function key(): string {
  const k = serviceKeys.get('steam')
  if (!k) throw new SourceError('Browsing the Steam Workshop needs your Steam Web API key: add it in Settings.')
  return k
}

function summary(appId: number, i: Item): ModSummary {
  return {
    source: 'workshop',
    id: i.publishedfileid,
    name: i.title ?? i.publishedfileid,
    author: '',
    summary: i.short_description ?? '',
    thumbnail: i.preview_url,
    downloads: i.lifetime_subscriptions ?? i.subscriptions,
    likes: i.vote_data?.votes_up ?? i.favorited,
    updated: i.time_updated ? new Date(i.time_updated * 1000).toISOString() : undefined,
    url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${i.publishedfileid}`,
    adult: !!i.maybe_inappropriate_sex || (i.content_descriptorids ?? []).some((d) => SEXUAL.includes(d)),
  }
}

export const workshop: ModSource = {
  id: 'workshop',

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    if (!serviceKeys.get('steam')) return { items: [], hasMore: false, unavailable: 'Browsing the Steam Workshop needs your Steam Web API key. Add it in Settings.' }
    // Steam's query types: 11 text search, 12 most subscribed, 21 last updated, 1 newest.
    const type = query.query?.trim() ? 11 : query.sort === 'updated' ? 21 : query.sort === 'new' ? 1 : 12
    const params = new URLSearchParams({
      key: key(),
      appid: String(game.appId),
      query_type: String(type),
      page: String((query.page ?? 0) + 1),
      numperpage: String(PAGE),
      return_short_description: 'true',
      return_vote_data: 'true',
      return_previews: 'false',
      filetype: '0',
    })
    if (query.query?.trim()) params.set('search_text', query.query.trim())
    const r = await getJson<{ response: { total?: number; publishedfiledetails?: Item[] } }>(`${API}/IPublishedFileService/QueryFiles/v1/?${params}`)
    const items = (r.response.publishedfiledetails ?? []).filter((i) => (i.result ?? 1) === 1)
    if ((r.response.total ?? 0) === 0 && !query.query?.trim()) return { items: [], hasMore: false, unavailable: 'This game has no Steam Workshop.' }
    return {
      items: items.map((i) => summary(game.appId, i)).filter((m) => settings().showAdult || !m.adult),
      hasMore: ((query.page ?? 0) + 1) * PAGE < (r.response.total ?? 0),
    }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const params = new URLSearchParams({ key: key(), 'publishedfileids[0]': modId, includevotes: 'true', includeadditionalpreviews: 'true', short_description: 'false' })
    const r = await getJson<{ response: { publishedfiledetails?: Item[] } }>(`${API}/IPublishedFileService/GetDetails/v1/?${params}`)
    const i = r.response.publishedfiledetails?.[0]
    if (!i || (i.result ?? 1) !== 1) throw new SourceError('This Workshop item is gone or private.')
    return {
      ...summary(game.appId, i),
      description: i.file_description ?? '',
      descriptionFormat: 'bbcode',
      // Preview type 0 is an image (1 is a YouTube video).
      images: [i.preview_url, ...(i.previews ?? []).filter((p) => (p.preview_type ?? 0) === 0).map((p) => p.url)].filter((u): u is string => !!u),
      files: [],
      requirements: [],
      installVia: 'steam',
    }
  },

  async resolve(): Promise<ResolvedInstall> {
    throw new SourceError('Steam installs Workshop items: subscribe to it in Steam.')
  },
}

/** Opens a Workshop item in the Steam client, where Subscribe installs it. */
export function workshopSteamUrl(id: string): string {
  return `steam://url/CommunityFilePage/${id}`
}
