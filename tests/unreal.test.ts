import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isUe4ss } from '../src/main/loaders'
import { makeWritable, removeTree } from '../src/main/files'
import { pakDocs } from '../src/main/mods/layout'
import { GameFolder } from '../src/main/mods/staging'
import { goTogether, findVariants } from '../src/main/mods/variants'
import { paths } from '../src/main/store'
import type { InstalledMod } from '../src/shared/types'

// Laid out as Stellar Blade is, with the archives of mods that went wrong there.
const temp = (): string => mkdtempSync(join(tmpdir(), 'himo-ue-'))
const put = (dir: string, files: Record<string, string> | string[]): string => {
  for (const [f, data] of Array.isArray(files) ? files.map((x) => [x, x] as const) : Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), data) }
  return dir
}
const GAME = ['SB.exe', 'Engine/x', 'SB/Binaries/Win64/SB-Win64-Shipping.exe', 'SB/Content/Paks/pakchunk0.pak']
const install = (more: string[] = []): string => put(temp(), [...GAME, ...more])
const MODS = 'SB/Content/Paks/~mods'
const UE = 'SB/Binaries/Win64/ue4ss/Mods'
/** A blueprint mod's .utoc: its list of files, as they're written there. */
const logic = (name: string): string => `....SB\0Content\0Mods\0${name}\0ModActor.uasset\0`

function staged(files: Record<string, string> | string[], modName = 'My Mod', game = install(), folder = new GameFolder(temp(), game)): string[] {
  const { key } = folder.stage(put(temp(), files), {}, { source: 'nexus', modName })
  return folder.files(key).sort()
}

describe('where an Unreal game’s mods go', () => {
  it('paks with an outfit’s .json beside them: ~mods, with their folders', () => {
    expect(staged(['AiK_6305.pak', 'AiK_6305.ucas', 'AiK_6305.utoc', 'AiK_6305.dekcns.json'])).toEqual(['AiK_6305.dekcns.json', 'AiK_6305.pak', 'AiK_6305.ucas', 'AiK_6305.utoc'].map((f) => `${MODS}/${f}`))
    expect(staged(['Series/001/a.pak', 'Series/001/a.dekcns.json', 'Series/002/b.pak', 'Series/readme.txt'])).toEqual([`${MODS}/001/a.dekcns.json`, `${MODS}/001/a.pak`, `${MODS}/002/b.pak`, `${MODS}/readme.txt`])
    // The game having a folder of that name (an older Himo made it) changes nothing.
    expect(staged(['001/a.pak', '001/a.json', '002/b.pak'], 'x', install(['001/a.pak']))).toContain(`${MODS}/001/a.pak`)
    expect(pakDocs([`${MODS}/a.pak`, `${MODS}/a.dekcns.json`, `${MODS}/a.png`, `${MODS}/readme.txt`])).toEqual([`${MODS}/readme.txt`])
  })
  it('programs in an archive with paks aren’t paks', () => {
    expect(staged(['a.pak', 'dxgi.dll', 'dxgi.ini', 'tool/fix.exe'])).toEqual(['SB/Binaries/Win64/dxgi.dll', 'SB/Binaries/Win64/dxgi.ini', `${MODS}/a.pak`, 'tool/fix.exe'])
  })
  it('UE4SS script mods: a folder each, by their own name or the mod’s', () => {
    expect(staged(['QuickSkip/Scripts/main.lua', 'QuickSkip/enabled.txt'])).toEqual([`${UE}/QuickSkip/Scripts/main.lua`, `${UE}/QuickSkip/enabled.txt`])
    expect(staged(['Scripts/main.lua', 'Scripts/config.lua', 'README.txt', 'enabled.txt'], 'Lily’s Passcode - Autofill!')).toEqual(['README.txt', 'Scripts/config.lua', 'Scripts/main.lua', 'enabled.txt'].map((f) => `${UE}/LilysPasscodeAutofill/${f}`))
    // Nothing would start it without an enabled.txt.
    expect(staged(['dlls/main.dll', 'src/main.cpp'], 'Camera')).toEqual([`${UE}/Camera/dlls/main.dll`, `${UE}/Camera/enabled.txt`, `${UE}/Camera/src/main.cpp`])
    expect(staged(['readme.txt', 'A/Scripts/main.lua', 'B/Scripts/main.lua', 'p/x.pak']).filter((f) => !f.endsWith('enabled.txt'))).toEqual([`${UE}/A/Scripts/main.lua`, `${UE}/B/Scripts/main.lua`, `${MODS}/p/x.pak`, `${MODS}/readme.txt`])
  })
  it('two script mods without folders never share one', () => {
    const [game, root] = [install(), temp()]
    const folder = new GameFolder(root, game)
    const add = (): string => {
      const { key } = folder.stage(put(temp(), ['Scripts/main.lua', 'enabled.txt']), {}, { source: 'nexus', modName: 'Same' })
      const s = folder.load()
      folder.save({ ...s, mods: [...s.mods, { key, source: 'nexus', sourceId: key, name: 'Same', enabled: true, priority: 1, installedAt: '', files: 2 }] })
      return folder.files(key).find((f) => f.endsWith('main.lua'))!
    }
    expect([add(), add()]).toEqual([`${UE}/Same/Scripts/main.lua`, `${UE}/Same2/Scripts/main.lua`])
  })
  it('goes by the UE4SS that’s there, whose Mods folder may be beside the .exe', () => {
    const old = install(['SB/Binaries/Win64/UE4SS.dll'])
    expect(staged(['X/Scripts/main.lua', 'X/enabled.txt'], 'm', old)[0]).toBe('SB/Binaries/Win64/Mods/X/Scripts/main.lua')
    expect(staged(['SB/Binaries/Win64/ue4ss/Mods/X/Scripts/main.lua', 'SB/Binaries/Win64/ue4ss/Mods/X/enabled.txt'], 'm', old)[0]).toBe('SB/Binaries/Win64/Mods/X/Scripts/main.lua')
    // UE4SS itself stays in one piece.
    const ue4ss = ['dwmapi.dll', 'ue4ss/UE4SS.dll', 'ue4ss/Mods/mods.txt', 'ue4ss/Mods/Keybinds/Scripts/main.lua']
    expect(staged(ue4ss)).toEqual(ue4ss.map((f) => `SB/Binaries/Win64/${f}`).sort())
  })
  it('an archive with several of the game’s folders: each to its own place', () => {
    expect(staged(['SB/Binaries/Win64/CPS/Plugins/body.cps', '~Mods/Req/a.pak', '~Mods/Req/a.utoc'])).toEqual(['SB/Binaries/Win64/CPS/Plugins/body.cps', `${MODS}/Req/a.pak`, `${MODS}/Req/a.utoc`])
    expect(staged(['Paks/~mods/a.pak', 'Binaries/Win64/x.dll'])).toEqual(['SB/Binaries/Win64/x.dll', `${MODS}/a.pak`])
  })
  it('blueprint mods: LogicMods', () => {
    const files = { 'Carry.pak': 'x', 'Carry.ucas': 'x', 'Carry.utoc': logic('Carry'), 'Other_P.pak': 'x', 'Other_P.utoc': 'Mods\0ModActor.uasset\0' }
    expect(staged(files)).toEqual(['SB/Content/Paks/LogicMods/Carry.pak', 'SB/Content/Paks/LogicMods/Carry.ucas', 'SB/Content/Paks/LogicMods/Carry.utoc', `${MODS}/Other_P.pak`, `${MODS}/Other_P.utoc`])
    expect(staged(['LogicMods/x.pak'])).toEqual(['SB/Content/Paks/LogicMods/x.pak'])
  })
  it('CPS plugins: CPS/Plugins', () => {
    expect(staged(['skin.cps'])).toEqual(['SB/Binaries/Win64/CPS/Plugins/skin.cps'])
    expect(staged(['skin_assets.steassets'])).toEqual(['SB/Binaries/Win64/CPS/Plugins/skin_assets.steassets'])
  })
})

