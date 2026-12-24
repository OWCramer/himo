import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { paths, readJson, writeJson } from '../src/main/store'
import type { StudioItem, StudioProject } from '../src/shared/types'

/** AI Studio when things don't go to plan, with the stand-in agent (never a real one). */
const GAME = '489830'
let games: typeof import('../src/main/games')
let studio: typeof import('../src/main/studio/studio')
let agentLog = ''

function launcher(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'himo-agent-'))
  const script = resolve('scripts/fake-agent.mjs')
  const file = join(dir, process.platform === 'win32' ? `${name}.cmd` : name)
  writeFileSync(file, process.platform === 'win32' ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

const waitFor = async (check: () => boolean, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}
const kind = <K extends StudioItem['kind']>(p: StudioProject, k: K) => p.items.filter((i): i is Extract<StudioItem, { kind: K }> => i.kind === k)
const idle = async (id: string): Promise<StudioProject> => { await waitFor(() => !studio.project(id).running); return studio.project(id) }
/** Sends a message and answers what the agent asks. */
async function turn(id: string, text: string, allow = true, images: string[] = []): Promise<StudioProject> {
  await studio.send(id, text, [], images)
  await waitFor(() => {
    const p = studio.project(id)
    for (const a of kind(p, 'approval')) if (a.status === 'waiting') studio.answer(id, a.id, allow)
    return !p.running
  })
  return studio.project(id)
}
const modDir = (p: StudioProject): string => games.folderOf(p.gameId).modDir(p.modKey)
const saved = (id: string): string => join(paths.data, 'studio', 'projects', `${id}.json`)
const lastRun = (): { args: string[]; prompt: string } => JSON.parse(readFileSync(agentLog, 'utf8').trim().split('\n').at(-1)!) as { args: string[]; prompt: string }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

beforeAll(async () => {
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  process.env.LOCALAPPDATA = paths.data // Skyrim's plugins.txt is written under it
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  process.env.HIMO_AGENT_CLAUDE = launcher('claude')
  process.env.HIMO_AGENT_CODEX = launcher('codex')
  process.env.HIMO_FAKE_LOG = agentLog = join(paths.data, 'agent.log')
  games = await import('../src/main/games')
  studio = await import('../src/main/studio/studio')
  await games.scan()
})

describe('AI Studio, when the agent fails', () => {
  it('says once what to do when it’s signed out or missing', async () => {
    const p = await studio.create(GAME, 'Signed out', 'claude')
    const now = await turn(p.id, 'Hi [signed out]')
    expect(kind(now, 'assistant')).toHaveLength(0)
    expect(kind(now, 'note').filter((n) => n.tone === 'error').map((n) => n.text)).toEqual([expect.stringMatching(/isn’t signed in.*“claude” and type \/login.*send your message again/s)])
    const program = process.env.HIMO_AGENT_CLAUDE
    process.env.HIMO_AGENT_CLAUDE = join(paths.data, 'nowhere')
    try {
      await expect(studio.send(p.id, 'Again', [])).rejects.toThrow(/isn’t installed.*Install it from/)
      await expect(studio.create(GAME, 'x', 'claude')).rejects.toThrow(/Install it from/)
    } finally { process.env.HIMO_AGENT_CLAUDE = program }
    expect(studio.project(p.id).running).toBe(false)
    await expect(studio.send(p.id, '  ', [])).rejects.toThrow(/Write a message/)
  })

  it('shows what it changed before it failed, held out of the game, to undo', async () => {
    const p = await studio.create(GAME, 'Crash', 'claude')
    const now = await turn(p.id, 'Go [crash]')
    expect(kind(now, 'note').at(-1)).toMatchObject({ tone: 'error', text: 'Something broke' })
    expect(kind(now, 'changes')).toMatchObject([{ files: [{ path: 'half.txt', change: 'added' }], held: true }])
    await studio.undo(p.id, kind(now, 'changes')[0]!.id)
    expect(existsSync(join(modDir(p), 'half.txt'))).toBe(false)
  })

  it('starts over from the chat when the agent no longer has the session', async () => {
    const p = await studio.create(GAME, 'Old chat', 'claude')
    await turn(p.id, 'Paint it green', false)
    writeJson(saved(p.id), { ...studio.project(p.id), sessionId: 'gone' })
    const now = await turn(p.id, 'And blue')
    expect(now.sessionId).toBe('fake-session')
    expect(kind(now, 'note').at(-1)!.text).toMatch(/no longer had this chat/)
    expect(kind(now, 'note').some((n) => n.tone === 'error')).toBe(false)
    expect(lastRun().prompt).toMatch(/<earlier>[\s\S]*Paint it green[\s\S]*<\/earlier>[\s\S]*And blue/)
    expect(existsSync(join(modDir(p), 'hello.txt'))).toBe(true)
  })

  it('explains the agents’ errors', async () => {
    const { explainFailure, sessionGone } = await import('../src/main/studio/agents')
    const why = (text: string, id: 'claude' | 'codex' = 'claude') => explainFailure(id, new Error(text))
    expect(why('Claude usage limit reached')).toMatch(/reached a limit/)
    expect(why('Prompt is too long')).toMatch(/too long.*starts afresh/)
    expect(why("error: unknown option '--foo'")).toMatch(/too old.*claude update/)
    expect(why('stream disconnected before completion', 'codex')).toMatch(/internet connection/)
    expect(why('401 Unauthorized', 'codex')).toMatch(/codex login/)
    expect(why('Something else')).toBe('Something else')
    expect(sessionGone('Error: no rollout found for thread id 0199')).toBe(true)
    expect(sessionGone('File not found')).toBe(false)
  })
})

describe('AI Studio, stopped and closed', () => {
  it('stops a working agent, or one not started yet', async () => {
    const p = await studio.create(GAME, 'Stop', 'claude')
    await studio.send(p.id, 'Go [wait]', [])
    await waitFor(() => existsSync(join(modDir(p), 'half.txt')))
    studio.stop(p.id)
    let now = await idle(p.id)
    expect(kind(now, 'note').at(-1)!.text).toBe('Stopped.')
    expect(kind(now, 'changes')).toMatchObject([{ held: true }])
    const runs = readFileSync(agentLog, 'utf8')
    await studio.send(p.id, 'Never mind', [])
    studio.stop(p.id)
    now = await idle(p.id)
    expect(readFileSync(agentLog, 'utf8')).toBe(runs)
    expect(kind(now, 'note').some((n) => n.tone === 'error')).toBe(false)
  })

  it('finds what a turn had changed when Himo closed in the middle of it', async () => {
    const p = await studio.create(GAME, 'Closed', 'claude')
    // As a killed Himo leaves it: running, a question open, an install going, files changed.
    writeFileSync(join(modDir(p), 'made.txt'), 'made')
    const at = new Date().toISOString()
    writeJson(saved(p.id), { ...studio.project(p.id), running: true, turnStart: 'start', items: [
      { kind: 'user', id: 'u', at, text: 'Go', tags: [] },
      { kind: 'approval', id: 'a', at, tool: 'Write', detail: 'x', status: 'waiting' },
      { kind: 'suggestion', id: 's', at, mod: { name: 'M' }, why: '', requirement: false, status: 'installing' },
    ] })
    let now = studio.project(p.id)
    expect(now.running).toBe(false)
    expect(kind(now, 'approval')[0]!.status).toBe('denied')
    expect(kind(now, 'suggestion')[0]!.status).toBe('failed')
    await waitFor(() => kind(studio.project(p.id), 'changes').length > 0)
    now = studio.project(p.id)
    expect(kind(now, 'changes')).toMatchObject([{ files: [{ path: 'made.txt', change: 'added' }], held: true }])
    expect(kind(now, 'note').filter((n) => /Himo closed while Claude Code was working/.test(n.text))).toHaveLength(1)
    expect(readJson<StudioProject | null>(saved(p.id), null)!.turnStart).toBeUndefined()
  })

  it('deletes a project for good while the agent works', async () => {
    const p = await studio.create(GAME, 'Delete me', 'claude')
    await studio.send(p.id, 'Go [wait]', [])
    await waitFor(() => existsSync(join(modDir(p), 'half.txt')))
    await studio.remove(p.id)
    await new Promise((r) => setTimeout(r, 300))
    expect(existsSync(saved(p.id))).toBe(false)
    expect(existsSync(join(paths.data, 'studio', 'history', p.id))).toBe(false)
    expect(() => studio.project(p.id)).toThrow(/doesn’t exist/)
    expect(existsSync(modDir(p))).toBe(true)
  })

  it('says a mod is uninstalled rather than bringing its folder back', async () => {
    const p = await studio.create(GAME, 'Gone', 'claude')
    const now = await turn(p.id, 'Hello')
    await games.uninstall(GAME, p.modKey)
    await expect(studio.undo(p.id, kind(now, 'changes')[0]!.id)).rejects.toThrow(/uninstalled/)
    await expect(studio.apply(p.id)).rejects.toThrow(/uninstalled/)
    await expect(studio.send(p.id, 'x', [])).rejects.toThrow(/uninstalled/)
    expect(existsSync(modDir(p))).toBe(false)
  })
})

describe('AI Studio’s changes', () => {
  it('holds edits made without asking, even if the user then switches to asking', async () => {
    const p = await studio.create(GAME, 'Switch', 'claude')
    studio.setPermission(p.id, 'edits')
    await studio.send(p.id, 'Go', [])
    await waitFor(() => kind(studio.project(p.id), 'approval').some((a) => a.status === 'waiting'))
    studio.setPermission(p.id, 'ask')
    studio.answer(p.id, kind(studio.project(p.id), 'approval')[0]!.id, true)
    const now = await idle(p.id)
    expect(lastRun().args).toContain('acceptEdits')
    expect(kind(now, 'changes')).toMatchObject([{ held: true }])
    expect(now.permission).toBe('ask')
  })

  it('puts the mod in the game when asked, and says when it’s off', async () => {
    const p = await studio.create(GAME, 'Try', 'claude')
    studio.setPermission(p.id, 'edits')
    await turn(p.id, 'Go')
    await games.setEnabled(GAME, p.modKey, false)
    await expect(studio.apply(p.id)).rejects.toThrow(/turned off/)
    expect(kind(studio.project(p.id), 'changes')[0]!.held).toBe(true)
    await games.setEnabled(GAME, p.modKey, true)
    await games.purgeGame(GAME)
    const now = await studio.apply(p.id)
    expect(existsSync(join(games.localGame(GAME).installPath, 'hello.txt'))).toBe(true)
    expect(kind(now, 'changes')[0]!.held).toBe(false)
  })

  it('keeps the user’s own edits when it undoes, and can undo that', async () => {
    const p = await studio.create(GAME, 'Mine', 'claude')
    const first = kind(await turn(p.id, 'One'), 'changes')[0]!
    writeFileSync(join(modDir(p), 'hello.txt'), 'edited by hand')
    writeFileSync(join(modDir(p), 'mine.txt'), 'mine')
    let now = await studio.undo(p.id, first.id)
    expect(existsSync(join(modDir(p), 'mine.txt'))).toBe(false)
    const back = kind(now, 'changes').at(-1)!
    expect(back.undoneBefore).toEqual([])
    now = await studio.undo(p.id, back.id)
    expect(readFileSync(join(modDir(p), 'mine.txt'), 'utf8')).toBe('mine')
    expect(readFileSync(join(modDir(p), 'hello.txt'), 'utf8')).toBe('edited by hand')
    expect(kind(now, 'changes').map((c) => !!c.undone)).toEqual([false, true, false])
    // …and that again.
    now = await studio.undo(p.id, kind(now, 'changes').at(-1)!.id)
    expect(existsSync(join(modDir(p), 'hello.txt'))).toBe(false)
    expect(kind(now, 'changes').map((c) => !!c.undone)).toEqual([true, false, true, false])
  })

  it('leaves the running game alone while the agent rewrites a file that’s in it', async () => {
    const p = await studio.create(GAME, 'Live', 'codex')
    const live = join(process.env.HIMO_STEAM_ROOT!, 'steamapps', 'common', 'Skyrim Special Edition', 'codex.txt')
    await turn(p.id, 'First')
    await studio.apply(p.id)
    expect(readFileSync(live, 'utf8')).toBe('first')
    const now = await turn(p.id, 'Second')
    expect(kind(now, 'changes').at(-1)).toMatchObject({ files: [{ path: 'codex.txt', change: 'changed' }], held: true })
    expect(readFileSync(live, 'utf8')).toBe('first')
    expect(games.detail(GAME).deploy.inSync).toBe(false)
    await studio.apply(p.id)
    expect(readFileSync(live, 'utf8')).toBe('second')
    expect(games.detail(GAME).deploy.inSync).toBe(true)
  })

  it('leaves the mod alone when the history is damaged', async () => {
    const p = await studio.create(GAME, 'Damaged', 'claude', 'a1b2c3d4')
    const c = kind(await turn(p.id, 'One'), 'changes')[0]!
    // What the original file was is only in the history, and that's lost.
    for (const f of ['SkyUI_SE.esp', 'Interface/skyui.swf']) writeFileSync(join(modDir(p), 'Data', f), 'edited by hand')
    rmSync(join(paths.data, 'studio', 'history', p.id, 'objects'), { recursive: true })
    await expect(studio.undo(p.id, c.id)).rejects.toThrow(/missing from Himo’s history/)
    expect(readFileSync(join(modDir(p), 'Data', 'SkyUI_SE.esp'), 'utf8')).toBe('edited by hand')
    expect(existsSync(join(modDir(p), 'hello.txt'))).toBe(true)
  })

  it('carries on a Codex chat, its reconnects not errors, its changes held', async () => {
    const p = await studio.create(GAME, 'Codex', 'codex')
    await turn(p.id, 'One')
    const now = await turn(p.id, 'Two')
    expect(readFileSync(join(modDir(p), 'codex.txt'), 'utf8')).toBe('second')
    expect(kind(now, 'note').some((n) => n.tone === 'error')).toBe(false)
    expect(kind(now, 'changes')).toMatchObject([{ held: true }, { held: true }])
    const { args } = lastRun()
    expect(args.slice(-3)).toEqual(['resume', 'fake-thread', '-'])
    expect(args.indexOf('--add-dir')).toBeLessThan(args.indexOf('resume'))
  })
})

describe('AI Studio’s tools', () => {
  /** Runs a turn that waits, and calls Himo's tools as its agent would. */
  async function withTools(p: StudioProject, work: (call: (name: string, args: unknown) => Promise<string>) => Promise<void>): Promise<void> {
    await studio.send(p.id, 'Go [wait]', [])
    const file = join(paths.data, 'studio', 'runs', p.id, 'mcp.json')
    await waitFor(() => existsSync(join(modDir(p), 'half.txt')))
    const { url, headers } = (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: { himo: { url: string; headers: Record<string, string> } } }).mcpServers.himo
    try {
      await work(async (name, args) => {
        const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
        return ((await r.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text
      })
    } finally { studio.stop(p.id); await idle(p.id) }
  }

  it('unpacks beside an earlier unpacking, and shows approvals whole', async () => {
    const p = await studio.create(GAME, 'Tools', 'claude')
    mkdirSync(modDir(p), { recursive: true })
    writeFileSync(join(modDir(p), 'a.rpa'), readFileSync('tests/fixtures/renpy8.rpa'))
    const work = studio.workDirOf(p.id)
    await withTools(p, async (call) => {
      await call('rpa_extract', { mod: p.modKey, path: 'a.rpa' })
      const [name] = readdirSync(work)
      writeFileSync(join(work, name!, 'edited.txt'), 'by the agent')
      const again = await call('rpa_extract', { mod: p.modKey, path: 'a.rpa' })
      expect(readFileSync(join(work, name!, 'edited.txt'), 'utf8')).toBe('by the agent')
      expect(again).toContain(`"${name}-2"`)
      expect(existsSync(join(work, `${name}-2`))).toBe(true)
      const asked = call('approve', { tool_name: 'Edit', input: { file_path: join(modDir(p), 'x.txt'), old_string: 'a', new_string: 'b', replace_all: true } })
      await waitFor(() => kind(studio.project(p.id), 'approval').length > 0)
      const ask = kind(studio.project(p.id), 'approval')[0]!
      expect(ask.detail).toContain('replace_all: true')
      studio.answer(p.id, ask.id, false)
      expect(await asked).toContain('deny')
    })
  })

  it('keeps all of a tool’s listing', async () => {
    const { DEV_TOOLS, runDevTool } = await import('../src/main/studio/devtools')
    // Node in repak's place, printing a long list.
    const dir = join(paths.data, 'tools', 'repak', DEV_TOOLS.repak.version)
    mkdirSync(dir, { recursive: true })
    copyFileSync(process.execPath, join(dir, process.platform === 'win32' ? 'repak.exe' : 'repak'))
    const lines = (await runDevTool('repak', ['-e', 'for (let n = 0; n < 5000; n++) console.log("Content/File" + n)'], paths.data)).split(/\r?\n/)
    expect([lines.length, lines[0], lines.at(-1)]).toEqual([5000, 'Content/File0', 'Content/File4999'])
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })

  it('reads characters split between chunks, and keeps slow answers alive', async () => {
    const { openRun, timing } = await import('../src/main/studio/mcp')
    const was = timing.keepAlive
    timing.keepAlive = 20
    const run = await openRun([{ name: 'echo', description: '', inputSchema: {}, run: async (a) => { if (a.slow) await new Promise((r) => setTimeout(r, 120)); return String(a.x) } }])
    const post = (args: unknown, accept: string): Promise<{ type?: string; text: string }> => new Promise((done, fail) => {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: args } }))
      const req = request(run.url, { method: 'POST', headers: { Authorization: `Bearer ${run.token}`, Accept: accept } }, (res) => {
        let text = ''
        res.setEncoding('utf8').on('data', (d: string) => { text += d }).on('end', () => done({ type: res.headers['content-type'], text }))
      }).on('error', fail)
      const middle = body.indexOf(Buffer.from('日')) + 1
      req.write(body.subarray(0, middle))
      setTimeout(() => req.end(body.subarray(middle)), 30)
    })
    try {
      expect((await post({ x: '日本語' }, 'application/json')).text).toContain('日本語')
      const slow = await post({ x: '日本語', slow: true }, 'application/json, text/event-stream')
      expect(slow.type).toBe('text/event-stream')
      expect(slow.text).toMatch(/^: still working\n\n[\s\S]*event: message\ndata: \{.*日本語.*\}\n\n$/)
    } finally { timing.keepAlive = was; run.close() }
  })
})

