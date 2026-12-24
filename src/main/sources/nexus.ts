// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModFile, ModSummary, NexusStatus, Requirement, SiteGame } from '@shared/types'
import { AUTO_LINK, pick } from '../match'
import { adultOk, secrets, settings } from '../store'
import { cached, getJson, SourceError } from './http'
import { chosenFile, pickFile } from './files'
import { NeedsBrowser, partKey, type ModSource, type ResolvedInstall } from './types'

/**
 * Nexus Mods. Browsing, search and mod pages use Nexus's documented API (v3,
 * api-docs.nexusmods.com), which needs no key for these. File lists, requirements and version
 * checks use the public GraphQL API (v2), which has them without a key (v3 asks for one). Download links need the user's personal API key (v1): Premium accounts
 * get them straight away; free accounts click "Mod Manager Download" on the site, which sends
 * an nxm:// link back to Himo with a one-time key.
 */
const GRAPHQL = 'https://api.nexusmods.com/v2/graphql'
const REST = 'https://api.nexusmods.com/v1'
const V3 = 'https://api.nexusmods.com/v3'
const PAGE = 24
let appVersion = '0.1.0'
export function setNexusAppVersion(version: string): void { appVersion = version }

/** Nexus Mods' API policy asks every request to say which app (and release) sent it. */
function appHeaders(): Record<string, string> {
  return { 'Application-Name': 'Himo', 'Application-Version': appVersion }
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const body = await getJson<{ data?: T; errors?: Array<{ message: string }> }>(GRAPHQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...appHeaders() },
    body: JSON.stringify({ query, variables }),
  })
  if (body.errors?.length) throw new SourceError(`Nexus Mods: ${body.errors[0]!.message}`)
  return body.data as T
}

function restHeaders(key: string): Record<string, string> {
  return { apikey: key, ...appHeaders() }
}

/**
 * The slug Nexus Mods issues when it registers Himo. With it, users sign in with their Nexus
 * account (SSO) and the site hands Himo a key for Himo; the policy only tolerates personal keys
 * while an app is being tested. Until then, Settings takes a personal key.
 */
const SLUG = (import.meta.env.MAIN_VITE_NEXUS_SLUG as string | undefined) || undefined
export const nexusSsoAvailable = !!SLUG

let ssoAttempt: { socket: WebSocket; cancel: () => void } | null = null

/**
 * Nexus Mods' SSO (github.com/Nexus-Mods/sso-integration-demo, protocol 2): connect to its
 * socket with a fresh id, send the user to the site to approve Himo, and the socket answers with
 * an API key for Himo. Resolves with the account once the key is saved.
 */
export function nexusSignIn(openUrl: (url: string) => void): Promise<NexusStatus> {
  if (!SLUG) return Promise.reject(new SourceError('Nexus sign-in isn’t available yet. Use an API key.'))
  ssoAttempt?.cancel()
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    const socket = new WebSocket('wss://sso.nexusmods.com')
    const timeout = setTimeout(() => finish(new SourceError('Nexus Mods sign-in timed out. Try again.')), 10 * 60_000)
    const finish = (error?: Error, status?: NexusStatus): void => {
      clearTimeout(timeout)
      ssoAttempt = null
      try { socket.close() } catch { /* already closed */ }
      if (error) reject(error)
      else resolve(status!)
    }
    ssoAttempt = { socket, cancel: () => finish(new SourceError('Cancelled.')) }
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ id, token: null, protocol: 2 }))
      openUrl(`https://www.nexusmods.com/sso?id=${id}&application=${SLUG}`)
    })
    socket.addEventListener('message', (event) => {
      let message: { success?: boolean; error?: string; data?: { connection_token?: string; api_key?: string } }
      try { message = JSON.parse(String(event.data)) } catch { return }
      if (!message.success) return finish(new SourceError(`Nexus Mods sign-in failed: ${message.error ?? 'unknown error'}`))
      if (message.data?.api_key) {
        nexusKey.set(message.data.api_key)
        void nexusStatus().then((status) => finish(undefined, status), (e: Error) => finish(e))
      }
      // A connection_token only lets the socket resume; Himo starts a new attempt instead.
    })
    socket.addEventListener('error', () => finish(new SourceError('Couldn’t reach Nexus Mods’ sign-in service.')))
  })
}

export const nexusKey = {
  get: () => secrets.get('nexus-key'),
  set: (key: string | null) => { checked = null; secrets.set('nexus-key', key) },
}