describe('parts and versions', () => {
  it('outfits with ids of their own go together', () => {
    expect(goTogether([['Scarlet_Body', 'Scarlet_Body_2'], ['Scarlet_Hair'], ['Scarlet_Head']])).toBe(true)
    expect(goTogether([['Suit'], ['Suit']])).toBe(false)
    expect(goTogether([['Suit']])).toBe(false)
    // A pak the other needs isn't another version of it.
    expect(findVariants([`${MODS}/Minervha_Kaine_CNS_P.pak`, `${MODS}/Minervha_Master_P.pak`])).toEqual([])
    expect(findVariants([`${UE}/A/Scripts/main.lua`, `${UE}/B/Scripts/main.lua`])).toEqual([])
  })
  it('knows UE4SS whatever page it’s from, and mods for it that aren’t', () => {
    for (const name of ['UE4SS', 'UE4SS 4.0.0 for StellarBlade', 'Stellar Blade UE4SS', 'UE4SS for Stellar Blade (RE-UE4SS)', 'UE4SS (Stellar Blade)', 'RE-UE4SS']) expect([name, isUe4ss({ name })]).toEqual([name, true])
    for (const name of ['Mod Menu for UE4SS', 'UE4SS Keybinds', 'Better Camera']) expect([name, isUe4ss({ name })]).toEqual([name, false])
  })
})