describe('AI Studio’s pictures', () => {
  it('keeps them out of the mod, checks them, and tells the agent where they are', async () => {
    const p = await studio.create(GAME, 'Pictures', 'claude')
    expect(() => studio.addImage(p.id, 'x.png', Buffer.from('<svg onload=x>'))).toThrow(/PNG, JPEG, WebP or GIF/)
    expect(() => studio.addImage(p.id, 'x.png', Buffer.concat([PNG, Buffer.alloc(6 << 20)]))).toThrow(/5 MB/)
    const image = studio.addImage(p.id, 'my\nshot.png', PNG)
    expect(image).toMatchObject({ name: 'my shot.png', file: expect.stringMatching(/^[a-f0-9]{16}\.png$/) })
    await expect(studio.send(p.id, 'Look', [], ['../../x.png'])).rejects.toThrow(/picture/)
    const now = await turn(p.id, '', true, [image.file])
    expect(kind(now, 'user')[0]!.images).toEqual([image])
    const copy = join(studio.workDirOf(p.id), 'attached-pictures', image.file)
    expect(readFileSync(copy)).toEqual(PNG)
    expect(lastRun().prompt).toContain(copy)
    expect(studio.files(p.id).map((f) => f.path)).toEqual(['hello.txt'])
    expect(readFileSync(studio.previewFile(p.id, 'image', image.file)!)).toEqual(PNG)
    expect(studio.previewFile(p.id, 'image', '../x')).toBeNull()
    await studio.remove(p.id)
    expect(existsSync(join(paths.data, 'studio', 'images', p.id))).toBe(false)
  })
})

