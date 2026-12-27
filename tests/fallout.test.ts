import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { f4seData, fakeDll, fakeExe, fakePlugin } from '../scripts/fake-pe.mjs'
import { sevenZip } from '../src/main/archive'
import { BETHESDA_GAMES } from '../src/main/bethesda/games'
import { holds, notesOn, readMasterlist, sortWithLoot, type Around } from '../src/main/bethesda/loot'
import { isLoose } from '../src/main/bethesda/setup'
import { checkDll, extenderVersions, fileVersion, madeFor } from '../src/main/bethesda/versions'
import { decide, findInstaller, lay, recall, type Env } from '../src/main/mods/fomod'
import { decodeText, parseXml } from '../src/main/mods/xml'
import type { BethesdaPlugin, Job, ModForMe } from '../src/shared/types'

const fo4 = BETHESDA_GAMES.find((g) => g.name === 'Fallout 4')!
const temp = (): string => mkdtempSync(join(tmpdir(), 'himo-fo4-'))
const put = (dir: string, files: Record<string, string | Buffer>): string => { for (const [f, data] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), data) } return dir }
const tree = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1).replaceAll('\\', '/')).sort()

describe('installers (FOMOD)', () => {
  const env = (active: string[] = [], gameVersion?: string): Env => ({ gameVersion, file: (p) => (active.includes(p.toLowerCase()) ? 'Active' : 'Missing') })
  const archive = (): string => {
    const dir = temp()
    cpSync('tests/fixtures/fomod', join(dir, 'Vault Armor 1.2'), { recursive: true })
    return put(dir, Object.fromEntries(['Core/VaultArmor.esp', 'Core/Meshes/armor.nif', 'textures 2k/armor.dds', 'Textures 4K/armor.dds', 'Extras/glow.dds', 'Extras/Patch.esp', 'Extras/normal.dds', 'Extras/light.txt'].map((f) => [`Vault Armor 1.2/${f}`, f])))
  }
  const installed = (dir: string, given = {}, e = env()): string[] => {
    const plan = findInstaller(dir, true)!
    const out = temp()
    lay(plan, decide(plan, e, given).files, out, 'Data')
    return tree(out)
  }

  it('asks what its author wrote, suggests what they do, and installs only what’s chosen', () => {
    const plan = findInstaller(archive(), true)!
    expect(plan.name).toBe('Vault Armor & Clothes')
    const now = decide(plan, env(), {})
    expect(now).toMatchObject({ asks: true, problems: [], choices: [{ step: 'Textures', group: 'Size', options: ['2K'] }, { step: 'Textures', group: 'Extras', options: [] }] })
    expect(now.steps.map((s) => s.name)).toEqual(['Textures'])
    expect(now.steps[0]!.groups[1]!.options.map((o) => [o.name, o.state, o.on])).toEqual([['Glowing numbers', 'optional', false], ['Patch for Armorsmith', 'unusable', false]])
    expect(installed(archive())).toEqual(['Data/Meshes/armor.nif', 'Data/Textures/armor.dds', 'Data/VaultArmor.esp', 'Data/light.txt'])
  })
  it('shows steps that depend on what was chosen, and what other mods are there', () => {
    const plan = findInstaller(archive(), true)!
    const big = { '1.1': ['1.1.2'] }
    expect(decide(plan, env(), big).steps.map((s) => s.name)).toEqual(['Textures', '4K extras'])
    expect(decide(plan, env(['armorsmith.esp']), {}).steps[0]!.groups[1]!.options[1]).toMatchObject({ state: 'recommended', on: true })
    // A choice in a step that isn't shown any more counts for nothing.
    expect(decide(plan, env(), { '1.1': ['1.1.1'], '2.1': ['2.1.1'] }).files.some((f) => f.source.endsWith('normal.dds'))).toBe(false)
    expect(installed(archive(), { ...big, '1.2': ['1.2.1'], '2.1': ['2.1.1'] })).toEqual(['Data/Meshes/armor.nif', 'Data/Textures/armor.dds', 'Data/Textures/glow.dds', 'Data/Textures/normal.dds', 'Data/VaultArmor.esp'])
  })
  it('says when a group has too few or too many', () => {
    const plan = findInstaller(archive(), true)!
    expect(decide(plan, env(), { '1.1': [] }).problems).toEqual(['Size: choose one.'])
    expect(decide(plan, env(), { '1.1': ['1.1.1', '1.1.2'] }).problems).toEqual(['Size: choose one.'])
  })
  it('remembers choices by name, and asks again only when something’s new or gone', () => {
    const plan = findInstaller(archive(), true)!
    const saved = decide(plan, env(), { '1.1': ['1.1.2'], '2.1': ['2.1.1'] }).choices
    expect(recall(plan, env(), saved)).toEqual({ given: { '1.1': ['1.1.2'], '1.2': [], '2.1': ['2.1.1'] }, whole: true })
    expect(recall(plan, env(), saved.filter((c) => c.group !== 'Extras')).whole).toBe(false)
    expect(recall(plan, env(), [{ step: 'Textures', group: 'Size', options: ['8K'] }]).whole).toBe(false)
  })
  it('never writes outside the game, or reads outside the archive', () => {
    const xml = (files: string): string => `<config><moduleName>x</moduleName><requiredInstallFiles>${files}</requiredInstallFiles></config>`
    const dir = put(temp(), { 'fomod/ModuleConfig.xml': xml('<file source="a.esp" destination="..\\..\\evil.esp"/><file source="..\\secret.txt" destination="s.txt"/><file source="A.ESP" destination="Data\\a.esp"/>'), 'a.esp': 'a' })
    expect(installed(dir)).toEqual(['Data/a.esp'])
  })
  it('gives a file to the higher priority, and copies one that’s wanted twice', () => {
    const dir = put(temp(), { 'fomod/moduleconfig.xml': '<config><requiredInstallFiles><file source="b" destination="t" priority="2"/><file source="a" destination="t" priority="1"/><file source="b" destination="u"/></requiredInstallFiles></config>', a: 'a', b: 'b' })
    const plan = findInstaller(dir, true)!
    const out = temp()
    lay(plan, decide(plan, env(), {}).files, out, 'Data')
    expect([readFileSync(join(out, 'Data/t'), 'utf8'), readFileSync(join(out, 'Data/u'), 'utf8')]).toEqual(['b', 'b'])
  })
  it('reads UTF-16, stray tags and bare ampersands', () => {
    expect(decodeText(Buffer.from('\ufeff<a b="ü"/>', 'utf16le'))).toBe('<a b="ü"/>')
    expect(parseXml('<!DOCTYPE x [<!ENTITY a "b">]><X><A n=\'1 & 2\'>t &amp; u</b></A><![CDATA[<c>]]></X>').children[0]).toMatchObject({ name: 'x', text: '<c>', children: [{ name: 'a', attrs: { n: '1 & 2' }, text: 't & u' }] })
  })
  it('offers numbered folders as parts, and only those', () => {
    const plan = findInstaller(put(temp(), { '00 Core/a.esp': 'a', '10 Blue/Textures/a.dds': 'b', 'Docs/readme.txt': '' }), true)!
    expect(decide(plan, env(), {}).steps[0]!.groups[0]!.options.map((o) => [o.name, o.on])).toEqual([['Core', true], ['Blue', false]])
    expect(findInstaller(put(temp(), { '00 Core/a.esp': 'a', 'Data/b.esp': 'b' }), true)).toBeNull()
    expect(findInstaller(put(temp(), { '00 Core/a.esp': 'a', '10 Blue/a.dds': 'b' }), false)).toBeNull()
  })
  it('doesn’t run an installer that’s a program', () => {
    expect(() => findInstaller(put(temp(), { 'fomod/script.cs': '' }), true)).toThrow(/doesn’t run/)
  })
})

