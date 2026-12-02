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

  it('finds sibling folders with the same files', () => {
    const files = ['~mods/White/Remielle_P.pak', '~mods/Black/Remielle_P.pak', '~mods/readme.txt']
    expect(findVariants(files)).toEqual([{ folder: '~mods', options: [{ label: 'White', files: ['~mods/White/Remielle_P.pak'] }, { label: 'Black', files: ['~mods/Black/Remielle_P.pak'] }] }])
    expect(findVariants(['Data/meshes/armor/a.nif', 'Data/textures/armor/a.dds'])).toEqual([])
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
