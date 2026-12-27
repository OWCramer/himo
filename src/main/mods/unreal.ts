// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'

/**
 * Where an Unreal game's mods go. The game, and the loaders people add to it, each look in one place:
 *
 *     <Project>/Content/Paks/~mods/        paks, and what's read beside them (Custom Nanosuit System's .json)
 *     <Project>/Content/Paks/LogicMods/    blueprint mods, which UE4SS starts by their pak's name
 *     <Project>/Binaries/Win64/ue4ss/Mods/<Mod>/   UE4SS script mods (Scripts/main.lua, dlls/main.dll)
 *     <Project>/Binaries/Win64/CPS/Plugins/        plugins for Stellar Blade's Custom Plugin Framework
 *     <Project>/Binaries/Win64/            .dll and .asi files loaded beside the .exe
 *
 * An archive may have any of these folders, some of them, or none: each file is placed by itself.
 */
export interface UnrealGame {
  /** The project folder (SB, End…). */
  project: string
  /** The real .exe's folder: <Project>/Binaries/Win64, or WinGDK. */
  exe: string
  /** The Mods folder UE4SS reads, and whether UE4SS is there to say so. */
  scripts: string
  scriptsKnown?: boolean
  /** Where loose paks go. */
  paks: string
}
export interface UnrealMod {
  /** The mod's name, for a script mod that comes without a folder of its own. */
  name: string
  /** Script folders (lower case) other mods have. */
  taken?: Set<string>
  /** Whether a .pak or .utoc is a blueprint mod. */
  blueprint?: (file: string) => boolean
}

const BUNDLE = /\.(pak|utoc|ucas|sig)$/i
const CNS = /dekcns\.json$/i
const CPS = /\.(cps|steassets)$/i
const SCRIPT = /^(.*\/)?(scripts\/main\.lua|dlls\/main\.dll)$/i
const PROGRAM = /\.(dll|exe|asi|lua)$/i
const SETTINGS = /\.(ini|cfg|toml)$/i
const DOCS = /\.(txt|md|pdf|png|jpe?g|webp|url|html?)$/i

const base = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const stem = (path: string): string => path.replace(/\.[^./]+$/, '')

/** A folder name for a script mod: letters and digits only, as UE4SS and Lua take any of those. */
export function scriptName(name: string): string {
  return name.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').slice(0, 40) || 'Mod'
}

/** Whether a folder (its files, relative to it) is one UE4SS script mod. */
export const isScriptMod = (files: string[]): boolean => files.some((f) => /^(scripts\/main\.lua|dlls\/main\.dll)$/i.test(f))

/**
 * Where each of a mod's files goes, or null when nothing in it is one of the kinds above (a lone .dll,
 * a tool…), which go by the rules for any game. Files placed right already stay as they are, so this
 * also puts right a mod that was installed before Himo knew better.
 */
