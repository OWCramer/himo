import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { paths } from '../src/main/store'

it('moves a mod to another folder in the game, redeploys it, and remembers the folder', async () => {
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  const games = await import('../src/main/games')
  await games.scan()
  const install = join(steam, 'steamapps', 'common', 'DragonSword Awakening')
  expect(games.detail('3000001').engine.unreal).toBe('DS')
  expect(games.detail('3000001').locations.a0b1c2d3).toBe('')
  expect(games.detail('3000001').misplaced).toEqual({ a0b1c2d3: 'DS/Content/Paks/~mods' })
  expect(games.modFolders('3000001')[1]).toEqual({ path: 'DS/Content/Paks/~mods', label: 'Unreal Engine mods (.pak files)' })

  await games.deployGame('3000001')
  expect(existsSync(join(install, 'JPVoice_Characters_P.pak'))).toBe(true)
  const moved = await games.moveMod('3000001', 'a0b1c2d3', 'DS/Content/Paks/~mods', true)
  expect(moved.locations.a0b1c2d3).toBe('DS/Content/Paks/~mods')
  expect(existsSync(join(install, 'JPVoice_Characters_P.pak'))).toBe(false)
  expect(existsSync(join(install, 'DS', 'Content', 'Paks', '~mods', 'JPVoice_Characters_P.utoc'))).toBe(true)
  expect(moved.deploy.inSync).toBe(true)
  expect(moved.misplaced).toEqual({})
  expect(games.toGame('3000001').profile.modRoot).toBe('DS/Content/Paks/~mods')
  await expect(games.moveMod('3000001', 'a0b1c2d3', '../outside', false)).rejects.toThrow(/outside/)
})