/** The key's last check: asked of Nexus once, then again every few hours (Premium can change),
 *  or when the key changes. A check that couldn't reach Nexus is tried again next time. */
let checked: { key: string; at: number; status: NexusStatus } | null = null
const CHECK_EVERY = 6 * 3_600_000

export async function nexusStatus(fresh = false): Promise<NexusStatus> {
  const key = nexusKey.get()
  if (!key) return { hasKey: false, sso: nexusSsoAvailable }
  if (!fresh && checked?.key === key && Date.now() - checked.at < CHECK_EVERY) return checked.status
  try {
    const user = await getJson<{ name: string; is_premium: boolean }>(`${REST}/users/validate.json`, { headers: restHeaders(key) })
    const status = { hasKey: true, sso: nexusSsoAvailable, name: user.name, premium: user.is_premium }
    checked = { key, at: Date.now(), status }
    return status
  } catch (e) {
    const rejected = e instanceof SourceError && e.status === 401
    const status = { hasKey: true, sso: nexusSsoAvailable, error: rejected ? 'Nexus Mods rejected this API key.' : (e as Error).message }
    checked = rejected ? { key, at: Date.now(), status } : null
    return status
  }
}

interface V3Summary {
  game_scoped_id: string
  name: string
  summary?: string
  version?: string
  author?: { name?: string }
  thumbnail_url?: string
  endorsements?: number
  downloads?: number
  updated_at?: string
  adult?: boolean
}

function v3Summary(domain: string, m: V3Summary): ModSummary {
  return {
    source: 'nexus',
    id: m.game_scoped_id,
    name: m.name,
    author: m.author?.name ?? '',
    summary: m.summary ?? '',
    thumbnail: m.thumbnail_url,
    downloads: m.downloads,
    likes: m.endorsements,
    updated: m.updated_at,
    version: m.version,
    url: `https://www.nexusmods.com/${domain}/mods/${m.game_scoped_id}`,
    adult: m.adult,
  }
}

interface V3Mod {
  name: string
  summary?: string
  description?: string
  version?: string
  author?: string
  uploader?: { name?: string }
  adult_content?: boolean
  updated_at?: string
  stats?: { downloads?: number; endorsements?: number }
  primary_image?: { url?: string; thumbnail_url?: string }
  gallery_images?: Array<{ url?: string }>
}

/** A mod's page: GET /v3/games/{domain}/mods/{id}. */
async function v3Mod(domain: string, modId: string): Promise<V3Mod> {
  try {
    const r = await getJson<{ data: V3Mod }>(`${V3}/games/${encodeURIComponent(domain)}/mods/${encodeURIComponent(modId)}`, { headers: appHeaders() })
    return r.data
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) throw new SourceError('This mod is hidden or was removed.')
    if (e instanceof SourceError && (e.status === 451 || e.status === 403)) throw new SourceError('Nexus Mods only shows this adult mod to signed-in, age-verified accounts.')
    throw e
  }
}

/** Every game Nexus Mods has: the one file Nexus publishes for this (data.nexusmods.com),
 *  fetched at most weekly. Matching happens on the PC; nothing is crawled. */
async function allGames(): Promise<Array<{ id: number; name: string; domain_name: string; mods: number }>> {
  return cached('nexus-games-v2', 7 * 86_400_000, async () => {
    const list = await getJson<Array<{ id: number; name: string; domain_name: string; mods?: number }>>('https://data.nexusmods.com/file/nexus-data/games.json', { headers: appHeaders() }, 60_000)
    return list.map(({ id, name, domain_name, mods }) => ({ id, name, domain_name, mods: mods ?? 0 }))
  })
}

interface GqlRequirement { modId: string; modName: string; gameId: string; url?: string; notes?: string; externalRequirement?: boolean }

