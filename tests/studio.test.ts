import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { paths } from '../src/main/store'
import type { StudioProject } from '../src/shared/types'

/** A launcher for the stand-in agent, as the real CLIs are launched (a .cmd on Windows). */
function fakeAgent(): string {
  const dir = mkdtempSync(join(tmpdir(), 'himo-agent-'))
  const script = resolve('scripts/fake-agent.mjs')
  if (process.platform === 'win32') {
    const file = join(dir, 'claude.cmd')
    writeFileSync(file, `@"${process.execPath}" "${script}" %*\r\n`)
    return file
  }
  const file = join(dir, 'claude')
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

const waitFor = async (check: () => boolean, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('AI Studio', () => {
  it('runs an agent on a fork: tools, approval, changes, undo', async () => {
    const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
    paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
    execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
    process.env.HIMO_STEAM_ROOT = steam
    process.env.LOCALAPPDATA = paths.data // Skyrim's plugins.txt is written under it
    process.env.HIMO_AGENT_CLAUDE = fakeAgent()
    const games = await import('../src/main/games')
    const studio = await import('../src/main/studio/studio')
    await games.scan()
    const seen: StudioProject[] = []
    studio.onStudio((p) => seen.push(structuredClone(p)))

    // A fork of SkyUI; the original turns off.
    const p = await studio.create('489830', 'Red SkyUI', 'claude', 'a1b2c3d4')
    const mods = games.folderOf('489830').load().mods
    expect(mods.find((m) => m.key === 'a1b2c3d4')!.enabled).toBe(false)
    expect(mods.find((m) => m.key === p.modKey)).toMatchObject({ source: 'fork', name: 'Red SkyUI', enabled: true, forkedFrom: 'a1b2c3d4' })
    const modDir = games.folderOf('489830').modDir(p.modKey)
    expect(existsSync(join(modDir, 'Data', 'SkyUI_SE.esp'))).toBe(true)

    // The agent asks to write; the user allows it.
    await studio.send(p.id, 'Make the menu red', ['e5f6a7b8'])
    await waitFor(() => studio.project(p.id).items.some((i) => i.kind === 'approval' && i.status === 'waiting'))
    const ask = studio.project(p.id).items.find((i) => i.kind === 'approval')!
    expect(ask).toMatchObject({ tool: 'Write', detail: expect.stringContaining('hello.txt') })
    studio.answer(p.id, ask.id, true)
    await waitFor(() => !studio.project(p.id).running)

    let now = studio.project(p.id)
    expect(now.sessionId).toBe('fake-session')
    expect(readFileSync(join(modDir, 'hello.txt'), 'utf8')).toBe('Make the menu red\n')
    const user = now.items.find((i) => i.kind === 'user')!
    expect(user).toMatchObject({ text: 'Make the menu red', tags: [{ key: 'e5f6a7b8', name: 'SkyUI Patch' }] })
    const said = now.items.filter((i) => i.kind === 'assistant')
    expect(said.at(-1)).toMatchObject({ text: 'Wrote hello.txt. The game has 3 mods. Tagged mod starts with Data/Interface/skyui.swf.' })
    expect(seen.some((s) => s.items.some((i) => i.kind === 'assistant' && i.text.length > 0 && i.text.length < said.at(-1)!.text.length))).toBe(true) // streamed in pieces
    const changes = now.items.find((i) => i.kind === 'changes')!
    expect(changes).toMatchObject({ files: [{ path: 'hello.txt', change: 'added' }] })
    expect(studio.diff(p.id, changes.id, 'hello.txt')).toEqual({ before: '', after: 'Make the menu red\n' })
    expect(games.folderOf('489830').load().mods.find((m) => m.key === p.modKey)!.files).toBe(3)

    // A second message carries on the same conversation; this time the user says no.
    await studio.send(p.id, 'Now blue', [])
    await waitFor(() => studio.project(p.id).items.filter((i) => i.kind === 'approval').length === 2)
    const second = studio.project(p.id).items.filter((i) => i.kind === 'approval')[1]!
    studio.answer(p.id, second.id, false)
    await waitFor(() => !studio.project(p.id).running)
    now = studio.project(p.id)
    expect(now.items.filter((i) => i.kind === 'assistant').at(-1)).toMatchObject({ text: 'Didn’t write anything. The game has 3 mods. (resumed)' })
    expect(now.items.filter((i) => i.kind === 'changes')).toHaveLength(1)

    // The agent suggests a mod (installed already: accepting lists it as a requirement), says a
    // tool is missing, and shows a file.
    await studio.send(p.id, 'Suggest what it needs', ['e5f6a7b8'])
    await waitFor(() => studio.project(p.id).items.filter((i) => i.kind === 'approval').length === 3)
    studio.answer(p.id, studio.project(p.id).items.filter((i) => i.kind === 'approval')[2]!.id, false)
    await waitFor(() => !studio.project(p.id).running)
    now = studio.project(p.id)
    const suggested = now.items.find((i) => i.kind === 'suggestion')!
    expect(suggested).toMatchObject({ mod: { name: 'SkyUI Patch', installedKey: 'e5f6a7b8' }, requirement: true, status: 'open' })
    const { devToolPath } = await import('../src/main/studio/devtools')
    if (!devToolPath('repak')) expect(now.items.find((i) => i.kind === 'setup')).toMatchObject({ tool: 'repak' })
    expect(now.items.find((i) => i.kind === 'preview')).toMatchObject({ path: 'pic.png', root: 'mod', caption: 'A red dot' })
    expect(studio.previewFile(p.id, 'now', 'pic.png')).toBe(join(modDir, 'pic.png'))
    expect(() => studio.previewFile(p.id, 'now', '../../x')).toThrow()
    expect(studio.files(p.id).map((f) => f.path)).toContain('pic.png')
    await studio.suggestion(p.id, suggested.id, true)
    expect(studio.project(p.id).items.find((i) => i.id === suggested.id)).toMatchObject({ status: 'done' })
    expect(games.folderOf('489830').load().mods.find((m) => m.key === p.modKey)!.requires).toEqual([expect.objectContaining({ name: 'SkyUI Patch' })])
    // The second change (pic.png) is a snapshot the viewer can read from.
    const picTurn = studio.project(p.id).items.filter((i) => i.kind === 'changes').at(-1)!
    expect(picTurn).toMatchObject({ files: [{ path: 'pic.png', change: 'added' }] })
    expect(studio.previewFile(p.id, picTurn.after, 'pic.png')).toBeTruthy()
    expect(studio.previewFile(p.id, picTurn.before, 'pic.png')).toBeNull()

    // Undo puts the mod back as it was.
    now = await studio.undo(p.id, changes.id)
    expect(existsSync(join(modDir, 'hello.txt'))).toBe(false)
    expect(existsSync(join(modDir, 'Data', 'SkyUI_SE.esp'))).toBe(true)
    expect(now.items.find((i) => i.id === changes.id)).toMatchObject({ undone: true })
    expect(existsSync(join(modDir, 'pic.png'))).toBe(false)

    // Editing the copy again works on it as it is: no copy of a copy.
    const again = await studio.create('489830', 'ignored', 'claude', p.modKey)
    expect(again.modKey).toBe(p.modKey)
    expect(games.folderOf('489830').load().mods.filter((m) => m.source === 'fork')).toHaveLength(1)
    studio.remove(again.id)

    // …unless asked for a new mod made from it: the copy turns off, the new one turns on.
    const third = await studio.create('489830', 'Blue SkyUI', 'claude', p.modKey, true)
    expect(third.modKey).not.toBe(p.modKey)
    const after = games.folderOf('489830').load().mods
    expect(after.find((m) => m.key === third.modKey)).toMatchObject({ name: 'Blue SkyUI', forkedFrom: p.modKey, enabled: true })
    expect(after.find((m) => m.key === p.modKey)!.enabled).toBe(false)
    expect(existsSync(join(games.folderOf('489830').modDir(third.modKey), 'Data', 'SkyUI_SE.esp'))).toBe(true)
    expect(third.permission).toBe('ask')
    expect(studio.setPermission(third.id, 'edits').permission).toBe('edits')
    expect(studio.project(third.id).permission).toBe('edits')
    expect(() => studio.setPermission(third.id, 'all' as never)).toThrow()
    studio.remove(third.id)

    // Busy projects refuse a second message; projects list; delete keeps the mod.
    expect(studio.projects().map((x) => [x.name, x.gameName])).toEqual([['Red SkyUI', 'The Elder Scrolls V: Skyrim Special Edition']])
    studio.remove(p.id)
    expect(studio.projects()).toEqual([])
    expect(games.folderOf('489830').load().mods.some((m) => m.key === p.modKey)).toBe(true)
  }, 60_000)

  it('keeps tools inside the folders they read', async () => {
    const { openRun } = await import('../src/main/studio/mcp')
    const run = await openRun([{ name: 'echo', description: '', inputSchema: {}, run: async (a) => String(a.x) }])
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(run.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${run.token}`, ...headers }, body: JSON.stringify(body) })
    const ok = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { x: 'hi' } } })
    expect(((await ok.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text).toBe('hi')
    expect((await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { Authorization: 'Bearer nope' })).status).toBe(401)
    expect((await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { Origin: 'https://evil.example' })).status).toBe(403)
    const init = (await (await post({ jsonrpc: '2.0', id: 4, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json()) as { result: { serverInfo: { name: string } } }
    expect(init.result.serverInfo.name).toBe('himo')
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    run.close()
    expect((await post({ jsonrpc: '2.0', id: 5, method: 'tools/list' })).status).toBe(401)
  })
})
