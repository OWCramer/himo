import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModDetail, ModForMe, ModForMeAnswers } from '../src/shared/types'

/** "Mod It for Me", with the stand-in agent and a stand-in Thunderstore. */
let store: typeof import('../src/main/store')
let games: typeof import('../src/main/games')
let jobs: typeof import('../src/main/jobs')
let me: typeof import('../src/main/modForMe')
let server: Server
let game: string
let log: string
let adult: string[] = []

const ANSWERS: ModForMeAnswers = { want: ['graphics'], amount: 'few', firstTime: true, noCheats: true, adult: 'none', notes: 'Something "red"', plan: true }
const page = (id: string): ModDetail => ({ source: 'thunderstore', id, name: `The ${id}`, author: 'someone', summary: '', url: `https://thunderstore.io/${id}`, version: '1.0.0', adult: adult.includes(id), description: '', descriptionFormat: 'markdown', images: [], files: [{ id: '1.0.0', name: id, version: '1.0.0', size: 2 }], requirements: id === 'A-One' ? [{ name: 'Need', source: 'thunderstore', modId: 'N-Need' }] : [] }) as unknown as ModDetail
const over = async (): Promise<ModForMe> => { await vi.waitFor(() => expect(me.modForMe(game)!.status).not.toBe('working'), { timeout: 15_000, interval: 25 }); return structuredClone(me.modForMe(game)!) }
const mods = (): string[] => games.folderOf(game).load().mods.map((m) => m.sourceId).sort()
const said = (m: ModForMe): string => m.items.flatMap((i) => (i.kind === 'assistant' || i.kind === 'note' ? [i.text] : [])).join('\n')
const runs = (): Array<{ args: string[]; prompt: string }> => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

