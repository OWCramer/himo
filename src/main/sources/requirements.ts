// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { Requirement } from '@shared/types'

/** A requirement a site gives as a name and a link: a mod Himo can install when the link is to
 *  one on a site it knows; otherwise a page to open (or, for GitHub, a link Himo can install). */
export function requirementFromLink(name: string, url: string | undefined): Requirement {
  const link = url?.trim() || undefined
  const gb = link && /gamebanana\.com\/mods\/(\d+)/i.exec(link)
  if (gb) return { name, source: 'gamebanana', modId: gb[1], url: link }
  const nx = link && /nexusmods\.com\/[\w-]+\/mods\/(\d+)/i.exec(link)
  if (nx) return { name, source: 'nexus', modId: nx[1], url: link }
  // GameBanana's tools (model importers, loaders like 3DMigoto or EFMI) aren't mods it serves.
  if (link && /gamebanana\.com\/tools\/\d+/i.test(link)) return { name, url: link, notes: 'GameBanana tool' }
  return { name, url: link }
}
