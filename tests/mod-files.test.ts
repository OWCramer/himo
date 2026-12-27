import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledMod } from '../src/shared/types'

/**
 * Several files from one mod's page, against a stand-in for Nexus Mods: the shape of a real page
 * (FF7 Remake's texture collection, 20 main files meant to be used together), each file's
 * versions linked by the site, and downloads from a local server.
 */
interface F { fileId: number; name: string; version: string; category: string; groupId: number; date: number; primary?: number; size?: number; sizeInBytes?: string; changelogText?: string[] }
let page: F[]
const collection = (): F[] => [
  { fileId: 6486, name: '1) player addons', version: '1.0', category: 'MAIN', groupId: 1, date: 100, changelogText: ['first release'] },
  { fileId: 6487, name: '1) logos and artwork', version: '1.0', category: 'MAIN', groupId: 2, date: 101, primary: 1, size: 13, sizeInBytes: '0' },
  { fileId: 6491, name: '2) named NPCs', version: '1.0', category: 'MAIN', groupId: 3, date: 102, sizeInBytes: '4' },
]
const newNpcs: F = { fileId: 6657, name: '2) named NPCs', version: '1.5', category: 'MAIN', groupId: 3, date: 200, changelogText: ['fixed one more issue'] }
const release = (): void => { page = [...page.map((f) => (f.fileId === 6491 ? { ...f, category: 'ARCHIVED' } : f)), newNpcs] }

let game: string
let install: string
let games: typeof import('../src/main/games')
let jobs: typeof import('../src/main/jobs')
let updates: typeof import('../src/main/modUpdates')
let agents: typeof import('../src/main/agentAccess')
let store: typeof import('../src/main/store')
let server: Server
let base: string
let packed: Buffer
let modAnswer: () => Response
let searches: Array<{ query?: string; filters: Record<string, unknown>; pagination: { page: number } }> = []
let onSearch: (page: number) => Response
const reply = (body: unknown, status = 200, headers = {}): Response => new Response(JSON.stringify(body), { status, headers })

const run = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
  const text = String(await agents.tools().find((t) => t.name === name)!.run({ game, ...args }, 'Test'))
  return JSON.parse(text.slice(text.indexOf('{')))
}
const mods = (): InstalledMod[] => games.folderOf(game).load().mods
const files = (): string[] => mods().map((m) => m.fileId!).sort()
const by = (fileId: number): InstalledMod => mods().find((m) => m.fileId === String(fileId))!
const inGame = (name: string): boolean => existsSync(join(install, 'End', 'Content', 'Paks', '~mods', name))
const add = (file: number, more = {}): Promise<any> => run('install_mod', { site: 'nexus', id: '1977', file: String(file), ...more })