it('clears “read-only” from everything unpacked', () => {
  const dir = put(temp(), ['Top/sub/a.pak'])
  const locked = [join(dir, 'Top', 'sub', 'a.pak'), join(dir, 'Top', 'sub'), join(dir, 'Top')]
  if (process.platform === 'win32') for (const p of locked) execFileSync('attrib', ['+R', p])
  else for (const p of locked) execFileSync('chmod', ['a-w', p])
  makeWritable(dir)
  if (process.platform === 'win32') for (const p of locked) expect(execFileSync('attrib', [p]).toString().slice(0, 12)).not.toContain('R')
  removeTree(dir)
  expect(existsSync(dir)).toBe(false)
})

it('puts mods an older Himo laid out wrong where they belong, once', async () => {
  const steam = temp()
  paths.data = temp()
  put(steam, GAME.map((f) => `steamapps/common/StellarBlade/${f}`))
  writeFileSync(join(steam, 'steamapps', 'appmanifest_3489700.acf'), '"AppState"\n{\n\t"appid"\t\t"3489700"\n\t"name"\t\t"Stellar Blade"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"StellarBlade"\n}\n')
  process.env.HIMO_STEAM_ROOT = steam
  const games = await import('../src/main/games')
  await games.scan()
  const id = '3489700'
  const f = games.folderOf(id)
  const has = (p: string): boolean => existsSync(join(f.install, p))
  const mods: Array<[string, string, Record<string, string>, Partial<InstalledMod>?]> = [
    ['outfit', 'Outfit', { 'Suit.pak': 'suit', 'Suit.dekcns.json': '{}', 'More.pak': 'more', 'Read.txt': 'r' }, { off: ['More.pak'] }],
    ['luaone', 'Skip Logos', { 'Scripts/main.lua': '1', 'enabled.txt': '' }],
    ['luatwo', 'Auto Fill', { 'Scripts/main.lua': '2', 'enabled.txt': '' }],
    ['slider', 'Sliders', { 'SB/Content/Paks/SB/Binaries/Win64/CPS/Plugins/b.cps': 'b', 'SB/Content/Paks/~Mods/Req/r.pak': 'r' }],
    ['bluepr', 'Carry', { [`${MODS}/Carry.pak`]: 'c', [`${MODS}/Carry.utoc`]: logic('Carry') }],
    ['rightm', 'Right', { [`${MODS}/Right.pak`]: 'ok' }],
    ['toolxx', 'Tool', { 'Tool.exe': 'MZ', 'config.txt': 'c' }, { enabled: false }],
  ]
  for (const [key, , files] of mods) put(f.modDir(key), files)
  f.save({ deployment: null, mods: mods.map(([key, name, files, more], i) => ({ key, name, source: 'nexus', sourceId: String(i), enabled: true, priority: i, installedAt: '', files: Object.keys(files).length, ...more })) })
  await games.deployGame(id)
  expect(Object.keys(games.detail(id).notLoaded).sort()).toEqual(['luaone', 'luatwo', 'outfit', 'slider'])
  // Someone's way around it: links to Himo's copies, a copy, and a file of their own.
  const hand = join(f.install, MODS, 'HimoLinks')
  put(hand, { 'Own.pak': 'suit' })
  linkSync(join(f.modDir('outfit'), 'Suit.pak'), join(hand, 'Suit.pak'))
  linkSync(join(f.modDir('outfit'), 'Suit.dekcns.json'), join(hand, 'Renamed.dekcns.json'))
  put(join(f.install, UE, 'AutoFill'), { 'Scripts/main.lua': '2' })

  expect(await games.layAgain(id)).toBe(5)
  const d = games.detail(id)
  expect(d.notLoaded).toEqual({})
  expect(d.deploy.inSync).toBe(true)
  expect(readdirSync(f.install).sort()).toEqual(['Engine', 'SB', 'SB.exe'])
  expect([`${MODS}/Suit.pak`, `${MODS}/Suit.dekcns.json`, `${MODS}/Req/r.pak`, `${MODS}/Right.pak`, 'SB/Content/Paks/LogicMods/Carry.utoc', 'SB/Binaries/Win64/CPS/Plugins/b.cps'].every(has)).toBe(true)
  expect([readFileSync(join(f.install, UE, 'SkipLogos/Scripts/main.lua'), 'utf8'), readFileSync(join(f.install, UE, 'AutoFill/Scripts/main.lua'), 'utf8')]).toEqual(['1', '2'])
  // Off stays off, the readme stays out, and what's in the way by hand went only where it was Himo's own.
  expect(d.mods.find((m) => m.key === 'outfit')!.off!.sort()).toEqual([`${MODS}/More.pak`, `${MODS}/Read.txt`])
  expect(has(`${MODS}/More.pak`)).toBe(false)
  expect(readdirSync(hand).sort()).toEqual(['Own.pak', 'Renamed.dekcns.json'])
  expect(f.load().deployment!.backups).toEqual([])
  expect(f.files('toolxx')).toEqual(['config.txt', 'Tool.exe'].sort((a, b) => a.localeCompare(b)))
  expect(await games.layAgain(id)).toBe(0)
}, 20_000)