describe('versions', () => {
  const file = (data: Buffer, name = 'x.dll'): string => join(put(temp(), { [name]: data }), name)
  const NEW = '1.11.240.0'

  it('reads a game’s version', () => {
    expect(fileVersion(file(fakeExe('1.10.163.0')))).toBe('1.10.163.0')
    expect(fileVersion(file(Buffer.from('vanilla')))).toBeUndefined()
  })
  it('tells which .dll mods F4SE loads', () => {
    const old = file(fakeDll(['F4SEPlugin_Query', 'F4SEPlugin_Load']))
    const both = file(fakeDll(['F4SEPlugin_Query', 'F4SEPlugin_Load', 'F4SEPlugin_Version'], f4seData({ versions: [NEW] })))
    const free = file(fakeDll(['F4SEPlugin_Load', 'F4SEPlugin_Version'], f4seData({ address: 4, structure: 4 })))
    const ng = file(fakeDll(['F4SEPlugin_Load', 'F4SEPlugin_Version'], f4seData({ address: 2, structure: 2 })))
    expect(checkDll(old, fo4, '1.10.163.0')).toMatchObject({ wrong: undefined })
    expect(checkDll(old, fo4, NEW)).toMatchObject({ wrong: 'older' })
    expect(checkDll(both, fo4, NEW)!.wrong).toBeUndefined()
    expect(checkDll(both, fo4, '1.11.191.0')).toMatchObject({ wrong: 'newer' })
    expect(checkDll(free, fo4, NEW)).toEqual({ library: true })
    expect(checkDll(free, fo4, '1.10.163.0')).toMatchObject({ wrong: 'newer' })
    expect(checkDll(ng, fo4, '1.10.984.0')).toEqual({ library: true })
    expect(checkDll(ng, fo4, NEW)).toMatchObject({ wrong: 'older' })
    expect(checkDll(file(fakeDll(['DllMain'])), fo4, NEW)).toBeNull()
  })
  it('knows the loose files a game loads from those it doesn’t', () => {
    expect(['Data/Textures/a.dds', 'Data/MCM/Config/x/config.json', 'Data/Scripts/docs/a.pex'].every(isLoose)).toBe(true)
    expect(['Data/LICENSES/Buffout4-LICENSE', 'Data/Readme.md', 'Data/fomod/info.xml', 'Data/F4SE/Plugins/a.toml', 'Data/A - Main.ba2', 'Data/a.esp', 'f4se_loader.exe'].some(isLoose)).toBe(false)
  })
  it('finds an extender’s version, and the file on a page made for the game’s', () => {
    // In the game's folder and in the mod's: still one version.
    expect(extenderVersions(['f4se_1_10_163.dll', 'f4se_1_10_163.dll'])).toEqual(['1.10.163'])
    expect(extenderVersions(['f4se_1_11_240.dll', 'f4se_loader.exe', 'skse64_1_6_1170.dll'])).toEqual(['1.11.240', '1.6.1170'])
    const f4se = [{ id: '1', name: 'F4SE', version: '0.6.23', description: 'Game version 1.10.163 required.' }, { id: '2', name: 'F4SE', version: '0.7.7', description: 'Game version 1.11.191 required.' }, { id: '3', name: 'F4SE', version: '0.7.8', description: 'Game version 1.11.191 required.' }]
    expect(madeFor(f4se, '1.10.163.0')!.id).toBe('1')
    expect(madeFor(f4se, '1.11.191.0')!.id).toBe('3')
    expect(madeFor(f4se, '1.11.19.0')).toBeUndefined()
    expect(madeFor([{ id: '4', name: 'Address Library', version: '1.10.163.0' }, { id: '5', name: 'All in One for 1.10.163', version: '1.11.240.0' }], '1.10.163.0')!.id).toBe('4')
  })
})

