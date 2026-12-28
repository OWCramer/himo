// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { cached } from './sources/http'
import { devEnv } from './store'

/** A game's newest main version (the 2 of 2.1.1), and when its news first named one of it. */
export interface MainVersion { main: number; named: string; since: string }

/**
 * When a game last got a new main version, from the titles of its news on Steam ("Ver. 2.0.3 Update
 * Information"). Undefined for most games: only where the news has both the version before and the new one, so
 * the date is that of the change and not of the oldest news.
 */
export function mainVersion(news: Array<{ title: string; date: number }>): MainVersion | undefined {
  const found = [...news].sort((a, b) => a.date - b.date).flatMap(({ title, date }) => {
    const m = /\b(?:ver(?:sion)?\.?|patch|update|hotfix)\s*v?(\d{1,2})\.(\d{1,3}(?:\.\d+)*)|\bv(\d{1,2})\.(\d{1,3}(?:\.\d+)*)/i.exec(title)
    return m ? [{ main: Number(m[1] ?? m[3]), named: `${m[1] ?? m[3]}.${m[2] ?? m[4]}`, date }] : []
  })
  const main = Math.max(0, ...found.map((f) => f.main))
  const first = found.find((f) => f.main === main)
  // The version before it: one lower, and named earlier.
  if (main < 2 || !first || !found.some((f) => f.main === main - 1 && f.date < first.date)) return undefined
  return { main, named: first.named, since: new Date(first.date * 1000).toISOString() }
}

export async function mainVersionOf(appId: number): Promise<MainVersion | undefined> {
  if (appId <= 0 || devEnv('HIMO_STEAM_ROOT')) return undefined
  try {
    const { news } = await cached(`steam-news-${appId}`, 86_400_000, async () => {
      const r = await fetch(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appId}&count=200&maxlength=1&feeds=steam_community_announcements`, { signal: AbortSignal.timeout(8000) })
      if (!r.ok) throw new Error(`Steam: ${r.status}`)
      const { appnews } = (await r.json()) as { appnews?: { newsitems?: Array<{ title?: string; date?: number }> } }
      return { news: (appnews?.newsitems ?? []).map((n) => ({ title: String(n.title ?? '').slice(0, 200), date: Number(n.date) || 0 })) }
    })
    return mainVersion(news)
  } catch { return undefined }
}

/** What to say about a file from before the game's main version. A month's room: the news can name a version
 *  only some weeks after it came out, and mods for it come at once. */
export function fromBefore(uploaded: string | undefined, v: MainVersion | undefined): string | undefined {
  const at = Date.parse(uploaded ?? '')
  if (!v || !at || at >= Date.parse(v.since) - 30 * 86_400_000) return undefined
  return `Uploaded ${new Date(at).toISOString().slice(0, 10)}, before the game’s version ${v.main} (its news first names ${v.named} on ${v.since.slice(0, 10)}), so it may not work any more. See whether its page says it does.`
}
