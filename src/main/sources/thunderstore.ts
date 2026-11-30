// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary, SiteGame } from '@shared/types'
import { AUTO_LINK, pick } from '../match'
import { settings } from '../store'
import { cached, getJson, SourceError } from './http'
import type { ModSource, ResolvedInstall } from './types'

/**
 * Thunderstore (BepInEx games). Listing uses the paged API the website uses; a package's own
 * details and its dependencies come from the experimental package API. Mod ids are
 * Namespace-Name; a dependency's version is its file id.
 */
const SITE = 'https://thunderstore.io'
const PAGE = 24

interface Listed {
  namespace: string
  name: string
  description: string
  icon_url?: string
  download_count?: number
  rating_count?: number
  last_updated?: string
  is_nsfw?: boolean
}

interface Package {
  namespace: string
  name: string
  owner: string
  package_url: string
  date_updated: string
  is_deprecated: boolean
  latest: { version_number: string; description: string; icon: string; dependencies: string[]; download_url: string; downloads: number; website_url?: string }
}

function split(modId: string): [string, string] {
  const at = modId.indexOf('-')
  if (at <= 0) throw new SourceError(`Not a Thunderstore package: ${modId}`)
  return [modId.slice(0, at), modId.slice(at + 1)]
}

function community(game: Game): string {
  if (!game.links.thunderstore) throw new SourceError('This game isn’t linked to a Thunderstore community.')
  return game.links.thunderstore
}

function packageUrl(c: string, ns: string, name: string): string {
  return `${SITE}/c/${c}/p/${ns}/${name}/`
}

/** "Namespace-Name-1.2.3" as a mod id and version. */
export function parseDependency(dep: string): { modId: string; version?: string } {
  const m = /^(.+-.+?)-(\d+\.\d+\.\d+)$/.exec(dep)
  return m ? { modId: m[1]!, version: m[2] } : { modId: dep }
}

/** Every Thunderstore community (a game), fetched at most weekly. */
function communities(): Promise<Array<{ identifier: string; name: string }>> {
  return cached('thunderstore-communities', 7 * 86_400_000, async () => {
    const found: Array<{ identifier: string; name: string }> = []
    let next: string | null = `${SITE}/api/experimental/community/`
    for (let i = 0; next && i < 50; i++) {
      const page: { pagination: { next_link: string | null }; results: Array<{ identifier: string; name: string }> } = await getJson(next)
      found.push(...page.results.map(({ identifier, name }) => ({ identifier, name })))
      next = page.pagination.next_link
    }
    return found
  })
}

async function getPackage(modId: string): Promise<Package> {
  const [ns, name] = split(modId)
  return getJson<Package>(`${SITE}/api/experimental/package/${encodeURIComponent(ns)}/${encodeURIComponent(name)}/`)
}

export const thunderstore: ModSource = {
  id: 'thunderstore',

  async findGames(steamName: string, query?: string): Promise<SiteGame[]> {
    const all = await communities()
    return pick(query?.trim() || steamName, all.map((c) => ({ id: c.identifier, name: c.name, url: `${SITE}/c/${c.identifier}/` })))
  },

  async match(game) {
    const [best] = await thunderstore.findGames!(game.name)
    return best && best.score >= AUTO_LINK ? { thunderstore: best.id } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    if (!game.links.thunderstore) return { items: [], hasMore: false, unavailable: 'This game has no Thunderstore community. Link one from the game’s page.' }
    const c = game.links.thunderstore
    const params = new URLSearchParams({
      ordering: query.sort === 'updated' ? 'last-updated' : query.sort === 'new' ? 'newest' : 'most-downloaded',
      page: String((query.page ?? 0) + 1),
      page_size: String(PAGE),
      deprecated: 'false',
      nsfw: settings().showAdult ? 'true' : 'false',
    })
    if (query.query?.trim()) params.set('q', query.query.trim())
    const list = await getJson<{ count: number; next: string | null; results: Listed[] }>(`${SITE}/api/cyberstorm/listing/${c}/?${params}`)
    return {
      items: list.results.map((p): ModSummary => ({
        source: 'thunderstore',
        id: `${p.namespace}-${p.name}`,
        name: p.name.replaceAll('_', ' '),
        author: p.namespace,
        summary: p.description,
        thumbnail: p.icon_url,
        downloads: p.download_count,
        likes: p.rating_count,
        updated: p.last_updated,
        url: packageUrl(c, p.namespace, p.name),
        adult: p.is_nsfw,
      })),
      hasMore: list.next !== null,
    }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const c = community(game)
    const p = await getPackage(modId)
    let readme = p.latest.description
    try {
      readme = (await getJson<{ markdown: string }>(`${SITE}/api/experimental/package/${p.namespace}/${p.name}/${p.latest.version_number}/readme/`)).markdown
    } catch { /* the short description will do */ }
    return {
      source: 'thunderstore',
      id: modId,
      name: p.name.replaceAll('_', ' '),
      author: p.owner,
      summary: p.latest.description,
      thumbnail: p.latest.icon,
      downloads: p.latest.downloads,
      updated: p.date_updated,
      version: p.latest.version_number,
      url: packageUrl(c, p.namespace, p.name),
      description: readme,
      descriptionFormat: 'markdown',
      images: [],
      files: [{ id: p.latest.version_number, name: `${p.name} ${p.latest.version_number}`, version: p.latest.version_number, category: 'Latest' }],
      requirements: p.latest.dependencies.map(parseDependency).map((d) => ({ name: d.modId.replace(/^[^-]+-/, '').replaceAll('_', ' '), source: 'thunderstore' as const, modId: d.modId, url: `${SITE}/package/${d.modId.replace('-', '/')}/` })),
    }
  },

  async resolve(game: Game, modId: string, fileId?: string): Promise<ResolvedInstall> {
    const c = community(game)
    const p = await getPackage(modId)
    const version = fileId ?? p.latest.version_number
    return {
      sourceId: modId,
      fileId: version,
      name: p.name.replaceAll('_', ' '),
      version,
      author: p.owner,
      url: packageUrl(c, p.namespace, p.name),
      downloads: [{ host: 'direct', url: `${SITE}/package/download/${p.namespace}/${p.name}/${version}/`, name: `${modId}-${version}.zip` }],
      hints: { packageName: modId },
      // Pinned versions are what the author tested with, but newer ones of the same package work
      // the same way r2modman treats them: the newest installed wins.
      dependencies: p.latest.dependencies.map(parseDependency).map((d) => ({ modId: d.modId, fileId: d.version })),
    }
  },
}
