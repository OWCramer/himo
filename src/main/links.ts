// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { Game, ModTarget, RemoteSource } from '@shared/types'
import { serviceKeys } from './keys'
import { getJson } from './sources/http'

/**
 * Links to mods, opened inside Himo instead of the browser when Himo can show the mod: the link
 * is to a site Himo knows and a game installed here. Which game is read from the link (Nexus's
 * domain, a Thunderstore community) or asked of the site (a GameBanana or ModWorkshop mod's game,
 * a Workshop item's app). Anything else opens in the browser.
 */
export async function resolveModLink(url: string, games: Game[], prefer?: string): Promise<ModTarget | null> {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  const pick = (match: (g: Game) => boolean): Game | undefined => {
    const all = games.filter(match)
    return all.find((g) => g.id === prefer) ?? all.find((g) => !g.bottle) ?? all[0]
  }
  const target = (game: Game | undefined, source: RemoteSource, modId: string): ModTarget | null =>
    game ? { gameId: game.id, source, modId } : null

  try {
    if (host === 'nexusmods.com' || host === 'next.nexusmods.com') {
      const m = /^\/([\w-]+)\/mods\/(\d+)/.exec(u.pathname)
      return m ? target(pick((g) => g.links.nexus === m[1]!.toLowerCase()), 'nexus', m[2]!) : null
    }
    if (host === 'gamebanana.com') {
      const m = /^\/mods\/(\d+)/.exec(u.pathname)
      if (!m) return null
      const p = await getJson<{ _aGame?: { _idRow: number } }>(`https://gamebanana.com/apiv11/Mod/${m[1]}/ProfilePage`)
      return target(pick((g) => g.links.gamebanana === p._aGame?._idRow), 'gamebanana', m[1]!)
    }
    if (host === 'thunderstore.io') {
      const m = /^\/(?:c\/([\w-]+)\/)?p(?:ackage)?\/([^/]+)\/([^/]+)/.exec(u.pathname)
      if (!m) return null
      const modId = `${m[2]}-${m[3]}`
      if (m[1]) return target(pick((g) => g.links.thunderstore === m[1]), 'thunderstore', modId)
      // A link without its community: the package says where it's listed.
      const p = await getJson<{ community_listings?: Array<{ community: string }> }>(`https://thunderstore.io/api/experimental/package/${m[2]}/${m[3]}/`)
      const listed = (p.community_listings ?? []).map((l) => l.community)
      return target(pick((g) => !!g.links.thunderstore && listed.includes(g.links.thunderstore)), 'thunderstore', modId)
    }
    if (host === 'modworkshop.net') {
      const m = /^\/mod\/(\d+)/.exec(u.pathname)
      if (!m) return null
      const p = await getJson<{ game_id?: number }>(`https://api.modworkshop.net/mods/${m[1]}`)
      return target(pick((g) => g.links.modworkshop === p.game_id), 'modworkshop', m[1]!)
    }
    if (host === 'steamcommunity.com' && /^\/(sharedfiles|workshop)\/filedetails/.test(u.pathname)) {
      const id = u.searchParams.get('id')
      if (!id || !/^\d+$/.test(id)) return null
      const r = await fetch('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
        method: 'POST',
        body: new URLSearchParams({ itemcount: '1', 'publishedfileids[0]': id }),
        signal: AbortSignal.timeout(15_000),
      })
      const item = ((await r.json()) as { response?: { publishedfiledetails?: Array<{ consumer_app_id?: number }> } }).response?.publishedfiledetails?.[0]
      return target(pick((g) => g.appId === item?.consumer_app_id), 'workshop', id)
    }
    if (host === 'mod.io') {
      // mod.io's links name things (/g/<game>/m/<mod>); its API turns names into ids, with the key.
      const m = /^\/g\/([\w-]+)\/m\/([\w-]+)/.exec(u.pathname)
      const key = serviceKeys.get('modio')
      if (!m || !key) return null
      const q = (path: string) => getJson<{ data: Array<{ id: number }> }>(`https://api.mod.io/v1${path}${path.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`)
      const game = (await q(`/games?name_id=${encodeURIComponent(m[1]!)}`)).data[0]
      if (!game) return null
      const mod = (await q(`/games/${game.id}/mods?name_id=${encodeURIComponent(m[2]!)}`)).data[0]
      return mod ? target(pick((g) => g.links.modio === game.id), 'modio', String(mod.id)) : null
    }
  } catch {
    return null
  }
  return null
}