beforeAll(async () => {
  store = await import('../src/main/store')
  store.paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  store.useCipher({ available: () => true, encrypt: (t) => t, decrypt: (t) => t })
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  games = await import('../src/main/games')
  jobs = await import('../src/main/jobs')
  updates = await import('../src/main/modUpdates')
  agents = await import('../src/main/agentAccess')
  store.updateSettings({ onboarded: true, showAdult: true, agents: { on: false, ask: false } })
  store.secrets.set('nexus-key', 'k')
  await games.scan()

  const { sevenZip } = await import('../src/main/archive')
  const src = mkdtempSync(join(tmpdir(), 'himo-pack-'))
  for (const n of ['zzCloudHyperHD_CGI.pak', 'zzCloudHyperHD_PS1.pak', 'zzCloudHyperHD_Remake.pak', 'README.txt']) writeFileSync(join(src, n), n)
  execFileSync(sevenZip(), ['a', '-tzip', join(src, 'cloud.zip'), join(src, '*')], { stdio: 'ignore' })
  packed = readFileSync(join(src, 'cloud.zip'))
  server = createServer((q, r) => { if (q.url!.endsWith('.zip')) r.end(packed); else { r.write('AA'); setTimeout(() => r.end('BB'), 30) } }).listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.startsWith(base)) return real(input, init)
    if (url.endsWith('/v2/graphql')) {
      const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, any> }
      if (query.includes('game(domainName')) return reply({ data: { game: { id: 4202 } } })
      if (query.includes('facetsData')) return reply({ data: { mods: { facetsData: { categoryName: { Visuals: 151, Characters: 900 } } } } })
      if (query.includes('modFileContents')) return reply({ data: { modFileContents: { totalCount: 3, nodes: variables.f.modId[0].value === 1334 ? ['CGI', 'PS1', 'Remake'].map((n) => ({ fileId: 4532, filePath: `zzCloudHyperHD_${n}.pak` })) : [] } } })
      if (query.includes('names:')) return reply({ data: { names: { nodes: [{ modId: 1977, name: 'HD 4K 8K texture collection' }] }, m1977: page } })
      if (query.includes('modFiles(modId: $m')) return reply({ data: { modFiles: variables.m === '1334' ? [{ fileId: 4532, name: 'Cloud Hyper HD Texture Pack', version: '1.0', category: 'MAIN', groupId: 9, date: 5, primary: 1 }] : page } })
      if (query.includes('legacyModsByDomain')) return reply({ data: { legacyModsByDomain: { nodes: [{ name: variables.ids[0].modId === 1334 ? 'Cloud Hyper HD Texture Pack' : 'HD 4K 8K texture collection', summary: 'Upscaled &amp; regenerated' }] } } })
      if (query.includes('mods(filter')) { searches.push({ filters: variables.f, pagination: { page: variables.o } }); return reply({ data: { mods: { totalCount: 1, nodes: [{ modId: 1974, name: 'Luma' }] } } }) }
    }
    if (url.endsWith('/v3/mods/search')) { const b = JSON.parse(String(init!.body)); searches.push(b); return onSearch(b.pagination.page) }
    if (url.includes('/v3/games/')) return modAnswer()
    const link = /\/files\/(\d+)\/download_link/.exec(url)
    if (link) return reply([{ name: 'cdn', URI: `${base}/${link[1] === '4532' ? 'cloud.zip' : `tex_${link[1]}.pak`}` }])
    throw new Error(`offline: ${url}`)
  })
  // An Unreal game, laid out as FF7 Remake is.
  install = mkdtempSync(join(tmpdir(), 'himo-ff7-'))
  mkdirSync(join(install, 'End', 'Content', 'Paks'), { recursive: true })
  mkdirSync(join(install, 'End', 'Binaries', 'Win64'), { recursive: true })
  writeFileSync(join(install, 'End', 'Binaries', 'Win64', 'ff7remake_.exe'), 'MZ')
  game = (await games.addCustomGame('FF7 Test', install)).id
  games.setLinks(game, { nexus: 'finalfantasy7remake' })
}, 30_000)
beforeEach(async () => {
  page = collection()
  searches = []
  modAnswer = () => reply({ data: { name: 'HD 4K 8K texture collection', version: '1.5', author: 'cisi', description: 'Paks&#92;~mods &amp; more<br />[b]Pick[/b] what you like' } })
  for (const m of mods()) await games.uninstall(game, m.key)
})
afterAll(() => { server.close(); vi.unstubAllGlobals() })

