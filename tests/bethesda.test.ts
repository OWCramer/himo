import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BETHESDA_GAMES, userFolders } from '../src/main/bethesda/games'
import { enableLooseFiles, looseFilesReady, readHeader, sortPlugins, syncPluginsFile } from '../src/main/bethesda/plugins'
import { deploy } from '../src/main/mods/deploy'
import { GameFolder, type GameState } from '../src/main/mods/staging'
import type { BethesdaPlugin, InstalledMod } from '../src/shared/types'

const fo4 = BETHESDA_GAMES.find((g) => g.name === 'Fallout 4')!

/** A plugin file: a TES4 record with these masters and flags. */
function plugin(masters: string[], flags = 0): Buffer {
  const subs = Buffer.concat([
    sub('HEDR', Buffer.alloc(12)),
    ...masters.flatMap((m) => [sub('MAST', Buffer.from(`${m}\0`, 'latin1')), sub('DATA', Buffer.alloc(8))]),
  ])
  const head = Buffer.alloc(24)
  head.write('TES4', 0, 'latin1')
  head.writeUInt32LE(subs.length, 4)
  head.writeUInt32LE(flags, 8)
  return Buffer.concat([head, subs])
}
function sub(type: string, data: Buffer): Buffer {
  const h = Buffer.alloc(6)
  h.write(type, 0, 'latin1')
  h.writeUInt16LE(data.length, 4)
  return Buffer.concat([h, data])
}

