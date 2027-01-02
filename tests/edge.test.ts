// Edge cases: hostile and broken archives, deploys that fail halfway, files changed behind
// Himo's back, a broken state.json, and bad input.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchiveError, extract } from '../src/main/archive'
import { deploy, deployState, purge } from '../src/main/mods/deploy'
import { GameFolder, type GameState } from '../src/main/mods/staging'
import { resolveLink } from '../src/main/sources/link'
import { score, searchTerms } from '../src/main/match'
import { parseNxm } from '../src/main/sources/nexus'
import { safeFileName } from '../src/main/download/downloader'
import type { InstalledMod } from '../src/shared/types'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'himo-edge-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** A stored (uncompressed) zip with whatever entry names we like, `..` and absolute ones included. */
function zip(path: string, entries: Record<string, string>): string {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(text)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42)
    parts.push(local, nameBuf, data)
    central.push(cd, nameBuf)
    offset += local.length + nameBuf.length + data.length
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10)
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16)
  writeFileSync(path, Buffer.concat([...parts, cdBuf, end]))
  return path
}

function write(base: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const path = join(base, ...rel.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
}

function everything(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, p: string): void => { for (const n of readdirSync(d)) { const f = join(d, n); if (statSync(f).isDirectory()) walk(f, `${p}${n}/`); else out.push(`${p}${n}`) } }
  walk(dir, '')
  return out.sort()
}

function game(files: Record<string, string> = { 'game.exe': 'MZ', 'Data/Base.esm': 'vanilla' }) {
  const library = join(root, 'lib')
  const install = join(library, 'steamapps', 'common', 'Game')
  write(install, files)
  return { install, folder: GameFolder.for(library, 1, install) }
}

const mod = (key: string, priority: number, enabled = true): InstalledMod =>
  ({ key, source: 'local', sourceId: key, name: key, enabled, priority, installedAt: '2026-01-01', files: 1 })

function stage(folder: GameFolder, key: string, files: Record<string, string>): void {
  const u = join(root, `u-${key}`)
  write(u, files)
  folder.stage(u, {}, { source: 'local' }, key)
}

describe('archives', () => {
  it('keeps everything inside the folder, whatever names the zip has', async () => {
    const out = join(root, 'out')
    const z = zip(join(root, 'evil.zip'), { '../escaped.txt': 'x', '../../far.txt': 'y', 'ok/inside.txt': 'z' })
    const files = await extract(z, out).catch(() => [])
    expect(existsSync(join(root, 'escaped.txt'))).toBe(false)
    expect(existsSync(join(dirname(root), 'far.txt'))).toBe(false)
    for (const f of files) expect(f.startsWith('..')).toBe(false)
  })

  it('keeps Unicode names', async () => {
    const out = join(root, 'out')
    await extract(zip(join(root, 'jp.zip'), { '日本語パッチ/スクリプト.rpa': 'x' }), out)
    // macOS hands names back decomposed (NFD); the name is the same.
    expect(everything(out).map((n) => n.normalize('NFC'))).toEqual(['日本語パッチ/スクリプト.rpa'])
  })

  it('says a file that isn’t an archive isn’t one', async () => {
    const fake = join(root, 'notreally.zip')
    writeFileSync(fake, '<html>Sign in to download</html>')
    await expect(extract(fake, join(root, 'out'))).rejects.toBeInstanceOf(ArchiveError)
  })

  it('refuses an archive with nothing to install', () => {
    const { folder } = game()
    const u = join(root, 'empty')
    write(u, { '__MACOSX/._x': '', '.DS_Store': '' })
    expect(() => folder.stage(u, {}, { source: 'local' }, 'e')).toThrow(/no files/)
    expect(existsSync(folder.modDir('e'))).toBe(false)
  })

  it('steps through several wrapper folders', () => {
    const { folder } = game()
    stage(folder, 'w', { 'Release/MyMod v1.2/MyMod/Data/MyMod.esp': 'x' })
    expect(folder.files('w')).toEqual(['Data/MyMod.esp'])
  })
})

