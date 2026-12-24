import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { chosenFile, pickFile } from '../src/main/sources/files'
import { paths, updateSettings } from '../src/main/store'

let runs: (folder: string) => void = () => {}
vi.mock('../src/main/installer', async (original) => ({ ...(await original<object>()), runInstaller: async (_exe: string, folder: string) => { runs(folder); return 0 } }))

let games: typeof import('../src/main/games')
let jobs: typeof import('../src/main/jobs')
let steam: string
let server: Server
let base: string
let served = 0
beforeAll(async () => {
  steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  games = await import('../src/main/games')
  jobs = await import('../src/main/jobs')
  await games.scan()
  updateSettings({ onboarded: true })
  server = createServer((q, r) => { if (q.url?.includes('X-Lib')) served++; r.write('AAAA'); setTimeout(() => r.end('BBBB'), 100) }).listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close() })

it('installs a dependency two mods share once', async () => {
  vi.spyOn(jobs.SOURCES.thunderstore, 'detail').mockRejectedValue(new Error('x'))
  vi.spyOn(jobs.SOURCES.thunderstore, 'resolve').mockImplementation(async (_g, modId) => ({ sourceId: modId, fileId: '1.0.0', name: modId, downloads: [{ host: 'direct', url: `${base}/${modId}.dll`, name: `${modId}.dll` }], hints: { packageName: modId }, dependencies: modId === 'X-Lib' ? [] : [{ modId: 'X-Lib' }] }))
  const both = [jobs.trackedInstall('1966720', 'thunderstore', 'X-One'), jobs.trackedInstall('1966720', 'thunderstore', 'X-Two')]
  expect(await Promise.all(both.map((j) => j.done))).toEqual([true, true])
  expect(games.folderOf('1966720').load().mods.map((m) => m.sourceId).sort()).toEqual(['X-Lib', 'X-One', 'X-Two'])
  expect(served).toBe(1)
}, 20_000)

it.skipIf(process.platform !== 'win32')('installs a patch’s own installer again over itself, and puts the old copy back if it fails', async () => {
  const id = '402180'
  const live = join(steam, 'steamapps', 'common', 'Sakura Swim Club', 'game', 'patch.rpa')
  vi.spyOn(jobs.SOURCES.shiori, 'detail').mockRejectedValue(new Error('x'))
  vi.spyOn(jobs.SOURCES.shiori, 'resolve').mockImplementation(async () => ({ sourceId: 'patch', name: 'Patch', downloads: [{ host: 'direct', url: `${base}/patch.exe`, name: 'patch.exe' }], hints: {}, installer: true }))
  const run = () => jobs.trackedInstall(id, 'shiori', 'patch', undefined, { runProgram: '1' }).done
  const writes = (text: string) => (folder: string) => { const f = join(folder, 'game', 'patch.rpa'); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }
  runs = writes('one')
  expect(await run()).toBe(true)
  runs = writes('two')
  expect(await run()).toBe(true)
  expect(readFileSync(live, 'utf8')).toBe('two')
  expect(games.detail(id).mods).toHaveLength(1)
  expect(games.detail(id).deploy).toMatchObject({ inSync: true, deployedFiles: 1 })
  runs = () => { throw new Error('refused') }
  expect(await run()).toBe(false)
  expect(readFileSync(live, 'utf8')).toBe('two')
  expect(games.detail(id).mods[0]!.enabled).toBe(true)
  await games.purgeGame(id)
  expect(existsSync(live)).toBe(false)
}, 20_000)

it('ends a download that can’t be saved', async () => {
  const { download } = await import('../src/main/download/downloader')
  const big = createServer((_q, r) => r.end(Buffer.alloc(8 << 20))).listen(0)
  await new Promise((r) => big.once('listening', r))
  const file = join(mkdtempSync(join(tmpdir(), 'himo-dl-')), 'x'.repeat(300))
  await expect(download('direct', `http://127.0.0.1:${(big.address() as AddressInfo).port}/m.zip`, file, () => {}, new AbortController().signal)).rejects.toThrow()
  big.close()
}, 10_000)

it('an update follows the file the user chose', () => {
  const page = [{ id: '9', name: 'Armor 4K v1.1.zip' }, { id: '8', name: 'Armor 2K v1.1.zip' }, { id: '2', name: 'Armor 2K v1.0.zip', old: true }]
  expect(chosenFile(page, page[0]!)).toBeUndefined()
  expect(chosenFile(page, page[1]!)).toBe('armor 2k')
  expect(pickFile(page, {})!.id).toBe('9')
  expect(pickFile(page, { file: 'armor 2k' })!.id).toBe('8')
  expect(pickFile(page, { from: '2' })!.id).toBe('8') // installed before Himo kept the name
  expect(pickFile(page, { from: 'gone' })!.id).toBe('9')
  expect(() => pickFile(page, { file: 'armor 1k' })).toThrow(/pick the one/)
  // The page's one file, renamed: that's the update.
  expect(pickFile([{ id: '5', name: 'Hat Remastered.zip' }, { id: '4', name: 'Shoes.zip', old: true }, { id: '3', name: 'Hat.zip', old: true }], { from: '3' })!.id).toBe('5')
})
