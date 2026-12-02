import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { differences, findVariants } from '../src/main/mods/variants'
import { paths } from '../src/main/store'

describe('mods that come in versions', () => {
  it('finds look-alike paks side by side, with their .utoc/.ucas', () => {
    const d = 'Pal/Content/Paks/~mods'
    expect(findVariants([`${d}/Remielle_White_P.pak`, `${d}/Remielle_White_P.utoc`, `${d}/Remielle_White_P.ucas`, `${d}/Remielle_Black_P.pak`, `${d}/Remielle_Black_P.utoc`, `${d}/Remielle_Black_P.ucas`])).toEqual([
      { folder: d, options: [
        { label: 'White', files: [`${d}/Remielle_White_P.pak`, `${d}/Remielle_White_P.utoc`, `${d}/Remielle_White_P.ucas`] },
        { label: 'Black', files: [`${d}/Remielle_Black_P.pak`, `${d}/Remielle_Black_P.utoc`, `${d}/Remielle_Black_P.ucas`] },
      ] },
    ])
  })

  it('leaves add-ons and unrelated paks alone', () => {
    expect(findVariants(['~mods/Outfit_P.pak', '~mods/Outfit_Hair_P.pak'])).toEqual([])
    expect(findVariants(['~mods/Hair_P.pak', '~mods/Weapons_P.pak'])).toEqual([])
    expect(findVariants(['Data/a.esp', 'Data/b.esp'])).toEqual([])
    expect(differences(['Suit_Black_P', 'Suit_Blue_P'])).toEqual(['Black', 'Blue'])
  })

  it('reads numbered versions, and the mod page saying to pick one', async () => {
    const { variantsToPick, PICK_ONE } = await import('../src/main/mods/variants')
    expect(findVariants(['~mods/Remielle1_P.pak', '~mods/Remielle2_P.pak'])).toEqual([{ folder: '~mods', options: [{ label: '1', files: ['~mods/Remielle1_P.pak'] }, { label: '2', files: ['~mods/Remielle2_P.pak'] }] }])
    // Names with nothing to go on: only the page's word makes them a choice.
    const files = ['~mods/白色_P.pak', '~mods/黑色_P.pak']
    const mod = { key: 'k', source: 'nexus', sourceId: '6160', name: 'Remielle', enabled: true, priority: 1, installedAt: '', files: 2 } as const
    expect(variantsToPick({ ...mod }, files)).toEqual([])
    expect(variantsToPick({ ...mod, pickOne: true }, files).map((g) => g.options.map((o) => o.label))).toEqual([['白色', '黑色']])
    expect(variantsToPick({ ...mod, pickOne: true, off: ['~mods/黑色_P.pak'] }, files)).toEqual([])
    for (const yes of ['It includes white and black two versions. Select one to install', 'Only use one of the paks', 'choose one of the colours', 'Install 1 of them, not both']) expect(PICK_ONE.test(yes)).toBe(true)
    for (const no of ['Install one more mod first', 'Requires UE4SS', 'Use one of my other mods for the hair']) expect(PICK_ONE.test(no)).toBe(false)
  })

  it('finds sibling folders with the same files', () => {
    const files = ['~mods/White/Remielle_P.pak', '~mods/Black/Remielle_P.pak', '~mods/readme.txt']
    expect(findVariants(files)).toEqual([{ folder: '~mods', options: [{ label: 'White', files: ['~mods/White/Remielle_P.pak'] }, { label: 'Black', files: ['~mods/Black/Remielle_P.pak'] }] }])
    expect(findVariants(['Data/meshes/armor/a.nif', 'Data/textures/armor/a.dds'])).toEqual([])
    // A loader's builds for different runtimes, and programs' own files, aren't versions to pick from.
    expect(findVariants(['MelonLoader/net35/MelonLoader.dll', 'MelonLoader/net35/0Harmony.dll', 'MelonLoader/net6/MelonLoader.dll', 'MelonLoader/net6/0Harmony.dll', 'MelonLoader/net472/MelonLoader.dll'])).toEqual([])
    expect(findVariants(['Plugin/A/Thing.dll', 'Plugin/A/Thing.json', 'Plugin/B/Thing.dll', 'Plugin/B/Thing.json'])).toEqual([])
    expect(findVariants(['Data/1080p/Textures/sky.dds', 'Data/4K/Textures/sky.dds'])).toHaveLength(1)
  })

  it('turns files off, deletes them, and notices files deleted outside Himo', async () => {
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    const games = await import('../src/main/games')
    await games.scan()
    const folder = games.folderOf('489830')
    const key = 'a1b2c3d4'
    const all = folder.files(key)
    expect(all.length).toBeGreaterThan(1)
    const [first, second] = all as [string, string]

    let d = await games.setFilesOff('489830', key, [first])
    expect(d.mods.find((m) => m.key === key)).toMatchObject({ off: [first], files: all.length - 1 })
    expect(folder.activeFiles(folder.load().mods.find((m) => m.key === key)!)).not.toContain(first)
    expect(existsSync(join(folder.modDir(key), ...first.split('/')))).toBe(true) // kept in the mod

    d = await games.deleteFiles('489830', key, [first, '../../escape'])
    expect(existsSync(join(folder.modDir(key), ...first.split('/')))).toBe(false)
    expect(d.mods.find((m) => m.key === key)!.off).toEqual([])

    // Deleted by hand in the mod's folder: the count and the sync check follow the disk.
    const before = folder.signature(folder.load())
    rmSync(join(folder.modDir(key), ...second.split('/')))
    expect(games.detail('489830').mods.find((m) => m.key === key)!.files).toBe(all.length - 2)
    expect(folder.signature(folder.load())).not.toBe(before)
  })
})

describe('where a game’s Himo folder lives', () => {
  it('moves it out of steamapps once, and keeps it there after', async () => {
    const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs')
    const { stagingRoot } = await import('../src/main/mods/location')
    const library = mkdtempSync(join(tmpdir(), 'himo-lib-'))
    const old = join(library, 'steamapps', 'himo', '42')
    mkdirSync(join(old, 'mods', 'k1'), { recursive: true })
    writeFileSync(join(old, 'state.json'), '{"mods":[]}')
    const game = { library, steamRoot: undefined, appId: 42, id: '42' }
    const root = stagingRoot(game)
    expect(root).toBe(join(library, 'Himo', '42'))
    expect(readFileSync(join(root, 'state.json'), 'utf8')).toBe('{"mods":[]}')
    expect(existsSync(join(root, 'mods', 'k1'))).toBe(true)
    expect(existsSync(join(library, 'steamapps', 'himo'))).toBe(false)
    expect(stagingRoot(game)).toBe(root)
  })

  it.skipIf(process.platform === 'win32')('uses Himo’s data folder for Steam’s own library (Linux, macOS)', async () => {
    const { stagingRoot } = await import('../src/main/mods/location')
    const saved = process.env.HIMO_STEAM_ROOT
    delete process.env.HIMO_STEAM_ROOT
    try {
      paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
      const steam = mkdtempSync(join(tmpdir(), 'himo-steamroot-'))
      expect(stagingRoot({ library: steam, steamRoot: steam, appId: 7, id: '7@Bottle One' })).toBe(join(paths.data, 'games', '7_Bottle_One'))
      const other = mkdtempSync(join(tmpdir(), 'himo-lib2-'))
      expect(stagingRoot({ library: other, steamRoot: steam, appId: 7, id: '7' })).toBe(join(other, 'Himo', '7'))
    } finally {
      if (saved !== undefined) process.env.HIMO_STEAM_ROOT = saved
    }
  })
})