describe('several files of one mod', () => {
  it('say what’s wrong once, and only about these mods', async () => {
    const f = games.folderOf(game)
    const lacks = (key: string): InstalledMod => ({ key, source: 'local', sourceId: key, name: `Old ${key}`, enabled: true, priority: 1, installedAt: '', files: 1, requires: [{ name: 'Thing', source: 'nexus', modId: '99999' }] })
    mkdirSync(f.modDir('lacks1'), { recursive: true })
    writeFileSync(join(f.modDir('lacks1'), 'a.txt'), 'a')
    f.save({ ...f.load(), mods: [lacks('lacks1')] })
    const r = await run('install_mod', { site: 'nexus', id: '1977', files: ['6486', '6487'] })
    expect(r.requests.map((x: any) => x.status)).toEqual(['installed', 'installed'])
    expect(JSON.stringify(r)).not.toMatch(/Old lacks1|other_files_of_this_mod|mods_missing_something/)
    // Turning something else on or off doesn't bring it up either; asked for, it's there.
    expect(await run('set_mod_enabled', { mod: r.requests[0].key, on: false })).not.toHaveProperty('mods_missing_something')
    expect((await run('list_installed_mods')).mods.find((m: any) => m.key === 'lacks1').needs).toEqual(['Thing (missing)'])
  }, 20_000)

  it('stay side by side, and the answer says which is which', async () => {
    const one = await add(6486)
    expect(one).toMatchObject({ status: 'installed', file: '6486', name: 'HD 4K 8K texture collection', file_name: '1) player addons' })
    const two = await add(6487)
    expect(two).toMatchObject({ status: 'installed', file: '6487', other_files_of_this_mod: [{ key: one.key, file: '6486' }] })
    expect(two.replaced).toBeUndefined()
    expect(files()).toEqual(['6486', '6487'])
    expect(two.key).not.toBe(one.key)
    expect(by(6486).priority).not.toBe(by(6487).priority)
    expect(inGame('tex_6486.pak') && inGame('tex_6487.pak')).toBe(true)
    const list = (await run('list_installed_mods')).mods
    expect(list.map((m: any) => m.file).sort()).toEqual(['6486', '6487'])
    const read = await run('get_mod', { site: 'nexus', id: '1977' })
    expect(read.files.map((f: any) => [f.file, f.installed])).toEqual([['6487', true], ['6491', undefined], ['6486', true]])
  }, 20_000)

  it('started together all survive, and one asked for twice is one install', async () => {
    const all = [jobs.trackedInstall(game, 'nexus', '1977', '6486'), jobs.trackedInstall(game, 'nexus', '1977', '6487'), jobs.trackedInstall(game, 'nexus', '1977', '6491'), jobs.trackedInstall(game, 'nexus', '1977', '6487')]
    expect(all[3]!.id).toBe(all[1]!.id)
    expect(await Promise.all(all.map((j) => j.done))).toEqual([true, true, true, true])
    expect(files()).toEqual(['6486', '6487', '6491'])
  }, 20_000)

  it('asked for while another is installing get requests of their own, and are installed', async () => {
    const wait = agents.waits.answer
    agents.waits.answer = 1
    try {
      const first = await add(6486)
      expect(first.status).toBe('installing')
      // The same file again is the same request; other files aren't.
      const [again, two, three] = await Promise.all([add(6486), add(6487), add(6491)])
      expect(again.request).toBe(first.request)
      expect(new Set([first, two, three].map((r) => r.request)).size).toBe(3)
      const { requests } = await run('request_status', { requests: [first, two, three].map((r) => r.request), wait: 15 })
      expect(requests.map((r: any) => [r.status, r.file])).toEqual([['installed', '6486'], ['installed', '6487'], ['installed', '6491']])
      expect(files()).toEqual(['6486', '6487', '6491'])
    } finally { agents.waits.answer = wait }
  }, 20_000)

  it('can be asked for in one call, each with its own answer', async () => {
    const r = await run('install_mod', { site: 'nexus', id: '1977', files: ['6486', '6491'] })
    expect(r.requests.map((x: any) => [x.status, x.file])).toEqual([['installed', '6486'], ['installed', '6491']])
    expect((await run('request_status', { requests: r.requests.map((x: any) => x.request), wait: 1 })).requests).toHaveLength(2)
    await expect(run('install_mod', { site: 'nexus', id: '1977', files: ['6486', 'nope'] })).rejects.toThrow(/no such file/)
  }, 20_000)

  it('are turned off and removed one at a time', async () => {
    await run('install_mod', { site: 'nexus', id: '1977', files: ['6486', '6487', '6491'] })
    await run('set_mod_enabled', { mod: '1) player addons', on: false })
    expect(mods().filter((m) => m.enabled).map((m) => m.fileId).sort()).toEqual(['6487', '6491'])
    expect(inGame('tex_6486.pak')).toBe(false)
    expect(inGame('tex_6487.pak')).toBe(true)
    await expect(run('remove_mod', { mod: 'HD 4K 8K texture collection' })).rejects.toThrow(/More than one mod[\s\S]*logos and artwork/)
    await run('remove_mod', { mod: by(6487).key })
    expect(files()).toEqual(['6486', '6491'])
    expect(inGame('tex_6491.pak')).toBe(true)
  }, 20_000)

  it('installed again take their own place, once', async () => {
    await add(6486); await add(6487)
    await games.setEnabled(game, by(6486).key, false)
    const before = by(6486)
    const again = await add(6486)
    expect(again.replaced).toBeUndefined()
    expect(files()).toEqual(['6486', '6487'])
    expect(by(6486)).toMatchObject({ enabled: false, priority: before.priority })
  }, 20_000)

  it('update by themselves, keeping their place and staying off', async () => {
    await add(6491); await add(6486); await add(6487)
    await games.setEnabled(game, by(6491).key, false)
    const old = by(6491)
    // The page's own version is 1.5 and every file says 1.0: that's no update.
    await updates.checkUpdates([game])
    expect(games.detail(game).updates).toEqual({})
    release()
    const r = await run('update_mods')
    expect(r).toMatchObject({ status: 'updated', updated: [{ was_key: old.key, file_name: '2) named NPCs', from: '1.0', to: '1.5' }] })
    expect(files()).toEqual(['6486', '6487', '6657'])
    expect(by(6657)).toMatchObject({ enabled: false, priority: old.priority, version: '1.5' })
    expect((await run('update_mods')).status).toBe('up_to_date')
  }, 20_000)

  it('a newer version from the page replaces only the file it’s a version of, and says so; an older one doesn’t', async () => {
    await add(6486); await add(6491)
    release()
    expect((await run('get_mod', { site: 'nexus', id: '1977' })).files.find((f: any) => f.file === '6657').would_replace).toMatchObject({ key: by(6491).key })
    expect(await add(6657)).toMatchObject({ replaced: { name: '2) named NPCs', version: '1.0' } })
    expect(files()).toEqual(['6486', '6657'])
    page = page.map((f) => ({ ...f, category: 'OLD_VERSION' }))
    await add(6491)
    expect(files()).toEqual(['6486', '6491', '6657'])
    // Both versions there, and the older one updated: they become one.
    await jobs.updateMod(game, by(6491).key).done
    expect(files()).toEqual(['6486', '6491', '6657'].filter((f) => mods().some((m) => m.fileId === f)))
    expect(mods().filter((m) => m.fileId === '6657')).toHaveLength(1)
  }, 20_000)

  it('replace another only when told to', async () => {
    await add(6486); await add(6487)
    const { key, priority } = by(6486)
    expect(await add(6491, { replace: key })).toMatchObject({ replaced: { key, name: '1) player addons' } })
    expect(files()).toEqual(['6487', '6491'])
    expect(by(6491).priority).toBe(priority)
    await run('install_mod', { site: 'nexus', id: '1334' })
    await expect(add(6486, { replace: mods().find((m) => m.sourceId === '1334')!.key })).rejects.toThrow(/isn’t a file of this mod/)
  }, 20_000)

  it('lists from before Himo kept files’ names still work, and learn them', async () => {
    await add(6486); await add(6491)
    const f = games.folderOf(game)
    const s = f.load()
    f.save({ ...s, mods: s.mods.map(({ modName: _m, fileName: _f, file: _n, ...m }) => m) })
    release()
    await updates.checkUpdates([game])
    expect(games.detail(game).updates).toEqual({ [by(6491).key]: { version: '1.5', fileId: '6657' } })
    await vi.waitFor(() => expect(by(6486)).toMatchObject({ modName: 'HD 4K 8K texture collection', fileName: '1) player addons' }))
    await add(6487)
    await jobs.updateMod(game, by(6491).key).done
    expect(files()).toEqual(['6486', '6487', '6657'])
  }, 20_000)

  it('are told apart by requirements: one that’s off doesn’t hide one that’s on', async () => {
    const { withStatus } = await import('../src/main/loaders')
    await add(6486); await add(6487)
    await games.setEnabled(game, by(6486).key, false)
    const need = [{ name: 'Textures', source: 'nexus' as const, modId: '1977' }]
    const engine = games.detail(game).engine
    expect(withStatus(need, mods(), engine)[0]!.status).toBe('installed')
    await games.setEnabled(game, by(6487).key, false)
    expect(withStatus(need, mods(), engine)[0]!.status).toBe('disabled')
  }, 20_000)

  it('are matched one to one with an account’s list', async () => {
    const { pairUp } = await import('../src/main/mods/same')
    await add(6486)
    const want = (fileId: string, name: string, more = {}) => ({ source: 'nexus' as const, sourceId: '1977', fileId, name, fileName: name, ...more })
    const list = [want('6487', '1) logos and artwork'), want('6480', '1) player addons', { file: '1 player addons' }), want('6491', '2) named NPCs', { file: '2 named npcs' })]
    expect([...pairUp(list, mods()).keys()]).toEqual([1])
    expect([...pairUp([{ source: 'gamebanana', sourceId: '5', fileId: '1', name: 'Hat' }], [{ ...by(6486), source: 'gamebanana', sourceId: '5', fileId: '2', name: 'Hat', file: undefined, fileName: undefined }]).keys()]).toEqual([0])
  }, 20_000)
})