describe('AI Studio’s export', () => {
  const unpack = async (zip: string): Promise<string> => {
    const { extract } = await import('../src/main/archive')
    const to = mkdtempSync(join(tmpdir(), 'himo-unzip-'))
    await extract(zip, to)
    return to
  }

  it('adds a readme with the changes and credits, to the zip only', async () => {
    const p = await studio.create(GAME, 'Red SkyUI', 'claude', 'a1b2c3d4')
    await turn(p.id, 'Make it red [describe]')
    const undone = kind(await turn(p.id, 'More [describe]'), 'changes').at(-1)!
    await studio.undo(p.id, undone.id)
    const zip = join(paths.data, 'out.zip')
    writeFileSync(zip, 'an earlier export')
    await studio.exportMod(p.id, zip)
    const text = readFileSync(join(await unpack(zip), 'README.txt'), 'utf8')
    expect(text).toContain('- SkyUI 5.2SE, by SkyUI Team\r\n  https://www.nexusmods.com/skyrimspecialedition/mods/12604')
    expect(text.match(/- Makes the menu red\./g)).toHaveLength(1)
    expect(text).toContain('Added:\r\n  hello.txt')
    expect(text).not.toContain('SkyUI_SE.esp')
    expect(text).not.toContain('Make it red')
    expect(existsSync(join(modDir(p), 'README.txt'))).toBe(false)
    expect(readdirSync(paths.data).filter((f) => f.startsWith('.himo-'))).toEqual([])
  })

  it('keeps a mod’s own readme, and credits the original of a copy of a copy', async () => {
    const first = await studio.create(GAME, 'First', 'claude', 'a1b2c3d4')
    writeFileSync(join(modDir(first), 'readme.txt'), 'theirs')
    const p = await studio.create(GAME, 'Second', 'claude', first.modKey, true)
    const zip = join(paths.data, 'copy.zip')
    await studio.exportMod(p.id, zip)
    const out = await unpack(zip)
    expect(readFileSync(join(out, 'readme.txt'), 'utf8')).toBe('theirs')
    expect(readFileSync(join(out, 'README (this version).txt'), 'utf8')).toMatch(/- SkyUI 5\.2SE, by SkyUI Team[\s\S]*Added:\r\n {2}readme\.txt/)
    const empty = await studio.create(GAME, 'Empty', 'claude')
    await expect(studio.exportMod(empty.id, zip)).rejects.toThrow(/no files yet/)
  })

  it('keeps names from the web to one line, and links to the web', async () => {
    const { readme } = await import('../src/main/studio/share')
    const text = readme({ name: 'X', game: 'G', agent: 'Codex', credits: [{ name: 'A\r\nMADE FROM', url: 'javascript:x' }], summaries: [], files: [], requires: [] })
    expect(text).toContain('- A MADE FROM')
    expect(text).not.toContain('javascript')
  })
})