/** What a Nexus mod lists under Requirements: mods for the same game Himo can install; the rest are links. */
async function nexusRequirements(domain: string, modId: string): Promise<Requirement[]> {
  try {
    const data = await gql<{ legacyModsByDomain: { nodes: Array<{ modRequirements?: { nexusRequirements?: { nodes: GqlRequirement[] } } }> } }>(
      'query($ids: [CompositeDomainWithIdInput!]!){ legacyModsByDomain(ids: $ids){ nodes { modRequirements { nexusRequirements { nodes { modId modName gameId url notes externalRequirement } } } } } }',
      { ids: [{ gameDomain: domain, modId: Number(modId) }] },
    )
    const nodes = data.legacyModsByDomain.nodes[0]?.modRequirements?.nexusRequirements?.nodes ?? []
    const thisGame = await gameNumber(domain)
    const games = await allGames()
    return nodes.map((r): Requirement => {
      if (r.externalRequirement) return { name: r.modName, url: r.url || undefined, notes: r.notes || undefined }
      if (Number(r.gameId) === thisGame) return { name: r.modName, source: 'nexus', modId: String(r.modId), url: `https://www.nexusmods.com/${domain}/mods/${r.modId}`, notes: r.notes || undefined }
      const other = games.find((g) => g.id === Number(r.gameId))?.domain_name
      return { name: r.modName, url: other ? `https://www.nexusmods.com/${other}/mods/${r.modId}` : r.url || undefined, notes: r.notes || undefined }
    })
  } catch { return [] }
}

async function gameNumber(domain: string): Promise<number> {
  return cached(`nexus-game-${domain}`, 30 * 86_400_000, async () => {
    const data = await gql<{ game: { id: number } | null }>('query($d: String!){ game(domainName: $d){ id } }', { d: domain })
    if (!data.game) throw new SourceError(`Nexus Mods has no game "${domain}".`)
    return data.game.id
  })
}

function domainOf(game: Game): string {
  if (!game.links.nexus) throw new SourceError('Not linked to Nexus Mods.')
  return game.links.nexus
}

export const nexus: ModSource = {
  id: 'nexus',

  async findGames(steamName: string, query?: string): Promise<SiteGame[]> {
    const games = await allGames()
    return pick(query?.trim() || steamName, games.map((g) => ({ id: g.domain_name, name: g.name, mods: g.mods, url: `https://www.nexusmods.com/${g.domain_name}` })))
  },

  async match(game) {
    const [best] = await nexus.findGames!(game.name)
    return best && best.score >= AUTO_LINK ? { nexus: best.id } : {}
  },

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    if (!game.links.nexus) return { items: [], hasMore: false, unavailable: 'Not linked to Nexus Mods. Use Link sites on the game page.' }
    const domain = game.links.nexus
    const text = query.query?.trim() ?? ''
    const page = query.page ?? 0
    // Page numbers stop at 100 (2,400 mods), which is as far as anyone scrolls.
    if (page >= 100) return { items: [], hasMore: false }
    const body = {
      ...(text.replace(/\s/g, '').length >= 2 ? { query: text.slice(0, 100) } : {}),
      filters: { games: [domain], adult: adultOk(query) ? 'include' : 'exclude' },
      sort: { field: query.sort === 'updated' ? 'updated' : query.sort === 'new' ? 'new' : text ? 'endorsements' : 'downloads', direction: 'desc' },
      pagination: { type: 'page', page: page + 1, page_size: PAGE },
    }
    const r = await getJson<{ data: { mods: V3Summary[] }; meta: { total_count?: number } }>(`${V3}/mods/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...appHeaders() },
      body: JSON.stringify(body),
    })
    const total = r.meta.total_count ?? 0
    return { items: r.data.mods.map((m) => v3Summary(domain, m)), hasMore: (page + 1) * PAGE < total && page + 1 < 100 }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const domain = domainOf(game)
    const [mod, files, requirements] = await Promise.all([v3Mod(domain, modId), modFiles(domain, modId), nexusRequirements(domain, modId)])
    const images = [...new Set([mod.primary_image?.url, ...(mod.gallery_images ?? []).map((g) => g.url)].filter((u): u is string => !!u?.startsWith('https://')))]
    return {
      source: 'nexus',
      id: modId,
      name: mod.name,
      author: mod.author || mod.uploader?.name || '',
      summary: mod.summary ?? '',
      thumbnail: mod.primary_image?.thumbnail_url,
      downloads: mod.stats?.downloads,
      likes: mod.stats?.endorsements,
      updated: mod.updated_at,
      version: mod.version,
      url: `https://www.nexusmods.com/${domain}/mods/${modId}`,
      adult: mod.adult_content,
      description: mod.description ?? '',
      descriptionFormat: 'bbcode',
      images,
      files,
      requirements,
    }
  },

  async resolve(game: Game, modId: string, fileId?: string, extra: Record<string, string> = {}): Promise<ResolvedInstall> {
    const domain = domainOf(game)
    const files = await modFiles(domain, modId)
    const file = fileId ? files.find((f) => f.id === fileId) : pickFile(files.map((f) => ({ ...f, old: /^old/i.test(f.category ?? '') })), extra)
    if (!file) throw new SourceError('This mod has no files to download.')
    const key = nexusKey.get()
    if (!key) throw new SourceError('Connect Nexus Mods in Settings to download.')
    const query = extra.key && extra.expires ? `?key=${encodeURIComponent(extra.key)}&expires=${encodeURIComponent(extra.expires)}` : ''
    let links: Array<{ URI: string; name: string }>
    try {
      links = await getJson(`${REST}/games/${domain}/mods/${modId}/files/${file.id}/download_link.json${query}`, { headers: restHeaders(key) })
    } catch (e) {
      if (e instanceof SourceError && e.status === 403 && !query) {
        // Free accounts: the site's "Mod Manager Download" button sends an nxm:// link back.
        throw new NeedsBrowser(
          `https://www.nexusmods.com/${domain}/mods/${modId}?tab=files&file_id=${file.id}&nmm=1`,
          'Click “Slow download” on the Nexus page.',
          `nexus:${domain}:${modId}:${file.id}`,
        )
      }
      throw e
    }
    const first = links[0]
    if (!first) throw new SourceError('Nexus Mods gave no download link.')
    return {
      sourceId: modId,
      fileId: file.id,
      name: file.name,
      version: file.version,
      part: extra.separate || extra.part ? partKey(file.name) : undefined,
      file: chosenFile(files, file),
      url: `https://www.nexusmods.com/${domain}/mods/${modId}`,
      downloads: [{ host: 'direct', url: first.URI, size: file.size }],
      hints: {},
      requirements: await nexusRequirements(domain, modId),
    }
  },
}

