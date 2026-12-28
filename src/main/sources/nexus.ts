// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModFile, ModSummary, NexusStatus, Requirement, SiteGame } from '@shared/types'
import { AUTO_LINK, pick } from '../match'
import { adultOk, secrets, settings } from '../store'
import { cached, getJson, SourceError } from './http'
import { chosenFile, olderThan, pickFile, type PageFile } from './files'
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
  const ask = async (headers: Record<string, string>): Promise<V3Mod> =>
    (await getJson<{ data: V3Mod }>(`${V3}/games/${encodeURIComponent(domain)}/mods/${encodeURIComponent(modId)}`, { headers })).data
  try {
    return await ask(appHeaders()).catch((e: unknown) => {
      // Some adult mods are only for signed-in, age-verified accounts: asked again as the user's.
      const key = nexusKey.get()
      if (key && e instanceof SourceError && (e.status === 451 || (e.status === 403 && !/hidden/i.test(e.detail ?? '')))) return ask(restHeaders(key))
      throw e
    })
  } catch (e) {
    if (!(e instanceof SourceError)) throw e
    if (e.status === 404) throw new SourceError('This mod is hidden or was removed.')
    // Also a mod whose author hid it for now, adult or not: Nexus says which.
    if (e.status === 403 && /hidden/i.test(e.detail ?? '')) throw new SourceError('The author has hidden this mod on Nexus Mods, so nobody can open or download it for now.')
    if (e.status === 451) throw new SourceError('Nexus Mods only shows this adult mod to accounts whose age it has checked. Verify your age in your account’s settings on nexusmods.com, and connect that account in Himo’s Settings.')
    if (e.status === 403) throw new SourceError(`Nexus Mods won’t show this mod to your account${e.detail ? ` (it says: ${e.detail.slice(0, 200)})` : ''}. If it’s an adult mod, check that adult content is on in your account’s content settings on nexusmods.com.`)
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

/** A mod's name and summary (the page's API leaves the summary out), and what it lists under Requirements:
 *  mods for the same game Himo can install; the rest are links. */
async function modInfo(domain: string, modId: string): Promise<{ name?: string; summary?: string; requirements: Requirement[] }> {
  try {
    const data = await gql<{ legacyModsByDomain: { nodes: Array<{ name?: string; summary?: string; modRequirements?: { nexusRequirements?: { nodes: GqlRequirement[] } } }> } }>(
      'query($ids: [CompositeDomainWithIdInput!]!){ legacyModsByDomain(ids: $ids){ nodes { name summary modRequirements { nexusRequirements { nodes { modId modName gameId url notes externalRequirement } } } } } }',
      { ids: [{ gameDomain: domain, modId: Number(modId) }] },
    )
    const mod = data.legacyModsByDomain.nodes[0]
    const nodes = mod?.modRequirements?.nexusRequirements?.nodes ?? []
    const thisGame = await gameNumber(domain).catch(() => undefined)
    const games = await allGames().catch(() => []) // only names the game of a mod for another one
    const requirements = nodes.map((r): Requirement => {
      if (r.externalRequirement) return { name: r.modName, url: r.url || undefined, notes: r.notes || undefined }
      if (Number(r.gameId) === thisGame) return { name: r.modName, source: 'nexus', modId: String(r.modId), url: `https://www.nexusmods.com/${domain}/mods/${r.modId}`, notes: r.notes || undefined }
      const other = games.find((g) => g.id === Number(r.gameId))?.domain_name
      return { name: r.modName, url: other ? `https://www.nexusmods.com/${other}/mods/${r.modId}` : r.url || undefined, notes: r.notes || undefined }
    })
    return { name: mod?.name, summary: mod?.summary, requirements }
  } catch { return { requirements: [] } }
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
    // Published in the last so many days, the most downloaded first.
    const since = query.sort === 'trending' ? new Date(Date.now() - Math.min(Math.max(query.days ?? 90, 1), 3650) * 86_400_000) : undefined
    if (query.category?.trim()) return byCategory(domain, query.category.trim(), text, query, page, since)
    const body = {
      ...(text.replace(/\s/g, '').length >= 2 ? { query: text.slice(0, 100) } : {}),
      filters: { games: [domain], adult: adultOk(query) ? 'include' : 'exclude', ...(since ? { created_at: { gte: since.toISOString() } } : {}) },
      sort: { field: query.sort === 'updated' ? 'updated' : query.sort === 'new' ? 'new' : text && !since ? 'endorsements' : 'downloads', direction: 'desc' },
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
    const [mod, all, info] = await Promise.all([v3Mod(domain, modId), modFiles(domain, modId), modInfo(domain, modId)])
    const images = [...new Set([mod.primary_image?.url, ...(mod.gallery_images ?? []).map((g) => g.url)].filter((u): u is string => !!u?.startsWith('https://')))]
    return {
      source: 'nexus',
      id: modId,
      name: mod.name,
      author: mod.author || mod.uploader?.name || '',
      summary: mod.summary || info.summary || '',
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
      files: all.filter((f) => !f.gone).map((f): ModFile => ({ id: f.id, name: f.name, version: f.version, size: f.size, category: f.category, description: f.description, uploaded: f.uploaded, older: olderThan(all, f), changes: f.changes })),
      requirements: info.requirements,
      changelog: changelogOf(all),
    }
  },

  contents: async (game, modId) => modContents(await gameNumber(domainOf(game)), modId),

  async resolve(game: Game, modId: string, fileId?: string, extra: Record<string, string> = {}): Promise<ResolvedInstall> {
    const domain = domainOf(game)
    const [files, info] = await Promise.all([modFiles(domain, modId), modInfo(domain, modId)])
    const file = fileId ? files.find((f) => f.id === fileId) : pickFile(files, extra)
    if (!file) throw new SourceError(fileId ? 'That file isn’t on the mod’s page any more. Open the page and pick another.' : 'This mod has no files to download.')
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
      older: olderThan(files, file),
      name: file.name,
      modName: info.name,
      fileName: file.name,
      version: file.version,
      part: extra.separate || extra.part ? partKey(file.name) : undefined,
      file: chosenFile(files, file),
      url: `https://www.nexusmods.com/${domain}/mods/${modId}`,
      downloads: [{ host: 'direct', url: first.URI, size: file.size }],
      hints: {},
      requirements: info.requirements,
    }
  },
}