describe('deploys that go wrong', () => {
  it('undoes a deploy that fails halfway and leaves the game as it was', () => {
    // The game has a folder where the mod has a file: linking it can't work.
    const { install, folder } = game({ 'game.exe': 'MZ', 'Data/Base.esm': 'vanilla', 'Data/Textures/sky.dds': 'v' })
    stage(folder, 'a', { 'Data/Base.esm': 'modded', 'Data/Textures': 'a file, not a folder' })
    const before = everything(install)
    expect(() => deploy(folder, { mods: [mod('a', 1)], deployment: null })).toThrow()
    expect(everything(install)).toEqual(before)
    expect(readFileSync(join(install, 'Data/Base.esm'), 'utf8')).toBe('vanilla')
  })

  it('deploys twice without stacking backups, and purges cleanly after', () => {
    const { install, folder } = game()
    stage(folder, 'a', { 'Data/Base.esm': 'modded' })
    let state: GameState = deploy(folder, { mods: [mod('a', 1)], deployment: null })
    state = deploy(folder, state)
    expect(state.deployment!.backups).toEqual(['Data/Base.esm'])
    state = purge(folder, state)
    expect(readFileSync(join(install, 'Data/Base.esm'), 'utf8')).toBe('vanilla')
    expect(purge(folder, state)).toEqual(state) // nothing deployed: nothing to do
  })

  it('copes with the user deleting a deployed file, or the game file it replaced', () => {
    const { install, folder } = game()
    stage(folder, 'a', { 'Data/Base.esm': 'modded', 'Data/New.esp': 'new' })
    let state = deploy(folder, { mods: [mod('a', 1)], deployment: null })
    rmSync(join(install, 'Data/New.esp'))
    expect(deployState(folder, state).replaced).toBe(1)
    state = purge(folder, state)
    expect(readFileSync(join(install, 'Data/Base.esm'), 'utf8')).toBe('vanilla')
    expect(existsSync(join(install, 'Data/New.esp'))).toBe(false)
  })

  it('treats a mod whose staged files were deleted as having none', () => {
    const { install, folder } = game()
    stage(folder, 'a', { 'Data/A.esp': 'a' })
    rmSync(folder.modDir('a'), { recursive: true })
    const state = deploy(folder, { mods: [mod('a', 1)], deployment: null })
    expect(state.deployment!.files).toEqual([])
    expect(existsSync(join(install, 'Data/A.esp'))).toBe(false)
  })
})

describe('state', () => {
  it('keeps a state.json it can’t read instead of forgetting every mod', () => {
    const { folder } = game()
    mkdirSync(folder.root, { recursive: true })
    writeFileSync(folder.stateFile, '{"mods": [ {"key": "a", trunc')
    expect(folder.load()).toEqual({ mods: [], deployment: null })
    expect(readdirSync(folder.root).some((n) => n.startsWith('state.json.broken-'))).toBe(true)
  })
})

describe('input', () => {
  it('refuses links Himo can’t install', async () => {
    await expect(resolveLink('not a link')).rejects.toThrow()
    await expect(resolveLink('ftp://example.com/mod.zip')).rejects.toThrow()
    await expect(resolveLink('file:///etc/passwd')).rejects.toThrow()
    await expect(resolveLink('https://www.nexusmods.com/skyrim/mods/1')).rejects.toThrow(/web page/)
  })

  it('handles odd names', () => {
    expect(safeFileName('')).toBeNull()
    expect(safeFileName('..')).toBeNull()
    expect(safeFileName('C:\\Windows\\evil.dll')).toBe('evil.dll')
    expect(safeFileName('a:b*c?.zip')).toBe('a_b_c_.zip')
    expect(score('', 'Skyrim')).toBe(0)
    expect(score('™', '™')).toBe(0)
    expect(searchTerms('!!!')).toEqual([])
    expect(parseNxm('nxm://skyrim/mods/abc/files/1')).toBeNull()
    expect(parseNxm('nxm://')).toBeNull()
  })
})

