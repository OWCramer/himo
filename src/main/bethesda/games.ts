// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { atLeast } from '../mods/fomod'
import { resolveCaseInsensitive } from '../mods/layout'

/**
 * Bethesda's games (Creation Engine and its Gamebryo predecessors). Their mods are plugins
 * (.esp/.esm/.esl), which the game loads only when listed in its plugins.txt, in the order listed;
 * archives (.ba2, .bsa) named after a plugin load with it; loose files in Data/ override the
 * game's archives (in Fallout 4 and Starfield, only with two lines in the game's custom .ini).
 */
export interface BethesdaGame {
  name: string
  appIds: number[]
  /** The game's own master file, in Data/ (how a game Himo doesn't know by app id is recognised). */
  master: string
  /** The executable that tells two games with one master apart (Fallout 4 and Fallout 4 VR). */
  exe: string
  /** Its folder under the user's AppData/Local, where plugins.txt is. */
  localDir: string
  /** plugins.txt marks the plugins that are on with a * (and lists the off ones too); older games
   *  list only the ones that are on. */
  stars: boolean
  /** The custom .ini (under Documents/My Games) loose files need, for the games that need it. */
  looseIni?: { dir: string; file: string }
  /** Its script extender: the loader that starts the game with it, and where its plugins go. */
  extender?: { name: string; loader: string; plugins: string; url: string }
  /** The extender's id on Nexus Mods, for games whose files there say which game version each is for. */
  extenderMod?: string
  /** Address Library, which .dll mods find their way around the game with: its id on Nexus Mods,
   *  and how its files' names start. */
  library?: { mod: string; file: (version: string) => string }
  /** Plugins the game loads by itself, listed or not. */
  dlc?: string[]
  /** Its list of Creation Club plugins, which it loads as well. */
  creations?: string
  /** The program Steam starts. */
  launcher?: string
}

export const BETHESDA_GAMES: BethesdaGame[] = [
  { name: 'Fallout 4', appIds: [377160], master: 'Fallout4.esm', exe: 'Fallout4.exe', localDir: 'Fallout4', stars: true, looseIni: { dir: 'Fallout4', file: 'Fallout4Custom.ini' }, extender: { name: 'F4SE', loader: 'f4se_loader.exe', plugins: 'Data/F4SE/Plugins', url: 'https://www.nexusmods.com/fallout4/mods/42147' }, extenderMod: '42147', library: { mod: '47327', file: () => 'version' }, dlc: ['DLCRobot.esm', 'DLCworkshop01.esm', 'DLCCoast.esm', 'DLCworkshop02.esm', 'DLCworkshop03.esm', 'DLCNukaWorld.esm', 'DLCUltraHighResolution.esm'], creations: 'Fallout4.ccc', launcher: 'Fallout4Launcher.exe' },
  { name: 'Fallout 4 VR', appIds: [611660], master: 'Fallout4.esm', exe: 'Fallout4VR.exe', localDir: 'Fallout4VR', stars: true, looseIni: { dir: 'Fallout4VR', file: 'Fallout4Custom.ini' }, extender: { name: 'F4SEVR', loader: 'f4sevr_loader.exe', plugins: 'Data/F4SE/Plugins', url: 'https://www.nexusmods.com/fallout4/mods/42159' }, dlc: ['Fallout4_VR.esm', 'DLCRobot.esm', 'DLCworkshop01.esm', 'DLCCoast.esm', 'DLCworkshop02.esm', 'DLCworkshop03.esm', 'DLCNukaWorld.esm'] },
  { name: 'Skyrim Special Edition', appIds: [489830], master: 'Skyrim.esm', exe: 'SkyrimSE.exe', localDir: 'Skyrim Special Edition', stars: true, extender: { name: 'SKSE64', loader: 'skse64_loader.exe', plugins: 'Data/SKSE/Plugins', url: 'https://www.nexusmods.com/skyrimspecialedition/mods/30379' }, extenderMod: '30379', library: { mod: '32444', file: (v) => (atLeast(v, '1.6') ? 'versionlib' : 'version') }, dlc: ['Update.esm', 'Dawnguard.esm', 'HearthFires.esm', 'Dragonborn.esm'], creations: 'Skyrim.ccc', launcher: 'SkyrimSELauncher.exe' },
  { name: 'Skyrim VR', appIds: [611670], master: 'Skyrim.esm', exe: 'SkyrimVR.exe', localDir: 'Skyrim VR', stars: true, extender: { name: 'SKSEVR', loader: 'sksevr_loader.exe', plugins: 'Data/SKSE/Plugins', url: 'https://www.nexusmods.com/skyrimspecialedition/mods/30457' } },
  { name: 'Starfield', appIds: [1716740], master: 'Starfield.esm', exe: 'Starfield.exe', localDir: 'Starfield', stars: true, looseIni: { dir: 'Starfield', file: 'StarfieldCustom.ini' }, extender: { name: 'SFSE', loader: 'sfse_loader.exe', plugins: 'Data/SFSE/Plugins', url: 'https://www.nexusmods.com/starfield/mods/106' } },
  { name: 'Skyrim', appIds: [72850], master: 'Skyrim.esm', exe: 'TESV.exe', localDir: 'Skyrim', stars: false, extender: { name: 'SKSE', loader: 'skse_loader.exe', plugins: 'Data/SKSE/Plugins', url: 'https://skse.silverlock.org/' } },
  { name: 'Fallout: New Vegas', appIds: [22380], master: 'FalloutNV.esm', exe: 'FalloutNV.exe', localDir: 'FalloutNV', stars: false, extender: { name: 'xNVSE', loader: 'nvse_loader.exe', plugins: 'Data/NVSE/Plugins', url: 'https://www.nexusmods.com/newvegas/mods/67883' } },
  { name: 'Fallout 3', appIds: [22300, 22370], master: 'Fallout3.esm', exe: 'Fallout3.exe', localDir: 'Fallout3', stars: false, extender: { name: 'FOSE', loader: 'fose_loader.exe', plugins: 'Data/FOSE/Plugins', url: 'https://www.nexusmods.com/fallout3/mods/8606' } },
  { name: 'Oblivion', appIds: [22330], master: 'Oblivion.esm', exe: 'Oblivion.exe', localDir: 'Oblivion', stars: false, extender: { name: 'xOBSE', loader: 'obse_loader.exe', plugins: 'Data/OBSE/Plugins', url: 'https://www.nexusmods.com/oblivion/mods/37952' } },
]

/** The Bethesda game in this folder, if it is one: by Steam app id, else by its master and .exe. */
export function bethesdaGame(install: string, appId: number): BethesdaGame | undefined {
  const has = (rel: string): boolean => existsSync(resolveCaseInsensitive(install, rel))
  const byId = BETHESDA_GAMES.find((g) => g.appIds.includes(appId))
  if (byId && has(`Data/${byId.master}`)) return byId
  return BETHESDA_GAMES.find((g) => has(`Data/${g.master}`) && has(g.exe))
}

/** Where the game keeps the user's files, for this copy of it: Windows' own folders, or the
 *  Proton prefix on Linux. Null where Himo can't tell (a Wine bottle on macOS). */
export function userFolders(game: { appId: number; library?: string }, documents: string): { local: string; documents: string } | null {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA
    return local ? { local, documents } : null
  }
  if (process.platform === 'linux' && game.appId > 0 && game.library) {
    const user = join(game.library, 'steamapps', 'compatdata', String(game.appId), 'pfx', 'drive_c', 'users', 'steamuser')
    return { local: join(user, 'AppData', 'Local'), documents: join(user, 'Documents') }
  }
  return null
}