const LIST = `
prelude: []
groups:
  - name: Early
  - name: default
    after: [Early]
  - name: Late
    after: [default]
plugins:
  - name: 'Fixes.esp'
    group: Early
  - name: 'Weather.*\\.esp'
    group: Late
  - name: 'Guns.esp'
    after: ['Sounds.esp']
    req:
      - name: 'Lib.esm'
        display: '[The Library](https://example.com)'
    inc: ['OldGuns.esp']
    msg:
      - type: warn
        content: 'Use **{0}** with F4SE.'
        subs: ['Guns Fix']
        condition: 'file("../f4se_loader.exe") and not active("Guns Fix.esp")'
      - type: say
        content: [{ lang: de, text: Nein }, { lang: en, text: Never }]
        condition: 'version("../Fallout4.exe", "1.11.0", <)'
`
describe('LOOT’s list', () => {
  const list = readMasterlist(LIST)
  const install = put(temp(), { 'f4se_loader.exe': 'x', 'Fallout4.exe': fakeExe('1.11.240.0'), 'Data/OldGuns.esp': fakePlugin(), 'Data/F4SE/Plugins/a.dll': 'x', 'Data/F4SE/Plugins/b.dll': 'x' })
  const names = (dir: string): string[] => { try { return readdirSync(join(install, dir)) } catch { return [] } }
  const a: Around = { install, active: (n) => n === 'oldguns.esp', isMaster: () => false, staged: () => undefined, names }

  it('answers its conditions', () => {
    for (const yes of ['file("../f4se_loader.exe")', 'file("F4SE/Plugins/[ab]\\.dll")', 'many("F4SE/Plugins/.*\\.dll")', 'not file("no.esp") and (file("no.esp") or active("OldGuns.esp"))', 'version("../Fallout4.exe", "1.11.240.0", ==)', 'version("../Fallout4.exe", "1.9", >)', 'version("no.dll", "1.0", <)', `checksum("F4SE/Plugins/a.dll", ${crc32('x').toString(16)})`]) expect(holds(yes, a), yes).toBe(true)
    for (const no of ['file("no.esp")', 'not active("OldGuns.esp")', 'many("F4SE/Plugins/a.*")', 'file("../../outside")']) expect(holds(no, a), no).toBe(false)
    for (const huh of ['new_function("x")', 'file("a"', 'nonsense']) expect(holds(huh, a), huh).toBeUndefined()
  })
  it('says what a plugin lacks and doesn’t go with', () => {
    expect(notesOn(list, 'GUNS.esp', a)).toEqual([{ level: 'error', text: 'Needs The Library, which isn’t here.' }, { level: 'error', text: 'Doesn’t go with OldGuns.esp.' }, { level: 'warn', text: 'Use Guns Fix with F4SE.' }])
    expect(notesOn(list, 'Other.esp', a)).toEqual([])
  })
  it('sorts: masters, rules, groups, and otherwise as they were', () => {
    const p = (name: string, masters: string[] = [], master = false): BethesdaPlugin => ({ name, mod: 'm', modName: 'M', on: true, masters, missing: [], master, light: false, notes: [] })
    const sorted = sortWithLoot([p('Weather X.esp'), p('Guns.esp'), p('Zed.esp'), p('Patch.esp', ['Weather X.esp']), p('Sounds.esp'), p('Fixes.esp'), p('Lib.esm', [], true)], list, a, fo4, () => '')
    expect(sorted.map((x) => x.name)).toEqual(['Lib.esm', 'Fixes.esp', 'Zed.esp', 'Sounds.esp', 'Guns.esp', 'Weather X.esp', 'Patch.esp'])
  })
})