interface GqlFile {
  fileId: number
  name: string
  version?: string
  category?: string
  /** In KB. Newer uploads only have this one right (their sizeInBytes is 0). */
  size?: number
  sizeInBytes?: string
  /** Shared by the files the author linked as versions of one another. */
  groupId?: number
  changelogText?: string[]
  description?: string
  date?: number
  primary?: number
}

const CATEGORY_ORDER = ['MAIN', 'UPDATE', 'OPTIONAL', 'MISCELLANEOUS', 'OLD_VERSION', 'ARCHIVED', 'DELETED']

const FILE_FIELDS = 'fileId name version category size sizeInBytes description date primary groupId changelogText'

/** A file of a mod as Himo uses it: old and archived ones too, to know which came before which. */
interface NexusFile extends PageFile, Omit<ModFile, 'older'> {
  /** Taken down by its author: not offered, but it may be the one the user has. */
  gone?: boolean
}

function toFiles(files: GqlFile[]): NexusFile[] {
  const gone = (f: GqlFile): boolean => f.category === 'ARCHIVED' || f.category === 'DELETED'
  return files
    .sort((a, b) => Number(gone(a)) - Number(gone(b)) || (b.primary ?? 0) - (a.primary ?? 0) || CATEGORY_ORDER.indexOf(a.category ?? '') - CATEGORY_ORDER.indexOf(b.category ?? '') || (b.date ?? 0) - (a.date ?? 0))
    .map((f) => ({
      id: String(f.fileId),
      name: f.name,
      version: f.version,
      size: Number(f.sizeInBytes) || (f.size ? f.size * 1024 : undefined),
      category: f.category ? f.category[0] + f.category.slice(1).toLowerCase().replace('_', ' ') : undefined,
      description: f.description,
      uploaded: f.date ? new Date(f.date * 1000).toISOString() : undefined,
      at: f.date,
      group: f.groupId ? String(f.groupId) : undefined,
      old: gone(f) || f.category === 'OLD_VERSION',
      gone: gone(f),
      changes: f.changelogText?.length ? f.changelogText : undefined,
    }))
}

async function modFiles(domain: string, modId: string): Promise<NexusFile[]> {
  const gameId = await gameNumber(domain)
  const data = await gql<{ modFiles: GqlFile[] }>(`query($m: ID!, $g: ID!){ modFiles(modId: $m, gameId: $g){ ${FILE_FIELDS} } }`, { m: modId, g: String(gameId) })
  return toFiles(data.modFiles)
}

/** What the authors wrote with each file, by version, newest first. */
function changelogOf(files: NexusFile[]): ModDetail['changelog'] {
  const seen = new Set<string>()
  const out = [...files].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).flatMap((f) => {
    const id = `${f.version}|${f.changes?.join()}`
    if (!f.changes || seen.has(id)) return []
    seen.add(id)
    return [{ version: f.version, date: f.uploaded, changes: f.changes }]
  })
  return out.length ? out : undefined
}

/** The names and files of several mods of a game, asked for together. A mod Nexus can't show is left out. */
export async function nexusPages(domain: string, modIds: string[]): Promise<Map<string, { name?: string; files: Array<PageFile & { version?: string }> }>> {
  const ids = [...new Set(modIds)].filter((id) => /^\d+$/.test(id))
  const gameId = await gameNumber(domain)
  const data = await gql<Record<string, GqlFile[]> & { names?: { nodes: Array<{ modId: number; name?: string }> } }>(
    `query($ids: [CompositeDomainWithIdInput!]!){ names: legacyModsByDomain(ids: $ids){ nodes { modId name } } ${ids.map((id) => `m${id}: modFiles(modId: ${id}, gameId: ${gameId}){ ${FILE_FIELDS} }`).join(' ')} }`,
    { ids: ids.map((id) => ({ gameDomain: domain, modId: Number(id) })) },
  )
  return new Map(ids.map((id) => [id, { name: data.names?.nodes.find((n) => String(n.modId) === id)?.name, files: toFiles((data[`m${id}`] as GqlFile[] | undefined) ?? []) }]))
}

