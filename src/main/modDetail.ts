// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { SOURCE_NAMES, type ModDetail, type RemoteSource } from '@shared/types'
import * as games from './games'
import { SOURCES } from './jobs'
import { resolveModLink } from './links'
import { loaderNamed, loaderRequirement, withStatus } from './loaders'
import { isReloadedII, knownPage } from './mods/reloaded'
import { sourceOn } from './store'

/** A mod site the user turned off: not shown, not asked, nothing installed from it. */
export function siteOn(source: string): void {
  if (!sourceOn(source)) throw new Error(`${SOURCE_NAMES[source as keyof typeof SOURCE_NAMES] ?? source} is turned off. Turn it on in Settings → Mod sites to use it.`)
}

/** A mod's page, with what it needs and whether that's here. */
export async function modDetail(id: string, source: RemoteSource, modId: string): Promise<ModDetail> {
  siteOn(source)
  const detail = await SOURCES[source].detail(games.toGame(id), modId)
  const here = games.detail(id)
  // A loader named as a plain requirement ("BepInEx", from another site) becomes one Himo
  // installs; for Unity games whose mods list nothing, the loader the page names.
  // A GameBanana mod named as a requirement may be for another game: then it's a link (opened in
  // its own game, or the browser), never something to install into this one.
  const own = await Promise.all(detail.requirements.map(async (r) => {
    if (r.source !== 'gamebanana' || !r.modId || !r.url) return r
    const target = await resolveModLink(r.url, games.games(), id).catch(() => null)
    return target?.gameId === id ? r : { name: r.name, url: r.url, notes: r.notes }
  }))
  let requirements = own.map((r) => {
    r = knownPage(r, games.toGame(id).links.nexus || undefined)
    const named = r.source || r.loader ? null : isReloadedII(r) ? 'reloaded' : loaderNamed(`${r.name} ${r.url ?? ''}`, here.engine)
    return named ? { ...r, ...loaderRequirement(named), notes: r.notes } : r
  })
  // The same loader listed twice (by the author and again by another name) is one requirement.
  requirements = requirements.filter((r, i) => !r.loader || requirements.findIndex((q) => q.loader === r.loader) === i)
  const named = source === 'thunderstore' ? null : loaderNamed(`${detail.summary}\n${detail.description}`, here.engine)
  if (named && !requirements.some((r) => r.loader || r.source === 'thunderstore')) requirements = [loaderRequirement(named), ...requirements]
  return { ...detail, requirements: withStatus(requirements, here.mods, here.engine) }
}