describe('errors', async () => {
  const { friendlyError } = await import('../src/main/errors')
  it('says what to do about locked and missing files', () => {
    const busy = Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY', path: 'C:\\Games\\Skyrim\\Data\\SkyUI.esp' })
    expect(friendlyError(busy)).toBe('A file is in use or read-only (Data/SkyUI.esp). If the game is running, close it, then try again.')
    // A file of Himo's own, just unpacked: the game has nothing to do with it.
    expect(friendlyError(Object.assign(new Error('x'), { code: 'EPERM', path: 'C:\\Himo\\1\\.work-94aff863' }))).toMatch(/virus scanner/)
    expect(friendlyError(Object.assign(new Error('x'), { code: 'ENOSPC' }))).toBe('The drive is full.')
    expect(friendlyError(new Error('Plain message'))).toBe('Plain message')
  })
})

describe('keys from the window', () => {
  it('refuses a mod key that points outside the mods folder', () => {
    const { folder } = game()
    for (const bad of ['../..', '..', 'a/b', '', 'x'.repeat(40), 'C:\\Windows']) expect(() => folder.modDir(bad)).toThrow(/isn’t a mod/)
    expect(folder.modDir('a1b2c3d4')).toContain('a1b2c3d4')
  })
})

describe('SteamGridDB artwork picks', () => {
  it('only downloads from SteamGridDB, and asks for a key first', async () => {
    const { isSgdbImage, steamGridDbChoices, saveSteamGridDbArt } = await import('../src/main/art')
    expect(isSgdbImage('https://cdn2.steamgriddb.com/grid/abc.png')).toBe(true)
    expect(isSgdbImage('http://cdn2.steamgriddb.com/grid/abc.png')).toBe(false)
    expect(isSgdbImage('https://steamgriddb.com.evil.example/x.png')).toBe(false)
    expect(isSgdbImage('https://evil.example/?steamgriddb.com')).toBe(false)
    expect(isSgdbImage('file:///etc/passwd')).toBe(false)
    await expect(saveSteamGridDbArt('413150', 'capsule', 'https://evil.example/x.png')).rejects.toThrow(/isn’t from SteamGridDB/)
    await expect(saveSteamGridDbArt('413150', '../../x' as 'capsule', 'https://cdn2.steamgriddb.com/x.png')).rejects.toThrow(/Unknown artwork/)
    await expect(steamGridDbChoices('capsule', 413150, 'Stardew Valley')).rejects.toThrow(/SteamGridDB API key/)
  })

  it('asks for 18+ pictures too when they’re on', async () => {
    const { steamGridDbChoices, steamGridDbKey } = await import('../src/main/art')
    const { paths, settings, updateSettings } = await import('../src/main/store')
    const data = paths.data
    paths.data = root
    const before = settings().showAdult
    vi.spyOn(steamGridDbKey, 'get').mockReturnValue('key')
    const asked: URL[] = []
    const picture = (id: number, nsfw: boolean) => ({ id, nsfw, url: `https://cdn2.steamgriddb.com/${id}.png`, thumb: `https://cdn2.steamgriddb.com/${id}t.png` })
    // As SteamGridDB answers: none of them, unless asked.
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url)
      asked.push(u)
      return Response.json({ data: [picture(1, false), ...(u.searchParams.get('nsfw') === 'any' ? [picture(2, true)] : [])] })
    })
    try {
      for (const [adult, ids] of [[true, [1, 2]], [false, [1]]] as const) {
        updateSettings({ showAdult: adult })
        for (const kind of ['capsule', 'header', 'hero'] as const) expect((await steamGridDbChoices(kind, 1233270, 'OshiRabu')).map((c) => c.id)).toEqual(ids)
      }
      expect(asked.slice(0, 3).map((u) => u.pathname.split('/')[3])).toEqual(['grids', 'grids', 'heroes'])
      expect(asked[0]!.searchParams.get('dimensions')).toBe('600x900')
    } finally {
      updateSettings({ showAdult: before })
      paths.data = data
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
})
