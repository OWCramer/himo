// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { Game, ModTarget, RemoteSource } from '@shared/types'
import { getJson } from './sources/http'
import { sourceOn } from './store'

/**
 * Links to mods, opened inside Himo instead of the browser when Himo can show the mod: the link
 * is to a site Himo knows and a game installed here. Which game is read from the link (Nexus's
 * domain, a Thunderstore community) or asked of the site (a GameBanana mod's game). Anything else opens in the browser.
 */
export async function resolveModLink(url: string, games: Game[], prefer?: string): Promise<ModTarget | null> {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  const pick = (match: (g: Game) => boolean): Game | undefined => {
    const all = games.filter(match)
    return all.find((g) => g.id === prefer) ?? all.find((g) => !g.bottle) ?? all[0]
  }
  // A site the user turned off: its links open in the browser, not in Himo.
  const target = (game: Game | undefined, source: RemoteSource, modId: string): ModTarget | null =>
    game && sourceOn(source) ? { gameId: game.id, source, modId } : null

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
  } catch {
    return null
  }
  return null
}
