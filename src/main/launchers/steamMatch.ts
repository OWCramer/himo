// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { AUTO_LINK, pick, searchTerms } from '../match'
import { cached, getJson } from '../sources/http'

/**
 * The Steam app id of a game from another launcher, when Steam sells the same game under the
 * same name (an Epic copy of Hades is Steam's 1145360). It gives the game Steam's artwork,
 * Himo's catalog rules, Shiori patches and account sync. 0 when there's no such game.
 */
export function steamAppIdFor(name: string): Promise<number> {
  return cached(`steam-appid-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`, 30 * 86_400_000, async () => {
    const found = new Map<number, { id: string; name: string }>()
    for (const term of searchTerms(name).slice(0, 3)) {
      const r = await getJson<{ items?: Array<{ id: number; name: string }> }>(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=english&cc=US`)
      for (const i of r.items ?? []) found.set(i.id, { id: String(i.id), name: i.name })
      if ([...found.values()].some((f) => (pick(name, [f])[0]?.score ?? 0) >= AUTO_LINK)) break
    }
    const [best] = pick(name, [...found.values()])
    return best && best.score >= AUTO_LINK ? Number(best.id) : 0
  }).catch(() => 0)
}
