// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync } from 'node:fs'
import { LOADER_NAMES, type GameEngine, type InstalledMod, type Loader, type Requirement } from '@shared/types'
import { resolveCaseInsensitive, unrealProject } from './mods/layout'
import type { GameFolder } from './mods/staging'
import { words } from './match'

/**
 * Mod loaders, and what needs them. Plenty of mods (MiSide's, most Unity games') list nothing
 * and assume BepInEx or MelonLoader, so Himo looks at the files instead: the game's (Unity has
 * UnityPlayer.dll; an IL2CPP build also has GameAssembly.dll), the loaders already in the game
 * folder, and each mod's (BepInEx/… means BepInEx; Mods/*.dll in a Unity game, MelonLoader).
 */

/** Where Himo gets each loader: the project's own GitHub releases, the Windows x64 build. */
export const LOADER_RELEASES: Record<Loader, { url: string; prefer: RegExp }> = {
  bepinex5: { url: 'https://github.com/BepInEx/BepInEx', prefer: /BepInEx_win_x64/i },
  // BepInEx 6 is still a pre-release, but it's the BepInEx that loads IL2CPP games.
  bepinex6: { url: 'https://github.com/BepInEx/BepInEx/releases/tag/v6.0.0-pre.2', prefer: /Unity\.IL2CPP-win-x64/i },
  melonloader: { url: 'https://github.com/LavaGang/MelonLoader', prefer: /^MelonLoader\.x64\.zip$/i },
  // Unreal's script loader (Lua and C++ mods, Palworld's and many others'); not the zDEV build.
  ue4ss: { url: 'https://github.com/UE4SS-RE/RE-UE4SS', prefer: /^UE4SS_v[\d.]+\.zip$/i },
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
    renpy: has(install, 'renpy') && has(install, 'game'),
  }
}

/** The BepInEx a game takes: 6 for IL2CPP builds, 5 for the rest. */
export function bepinexFor(engine: GameEngine): Loader {
  return engine.il2cpp ? 'bepinex6' : 'bepinex5'
}

/** The loader a staged mod's files show it needs, if any (a loader itself needs none). */
export function loaderNeeded(files: string[], engine: GameEngine): Loader | null {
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
  const mine = mods.find((m) => m.loader === loader || (loader.startsWith('bepinex') && m.loader?.startsWith('bepinex')))
  if (mine) return mine.enabled ? 'installed' : 'disabled'
  const inFolder = loader === 'melonloader' ? engine.melonloader : loader === 'ue4ss' ? engine.ue4ss : engine.bepinex
  return inFolder ? 'installed' : 'missing'
}

/** Marks each requirement installed, turned off, or missing, for a game's mods. */
export function withStatus(requirements: Requirement[], mods: InstalledMod[], engine: GameEngine): Requirement[] {
  return requirements.map((r) => {
    if (r.loader) return { ...r, status: loaderPresent(r.loader, engine, mods) }
    if (!r.source || !r.modId) {
      // Something Himo can't install: installed by hand (or from a file) if a mod has its name.
      const name = words(r.name)
      const found = name.length >= 3 ? mods.find((m) => words(m.name) === name || words(m.name).startsWith(`${name} `)) : undefined
      return { ...r, status: found ? (found.enabled ? 'installed' : 'disabled') : 'manual' }
    }
    const found = mods.find((m) => m.source === r.source && m.sourceId.toLowerCase() === r.modId!.toLowerCase())
    return { ...r, status: found ? (found.enabled ? 'installed' : 'disabled') : 'missing' }
  })
}

export function loaderRequirement(loader: Loader): Requirement {
  return { name: LOADER_NAMES[loader], loader, url: LOADER_RELEASES[loader].url }
}

/** For each enabled mod, what it needs that isn't there (or is turned off). */
export function unmetRequirements(folder: GameFolder, mods: InstalledMod[], engine: GameEngine): Record<string, Requirement[]> {
  const unmet: Record<string, Requirement[]> = {}
  for (const mod of mods.filter((m) => m.enabled && !m.loader)) {
    const needs = [...(mod.requires ?? []).filter((r) => !r.optional)]
    const loader = loaderNeeded(folder.files(mod.key), engine)
    if (loader && !needs.some((r) => r.loader || /bepinex|melon/i.test(r.name))) needs.push(loaderRequirement(loader))
    const missing = withStatus(needs, mods, engine).filter((r) => r.status === 'missing' || r.status === 'disabled')
    if (missing.length) unmet[mod.key] = missing
  }
  return unmet
}
