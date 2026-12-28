// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readdirSync } from 'node:fs'
import { LOADER_NAMES, type GameEngine, type InstalledMod, type Loader, type Requirement } from '@shared/types'
import { resolveCaseInsensitive, unrealProject } from './mods/layout'
import { ofPage } from './mods/same'
import type { GameFolder } from './mods/staging'
import { words } from './match'
import { idOfPage, plan, reloadedDirs, reloadedHome, runtimeNeeded } from './mods/reloaded'
import type { GameState } from './mods/staging'

/**
 * Mod loaders, and what needs them. Plenty of mods (MiSide's, most Unity games') list nothing
 * and assume BepInEx or MelonLoader, so Himo looks at the files instead: the game's (Unity has
 * UnityPlayer.dll; an IL2CPP build also has GameAssembly.dll), the loaders already in the game
 * folder, and each mod's (BepInEx/… means BepInEx; Mods/*.dll in a Unity game, MelonLoader).
 */

/**
 * Where Himo gets each loader: the project's own GitHub release, the Windows x64 build, at a
 * version Himo pins and checks by hash (these load into games, so a changed file is refused).
 * A newer loader comes with a newer Himo.
 */
export const LOADER_RELEASES: Record<Loader, { repo: string; tag: string; asset: string; sha256: string; url: string }> = {
  bepinex5: release('BepInEx/BepInEx', 'v5.4.23.6', 'BepInEx_win_x64_5.4.23.6.zip', '6c57a714a892efb4e9e1fef63d608a3391f30ec984031c465404e4ee381a0755'),
  // BepInEx 6 is still a pre-release, but it's the BepInEx that loads IL2CPP games.
  bepinex6: release('BepInEx/BepInEx', 'v6.0.0-pre.2', 'BepInEx-Unity.IL2CPP-win-x64-6.0.0-pre.2.zip', '616ec7eb06cf11b2a0000e8fcef04d1b12bb58e84a2e0bdac9523234fc193ceb'),
  melonloader: release('LavaGang/MelonLoader', 'v0.7.3', 'MelonLoader.x64.zip', '5b2b2f3d1cd42b59ec886c5bdc2663edae87a0097a4f4a8f58c0965a99dda416'),
  // Unreal's script loader (Lua and C++ mods, Palworld's and many others'); not the zDEV build.
  ue4ss: release('UE4SS-RE/RE-UE4SS', 'v4.0.0', 'UE4SS_v4.0.0.zip', '251ad0d1381a241750e036f5918cbf2b5d7ec58ebc608cb2dd09d459d0c81e45'),
  // A program of its own beside the games (jobs.ts sets it up), for the mods of many Japanese ones.
  reloaded: release('Reloaded-Project/Reloaded-II', '1.32.0', 'Release.zip', '68a7018c142443a0ccbd925315742c09ea6f1ede709b333e96f5bffb3aab2da3'),
}

function release(repo: string, tag: string, asset: string, sha256: string) {
  return { repo, tag, asset, sha256, url: `https://github.com/${repo}` }
}

/** Where UE4SS goes: beside the game's real .exe, <Project>/Binaries/Win64 (WinGDK for Game Pass). */
export function ue4ssFolder(install: string): string | null {
  const project = unrealProject(install)
  if (!project) return null
  const gdk = `${project}/Binaries/WinGDK`
  return existsSync(resolveCaseInsensitive(install, gdk)) && !existsSync(resolveCaseInsensitive(install, `${project}/Binaries/Win64`)) ? gdk : `${project}/Binaries/Win64`
}

function has(install: string, rel: string): boolean {
  return existsSync(resolveCaseInsensitive(install, rel))
}

