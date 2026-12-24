// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { Conflict, InstalledMod } from '@shared/types'
import { folderOf } from './games'
import { listUnreal } from './inspect'
import { resolveFiles } from './mods/deploy'

/** What each of a game's mods puts where, and where two get in each other's way. */
export interface Clash {
  kind: 'same_file' | 'same_dll' | 'same_asset'
  mods: string[]
  /** For a file: the mod whose copy is in the game (the higher one in the list). */
  winner?: string
  count: number
  examples: string[]
}

/** The files two mods both have, one entry for each set of mods. */
export function fileClashes(conflicts: Conflict[]): Clash[] {
  const by = new Map<string, Clash>()
  for (const c of conflicts) add(by, 'same_file', [c.winner, ...new Set(c.losers)], c.path, c.winner)
  return [...by.values()]
}

function add(by: Map<string, Clash>, kind: Clash['kind'], mods: string[], example: string, winner?: string): void {
  const id = `${kind}|${mods.join()}`
  const c = by.get(id) ?? { kind, mods, winner, count: 0, examples: [] }
  c.count++
  if (c.examples.length < 5) c.examples.push(example)
  by.set(id, c)
}

/** What's in both of two lists or more, by mod: `of` gives each mod's things, `name` how one is shown. */
function shared(by: Map<string, Clash>, kind: Clash['kind'], of: Map<string, Map<string, string>>): void {
  const owners = new Map<string, { mods: string[]; name: string }>()
  for (const [mod, things] of of) for (const [id, name] of things) owners.set(id, { mods: [...(owners.get(id)?.mods ?? []), mod], name })
  for (const { mods, name } of owners.values()) if (mods.length > 1) add(by, kind, mods, name)
}

/** What's inside a .pak or .utoc, remembered while the file stays as it is. */
const inside = new Map<string, { stamp: string; entries: string[]; problem?: string }>()
async function assetsIn(file: string): Promise<{ entries: string[]; problem?: string }> {
  const s = statSync(file)
  const stamp = `${s.size}|${s.mtimeMs}`
  const had = inside.get(file)
  if (had?.stamp === stamp) return had
  const r = await listUnreal(file)
  const now = { stamp, entries: r.entries, problem: r.missing ? 'missing' : r.error }
  // A tool that isn't installed yet may be next time.
  if (!r.missing) inside.set(file, now)
  return now
}

/** Every clash among a game's mods that are on. With `paks`, also the same assets inside different mods' .pak files. */
export async function clashes(gameId: string, paks = false): Promise<{ clashes: Clash[]; notes: string[] }> {
  const folder = folderOf(gameId)
  const state = folder.load()
  const { conflicts } = resolveFiles(folder, state)
  const found = new Map<string, Clash>()
  const notes: string[] = []
  const on = folder.enabledInOrder(state).reverse()

  // The .dll files a game loads by name from beside it (dxgi.dll, version.dll…): two mods' in different folders
  // are still two takes on one thing. In a folder of its own, a plugin's libraries are its own business.
  const taken = new Set(conflicts.map((c) => c.path.toLowerCase()))
  shared(found, 'same_dll', new Map(on.map((m) => [m.key, new Map(folder.activeFiles(m)
    .filter((f) => PROXY.test(f.split('/').pop()!) && !taken.has(f.toLowerCase())).map((f) => [f.split('/').pop()!.toLowerCase(), f.split('/').pop()!]))])))

  if (paks) {
    const all = on.flatMap((m) => folder.activeFiles(m).filter((f) => /\.(pak|utoc)$/i.test(f)).map((f) => ({ m, f })))
    const of = new Map<string, Map<string, string>>()
    let missing = false
    for (let i = 0; i < all.length; i += 4) {
      await Promise.all(all.slice(i, i + 4).map(async ({ m, f }) => {
        const r = await assetsIn(join(folder.modDir(m.key), ...f.split('/'))).catch((e: Error) => ({ entries: [], problem: e.message }))
        if (r.problem === 'missing') missing = true
        else if (r.problem) notes.push(`${m.modName ?? m.name}: ${f.split('/').pop()} couldn’t be read (${r.problem})`)
        const mine = of.get(m.key) ?? new Map<string, string>()
        // An asset is a few files (.uasset, .uexp, .ubulk): one thing.
        for (const e of r.entries) { const asset = e.replace(/\.(uasset|uexp|ubulk|uptnl|umap)$/i, ''); mine.set(asset.toLowerCase(), asset) }
        of.set(m.key, mine)
      }))
    }
    shared(found, 'same_asset', of)
    if (missing) notes.push('Himo can’t look inside .pak files until its tool for them is installed. The user can install it from Look inside, on any .pak mod in Himo.')
  }
  return { clashes: [...fileClashes(conflicts), ...found.values()], notes }
}

const PROXY = /^(d3d(8|9|10|10_1|10core|11|12)|dxgi|dinput8?|dsound|xinput\w+|version|winmm|winhttp|wininet|opengl32|msacm32|bink2w64|dbghelp|dwmapi)\.dll$|\.asi$/i

/** Where each of a mod's files is: in the game, kept out of it (turned off), or another mod's copy is there instead. */
export function filesOf(gameId: string, mod: InstalledMod): Array<{ path: string; state: 'in_game' | 'turned_off' | 'overridden' | 'not_deployed'; by?: string }> {
  const folder = folderOf(gameId)
  const state = folder.load()
  const off = new Set(mod.off ?? [])
  const { winners } = resolveFiles(folder, state)
  const deployed = new Set(state.deployment?.files.filter((f) => f.mod === mod.key).map((f) => f.path.toLowerCase()))
  return folder.files(mod.key).map((path) => {
    if (off.has(path) || !mod.enabled) return { path, state: 'turned_off' as const }
    const winner = winners.get(path.toLowerCase())?.mod
    if (winner && winner !== mod.key) return { path, state: 'overridden' as const, by: winner }
    return { path, state: deployed.has(path.toLowerCase()) ? 'in_game' as const : 'not_deployed' as const }
  })
}
