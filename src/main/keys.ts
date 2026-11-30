// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { ServiceKey } from '@shared/types'
import { USER_AGENT } from './download/downloader'
import { secrets } from './store'

/**
 * The user's own keys for services that need one to read: a Steam Web API key (Steam Workshop
 * browsing) and a mod.io read-only key (mod.io/me/access). Encrypted on the PC, never synced,
 * and only ever sent to the service they're for.
 */
export const serviceKeys = {
  get(service: ServiceKey): string | undefined {
    return secrets.get(`${service}-key`)
  },

  async set(service: ServiceKey, key: string | null): Promise<boolean> {
    if (key) {
      const test = service === 'steam'
        ? `https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/?key=${encodeURIComponent(key)}&appid=440&numperpage=1`
        : `https://api.mod.io/v1/games?_limit=1&api_key=${encodeURIComponent(key)}`
      let status = 0
      try { status = (await fetch(test, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) })).status } catch {
        throw new Error(`Couldn’t reach ${service === 'steam' ? 'Steam' : 'mod.io'} to check the key.`)
      }
      if (status === 401 || status === 403) throw new Error(`${service === 'steam' ? 'Steam' : 'mod.io'} didn’t accept that key.`)
    }
    secrets.set(`${service}-key`, key)
    return !!key
  },
}
