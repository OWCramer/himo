// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { USER_AGENT } from './download/downloader'
import { cached, getJson } from './sources/http'
import { paths, secrets, settings } from './store'
import { AUTO_LINK, pick } from './match'

/**
 * A game's artwork: the tall capsule (library grid), the wide header, and the hero banner.
 * From, in order:
 *   1. the user's own Steam artwork (Steam's "Set custom artwork": userdata/<id>/config/grid)
 *   2. Steam's cache on the PC (appcache/librarycache, newer Steams keep a folder per game)
 *   3. Steam's CDN, at each image's real path from Steam's store API (newer games keep their
 *      images in hashed folders, so the plain path is a 404)
 *   4. SteamGridDB, with the user's key, for games Steam has no artwork for (and, by name, for
 *      games Steam doesn't sell)
 * A picture the user chose for a game (Change artwork…) comes before all of these.
 * What comes from the web is kept on disk; what's found nowhere is asked for again in 3 days.
 */
export type ArtKind = 'capsule' | 'header' | 'hero'

const FILE: Record<ArtKind, string> = { capsule: 'library_600x900.jpg', header: 'header.jpg', hero: 'library_hero.jpg' }
const ASSET: Record<ArtKind, string> = { capsule: 'library_capsule', header: 'header', hero: 'library_hero' }
const GRID: Record<ArtKind, string[]> = { capsule: ['p.png', 'p.jpg'], header: ['.png', '.jpg'], hero: ['_hero.png', '_hero.jpg'] }
const MISSING_FOR = 3 * 86_400_000

const artDir = (): string => join(paths.cache, 'art')

/** A file on the PC with the image, or null. */
export async function findArt(kind: ArtKind, appId: number, steamRoots: string[]): Promise<string | null> {
  for (const root of steamRoots) {
    // 1. Custom artwork the user set in Steam (any Steam account on the PC).
    for (const user of dirs(join(root, 'userdata'))) {
      for (const suffix of GRID[kind]) {
        const file = join(root, 'userdata', user, 'config', 'grid', `${appId}${suffix}`)
        if (existsSync(file)) return file
      }
    }
    // 2. Steam's own cache: <appid>/<file>, <appid>/<hash>/<file>, or the old <appid>_<file>.
    const cache = join(root, 'appcache', 'librarycache')
    const own = join(cache, String(appId))
    for (const file of [join(own, FILE[kind]), ...dirs(own).map((d) => join(own, d, FILE[kind])), join(cache, `${appId}_${FILE[kind]}`)]) {
      if (existsSync(file)) return file
    }
  }
  // 3 and 4, downloaded before.
  const saved = join(artDir(), `${appId}-${kind}`)
  if (existsSync(saved)) return saved
  const missing = saved + '.missing'
  if (existsSync(missing) && Date.now() - statSync(missing).mtimeMs < MISSING_FOR) return null
  const bytes = (await fromSteam(kind, appId)) ?? (await fromSteamGridDb(kind, `steam/${appId}`))
  mkdirSync(artDir(), { recursive: true })
  if (!bytes) { writeFileSync(missing, ''); return null }
  writeFileSync(saved, bytes)
  rmSync(missing, { force: true })
  return saved
}

/** What the image is, from its first bytes (files are saved without an extension). */
export function imageType(file: string): string {
  const head = readFileSync(file).subarray(0, 12)
  if (head[0] === 0x89 && head[1] === 0x50) return 'image/png'
  if (head.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  return 'image/jpeg'
}

async function download(url: string): Promise<Buffer | null> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) })
    if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) return null
    return Buffer.from(await r.arrayBuffer())
  } catch { return null }
}

// Steam's store API, a batch of games at a time.

type Assets = Record<string, string> & { asset_url_format?: string }

let batch: Map<number, Array<(a: Assets | null) => void>> | null = null

/** Steam's image paths for a game, asked for along with any others requested in the same moment. */
function storeAssets(appId: number): Promise<Assets | null> {
  return cached(`steam-assets-${appId}`, 7 * 86_400_000, () => new Promise<Assets | null>((resolve) => {
    if (!batch) {
      batch = new Map()
      setTimeout(() => void flush(), 50)
    }
    batch.get(appId)?.push(resolve) ?? batch.set(appId, [resolve])
  })).catch(() => null)
}