describe('a whole Fallout 4', () => {
  const ID = '377160'
  let games: typeof import('../src/main/games')
  let jobs: typeof import('../src/main/jobs')
  let agents: typeof import('../src/main/agentAccess')
  let server: Server
  let steam: string
  const served: string[] = []
  let version = '1.0'
  const mod = (key: string) => games.detail(ID).mods.find((m) => m.key === key)
  const problems = (): string[] => games.detail(ID).bethesda!.problems.map((p) => p.kind)
  const waiting = async (id: string): Promise<Job> => { await vi.waitFor(() => expect(jobs.jobs().find((j) => j.id === id)?.status).toBe('choosing'), { timeout: 10_000 }); return jobs.jobs().find((j) => j.id === id)! }

  beforeAll(async () => {
    const store = await import('../src/main/store')
    store.paths.data = temp()
    steam = temp()
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    games = await import('../src/main/games')
    jobs = await import('../src/main/jobs')
    agents = await import('../src/main/agentAccess')
    await games.scan()
    store.updateSettings({ onboarded: true })
    // The mod as a download: the fixture, zipped.
    const zip = join(temp(), 'Vault.zip')
    execFileSync(sevenZip(), ['a', '-tzip', zip, `${join(games.folderOf(ID).modDir('d1e2f3a4'), 'Data')}/*`])
    server = createServer((q, r) => { served.push(q.url!); r.end(q.url!.includes('.zip') ? readFileSync(zip) : 'x') }).listen(0)
    await new Promise((r) => server.once('listening', r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    vi.spyOn(jobs.SOURCES.nexus, 'detail').mockImplementation(async (_g, id) => ({ source: 'nexus', id, name: 'Vault Armor', author: 'A', summary: '', version, url: `https://www.nexusmods.com/fallout4/mods/${id}`, description: '', descriptionFormat: 'bbcode', images: [], requirements: [], files: id === '42147' ? [{ id: '1', name: 'F4SE', version: '0.7.9', description: 'Game version 1.11.240 required.' }, { id: '2', name: 'F4SE', version: '0.6.23', description: 'Game version 1.10.163 required.' }] : [{ id: version, name: 'Vault', version }] }))
    vi.spyOn(jobs.SOURCES.nexus, 'resolve').mockImplementation(async (_g, id, fileId) => ({ sourceId: id, fileId: fileId ?? version, version, name: 'Vault Armor', modName: 'Vault Armor', downloads: [id === '42147' ? { host: 'direct', url: `${base}/f4se_1_11_240.dll`, name: 'f4se_1_11_240.dll' } : { host: 'direct', url: `${base}/Vault${version}.zip`, name: `Vault${version}.zip` }], hints: {} }))
    // LOOT's list, without the internet.
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (String(url).includes('raw.githubusercontent.com/loot/') ? new Response(LIST) : real(url, init)))
  }, 30_000)
  afterAll(() => { server?.close(); vi.unstubAllGlobals() })

  it('says what’s wrong with it', () => {
    const d = games.detail(ID)
    expect(d.bethesda).toMatchObject({ version: '1.11.240', counts: { full: 3, fullMax: 254 } })
    expect(problems()).toEqual(['extender-missing', 'dll', 'address-library', 'loose-files', 'masters'])
    expect(d.bethesda!.problems[1]!.text).toContain('OldFixes.dll (Old Fixes, made for an older version of the game)')
    expect(d.notSetUp).toEqual({ d1e2f3a4: true })
  })

  it('runs an installer that never ran, from the mod’s own folder', async () => {
    const { id, done } = jobs.chooseAgain(ID, 'd1e2f3a4')
    await waiting(id)
    expect(jobs.modInstaller(id)!.steps.map((s) => s.name)).toEqual(['Textures'])
    expect(jobs.modInstaller(id, { '1.1': ['1.1.2'] })!.steps).toHaveLength(2)
    expect(() => jobs.answerInstaller(id, { '1.1': [] })).toThrow(/choose one/)
    jobs.answerInstaller(id, { '1.1': ['1.1.2'] })
    expect(await done).toBe(true)
    const d = games.detail(ID)
    expect(d.notSetUp).toEqual({})
    const now = d.mods.find((m) => m.name === 'Vault Armor')!
    expect(now.priority).toBe(5)
    expect(games.folderOf(ID).files(now.key).sort()).toEqual(['Data/Meshes/armor.nif', 'Data/Textures/armor.dds', 'Data/VaultArmor.esp'])
    expect(readFileSync(join(games.folderOf(ID).modDir(now.key), 'Data/Textures/armor.dds'), 'utf8')).toBe('Textures 4K/armor.dds')
    await games.uninstall(ID, now.key)
  }, 20_000)

  it('asks once, and an update keeps the choices', async () => {
    const first = jobs.trackedInstall(ID, 'nexus', '500')
    await waiting(first.id)
    expect(mod('x')).toBeUndefined()
    jobs.answerInstaller(first.id, { '1.1': ['1.1.2'], '1.2': ['1.2.1'] })
    expect(await first.done).toBe(true)
    const was = games.detail(ID).mods.find((m) => m.sourceId === '500')!
    expect(was.choices).toContainEqual({ step: 'Textures', group: 'Size', options: ['4K'] })
    version = '1.1'
    expect(await jobs.updateMod(ID, was.key).done).toBe(true)
    const next = games.detail(ID).mods.filter((m) => m.sourceId === '500')
    expect(next).toMatchObject([{ version: '1.1', choices: was.choices }])
    // Choosing again starts from what was chosen.
    const again = jobs.chooseAgain(ID, next[0]!.key)
    await waiting(again.id)
    expect(jobs.modInstaller(again.id)!.steps[0]!.groups[0]!.options.map((o) => o.on)).toEqual([false, true])
    jobs.cancel(again.id)
    expect(await again.done).toBe(false)
    expect(jobs.jobs().some((j) => j.id === again.id)).toBe(false)
    expect(games.detail(ID).mods.find((m) => m.sourceId === '500')).toMatchObject({ key: next[0]!.key })
    expect(readdirSync(games.folderOf(ID).root).filter((f) => f.startsWith('.work-'))).toEqual([])
  }, 30_000)

  it('gets the script extender made for this version of the game', async () => {
    const resolveIt = vi.mocked(jobs.SOURCES.nexus.resolve)
    expect(await jobs.installSetup(ID, 'extender').done).toBe(true)
    expect(resolveIt.mock.lastCall!.slice(1, 3)).toEqual(['42147', '1'])
    const exe = join(steam, 'steamapps/common/Fallout 4/Fallout4.exe')
    const now = readFileSync(exe)
    writeFileSync(exe, fakeExe('1.12.1.0'))
    const failed = jobs.installSetup(ID, 'extender')
    expect(await failed.done).toBe(false)
    expect(jobs.jobs().find((j) => j.id === failed.id)!.error).toMatch(/no F4SE for version 1\.12\.1/)
    writeFileSync(exe, now)
    await games.uninstall(ID, games.detail(ID).mods.find((m) => m.sourceId === '42147')!.key)
  }, 20_000)

  it('is all there for agents', async () => {
    const list = agents.tools({ ask: () => false, tell: () => {} })
    const run = async (name: string, args: Record<string, unknown>) => { const t = await list.find((x) => x.name === name)!.run({ game: 'Fallout 4', ...args }, 'Test') as string; return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)) }
    const asked = await run('install_mod', { site: 'nexus', id: '600' })
    expect(asked).toMatchObject({ status: 'choose_options', steps: [{ step: 'Textures', groups: [{ group: 'Size', choose: 'exactly one', options: [{ option: '1.1.1', chosen: true, author_says: 'recommended' }, { option: '1.1.2', chosen: false }] }, {}] }] })
    expect(jobs.jobs().find((j) => j.status === 'choosing')!.byAgent).toBe(true)
    await expect(run('choose_options', { request: asked.request, options: ['9.9.9'] })).rejects.toThrow(/no option/)
    await expect(run('choose_options', { request: asked.request, options: ['1.2.2'] })).rejects.toThrow(/can’t be used/)
    // 4K brings up a step the agent hasn't seen: it's shown before anything is installed.
    const more = await run('choose_options', { request: asked.request, options: ['1.1.2'] })
    expect(more).toMatchObject({ status: 'choose_options', note: expect.stringMatching(/more steps/), steps: [{}, { step: '4K extras' }] })
    const done = await run('choose_options', { request: asked.request, options: ['2.1.1'] })
    expect(done.status).toBe('installed')
    expect(JSON.stringify(done)).toContain('4K extras / Normal maps: Detailed')
    expect(done.game_problems.length).toBeGreaterThan(0)

    const game = await run('check_game', {})
    expect(game).toMatchObject({ version: '1.11.240', script_extender: { name: 'F4SE', installed: false }, notes_from: 'LOOT’s masterlist' })
    const changed = await run('change_plugins', { sort: true, allow_loose_files: true, turn_off: ['vaultarmor.esp'] })
    const order = changed.load_order as string[]
    expect(order.indexOf('Weapons.esp')).toBeLessThan(order.indexOf('Weapons Patch.esp'))
    expect(order).toContain('VaultArmor.esp (off)')
    expect(changed.game_problems.map((p: { problem: string }) => p.problem).join()).not.toMatch(/loose|load before/)
    expect(existsSync(join(steam, 'user/Documents/My Games/Fallout4/Fallout4Custom.ini'))).toBe(true)
    const moved = await run('change_plugins', { move: { plugin: 'VaultArmor.esp', after: 'Weapons Patch.esp' } })
    expect((moved.load_order as string[]).at(-1)).toBe('VaultArmor.esp (off)')
    await expect(run('change_plugins', { turn_off: ['Nope.esp'] })).rejects.toThrow(/None of the mods/)
    // Again, to have it otherwise.
    const again = await run('choose_options', { mod: games.detail(ID).mods.find((m) => m.sourceId === '600')!.key })
    expect(again.steps[0].groups[0].options.map((o: { chosen: boolean }) => o.chosen)).toEqual([false, true])
    expect((await run('choose_options', { request: again.request, options: ['1.1.1'] })).status).toBe('installed')
    expect(games.detail(ID).mods.find((m) => m.sourceId === '600')!.choices![0]!.options).toEqual(['2K'])
  }, 30_000)

  it('leaves the plugins and options of the user’s own mods alone in Mod It for Me', async () => {
    const { tools } = await import('../src/main/modForMe')
    const theirs = tools({ gameId: ID, added: [], picks: [], answers: { adult: 'none' } } as unknown as ModForMe, {} as Parameters<typeof tools>[1])
    const run = (name: string, args: Record<string, unknown>) => theirs.find((t) => t.name === name)!.run(args, 'x')
    await expect(run('change_plugins', { turn_off: [' weapons.ESP '] })).rejects.toThrow(/player had Weapons before/)
    await expect(run('choose_options', { mod: games.detail(ID).mods.find((m) => m.sourceId === '600')!.key })).rejects.toThrow(/not yours to change/)
    expect(await run('change_plugins', { sort: true })).toContain('load_order')
  })

  it('writes plugins.txt, in order', async () => {
    await games.deployGame(ID)
    const lines = readFileSync(join(steam, 'user/Local/Fallout4/plugins.txt'), 'latin1').split('\r\n')
    expect(lines.indexOf('*Weapons.esp')).toBeLessThan(lines.indexOf('*Weapons Patch.esp'))
    expect(lines).toContain('VaultArmor.esp')
    rmSync(steam, { recursive: true, force: true })
  })
})