describe('AI Studio’s mashups', () => {
  it('puts two mods into one, the overlap for the agent, both credited', async () => {
    const p = await studio.create(GAME, 'Both', 'claude', 'a1b2c3d4', false, 'e5f6a7b8')
    const { mods } = games.folderOf(GAME).load()
    expect(['a1b2c3d4', 'e5f6a7b8', p.modKey].map((k) => mods.find((m) => m.key === k)!.enabled)).toEqual([false, false, true])
    expect(p.mashup).toEqual({ name: 'SkyUI Patch', overlaps: ['Data/Interface/skyui.swf'] })
    expect(readFileSync(join(modDir(p), 'Data', 'Interface', 'skyui.swf'), 'utf8')).toBe('skyui')
    expect(readFileSync(join(studio.workDirOf(p.id), 'second-mod', 'Data', 'Interface', 'skyui.swf'), 'utf8')).toBe('patched')
    expect(mods.find((m) => m.key === p.modKey)!.credits!.map((c) => c.name)).toEqual(['SkyUI', 'SkyUI Patch'])
    const { args } = (await turn(p.id, 'Combine them'), lastRun())
    expect(readFileSync(args[args.indexOf('--append-system-prompt-file') + 1]!, 'utf8')).toContain('second-mod/: Data/Interface/skyui.swf')
    await expect(studio.create(GAME, 'x', 'claude', 'a1b2c3d4', false, 'a1b2c3d4')).rejects.toThrow(/two different/)
    // Files only the second has go in.
    writeFileSync(join(games.folderOf(GAME).modDir('e5f6a7b8'), 'Data', 'extra.esp'), 'extra')
    const again = await studio.create(GAME, 'Both 2', 'claude', 'a1b2c3d4', false, 'e5f6a7b8')
    expect(readFileSync(join(modDir(again), 'Data', 'extra.esp'), 'utf8')).toBe('extra')
  })
})
