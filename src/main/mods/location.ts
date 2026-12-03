// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { dirname, join, parse, resolve } from 'node:path'
import { devEnv, paths } from '../store'

/**
 * Where a Steam game's Himo folder (its mods, backups and downloads) lives. It has to be on the
 * game's drive (Himo hardlinks files into the game), and it's kept out of Steam's own folders,
 * which uninstalling Steam takes with it:
 *   Windows        <drive>:\Himo\<appid>, at the top of the game's drive (like Vortex)
 *   Linux, macOS   <library>/Himo/<appid>, beside the library's steamapps; for the library
 *                  that is Steam's own folder, Himo's data folder (usually the same drive)
 * Himo 0.1 kept it in <library>/steamapps/himo/<appid>; it's moved from there once.
 */
export function stagingRoot(game: { library: string; steamRoot?: string; appId: number; id: string }): string {
  const legacy = join(game.library, 'steamapps', 'himo', String(game.appId))
  const candidates = preferred(game)
  const found = candidates.find((c) => existsSync(c))
  if (found) return found
  // Nothing made yet: the folder is made when the game's first mod is staged, not when Himo
  // looks at the game (no Himo folder on every drive with a game on it).
  if (!existsSync(legacy)) return candidates[0]!
  for (const want of candidates) {
    try {
      mkdirSync(dirname(want), { recursive: true })
      if (existsSync(legacy)) {
        renameSync(legacy, want)
        try { if (readdirSync(dirname(legacy)).length === 0) rmdirSync(dirname(legacy)) } catch { /* others still there */ }
      }
      return want
    } catch {
      // Not allowed there, or another drive (a move would need a copy): try the next place.
    }
  }
  return legacy
}

function preferred(game: { library: string; steamRoot?: string; appId: number; id: string }): string[] {
  const sibling = join(game.library, 'Himo', String(game.appId))
  // A made-up library (tests, the smoke test) keeps everything inside it.
  if (devEnv('HIMO_STEAM_ROOT')) return [sibling]
  if (process.platform === 'win32') return [join(parse(resolve(game.library)).root, 'Himo', String(game.appId)), sibling]
  const isSteamsOwn = !!game.steamRoot && resolve(game.steamRoot) === resolve(game.library)
  return isSteamsOwn ? [join(paths.data, 'games', game.id.replace(/[^\w.-]+/g, '_'))] : [sibling]
}
