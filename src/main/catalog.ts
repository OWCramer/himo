// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { GameLinks, GameProfile } from '@shared/types'
import catalog from '../../data/games.json'

interface CatalogEntry extends GameProfile {
  name: string
  nexus?: string
  gamebanana?: number
  thunderstore?: string
  modworkshop?: number
  modio?: number
}

const games = catalog.games as Record<string, CatalogEntry>

/** The links and install rules Himo ships for a game, if it knows it. */
export function known(appId: number): { links: GameLinks; profile: GameProfile } | undefined {
  const entry = games[String(appId)]
  if (!entry) return undefined
  const { nexus, gamebanana, thunderstore, modworkshop, modio, modRoot, loader, note, modTypes } = entry
  return { links: { nexus, gamebanana, thunderstore, modworkshop, modio }, profile: { modRoot, loader, note, modTypes } }
}