beforeAll(async () => {
  store = await import('../src/main/store')
  store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  store.useCipher({ available: () => true, encrypt: (t) => t, decrypt: (t) => t })
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  const bin = mkdtempSync(join(tmpdir(), 'himo-agent-'))
  const file = join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  const script = resolve('scripts/fake-agent.mjs')
  writeFileSync(file, process.platform === 'win32' ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(file, 0o755)
  process.env.HIMO_AGENT_CLAUDE = file
  process.env.HIMO_FAKE_LOG = log = join(store.paths.data, 'agent.log')
  games = await import('../src/main/games')
  jobs = await import('../src/main/jobs')
  me = await import('../src/main/modForMe')
  store.updateSettings({ onboarded: true, showAdult: true })
  await games.scan()
  const dir = mkdtempSync(join(tmpdir(), 'himo-game-'))
  mkdirSync(join(dir, 'BepInEx', 'core'), { recursive: true })
  writeFileSync(join(dir, 'Game.exe'), 'MZ')
  game = (await games.addCustomGame('A Game', dir)).id
  games.setLinks(game, { thunderstore: 'a-game' })
  server = createServer((_q, r) => { r.end('MZ') }).listen(0)
  await new Promise((r) => server.once('listening', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const ts = jobs.SOURCES.thunderstore
  vi.spyOn(ts, 'browse').mockImplementation(async () => ({ hasMore: false, items: ['A-One', 'B-Two', 'C-Three'].map(page) }))
  vi.spyOn(ts, 'detail').mockImplementation(async (_g, id) => page(id))
  vi.spyOn(ts, 'resolve').mockImplementation(async (_g, id) => ({ sourceId: id, fileId: '1.0.0', version: '1.0.0', name: id, downloads: [{ host: 'direct', url: `${base}/${id}.dll`, name: `${id}.dll` }], hints: { packageName: id } }))
}, 30_000)
beforeEach(async () => {
  adult = []
  me.close(game)
  for (const m of games.folderOf(game).load().mods) await games.uninstall(game, m.key)
  await jobs.trackedInstall(game, 'thunderstore', 'U-Users').done
  writeFileSync(log, '')
})
afterAll(() => server.close())

describe('Mod It for Me', () => {
  it('shows a list, installs only what’s ticked (and what it needs), leaves the user’s mods alone, and takes it all out again', async () => {
    await me.start(game, ANSWERS, 'claude')
    const listed = await over()
    expect(listed).toMatchObject({ status: 'plan', open: true })
    expect(listed.picks.map((p) => [p.modId, p.name, p.needs.map((n) => n.name)])).toEqual([['A-One', 'The A-One', ['Need']], ['B-Two', 'The B-Two', []], ['C-Three', 'The C-Three', []]])
    expect(mods()).toEqual(['U-Users'])

    await me.install(game, listed.picks.slice(0, 2).map((p) => p.id))
    const done = await over()
    expect(done.status).toBe('done')
    expect(mods()).toEqual(['A-One', 'B-Two', 'N-Need', 'U-Users'])
    expect(said(done)).toMatch(/Installed 2\. .*hasn’t said yes[\s\S]*had U-Users before/)
    expect(done.added).toHaveLength(3)
    expect(done.picks.map((p) => p.on)).toEqual([true, true, false])
    // The list has been answered: it can't be answered twice.
    await expect(me.install(game, [listed.picks[2]!.id])).rejects.toThrow(/no list/)

    const undone = await me.undo(game)
    expect(undone.added).toEqual([])
    expect(mods()).toEqual(['U-Users'])
  }, 30_000)

  it('gives the agent Himo’s tools and the web, and nothing on the computer', async () => {
    await me.start(game, ANSWERS, 'claude')
    await over()
    const { args } = runs()[0]!
    expect(args[args.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch,ToolSearch')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk')
    expect(args).toContain('--strict-mcp-config')
    const about = readFileSync(args[args.indexOf('--append-system-prompt-file') + 1]!, 'utf8')
    expect(about).toMatch(/first time playing[\s\S]*No cheats[\s\S]*No 18\+ mods[\s\S]*"Something \\"red\\""/)
  }, 30_000)

  it('installs straight away when the user doesn’t want a list', async () => {
    await me.start(game, { ...ANSWERS, plan: false }, 'claude')
    const m = await over()
    expect(m.status).toBe('done')
    expect(mods()).toEqual(['A-One', 'B-Two', 'N-Need', 'Not-Ticked', 'U-Users'])
    expect(said(m)).toMatch(/had U-Users before/)
  }, 30_000)

  it('keeps 18+ mods off the list unless they’re wanted', async () => {
    adult = ['B-Two']
    await me.start(game, ANSWERS, 'claude')
    const m = await over()
    expect(m.picks).toEqual([])
    expect(said(m)).toMatch(/B-Two: it’s an 18\+ mod/)
    me.close(game)
    await me.start(game, { ...ANSWERS, adult: 'some' }, 'claude')
    expect((await over()).picks.map((p) => p.adult)).toEqual([undefined, true, undefined])
    me.close(game)
    // Settings has the last word.
    store.updateSettings({ showAdult: false })
    try { expect((await me.start(game, { ...ANSWERS, adult: 'more' }, 'claude')).answers.adult).toBe('none'); await over() } finally { store.updateSettings({ showAdult: true }) }
  }, 30_000)

  it('stops, carries on with a message, and is there again when Himo is reopened', async () => {
    await me.start(game, { ...ANSWERS, notes: '' }, 'claude')
    await over()
    await me.say(game, 'More music [wait]')
    await expect(me.start(game, ANSWERS, 'claude')).rejects.toThrow(/already working/)
    expect(() => me.close(game)).toThrow(/Stop it/)
    await vi.waitFor(() => expect(runs()).toHaveLength(2), { timeout: 10_000 })
    expect(runs()[1]!.args).toContain('--resume')
    me.stop(game)
    const m = await over()
    // The list it had made is still there to answer.
    expect(m.status).toBe('plan')
    expect(said(m)).toContain('Stopped.')
    const file = join(store.paths.data, 'mod-for-me')
    expect(existsSync(file)).toBe(true)
    vi.resetModules()
    const again = await import('../src/main/modForMe')
    ;(await import('../src/main/store')).paths.data = store.paths.data
    expect(again.modForMe(game)).toMatchObject({ status: 'plan', picks: [{ modId: 'A-One' }, { modId: 'B-Two' }, { modId: 'C-Three' }] })
  }, 30_000)

  it('says what’s in the way before starting', async () => {
    await expect(me.start(game, { ...ANSWERS, want: [], notes: ' ' }, 'claude')).rejects.toThrow(/Pick at least one/)
    games.setLinks(game, { nexus: 'agame', thunderstore: undefined })
    await expect(me.start(game, ANSWERS, 'claude')).rejects.toThrow(/Connect your account/)
    games.setLinks(game, { nexus: undefined, thunderstore: undefined })
    await expect(me.start(game, ANSWERS, 'claude')).rejects.toThrow(/Link Sites/)
    games.setLinks(game, { thunderstore: 'a-game' })
  })
})