describe('GameBanana, which doesn’t link versions', () => {
  it('goes by the name and date, never by the page alone', async () => {
    const { olderThan, newestOf } = await import('../src/main/sources/files')
    const all = [{ id: '3', name: 'Suit v1.1.zip', at: 3 }, { id: '2', name: 'Hat.zip', at: 2 }, { id: '1', name: 'Suit v1.0.zip', at: 1 }]
    expect(olderThan(all, all[0]!, true)).toEqual(['1'])
    expect(olderThan(all, all[1]!, true)).toEqual([])
    expect(olderThan(all, all[2]!, true)).toEqual([])
    expect(newestOf(all, { from: '1' })!.id).toBe('3')
    expect(newestOf(all, { from: '2' })!.id).toBe('2')
    // Gone from the page: the main file took its place, unless that's one the user has as well.
    expect(newestOf(all, { from: '0' })!.id).toBe('3')
    expect(newestOf(all, { from: '0', others: ['3'] })).toBeUndefined()
  })
})

describe('mods that come in versions', () => {
  it('are listed before and after installing, one can be chosen, and the readme stays out of the game', async () => {
    const cloud = { site: 'nexus', id: '1334' }
    expect((await run('get_mod', cloud)).files[0].choose_one).toEqual([{ versions: ['CGI', 'PS1', 'Remake'] }])
    await expect(run('install_mod', { ...cloud, version_choice: 'PS5' })).rejects.toThrow(/CGI, PS1, Remake/)
    const r = await run('install_mod', cloud)
    expect(r).toMatchObject({ status: 'installed', choose_one: [{ versions: ['CGI', 'PS1', 'Remake'] }] })
    expect(inGame('README.txt')).toBe(false)
    expect((await run('list_mod_files', { mod: r.key })).mods[0].files).toContainEqual({ path: 'End/Content/Paks/~mods/README.txt', state: 'turned_off' })
    const chosen = await run('choose_version', { mod: r.key, version: 'cgi' })
    expect(chosen.choose_one).toBeUndefined()
    expect(['CGI', 'PS1', 'Remake'].map((v) => inGame(`zzCloudHyperHD_${v}.pak`))).toEqual([true, false, false])
    await run('choose_version', { mod: r.key, version: 'Remake' })
    expect(['CGI', 'PS1', 'Remake'].map((v) => inGame(`zzCloudHyperHD_${v}.pak`))).toEqual([false, false, true])
    await run('choose_version', { mod: r.key, all: true })
    expect(['CGI', 'PS1', 'Remake'].every((v) => inGame(`zzCloudHyperHD_${v}.pak`))).toBe(true)
    expect(inGame('README.txt')).toBe(false)
    await games.uninstall(game, r.key)
    expect((await run('install_mod', { ...cloud, version_choice: 'PS1' })).choose_one).toBeUndefined()
    expect(['CGI', 'PS1', 'Remake'].map((v) => inGame(`zzCloudHyperHD_${v}.pak`))).toEqual([false, true, false])
  }, 20_000)
})