interface GqlFile {
  fileId: number
  name: string
  version?: string
  category?: string
  sizeInBytes?: string
  description?: string
  date?: number
  primary?: number
}

const CATEGORY_ORDER = ['MAIN', 'UPDATE', 'OPTIONAL', 'MISCELLANEOUS', 'OLD_VERSION', 'ARCHIVED', 'DELETED']

async function modFiles(domain: string, modId: string): Promise<ModFile[]> {
  const gameId = await gameNumber(domain)
  const data = await gql<{ modFiles: GqlFile[] }>(
    'query($m: ID!, $g: ID!){ modFiles(modId: $m, gameId: $g){ fileId name version category sizeInBytes description date primary } }',
    { m: modId, g: String(gameId) },
  )
  return data.modFiles
    .filter((f) => f.category !== 'ARCHIVED' && f.category !== 'DELETED')
    .sort((a, b) => (b.primary ?? 0) - (a.primary ?? 0) || CATEGORY_ORDER.indexOf(a.category ?? '') - CATEGORY_ORDER.indexOf(b.category ?? '') || (b.date ?? 0) - (a.date ?? 0))
    .map((f) => ({
      id: String(f.fileId),
      name: f.name,
      version: f.version,
      size: f.sizeInBytes ? Number(f.sizeInBytes) : undefined,
      category: f.category ? f.category[0] + f.category.slice(1).toLowerCase().replace('_', ' ') : undefined,
      description: f.description,
      uploaded: f.date ? new Date(f.date * 1000).toISOString() : undefined,
    }))
}

/** The current version of each mod, asked for in one request ("<domain>:<mod id>" → version). */
export async function nexusModVersions(mods: Array<{ domain: string; modId: string }>): Promise<Map<string, string>> {
  const data = await gql<{ legacyModsByDomain: { nodes: Array<{ modId: number; version?: string; game?: { domainName: string } }> } }>(
    'query($ids: [CompositeDomainWithIdInput!]!){ legacyModsByDomain(ids: $ids){ nodes { modId version game { domainName } } } }',
    { ids: mods.map((m) => ({ gameDomain: m.domain, modId: Number(m.modId) })) },
  )
  return new Map(data.legacyModsByDomain.nodes.filter((n) => n.version).map((n) => [`${n.game?.domainName}:${n.modId}`, n.version!]))
}

/** nxm://<domain>/mods/<mod>/files/<file>?key=…&expires=…&user_id=… */
export function parseNxm(url: string): { domain: string; modId: string; fileId: string; key?: string; expires?: string } | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'nxm:') return null
  const m = /^\/mods\/(\d+)\/files\/(\d+)/.exec(u.pathname)
  if (!m) return null
  return {
    domain: u.hostname.toLowerCase(),
    modId: m[1]!,
    fileId: m[2]!,
    key: u.searchParams.get('key') ?? undefined,
    expires: u.searchParams.get('expires') ?? undefined,
  }
}