describe('Bethesda plugins', () => {
  it('reads a plugin’s masters and flags', () => {
    const dir = mkdtempSync(join(tmpdir(), 'himo-esp-'))
    writeFileSync(join(dir, 'A.esp'), plugin(['Fallout4.esm', 'Lib.esm']))
    writeFileSync(join(dir, 'Lib.esm'), plugin(['Fallout4.esm'], 0x1))
    writeFileSync(join(dir, 'Tiny.esp'), plugin([], 0x200))
    expect(readHeader(join(dir, 'A.esp'), fo4)).toEqual({ masters: ['Fallout4.esm', 'Lib.esm'], master: false, light: false })
    expect(readHeader(join(dir, 'Lib.esm'), fo4)).toMatchObject({ master: true, light: false })
    expect(readHeader(join(dir, 'Tiny.esp'), fo4)).toMatchObject({ master: false, light: true })
  })

  it('sorts masters first, and each plugin after the ones it needs', () => {
    const p = (name: string, masters: string[] = [], master = false): BethesdaPlugin => ({ name, mod: 'm', modName: 'M', on: true, masters, missing: [], master, light: false, notes: [] })
    const sorted = sortPlugins([p('Patch.esp', ['Big.esp', 'Lib.esm']), p('Big.esp', ['Lib.esm']), p('Other.esp'), p('Lib.esm', [], true)])
    expect(sorted.map((x) => x.name)).toEqual(['Lib.esm', 'Big.esp', 'Patch.esp', 'Other.esp'])
  })

  it('keeps its own lines in plugins.txt in step with what’s deployed, and leaves the rest', () => {
    const root = mkdtempSync(join(tmpdir(), 'himo-fo4-'))
    const install = join(root, 'game')
    mkdirSync(join(install, 'Data'), { recursive: true })
    writeFileSync(join(install, 'Data', 'Fallout4.esm'), plugin([], 1))
    const folder = new GameFolder(join(root, 'staging'), install)
    mkdirSync(join(folder.modDir('a'), 'Data'), { recursive: true })
    writeFileSync(join(folder.modDir('a'), 'Data', 'Armor.esp'), plugin(['Fallout4.esm']))
    const mod: InstalledMod = { key: 'a', source: 'local', sourceId: 'a', name: 'Armor', enabled: true, priority: 1, installedAt: '2026-01-01', files: 1 }
    const file = join(root, 'Local', 'Fallout4', 'plugins.txt')
    mkdirSync(join(root, 'Local', 'Fallout4'), { recursive: true })
    writeFileSync(file, '# This file is used by Fallout4 to keep track of your downloaded content.\r\n*ccBGSFO4001-PipBoy(Black).esl\r\n')
    let state: GameState = { mods: [mod], deployment: null }
    state = deploy(folder, state)
    syncPluginsFile(folder, state, fo4, file)
    expect(readFileSync(file, 'utf8').split('\r\n').filter(Boolean)).toEqual(['# This file is used by Fallout4 to keep track of your downloaded content.', '*ccBGSFO4001-PipBoy(Black).esl', '*Armor.esp'])
    // Purged: Himo's line goes, the rest stays.
    syncPluginsFile(folder, { ...state, deployment: null }, fo4, file)
    expect(readFileSync(file, 'utf8').split('\r\n').filter(Boolean)).toEqual(['# This file is used by Fallout4 to keep track of your downloaded content.', '*ccBGSFO4001-PipBoy(Black).esl'])
  })

  it('leaves the bytes of other lines alone, and gives a hand-installed plugin its line back', () => {
    const root = mkdtempSync(join(tmpdir(), 'himo-fo4-'))
    const folder = new GameFolder(join(root, 'staging'), join(root, 'game'))
    mkdirSync(join(root, 'game', 'Data'), { recursive: true })
    mkdirSync(join(folder.modDir('a'), 'Data'), { recursive: true })
    for (const n of ['Armor.esp', 'Rüstung.esp']) writeFileSync(join(folder.modDir('a'), 'Data', n), plugin([]))
    const mod: InstalledMod = { key: 'a', source: 'local', sourceId: 'a', name: 'Armor', enabled: true, priority: 1, installedAt: '2026-01-01', files: 2 }
    const file = join(root, 'plugins.txt')
    const before = '*\xdcbersetzung.esp\r\nArmor.esp\r\n*Last.esp\r\n'
    writeFileSync(file, before, 'latin1')
    const state = deploy(folder, { mods: [mod], deployment: null })
    syncPluginsFile(folder, state, fo4, file)
    syncPluginsFile(folder, state, fo4, file)
    expect(readFileSync(file, 'latin1')).toBe('*\xdcbersetzung.esp\r\n*Last.esp\r\n*Armor.esp\r\n*R\xfcstung.esp\r\n')
    syncPluginsFile(folder, { ...state, deployment: null }, fo4, file)
    expect(readFileSync(file, 'latin1')).toBe(before)
  })

  it.skipIf(process.platform !== 'linux')('finds the user’s folders in the Steam library’s Proton prefix', () => {
    expect(userFolders({ appId: 489830, library: '/games' }, '')!.local).toBe('/games/steamapps/compatdata/489830/pfx/drive_c/users/steamuser/AppData/Local')
    expect(userFolders({ appId: 489830 }, '')).toBeNull()
  })

  it('adds what loose files need to the custom .ini, keeping what’s there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'himo-ini-'))
    const ini = join(dir, 'Fallout4Custom.ini')
    expect(looseFilesReady(ini)).toBe(false)
    writeFileSync(ini, '[Display]\r\niSize W=1920\r\n\r\n[Archive]\r\nbInvalidateOlderFiles=0\r\n')
    enableLooseFiles(ini, join(dir, 'backup'))
    const text = readFileSync(ini, 'utf8')
    expect(text).toContain('iSize W=1920')
    expect(text).toContain('bInvalidateOlderFiles=1')
    expect(text).not.toContain('bInvalidateOlderFiles=0')
    expect(looseFilesReady(ini)).toBe(true)
    expect(readFileSync(join(dir, 'backup', 'Fallout4Custom.ini.before-himo'), 'utf8')).toContain('bInvalidateOlderFiles=0')
    const fresh = join(dir, 'new', 'StarfieldCustom.ini')
    enableLooseFiles(fresh, join(dir, 'backup'))
    expect(looseFilesReady(fresh)).toBe(true)
  })
})