describe('what an agent is told', () => {
  it('searches from the first page', async () => {
    onSearch = (n) => reply({ data: { mods: n === 1 ? [{ game_scoped_id: '1808', name: 'Jiggle Physics for Tifa' }] : [] }, meta: { total_count: 1 } })
    const r = await run('search_mods', { query: 'physics', site: 'nexus' })
    expect(searches[0]).toMatchObject({ query: 'physics', pagination: { page: 1 } })
    expect(r.results[0].mods.map((m: any) => m.id)).toEqual(['1808'])
    expect((await run('search_mods', { query: 'physics', site: 'nexus', page: 2 })).results[0]).toMatchObject({ note: 'There are no more pages.', mods: [] })
    expect(searches[1]!.pagination.page).toBe(2)
  })
  it('hears of a site’s error or limit, not an empty list', async () => {
    onSearch = () => reply({}, 429, { 'Retry-After': '30' })
    const limited = (await run('search_mods', { query: 'luma', site: 'nexus' })).results[0]
    expect(limited).toEqual({ site: 'nexus', error: expect.stringMatching(/limiting[\s\S]*30 seconds/) })
    onSearch = () => reply({ detail: 'Down for maintenance' }, 503)
    expect((await run('search_mods', { query: 'luma', site: 'nexus' })).results[0].error).toMatch(/503: Down for maintenance/)
  })
  it('can ask for a category, and what’s popular lately', async () => {
    onSearch = () => reply({ data: { mods: [] }, meta: { total_count: 0 } })
    await run('search_mods', { sort: 'trending', days: 30, site: 'nexus' })
    const since = Date.parse((searches[0]!.filters.created_at as { gte: string }).gte)
    expect(Math.round((Date.now() - since) / 86_400_000)).toBe(30)
    expect((await run('search_mods', { category: 'visuals', query: 'luma', site: 'nexus' })).results[0].mods[0].id).toBe('1974')
    expect(searches[1]!.filters.categoryName).toEqual([{ value: 'Visuals', op: 'EQUALS' }])
    expect((await run('search_mods', { category: 'Hats', site: 'nexus' })).results[0].error).toMatch(/no category “Hats”[\s\S]*Visuals, Characters/)
  })
  it('gets a page’s summary, sizes, dates and changes, in plain characters', async () => {
    release()
    const r = await run('get_mod', { site: 'nexus', id: '1977' })
    expect(r.summary).toBe('Upscaled & regenerated')
    expect(r.description).toBe('Paks\\~mods & more\nPick what you like')
    expect(r.files.find((f: any) => f.file === '6487')).toMatchObject({ size: 13 * 1024, uploaded: '1970-01-01T00:01:41.000Z' })
    expect(r.changelog).toEqual([{ version: '1.5', date: expect.any(String), changes: ['fixed one more issue'] }, { version: '1.0', date: expect.any(String), changes: ['first release'] }])
  })
  it('hears why a page can’t be read: hidden by its author, or the account’s age', async () => {
    modAnswer = () => reply({ detail: 'This mod is set to hidden' }, 403)
    await expect(run('get_mod', { site: 'nexus', id: '1941' })).rejects.toThrow(/author has hidden/)
    modAnswer = () => reply({ detail: 'Age verification required' }, 451)
    await expect(run('get_mod', { site: 'nexus', id: '1941' })).rejects.toThrow(/Verify your age/)
    // Refused to nobody in particular, it's asked again as the user.
    let asked = 0
    const ok = modAnswer
    modAnswer = () => (asked++ ? reply({ data: { name: 'Adult', adult_content: true } }) : ok())
    expect((await run('get_mod', { site: 'nexus', id: '1941' })).name).toBe('Adult')
  })
  it('sees which mods clash', async () => {
    const f = games.folderOf(game)
    const put = (key: string, name: string, paths: string[], priority: number): InstalledMod => {
      for (const p of paths) { mkdirSync(join(f.modDir(key), ...p.split('/').slice(0, -1)), { recursive: true }); writeFileSync(join(f.modDir(key), ...p.split('/')), name) }
      return { key, source: 'local', sourceId: name, name, enabled: true, priority, installedAt: '', files: paths.length }
    }
    f.save({ mods: [put('aaaa1111', 'Luma', ['End/Binaries/Win64/dxgi.dll', 'x/a.txt'], 1), put('bbbb2222', 'Fps', ['End/Binaries/Win64/dxgi.dll'], 2), put('cccc3333', 'Other', ['dxgi.dll'], 3)], deployment: null })
    await games.deployGame(game)
    const r = await run('list_mod_files')
    expect(r.clashes).toContainEqual({ kind: 'same_file', mods: [{ key: 'bbbb2222', name: 'Fps' }, { key: 'aaaa1111', name: 'Luma' }], in_game: 'Fps', count: 1, examples: ['End/Binaries/Win64/dxgi.dll'] })
    expect(r.mods.find((m: any) => m.name === 'Luma').files).toEqual([{ path: 'End/Binaries/Win64/dxgi.dll', state: 'overridden', by: 'Fps' }, 'x/a.txt'])
    expect((await run('list_installed_mods')).clashes).toHaveLength(1)
  })
})