export function placeUnreal(files: string[], game: UnrealGame, mod: UnrealMod): Map<string, string> | null {
  const { project, exe, scripts } = game
  const content = `${project}/Content`
  // UE4SS itself: its Mods folder and .dll files belong together.
  const loader = files.some((f) => /(^|\/)ue4ss\.dll$/i.test(f))
  const packed = files.some((f) => BUNDLE.test(f) || CNS.test(f))
  const plugins = files.some((f) => CPS.test(f))

  /** A file under a folder that says where it goes. */
  const anchored = (rel: string): string | null => {
    const parts = rel.split('/')
    if (parts.length < 2) return null
    const rest = parts.slice(1).join('/')
    switch (parts[0]!.toLowerCase()) {
      case project.toLowerCase(): {
        // Himo once put a whole archive under Content/Paks when one of its folders was ~mods.
        const doubled = new RegExp(`^content/paks/(?=${project.replace(/[^\w]/g, '\\$&')}/)`, 'i').exec(rest)
        if (doubled) return anchored(rest.slice(doubled[0].length))
        return `${project}/${rest.replace(/^content\/paks\/(~mods|logicmods)\//i, (_, d: string) => `Content/Paks/${d.toLowerCase() === '~mods' ? '~mods' : 'LogicMods'}/`)}`
      }
      case 'engine': return rel
      case 'content': return anchored(`${project}/Content/${rest}`)
      case 'binaries': return `${project}/Binaries/${rest}`
      case 'win64': case 'wingdk': return `${exe}/${rest}`
      case 'paks': return anchored(`${project}/Content/Paks/${rest}`)
      case '~mods': return `${content}/Paks/~mods/${rest}`
      case 'logicmods': return `${content}/Paks/LogicMods/${rest}`
      case 'ue4ss': return `${exe}/ue4ss/${rest}`
      case 'cps': return plugins || /^(plugins|configs)\//i.test(rest) ? `${exe}/CPS/${rest}` : null
      default: return null
    }
  }

  const to = new Map<string, string>()
  const loose: string[] = []
  for (const f of files) { const a = anchored(f); if (a) to.set(f, a); else loose.push(f) }
  // UE4SS on its own, not in folders: beside the .exe, all of it.
  if (loader && loose.some((f) => /^(ue4ss\.dll|dwmapi\.dll)$/i.test(f))) {
    for (const f of loose) to.set(f, `${exe}/${f}`)
    return to
  }

  // Script mods without a place, each in a folder of its own.
  const roots = [...new Set(loose.flatMap((f) => { const m = SCRIPT.exec(f); return m ? [m[1] ?? ''] : [] }))].sort((a, b) => a.length - b.length)
  const homes = new Map<string, string>()
  const used = new Set(mod.taken ?? [])
  for (const root of roots) {
    if ([...homes.keys()].some((r) => r === '' || root.startsWith(r))) continue
    const folders = root.split('/').filter(Boolean)
    const own = folders.at(-1)
    // Two of one name (a folder for each version): told apart by the folder they're in.
    let name = own ?? scriptName(mod.name)
    if (own && used.has(name.toLowerCase()) && folders.length > 1) name = `${folders.at(-2)} ${own}`
    const first = name
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${first}${i}`
    used.add(name.toLowerCase())
    homes.set(root, `${scripts}/${name}`)
  }

  const placedAny = to.size > 0
  if (!placedAny && !packed && !plugins && !homes.size) return null

  const beside = loose.some((f) => /^[^/]+\.(dll|asi)$/i.test(f))
  const only = homes.size === 1 ? [...homes.values()][0]! : undefined
  for (const f of loose) {
    const home = [...homes].find(([root]) => f.startsWith(root))
    if (BUNDLE.test(f) || CNS.test(f)) to.set(f, `${game.paks}/${f}`)
    else if (CPS.test(f)) to.set(f, `${exe}/CPS/Plugins/${f}`)
    else if (home) to.set(f, `${home[1]}/${f.slice(home[0].length)}`)
    else if (beside && !f.includes('/') && (/\.(dll|asi)$/i.test(f) || SETTINGS.test(f))) to.set(f, `${exe}/${f}`)
    else if (PROGRAM.test(f)) to.set(f, f)
    else if (packed) to.set(f, `${game.paks}/${f}`)
    else if (only && DOCS.test(f)) to.set(f, `${only}/${f}`)
    else if (plugins) to.set(f, `${exe}/CPS/Plugins/${f}`)
    else to.set(f, f)
  }

  if (!loader && game.scriptsKnown) {
    // Written for UE4SS's other layout (Mods beside the .exe, or in ue4ss/): into the one that's here.
    const mods = new RegExp(`^${exe.replace(/[^\w/]/g, '\\$&')}/(?:ue4ss/)?mods/([^/]+)/`, 'i')
    const found = [...to.values()].flatMap((t) => { const m = mods.exec(t); return m && isScriptMod([t.slice(m[0].length)]) ? [m[1]!.toLowerCase()] : [] })
    for (const [f, t] of to) { const m = mods.exec(t); if (m && found.includes(m[1]!.toLowerCase())) to.set(f, `${scripts}/${m[1]}/${t.slice(m[0].length)}`) }
  }

  if (mod.blueprint) {
    // UE4SS starts a blueprint mod only from LogicMods itself, not from a folder in it.
    const inMods = new RegExp(`^${content.replace(/[^\w/]/g, '\\$&')}/Paks/~mods/`, 'i')
    const logic = new Set([...to].filter(([f, t]) => /\.(utoc|pak)$/i.test(f) && inMods.test(t) && mod.blueprint!(f)).map(([f]) => stem(f).toLowerCase()))
    const taken = new Set([...to.values()].map((t) => t.toLowerCase()))
    for (const [f] of to) {
      if (!BUNDLE.test(f) || !logic.has(stem(f).toLowerCase())) continue
      const there = `${content}/Paks/LogicMods/${base(f)}`
      if (!taken.has(there.toLowerCase())) { taken.add(there.toLowerCase()); to.set(f, there) }
    }
  }

  // Two files for one place (Paks/ and ~mods/ with the same pak): the second keeps its own folders.
  const seen = new Set<string>()
  for (const [f, t] of to) {
    let at = t
    if (seen.has(at.toLowerCase())) at = BUNDLE.test(f) || CNS.test(f) ? `${game.paks}/${f}` : f
    if (seen.has(at.toLowerCase())) throw new Error(`Two of the mod’s files belong at ${t}.`)
    seen.add(at.toLowerCase())
    to.set(f, at)
  }
  return to
}

/** Script mods placed in UE4SS's Mods folder that nothing would turn on: UE4SS wants an enabled.txt in each,
 *  or a line in its mods.txt. The enabled.txt files to add. */
export function enabledFiles(placed: string[], scripts: string): string[] {
  const lower = new Set(placed.map((p) => p.toLowerCase()))
  const under = `${scripts.toLowerCase()}/`
  if ([...lower].some((p) => /(^|\/)(ue4ss\.dll|mods\/mods\.(txt|json))$/.test(p))) return []
  const names = new Set(placed.filter((p) => p.toLowerCase().startsWith(under)).flatMap((p) => { const [name, ...rest] = p.slice(under.length).split('/'); return isScriptMod([rest.join('/')]) ? [name!] : [] }))
  return [...names].map((n) => `${scripts}/${n}/enabled.txt`).filter((p) => !lower.has(p.toLowerCase()))
}

/** Of a mod's files, those the game or its loaders would read somewhere else, and where. */
export interface Stray { files: string[]; belongs: string }
export function strays(files: string[], game: UnrealGame): Stray[] {
  const out = new Map<string, string[]>()
  const say = (belongs: string, f: string): void => { out.set(belongs, [...(out.get(belongs) ?? []), f]) }
  const starts = (f: string, dir: string): boolean => f.toLowerCase().startsWith(`${dir.toLowerCase()}/`)
  for (const f of files) {
    if (BUNDLE.test(f) || CNS.test(f)) {
      // Content/Paks/SB/…: where Himo once put things one level too deep.
      if (!starts(f, `${game.project}/Content/Paks`) && !starts(f, `${game.project}/DNA`)) say(game.paks, f)
    } else if (CPS.test(f)) { if (!starts(f, `${game.exe}/CPS`)) say(`${game.exe}/CPS/Plugins`, f) } else if (SCRIPT.test(f)) {
      const ok = game.scriptsKnown ? [game.scripts] : [`${game.exe}/ue4ss/Mods`, `${game.exe}/Mods`]
      if (!ok.some((d) => starts(f, d) && isScriptMod([f.slice(d.length + 1).split('/').slice(1).join('/')]))) say(`${game.scripts}/<the mod’s name>`, f)
    }
  }
  return [...out].map(([belongs, list]) => ({ belongs, files: list }))
}

const TAIL = 64 * 1024 * 1024
/**
 * Whether a pak holds a blueprint mod: Content/Mods/<the pak's name>/ModActor, which UE4SS's BPModLoaderMod
 * starts. The list of a pak's files is plain text, whole in a .utoc and at the end of a .pak.
 */
export function isBlueprintMod(path: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const { size } = fstatSync(fd)
    const b = Buffer.alloc(Math.min(size, TAIL))
    const list = b.subarray(0, readSync(fd, b, 0, b.length, size - b.length))
    if (!list.includes('ModActor.uasset') || !list.includes('Mods')) return false
    const name = base(stem(path.replaceAll('\\', '/')))
    // As a folder's name of its own ("Name\0"), or in a path (Mods/Name/).
    return list.includes(`${name}\0`) || list.includes(`Mods/${name}/`)
  } catch { return false } finally { if (fd !== undefined) closeSync(fd) }
}

/** The outfit ids in Custom Nanosuit System's .json files, for each file. */
export function outfitIds(path: string): string[] {
  try { return [...readFileSync(path, 'utf8').matchAll(/"UniqueFitID"\s*:\s*"([^"]+)"/gi)].map((m) => m[1]!) } catch { return [] }
}
