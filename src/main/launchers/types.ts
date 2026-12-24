// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

export type Store = 'steam' | 'epic' | 'gog' | 'custom'

/** A game installed on this computer, from whichever launcher (or folder) it came from. */
export interface LocalGame {
  /** "<appid>" (Steam), "<appid>@<bottle>", "epic:<app>", "gog:<id>", "custom:<key>". */
  id: string
  store: Store
  name: string
  installPath: string
  /** Its Steam app id: its own for Steam games, the same game's on Steam for others (0 if none),
   *  which gives it Steam's artwork, Himo's catalog rules, Shiori patches and account sync. */
  appId: number
  buildId: string
  /** The Windows build runs (Windows itself, Proton, or a Wine bottle). */
  windowsBuild: boolean
  bottle?: string
  /** Steam games: the Steam install it's in (for Steam's artwork cache). */
  steamRoot?: string
  /** Steam games: the Steam library it's in (where Proton keeps the game's Windows folders). */
  library?: string
  /** Where Himo keeps the game's mods (state.json, mods/, backup/). */
  stagingRoot: string
  /** A link that starts the game in its launcher. */
  launch?: string
}

/** A game a launcher reports, before Himo gives it a Steam app id and a staging folder. */
export type FoundGame = Omit<LocalGame, 'appId' | 'stagingRoot'> & { appId?: number }