export function engineOf(install: string): GameEngine {
  const unity = has(install, 'UnityPlayer.dll') || has(install, 'GameAssembly.dll')
  return {
    unity,
    il2cpp: has(install, 'GameAssembly.dll'),
    bepinex: has(install, 'BepInEx/core') && (has(install, 'winhttp.dll') || has(install, 'doorstop_config.ini') || has(install, 'version.dll')),
    melonloader: has(install, 'MelonLoader') && has(install, 'version.dll'),
    unreal: unrealProject(install),
    ue4ss: (() => { const f = ue4ssFolder(install); return !!f && (has(install, `${f}/ue4ss/UE4SS.dll`) || has(install, `${f}/UE4SS.dll`)) })(),
    reloaded: (() => { const home = reloadedHome(); return !!home && runtimeNeeded(home).here })(),
    renpy: has(install, 'renpy') && has(install, 'game'),
  }
}

/** The BepInEx a game takes: 6 for IL2CPP builds, 5 for the rest. */
export function bepinexFor(engine: GameEngine): Loader {
  return engine.il2cpp ? 'bepinex6' : 'bepinex5'
}

/** The loader a staged mod's files show it needs, if any (a loader itself needs none). */
export function loaderNeeded(files: string[], engine: GameEngine): Loader | null {
  if (reloadedDirs(files).length) return 'reloaded'
  const lower = files.map((f) => f.toLowerCase())
  if (lower.some((f) => f === 'winhttp.dll' || f === 'version.dll' || f.startsWith('melonloader/') || f.startsWith('bepinex/core/'))) return null
  if (lower.some((f) => f.startsWith('bepinex/'))) return bepinexFor(engine)
  if (engine.unity && lower.some((f) => /^(mods|plugins|userlibs)\/[^/]+\.dll$/.test(f))) return 'melonloader'
  // UE4SS mods: a Lua mod's Scripts/main.lua, or anything in UE4SS's Mods folder (UE4SS itself has dwmapi.dll).
  if (engine.unreal && !lower.some((f) => f.endsWith('/dwmapi.dll') || f.endsWith('/ue4ss.dll')) && lower.some((f) => /(^|\/)scripts\/main\.lua$/.test(f) || /(^|\/)ue4ss\/mods\//.test(f) || /\/binaries\/win64\/mods\/[^/]+\/(scripts|dlls)\//.test(f))) return 'ue4ss'
  return null
}

/** The loader a mod's page names, for Unity games (where most mods list no requirements). */
export function loaderNamed(text: string, engine: GameEngine): Loader | null {
  if (engine.unreal && /\bue4ss\b|re-ue4ss|github\.com\/UE4SS-RE/i.test(text)) return 'ue4ss'
  if (!engine.unity) return null
  // By name (spelled loosely: authors write "melonloder", "Melon Loader") or by its site.
  if (/melon\s?-?lo+a?de?r|melonwiki\.xyz|github\.com\/LavaGang\/MelonLoader/i.test(text)) return 'melonloader'
  if (/bep\s?in\s?ex|docs\.bepinex\.dev/i.test(text)) return bepinexFor(engine)
  return null
}

function loaderPresent(loader: Loader, engine: GameEngine, mods: InstalledMod[]): 'installed' | 'disabled' | 'missing' {
  // What Himo puts in the game only starts it.
  if (loader === 'reloaded') return !engine.reloaded ? 'missing' : 'installed'
  const mine = mods.find((m) => m.loader === loader || (loader.startsWith('bepinex') && m.loader?.startsWith('bepinex')))
  if (mine) return mine.enabled ? 'installed' : 'disabled'
  const inFolder = loader === 'melonloader' ? engine.melonloader : loader === 'ue4ss' ? engine.ue4ss : engine.bepinex
  return inFolder ? 'installed' : 'missing'
}

/** Of a mod's files, one that's on: with several installed, one being off doesn't mean the mod is. */
const onFirst = (mods: InstalledMod[]): InstalledMod | undefined => mods.find((m) => m.enabled) ?? mods[0]

/** Whether a requirement is UE4SS itself, whichever page or build of it a mod links to: "UE4SS 4.0.0 for StellarBlade",
 *  "Stellar Blade UE4SS", but not a mod for it ("Mod menu for UE4SS", "UE4SS Keybinds"). */
export const isUe4ss = (r: { name: string; url?: string }): boolean =>
  /^(re-?)?ue4ss(\s*(v?\d[\w.]*|r\d+|for\b.*|\(.*\)|-?\s*(experimental|latest|stable)\b.*))*$/i.test(r.name.trim())
  || /^(?!.*\b(for|with|using|menu|mod)\b).*\bue4ss(\s*v?\d[\w.]*)?$/i.test(r.name.trim())
  || /github\.com\/[\w.-]+\/re-ue4ss(\/releases.*)?\/?$/i.test(r.url ?? '')

/** Marks each requirement installed, turned off, or missing, for a game's mods. */
export function withStatus(requirements: Requirement[], mods: InstalledMod[], engine: GameEngine): Requirement[] {
  return requirements.map((r) => {
    // There are several builds of UE4SS, each on a page of its own: with one in the game, that's it.
    if (!r.loader && engine.unreal && isUe4ss(r) && loaderPresent('ue4ss', engine, mods) === 'installed') return { ...r, status: 'installed' }
    if (r.loader) return { ...r, status: loaderPresent(r.loader, engine, mods) }
    if (!r.source || !r.modId) {
      // Something Himo can't install: installed by hand (or from a file) if a mod has its name.
      const name = words(r.name)
      const found = name.length >= 3 ? onFirst(mods.filter((m) => [m.name, m.modName ?? ''].some((n) => words(n) === name || words(n).startsWith(`${name} `)))) : undefined
      return { ...r, status: found ? (found.enabled ? 'installed' : 'disabled') : 'manual' }
    }
    const found = onFirst(ofPage(mods, r.source, r.modId))
    // Reloaded-II may have it from elsewhere.
    const id = found ? undefined : idOfPage(r)
    if (id && reloadedIds().has(id)) return { ...r, status: 'installed' }
    return { ...r, status: found ? (found.enabled ? 'installed' : 'disabled') : 'missing' }
  })
}

/** The mods Reloaded-II has, by id. */
function reloadedIds(): Set<string> {
  const home = reloadedHome()
  try { return new Set(home ? readdirSync(home.mods).map((n) => n.toLowerCase()) : []) } catch { return new Set() }
}

export function loaderRequirement(loader: Loader): Requirement {
  return { name: LOADER_NAMES[loader], loader, url: LOADER_RELEASES[loader].url }
}

/** For each enabled mod, what it needs that isn't there (or is turned off). */
export function unmetRequirements(folder: GameFolder, mods: InstalledMod[], engine: GameEngine, state?: GameState): Record<string, Requirement[]> {
  const unmet: Record<string, Requirement[]> = {}
  // What Reloaded-II's mods need is in their own files. Without it, that's what's missing first.
  const home = engine.reloaded && state ? reloadedHome() : null
  const lacks = home ? plan(folder, state!, home).lacks : {}
  for (const mod of mods.filter((m) => m.enabled && !m.loader)) {
    const needs = [...(mod.requires ?? []).filter((r) => !r.optional)]
    const loader = loaderNeeded(folder.files(mod.key), engine)
    if (loader && !needs.some((r) => r.loader === loader || (loader !== 'reloaded' && r.loader) || /bepinex|melon/i.test(r.name) || isUe4ss(r))) needs.push(loaderRequirement(loader))
    const missing = withStatus(needs, mods, engine).filter((r) => r.status === 'missing' || r.status === 'disabled')
    for (const r of lacks[mod.key] ?? []) if (!missing.some((x) => x.name === r.name || (!!r.modId && x.source === r.source && x.modId === r.modId))) missing.push(r)
    if (missing.length) unmet[mod.key] = missing
  }
  return unmet
}
