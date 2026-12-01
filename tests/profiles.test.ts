import { describe, expect, it } from 'vitest'
import { addProfile, applyProfile, currentProfiles, removeProfile, renameProfile } from '../src/main/profiles'
import type { GameState } from '../src/main/mods/staging'
import type { InstalledMod } from '../src/shared/types'

const mod = (key: string, enabled: boolean, priority: number): InstalledMod =>
  ({ key, source: 'local', sourceId: key, name: key, enabled, priority, installedAt: '', files: 1 }) as InstalledMod
const on = (s: GameState) => s.mods.filter((m) => m.enabled).sort((a, b) => b.priority - a.priority).map((m) => m.key)

describe('profiles', () => {
  const start: GameState = { mods: [mod('a', true, 1), mod('b', true, 2), mod('c', false, 3)], deployment: null }

  it('starts with one Default profile that is the current setup', () => {
    const p = currentProfiles(start)
    expect(p.active).toBe('default')
    expect(p.list).toEqual([{ id: 'default', name: 'Default', mods: [{ key: 'a', enabled: true, priority: 1 }, { key: 'b', enabled: true, priority: 2 }, { key: 'c', enabled: false, priority: 3 }] }])
  })

  it('switches between setups without losing either', () => {
    const made = addProfile(start, 'Vanilla', false)
    let s = applyProfile(made.state, made.id)
    expect(on(s)).toEqual([])
    // Turn c on in Vanilla, go back to Default, then back to Vanilla.
    s = { ...s, mods: s.mods.map((m) => (m.key === 'c' ? { ...m, enabled: true } : m)) }
    s = applyProfile(s, 'default')
    expect(on(s)).toEqual(['b', 'a'])
    s = applyProfile(s, made.id)
    expect(on(s)).toEqual(['c'])
  })

  it('copies the current setup, keeps order, and leaves new mods off in other profiles', () => {
    const made = addProfile(start, 'Copy', true)
    let s = applyProfile(made.state, made.id)
    s = { ...s, mods: [...s.mods, mod('d', true, 9)] } // installed while Copy is active
    s = applyProfile(s, 'default')
    expect(on(s)).toEqual(['b', 'a'])
    expect(s.mods.find((m) => m.key === 'd')!.enabled).toBe(false)
    s = applyProfile(s, made.id)
    expect(on(s)).toEqual(['d', 'b', 'a'])
  })

  it('forgets uninstalled mods, names uniquely, and never removes the last or active profile', () => {
    const one = addProfile(start, 'Test', true)
    const two = addProfile(one.state, ' test ', true)
    expect(currentProfiles(two.state).list.map((p) => p.name)).toEqual(['Default', 'Test', 'test 2'])
    let s = applyProfile({ ...two.state, mods: two.state.mods.filter((m) => m.key !== 'b') }, one.id)
    expect(currentProfiles(s).list.every((p) => p.mods.every((m) => m.key !== 'b'))).toBe(true)
    expect(() => removeProfile(s, one.id)).toThrow(/Switch to another/)
    s = removeProfile(s, two.id)
    expect(currentProfiles(renameProfile(s, one.id, 'Overhaul')).list.map((p) => p.name)).toEqual(['Default', 'Overhaul'])
    expect(() => renameProfile(s, one.id, '   ')).toThrow(/name/)
    expect(() => removeProfile({ ...start }, 'default')).toThrow(/always has one/)
    expect(() => applyProfile(s, 'nope')).toThrow()
  })
})

describe('profiles in a game', () => {
  it('switching takes one setup’s files out of the game and puts the other’s in', async () => {
    const { execFileSync } = await import('node:child_process')
    const { existsSync, mkdtempSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { paths } = await import('../src/main/store')
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    const games = await import('../src/main/games')
    await games.scan()
    const data = join(steam, 'steamapps', 'common', 'Skyrim Special Edition', 'Data')
    await games.deployGame('489830')
    expect(readFileSync(join(data, 'Interface', 'skyui.swf'), 'utf8')).toBe('patched')

    // A new, empty profile: the game is back to its own files.
    let d = await games.createProfile('489830', 'Vanilla', false)
    expect(d.profiles.list.map((p) => [p.name, p.enabled])).toEqual([['Default', 2], ['Vanilla', 0]])
    expect(existsSync(join(data, 'SkyUI_SE.esp'))).toBe(false)
    expect(existsSync(join(data, 'Interface', 'skyui.swf'))).toBe(false)

    // SkyUI without its patch in Vanilla.
    d = await games.setEnabled('489830', 'a1b2c3d4', true)
    await games.deployGame('489830')
    expect(readFileSync(join(data, 'Interface', 'skyui.swf'), 'utf8')).toBe('skyui')

    // Back to Default: both, the patch winning.
    const vanilla = d.profiles.active
    d = await games.switchProfile('489830', 'default')
    expect(d.deploy.inSync).toBe(true)
    expect(readFileSync(join(data, 'Interface', 'skyui.swf'), 'utf8')).toBe('patched')

    // Deleting the active profile switches to the other one first.
    d = await games.deleteProfile('489830', 'default')
    expect(d.profiles.list.map((p) => p.name)).toEqual(['Vanilla'])
    expect(d.profiles.active).toBe(vanilla)
    expect(readFileSync(join(data, 'Interface', 'skyui.swf'), 'utf8')).toBe('skyui')
    await expect(games.deleteProfile('489830', vanilla)).rejects.toThrow(/always has one/)
  })
})