/** The paths inside each of a mod's files, as Nexus lists them, 500 at a time (none for a mod with very many). */
async function modContents(gameId: number, modId: string): Promise<Record<string, string[]>> {
  const page = 500
  const get = async (offset: number) => (await gql<{ modFileContents: { totalCount: number; nodes: Array<{ fileId: number; filePath: string }> } }>(
    'query($f: ModFileContentSearchFilter, $n: Int, $o: Int){ modFileContents(filter: $f, count: $n, offset: $o){ totalCount nodes { fileId filePath } } }',
    { f: { modId: [{ value: Number(modId), op: 'EQUALS' }], gameId: [{ value: gameId, op: 'EQUALS' }] }, n: page, o: offset },
  )).modFileContents
  const first = await get(0)
  if (first.totalCount > page * 12) return {}
  const rest = await Promise.all(Array.from({ length: Math.max(0, Math.ceil(first.totalCount / page) - 1) }, (_, i) => get((i + 1) * page)))
  const out: Record<string, Set<string>> = {}
  for (const n of [first, ...rest].flatMap((p) => p.nodes)) (out[String(n.fileId)] ??= new Set()).add(n.filePath.replaceAll('\\', '/'))
  return Object.fromEntries(Object.entries(out).map(([id, paths]) => [id, [...paths]]))
}

/** A game's categories and how many mods each has. */
async function categories(domain: string): Promise<string[]> {
  return cached(`nexus-categories-${domain}`, 86_400_000, async () => {
    const data = await gql<{ mods: { facetsData: { categoryName?: Record<string, number> } } }>(
      'query($f: ModsFilter, $c: ModsFacet){ mods(filter: $f, facets: $c, count: 1){ facetsData } }',
      { f: { gameDomainName: [{ value: domain, op: 'EQUALS' }] }, c: { categoryName: [] } },
    )
    return Object.keys(data.mods.facetsData.categoryName ?? {})
  })
}

interface GqlMod { modId: number; name: string; summary?: string; downloads?: number; endorsements?: number; updatedAt?: string; version?: string; author?: string; adultContent?: boolean; thumbnailUrl?: string }

/** One category's mods. The documented search (v3) can't filter by category, so this asks GraphQL. */
async function byCategory(domain: string, wanted: string, text: string, query: BrowseQuery, page: number, since?: Date): Promise<BrowseResult> {
  const all = await categories(domain)
  const category = all.find((c) => c.toLowerCase() === wanted.toLowerCase())
  if (!category) throw new SourceError(`Nexus Mods has no category “${wanted.slice(0, 60)}” for this game. It has: ${all.join(', ')}.`)
  // Each word somewhere in the name, as the ordinary search does; only what a name is made of.
  const words = text.replace(/[^\p{L}\p{N}'’ -]+/gu, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, 10)
  const filter = {
    op: 'AND',
    gameDomainName: [{ value: domain, op: 'EQUALS' }],
    categoryName: [{ value: category, op: 'EQUALS' }],
    ...(adultOk(query) ? {} : { adultContent: [{ value: false, op: 'EQUALS' }] }),
    ...(since ? { createdAt: [{ value: String(Math.floor(since.getTime() / 1000)), op: 'GT' }] } : {}),
    ...(words.length ? { filter: words.map((w) => ({ name: [{ value: w, op: 'WILDCARD' }] })) } : {}),
  }
  const by = query.sort === 'updated' ? 'updatedAt' : query.sort === 'new' ? 'createdAt' : text && !since ? 'endorsements' : 'downloads'
  const data = await gql<{ mods: { totalCount: number; nodes: GqlMod[] } }>(
    'query($f: ModsFilter, $s: [ModsSort!], $o: Int, $n: Int){ mods(filter: $f, sort: $s, offset: $o, count: $n){ totalCount nodes { modId name summary downloads endorsements updatedAt version author adultContent thumbnailUrl } } }',
    { f: filter, s: [{ [by]: { direction: 'DESC' } }], o: page * PAGE, n: PAGE },
  )
  return {
    items: data.mods.nodes.map((m) => ({
      source: 'nexus', id: String(m.modId), name: m.name, author: m.author ?? '', summary: m.summary ?? '', thumbnail: m.thumbnailUrl, downloads: m.downloads, likes: m.endorsements,
      updated: m.updatedAt, version: m.version, url: `https://www.nexusmods.com/${domain}/mods/${m.modId}`, adult: m.adultContent,
    })),
    hasMore: (page + 1) * PAGE < data.mods.totalCount && page + 1 < 100,
  }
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