async function flush(): Promise<void> {
  const waiting = batch!
  batch = null
  const ids = [...waiting.keys()]
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50)
    const input = { ids: chunk.map((appid) => ({ appid })), context: { language: 'english', country_code: 'US' }, data_request: { include_assets: true } }
    let items: Array<{ appid?: number; id?: number; assets?: Assets }> = []
    try {
      const r = await getJson<{ response: { store_items?: typeof items } }>(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`)
      items = r.response.store_items ?? []
    } catch { /* each game falls through to the plain path */ }
    for (const id of chunk) {
      const assets = items.find((x) => (x.appid ?? x.id) === id)?.assets ?? null
      for (const resolve of waiting.get(id) ?? []) resolve(assets)
    }
  }
}

async function fromSteam(kind: ArtKind, appId: number): Promise<Buffer | null> {
  const base = 'https://shared.steamstatic.com/store_item_assets/'
  const assets = await storeAssets(appId)
  const name = assets?.[ASSET[kind]]
  if (assets?.asset_url_format && name) {
    const real = await download(base + assets.asset_url_format.replace('${FILENAME}', name))
    if (real) return real
  }
  return download(`${base}steam/apps/${appId}/${FILE[kind]}`)
}

// SteamGridDB

const SGDB = 'https://www.steamgriddb.com/api/v2'

export const steamGridDbKey = {
  get: () => secrets.get('steamgriddb-key'),
  async set(key: string | null): Promise<boolean> {
    if (key) {
      const r = await fetch(`${SGDB}/grids/steam/570?dimensions=600x900`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) })
      if (r.status === 401 || r.status === 403) throw new Error('SteamGridDB didn’t accept that API key.')
    }
    secrets.set('steamgriddb-key', key)
    // Games that had no artwork get another look.
    for (const f of dirs(artDir(), true)) if (f.endsWith('.missing')) rmSync(join(artDir(), f), { force: true })
    return !!key
  },
}

/** `game` is "steam/<appid>" or "game/<SteamGridDB id>". */
async function fromSteamGridDb(kind: ArtKind, game: string): Promise<Buffer | null> {
  const key = steamGridDbKey.get()
  if (!key) return null
  const path = kind === 'hero' ? `heroes/${game}` : kind === 'capsule' ? `grids/${game}?dimensions=600x900` : `grids/${game}?dimensions=460x215,920x430`
  try {
    const r = await getJson<{ success: boolean; data?: Array<{ url: string; nsfw?: boolean }> }>(`${SGDB}/${path}`, { headers: { Authorization: `Bearer ${key}` } })
    const pick = r.data?.find((x) => !x.nsfw)
    return pick ? download(pick.url) : null
  } catch { return null }
}

/** Artwork for a game Steam doesn't sell: SteamGridDB's, found by the game's name. */
export async function findArtByName(kind: ArtKind, name: string): Promise<string | null> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)
  const saved = join(artDir(), `name-${slug}-${kind}`)
  if (existsSync(saved)) return saved
  const missing = saved + '.missing'
  if (existsSync(missing) && Date.now() - statSync(missing).mtimeMs < MISSING_FOR) return null
  const key = steamGridDbKey.get()
  let bytes: Buffer | null = null
  if (key) {
    try {
      const r = await getJson<{ data?: Array<{ id: number; name: string }> }>(`${SGDB}/search/autocomplete/${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${key}` } })
      const [best] = pick(name, (r.data ?? []).map((g) => ({ id: g.id, name: g.name })))
      if (best && best.score >= AUTO_LINK) bytes = await fromSteamGridDb(kind, `game/${best.id}`)
    } catch { /* nothing this time */ }
  }
  mkdirSync(artDir(), { recursive: true })
  if (!bytes) { writeFileSync(missing, ''); return null }
  writeFileSync(saved, bytes)
  return saved
}

export interface ArtChoice { id: number; url: string; thumb: string; author?: string }

/** SteamGridDB's pictures of one kind for a game (by its Steam app id, or else its name), for
 *  the user to pick from. Needs the user's SteamGridDB key. */
export async function steamGridDbChoices(kind: ArtKind, appId: number, name: string): Promise<ArtChoice[]> {
  const key = steamGridDbKey.get()
  if (!key) throw new Error('Add a SteamGridDB API key in Settings to pick artwork from it.')
  const headers = { Authorization: `Bearer ${key}` }
  let game = appId ? `steam/${appId}` : ''
  if (!game) {
    const r = await getJson<{ data?: Array<{ id: number; name: string }> }>(`${SGDB}/search/autocomplete/${encodeURIComponent(name)}`, { headers })
    const [best] = pick(name, (r.data ?? []).map((g) => ({ id: g.id, name: g.name })))
    if (!best || best.score < 0.5) return []
    game = `game/${best.id}`
  }
  // SteamGridDB leaves out 18+ pictures unless it's asked for them too.
  const adult = settings().showAdult
  const path = `${kind === 'hero' ? `heroes/${game}?` : `grids/${game}?dimensions=${kind === 'capsule' ? '600x900' : '460x215,920x430'}&`}nsfw=${adult ? 'any' : 'false'}`
  try {
    const r = await getJson<{ data?: Array<{ id: number; url: string; thumb: string; nsfw?: boolean; author?: { name?: string } }> }>(`${SGDB}/${path}`, { headers })
    return (r.data ?? [])
      .filter((x) => adult || !x.nsfw)
      .filter((x) => isSgdbImage(x.url) && isSgdbImage(x.thumb))
      .slice(0, 60)
      .map((x) => ({ id: x.id, url: x.url, thumb: x.thumb, author: x.author?.name }))
  } catch (e) {
    // A game SteamGridDB doesn't have answers 404.
    if ((e as { status?: number }).status === 404) return []
    throw e
  }
}

/** SteamGridDB's own image servers, the only place Himo downloads a picked picture from. */
export function isSgdbImage(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (u.hostname === 'steamgriddb.com' || u.hostname.endsWith('.steamgriddb.com'))
  } catch { return false }
}

/** Saves a picture picked from SteamGridDB as the game's own (as Change artwork… does a file). */
export async function saveSteamGridDbArt(gameId: string, kind: ArtKind, url: string): Promise<void> {
  if (!(kind in FILE)) throw new Error('Unknown artwork.')
  if (!isSgdbImage(url)) throw new Error('That picture isn’t from SteamGridDB.')
  const bytes = await download(url)
  if (!bytes) throw new Error('SteamGridDB didn’t send the picture. Try another.')
  if (bytes.length > 25 << 20) throw new Error('That picture is too big.')
  const target = customArtPath(gameId, kind)
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, bytes)
}

/** A picture the user chose for a game, which comes before any other artwork. */
export function customArtPath(gameId: string, kind: ArtKind): string {
  return join(artDir(), 'custom', `${gameId.replace(/[^\w.@-]+/g, '_')}-${kind}`)
}

function dirs(path: string, files = false): string[] {
  try { return readdirSync(path, { withFileTypes: true }).filter((d) => (files ? d.isFile() : d.isDirectory())).map((d) => d.name) } catch { return [] }
}
