// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import type { InstalledMod, RemoteSource, StudioAgentId, StudioItem, StudioPermission, StudioProject, StudioSummary } from '@shared/types'
import { detail, folderOf, games, localGame, modEdited, studioMod, toGame } from '../games'
import { SOURCES } from '../jobs'
import { engineOf } from '../loaders'
import { paths, readJson, settings, writeJson } from '../store'
import { agents, findAgent, startAgent } from './agents'
import { openRun, type McpContent, type McpTool } from './mcp'
import { changesBetween, History, looksLikeText, walk } from './snapshots'

/**
 * AI Studio: making and changing mods by talking to a coding agent (the user's Claude Code or
 * Codex). A project is one mod (a fork of an installed mod, or a new one) and a chat about it.
 * The agent runs in the mod's own folder; Himo's MCP server lets it read the game and the other
 * mods; each turn is snapshotted so its changes can be looked at and undone.
 */
let emit: (project: StudioProject) => void = () => {}
export function onStudio(fn: (project: StudioProject) => void): void { emit = fn }

const dir = (): string => join(paths.data, 'studio')
const projectFile = (id: string): string => {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new Error('That project doesn’t exist.')
  return join(dir(), 'projects', `${id}.json`)
}
const cwdOf = (p: StudioProject): string => folderOf(p.gameId).modDir(p.modKey)
const historyOf = (p: StudioProject): History => new History(join(dir(), 'history', p.id), folderOf(p.gameId).modDir(p.modKey))

/** Projects being worked on now: the agent's process, and questions waiting for the user. */
const live = new Map<string, { child?: ChildProcess; stopped?: boolean; project?: StudioProject; approvals: Map<string, (allow: boolean) => void> }>()
/** Projects whose mod the user put back (Undo) since the agent last saw it. */
const undone = new Set<string>()

function load(id: string): StudioProject {
  const p = readJson<StudioProject | null>(projectFile(id), null)
  if (!p) throw new Error('That project doesn’t exist.')
  // Himo closed while the agent worked: nothing is running now.
  if (p.running && !live.has(id)) {
    p.running = false
    p.items = p.items.map((i) => (i.kind === 'approval' && i.status === 'waiting' ? { ...i, status: 'denied' as const } : i.kind === 'tool' && i.status === 'running' ? { ...i, status: 'failed' as const } : i))
  }
  return p
}

const saveTimers = new Map<string, NodeJS.Timeout>()
/** Saves and shows a project; while text streams in, at most every 100 ms. */
function publish(p: StudioProject, soon = false): void {
  p.updatedAt = new Date().toISOString()
  const flush = (): void => { saveTimers.delete(p.id); writeJson(projectFile(p.id), p); emit(p) }
  if (!soon) { clearTimeout(saveTimers.get(p.id)); flush(); return }
  if (!saveTimers.has(p.id)) saveTimers.set(p.id, setTimeout(flush, 100))
}

const item = <T extends StudioItem['kind']>(kind: T, fields: Omit<Extract<StudioItem, { kind: T }>, 'kind' | 'id' | 'at'>): Extract<StudioItem, { kind: T }> =>
  ({ kind, id: randomUUID().slice(0, 12), at: new Date().toISOString(), ...fields }) as Extract<StudioItem, { kind: T }>

export async function studioAgents() { return agents(true) }

export function projects(): StudioSummary[] {
  let files: string[] = []
  try { files = readdirSync(join(dir(), 'projects')).filter((f) => f.endsWith('.json')) } catch { return [] }
  const known = new Map(games().map((g) => [g.id, g.name]))
  return files.flatMap((f) => {
    try {
      const p = load(f.replace(/\.json$/, ''))
      return [{ id: p.id, gameId: p.gameId, modKey: p.modKey, name: p.name, agent: p.agent, createdAt: p.createdAt, updatedAt: p.updatedAt, running: p.running, gameName: known.get(p.gameId) ?? 'A game that isn’t installed' }]
    } catch { return [] }
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function project(id: string): StudioProject { return load(id) }

export async function create(gameId: string, name: string, agent: StudioAgentId, fromMod?: string, newCopy = false): Promise<StudioProject> {
  if (!findAgent(agent)) throw new Error(`${agent === 'claude' ? 'Claude Code' : 'Codex'} isn’t installed on this computer.`)
  const modKey = await studioMod(gameId, name, fromMod, newCopy)
  const mod = folderOf(gameId).load().mods.find((m) => m.key === modKey)!
  const now = new Date().toISOString()
  const p: StudioProject = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    gameId, modKey, name: mod.name, agent, forkedFrom: fromMod, permission: settings().studioAsk !== false ? 'ask' : 'edits', createdAt: now, updatedAt: now, running: false,
    items: [item('note', { text: fromMod === modKey ? `Editing “${mod.name}”, your own copy of the mod.` : fromMod ? `Made “${mod.name}”, a copy of the mod to change. The original stays installed, turned off while this one is on, and site updates never touch the copy.` : `Made “${mod.name}”, a new mod. Its folder is the game’s folder: a file at Data/x goes to the game’s Data/x.` })],
  }
  mkdirSync(join(dir(), 'projects'), { recursive: true })
  publish(p)
  await historyOf(p).take('start')
  return p
}

export function setPermission(id: string, permission: StudioPermission): StudioProject {
  if (permission !== 'ask' && permission !== 'edits') throw new Error('Unknown permission.')
  // While the agent works, the project in memory is the one that gets saved.
  const p = live.get(id)?.project ?? load(id)
  p.permission = permission
  publish(p)
  return p
}

export function remove(id: string): void {
  stop(id)
  rmSync(projectFile(id), { force: true })
  rmSync(join(dir(), 'history', id), { recursive: true, force: true })
}

export function answer(id: string, approvalId: string, allow: boolean): void {
  live.get(id)?.approvals.get(approvalId)?.(allow)
}

export function stop(id: string): void {
  const l = live.get(id)
  if (!l) return
  l.stopped = true
  for (const resolveIt of l.approvals.values()) resolveIt(false)
  const pid = l.child?.pid
  if (pid && process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  else l.child?.kill('SIGTERM')
}

export function stopAll(): void { for (const id of live.keys()) stop(id) }

export async function undo(id: string, changesId: string): Promise<StudioProject> {
  const p = load(id)
  if (p.running) throw new Error('Wait for the agent to finish, or stop it.')
  const at = p.items.findIndex((i) => i.id === changesId && i.kind === 'changes')
  const target = p.items[at] as Extract<StudioItem, { kind: 'changes' }> | undefined
  if (!target) throw new Error('That change is gone.')
  historyOf(p).restore(target.before)
  // Going back before this change undoes every later one too.
  p.items = p.items.map((i, n) => (n >= at && i.kind === 'changes' ? { ...i, undone: true } : i))
  p.items.push(item('note', { text: `Put the mod back as it was before that change.` }))
  undone.add(p.id)
  publish(p)
  await modEdited(p.gameId, p.modKey).catch(() => {})
  return p
}

export function diff(id: string, changesId: string, path: string): { before: string | null; after: string | null } {
  const p = load(id)
  const c = p.items.find((i) => i.id === changesId && i.kind === 'changes') as Extract<StudioItem, { kind: 'changes' }> | undefined
  if (!c || !c.files.some((f) => f.path === path)) throw new Error('That file isn’t part of this change.')
  const h = historyOf(p)
  return { before: h.text(c.before, path), after: h.text(c.after, path) }
}

// A turn: the user's message, the agent's work, and what changed.

export async function send(id: string, text: string, tags: string[]): Promise<void> {
  const p = load(id)
  if (p.running || live.has(id)) throw new Error('The agent is still working on the last message.')
  const state = folderOf(p.gameId).load()
  if (!state.mods.some((m) => m.key === p.modKey)) throw new Error('This project’s mod was uninstalled.')
  const program = findAgent(p.agent)
  if (!program) throw new Error(`${p.agent === 'claude' ? 'Claude Code' : 'Codex'} isn’t installed on this computer any more.`)
  const tagged = tags.map((k) => state.mods.find((m) => m.key === k)).filter((m): m is InstalledMod => !!m && m.key !== p.modKey)

  p.items.push(item('user', { text: text.trim(), tags: tagged.map((m) => ({ key: m.key, name: m.name })) }))
  p.running = true
  publish(p)
  const l = { project: p, approvals: new Map<string, (allow: boolean) => void>() } as { child?: ChildProcess; stopped?: boolean; project?: StudioProject; approvals: Map<string, (allow: boolean) => void> }
  live.set(id, l)

  void (async () => {
    const h = historyOf(p)
    const turn = `t${Date.now().toString(36)}`
    let mcp: Awaited<ReturnType<typeof openRun>> | null = null
    try {
      const before = await h.take(`${turn}-a`, h.load('start'))
      mcp = await openRun(tools(p, l))
      const prompt = messageFor(p, text, tagged)
      undone.delete(p.id)
      if (p.agent === 'claude') await runClaude(p, l, program, prompt, mcp)
      else await runCodex(p, l, program, prompt, mcp)
      const after = await h.take(`${turn}-b`, before)
      const files = changesBetween(before, after)
      if (files.length) {
        p.items.push(item('changes', { before: before.id, after: after.id, files }))
        await modEdited(p.gameId, p.modKey).catch(() => {})
      }
    } catch (e) {
      p.items.push(item('note', { text: (e as Error).message, tone: 'error' }))
    } finally {
      mcp?.close()
      live.delete(id)
      p.running = false
      p.items = p.items.map((i) => (i.kind === 'approval' && i.status === 'waiting' ? { ...i, status: 'denied' as const } : i.kind === 'tool' && i.status === 'running' ? { ...i, status: l.stopped ? 'failed' as const : 'done' as const } : i))
      if (l.stopped) p.items.push(item('note', { text: 'Stopped.' }))
      publish(p)
    }
  })()
}

/** What the agent is told, around the user's words. */
function instructions(p: StudioProject): string {
  const g = toGame(p.gameId)
  const local = localGame(p.gameId)
  const engine = engineOf(local.installPath)
  const kind = engine.unreal ? `an Unreal Engine game (project folder ${engine.unreal})` : engine.unity ? `a Unity game${engine.il2cpp ? ' (IL2CPP)' : ''}${engine.bepinex ? ', with BepInEx' : ''}${engine.melonloader ? ', with MelonLoader' : ''}` : 'a game'
  return [
    `You are working inside Himo, a mod manager, on a mod for ${g.name}, ${kind}.`,
    `Your working directory is the mod's own folder. It mirrors the game's folder: when the mod is on, a file at <mod>/Data/x.esp is placed at <game>/Data/x.esp. Make every change inside this folder; never write anywhere else, including the game's folder.`,
    g.profile.modRoot ? `Mods for this game usually go under ${g.profile.modRoot}.` : '',
    `Himo's MCP tools (server "himo") read what you can't see from here: game_info, list_mods, list_files and read_file (for the game's own files and any installed mod), and mod_page (a mod's description and requirements). They only read.`,
    `The user installs and turns mods on in Himo; Himo puts your changes into the game. Explain what you changed in a few plain sentences when you finish. If a change needs a tool that isn't installed (a texture converter, an asset unpacker), say which and why instead of guessing.`,
  ].filter(Boolean).join('\n\n')
}

function messageFor(p: StudioProject, text: string, tagged: InstalledMod[]): string {
  const parts: string[] = []
  if (p.agent === 'codex' && !p.sessionId) parts.push(`<himo>\n${instructions(p)}\n</himo>`)
  if (undone.has(p.id)) parts.push('(The user used Undo: the mod\'s files are back to how they were before your last change. Look at them again before relying on what you did.)')
  parts.push(text.trim())
  if (tagged.length) {
    parts.push(`Mods the user pointed you to (read them with Himo's list_files and read_file tools, mod = the key):\n${tagged.map((m) => `- ${m.name} (key ${m.key}${m.url ? `, ${m.url}` : ''})`).join('\n')}`)
  }
  return parts.join('\n\n')
}

// Claude Code: `claude -p` with its JSON stream; its permission questions come to Himo's
// `approve` tool and so to the chat.

function permissionOf(p: StudioProject): StudioPermission {
  return p.permission ?? (settings().studioAsk !== false ? 'ask' : 'edits')
}

function runClaude(p: StudioProject, l: { child?: ChildProcess; stopped?: boolean }, program: string, prompt: string, mcp: { url: string; token: string }): Promise<void> {
  const runDir = join(dir(), 'runs', p.id)
  mkdirSync(runDir, { recursive: true })
  const config = join(runDir, 'mcp.json')
  writeFileSync(config, JSON.stringify({ mcpServers: { himo: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }), { mode: 0o600 })
  const system = join(runDir, 'instructions.md')
  writeFileSync(system, instructions(p))
  // Reading in the mod's folder needs no permission anyway; anywhere else goes through `approve`.
  const readOnly = ['TodoWrite', ...READ_TOOLS.map((t) => `mcp__himo__${t}`)]
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--mcp-config', config, '--strict-mcp-config',
    '--permission-prompt-tool', 'mcp__himo__approve',
    // Always a mode of Himo's choosing: the user's own default may approve anything by itself ("auto").
    '--permission-mode', permissionOf(p) === 'ask' ? 'manual' : 'acceptEdits',
    '--allowedTools', readOnly.join(','),
    '--append-system-prompt-file', system,
    ...(p.sessionId ? ['--resume', p.sessionId] : []),
  ]
  let current: Extract<StudioItem, { kind: 'assistant' }> | null = null
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return runProcess(p, l, program, args, prompt, (event) => {
    const e = event as { type?: string; subtype?: string; session_id?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; message?: { content?: Array<Record<string, unknown>> }; is_error?: boolean; result?: string }
    if (e.session_id && !p.sessionId) p.sessionId = e.session_id
    if (e.type === 'stream_event') {
      if (e.event?.type === 'message_start') current = null
      if (e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta' && e.event.delta.text) {
        if (!current) { current = item('assistant', { text: '' }); p.items.push(current) }
        current.text += e.event.delta.text
        publish(p, true)
      }
    } else if (e.type === 'assistant') {
      const content = e.message?.content ?? []
      const text = content.filter((c) => c.type === 'text').map((c) => String(c.text ?? '')).join('')
      if (text) {
        if (current) current.text = text
        else { current = item('assistant', { text }); p.items.push(current) }
      }
      for (const c of content.filter((x) => x.type === 'tool_use' && !HIDDEN_TOOLS.has(String(x.name)))) {
        const t = item('tool', { name: toolName(String(c.name)), detail: toolDetail(c.input, cwdOf(p)), status: 'running' })
        toolItems.set(String(c.id), t)
        p.items.push(t)
      }
      current = null
      publish(p, true)
    } else if (e.type === 'user') {
      for (const c of (e.message?.content ?? []).filter((x) => x.type === 'tool_result')) {
        const t = toolItems.get(String(c.tool_use_id))
        if (t) t.status = c.is_error ? 'failed' : 'done'
      }
      publish(p, true)
    } else if (e.type === 'result' && e.is_error && e.result) {
      p.items.push(item('note', { text: e.result, tone: 'error' }))
    }
  })
}

// Codex: `codex exec --json`, sandboxed to the mod's folder (it doesn't ask before each edit;
// Undo is how changes are taken back).

function runCodex(p: StudioProject, l: { child?: ChildProcess; stopped?: boolean }, program: string, prompt: string, mcp: { url: string; token: string }): Promise<void> {
  const config = ['-c', `mcp_servers.himo.url=${mcp.url}`, '-c', 'mcp_servers.himo.bearer_token_env_var=HIMO_MCP_TOKEN', '-c', 'mcp_servers.himo.default_tools_approval_mode=approve', '-c', 'sandbox_mode=workspace-write']
  const args = p.sessionId
    ? ['exec', 'resume', p.sessionId, ...config, '--json', '--skip-git-repo-check', '-']
    : ['exec', ...config, '--json', '--skip-git-repo-check', '-']
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return runProcess(p, l, program, args, prompt, (event) => {
    const e = event as { type?: string; thread_id?: string; item?: { id?: string; type?: string; text?: string; command?: string; status?: string; exit_code?: number; changes?: Array<{ path?: string }>; tool?: string; server?: string }; error?: { message?: string }; message?: string }
    if (e.type === 'thread.started' && e.thread_id) p.sessionId = e.thread_id
    const it = e.item
    if (it && (e.type === 'item.started' || e.type === 'item.completed' || e.type === 'item.updated')) {
      if (it.type === 'agent_message' && e.type === 'item.completed' && it.text) p.items.push(item('assistant', { text: it.text }))
      else if (it.type === 'command_execution' || it.type === 'file_change' || it.type === 'mcp_tool_call') {
        const key = String(it.id)
        let t = toolItems.get(key)
        if (!t) {
          const name = it.type === 'command_execution' ? 'Run' : it.type === 'file_change' ? 'Edit' : toolName(`mcp__${it.server}__${it.tool}`)
          const detailText = it.type === 'command_execution' ? it.command : it.type === 'file_change' ? (it.changes ?? []).map((c) => shortPath(cwdOf(p), c.path)).join(', ') : undefined
          t = item('tool', { name, detail: detailText?.slice(0, 200), status: 'running' })
          toolItems.set(key, t)
          p.items.push(t)
        }
        if (e.type === 'item.completed') t.status = it.status === 'failed' || (it.exit_code !== undefined && it.exit_code !== 0) ? 'failed' : 'done'
      }
      publish(p, true)
    } else if (e.type === 'turn.failed' || e.type === 'error') {
      p.items.push(item('note', { text: e.error?.message ?? e.message ?? 'Codex stopped with an error.', tone: 'error' }))
    }
  }, { HIMO_MCP_TOKEN: mcp.token })
}

/** Runs the agent in the mod's folder, the prompt on stdin, a JSON event per line of output. */
function runProcess(p: StudioProject, l: { child?: ChildProcess; stopped?: boolean }, program: string, args: string[], prompt: string, onEvent: (e: unknown) => void, env: Record<string, string> = {}): Promise<void> {
  return new Promise((done, fail) => {
    const cwd = folderOf(p.gameId).modDir(p.modKey)
    const child = startAgent(program, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    l.child = child
    let errors = ''
    child.stderr?.on('data', (d) => { errors = (errors + d).slice(-4000) })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (!line.startsWith('{')) return
      try { onEvent(JSON.parse(line)) } catch { /* not an event */ }
    })
    child.on('error', (e) => fail(new Error(`Couldn’t start the agent: ${e.message}`)))
    child.on('close', (code) => {
      if (code === 0 || l.stopped) done()
      else fail(new Error(errors.trim().split('\n').slice(-3).join('\n') || `The agent stopped (exit code ${code}).`))
    })
    child.stdin?.end(prompt)
  })
}

const FRIENDLY: Record<string, string> = { Read: 'Read', Write: 'Write', Edit: 'Edit', MultiEdit: 'Edit', Bash: 'Run', Glob: 'Find files', Grep: 'Search', LS: 'List', WebFetch: 'Fetch', WebSearch: 'Search the web', TodoWrite: 'Plan', NotebookEdit: 'Edit' }
function toolName(name: string): string {
  const himo = /^mcp__himo__(\w+)$/.exec(name)
  if (himo) return { game_info: 'Look at the game', list_mods: 'List mods', list_files: 'List files', read_file: 'Read', mod_page: 'Read the mod page' }[himo[1]!] ?? himo[1]!
  return FRIENDLY[name] ?? name.replace(/^mcp__\w+__/, '')
}
function toolDetail(input: unknown, modDir: string): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>
  const file = i.file_path ?? i.path
  const v = typeof file === 'string' ? shortPath(modDir, file) : (i.command ?? i.pattern ?? i.mod ?? i.url)
  return typeof v === 'string' ? v.slice(0, 200) : undefined
}

/** Claude Code's own bookkeeping, not worth a line in the chat. */
const HIDDEN_TOOLS = new Set(['ToolSearch'])

// Himo's tools for the agent.

const READ_TOOLS = ['game_info', 'list_mods', 'list_files', 'read_file', 'mod_page']

function tools(p: StudioProject, l: { approvals: Map<string, (allow: boolean) => void> }): McpTool[] {
  const gameDir = (): string => localGame(p.gameId).installPath
  const modArg = { type: 'string', description: 'A mod’s key (from list_mods) or name. Leave out for the game’s own files.' }
  const modByArg = (m: unknown): InstalledMod | null => {
    if (m === undefined || m === null || m === '') return null
    const mods = folderOf(p.gameId).load().mods
    const s = String(m).toLowerCase()
    const found = mods.find((x) => x.key.toLowerCase() === s) ?? mods.find((x) => x.name.toLowerCase() === s)
    if (!found) throw new Error(`No installed mod "${String(m)}". list_mods shows them.`)
    return found
  }
  const rootOf = (m: unknown): string => { const mod = modByArg(m); return mod ? folderOf(p.gameId).modDir(mod.key) : gameDir() }

  return [
    {
      name: 'game_info',
      description: 'The game: its name, folder, engine and where its mods go.',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const g = toGame(p.gameId)
        const local = localGame(p.gameId)
        return JSON.stringify({ name: g.name, store: g.store, folder: local.installPath, engine: engineOf(local.installPath), modFolder: g.profile.modRoot ?? '(the game’s own folder)', thisMod: folderOf(p.gameId).modDir(p.modKey) }, null, 2)
      },
    },
    {
      name: 'list_mods',
      description: 'The game’s installed mods: key, name, where it came from, whether it’s on, and its order (higher wins when two mods have the same file).',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const d = detail(p.gameId)
        return JSON.stringify(d.mods.map((m) => ({ key: m.key, name: m.name, source: m.source, url: m.url, on: m.enabled, files: m.files, folder: d.locations[m.key] || '(game folder)', thisProject: m.key === p.modKey || undefined })), null, 2)
      },
    },
    {
      name: 'list_files',
      description: 'Files in a folder of the game, or of an installed mod, with sizes. Recursive, up to 2000 entries.',
      inputSchema: { type: 'object', properties: { mod: modArg, folder: { type: 'string', description: 'A folder inside it, e.g. "Data/Textures". Default: the top.' } } },
      async run(a) {
        const root = rootOf(a.mod)
        const base = inside(root, String(a.folder ?? ''))
        if (!existsSync(base)) return 'That folder doesn’t exist.'
        const files = walk(base)
        const lines = files.slice(0, 2000).map((f) => `${f}\t${statSync(join(base, ...f.split('/'))).size}`)
        return (lines.join('\n') || '(empty)') + (files.length > 2000 ? `\n… and ${files.length - 2000} more` : '')
      },
    },
    {
      name: 'read_file',
      description: 'Reads a file of the game or of an installed mod. Text comes back as text (in pieces for big files), PNG/JPEG/WebP pictures as images, other files as their size and first bytes.',
      inputSchema: { type: 'object', properties: { mod: modArg, path: { type: 'string', description: 'Relative to the game’s or mod’s folder.' }, offset: { type: 'number', description: 'Byte to start at, for big text files.' } }, required: ['path'] },
      async run(a) {
        const file = inside(rootOf(a.mod), String(a.path ?? ''))
        if (!existsSync(file) || !statSync(file).isFile()) return 'No such file.'
        const size = statSync(file).size
        const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()]
        if (type && size <= 5 << 20) return [{ type: 'image', data: readFileSync(file).toString('base64'), mimeType: type }] as McpContent[]
        const offset = Math.max(0, Math.floor(Number(a.offset) || 0))
        const chunk = 200_000
        const head = readPart(file, 0, 8000)
        if (!looksLikeText(head)) return `Binary file, ${size} bytes. First bytes: ${head.subarray(0, 64).toString('hex')}`
        return readPart(file, offset, chunk).toString('utf8') + (offset + chunk < size ? `\n\n[… ${size - offset - chunk} more bytes; read again with offset ${offset + chunk}]` : '')
      },
    },
    {
      name: 'mod_page',
      description: 'An installed mod’s page on its site: description, files and requirements.',
      inputSchema: { type: 'object', properties: { mod: { type: 'string', description: 'A mod’s key or name.' } }, required: ['mod'] },
      async run(a) {
        const mod = modByArg(a.mod)
        if (!mod) throw new Error('Name a mod.')
        const origin = mod.source === 'fork' && mod.forkedFrom ? folderOf(p.gameId).load().mods.find((m) => m.key === mod.forkedFrom) ?? mod : mod
        if (!['nexus', 'gamebanana', 'thunderstore', 'shiori'].includes(origin.source)) return `${mod.name} wasn’t installed from a mod site, so it has no page.`
        const d = await SOURCES[origin.source as RemoteSource].detail(toGame(p.gameId), origin.sourceId)
        const text = d.description.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').replace(/&nbsp;/g, ' ').slice(0, 30_000)
        return JSON.stringify({ name: d.name, author: d.author, version: d.version, url: d.url, requirements: d.requirements.map((r) => ({ name: r.name, url: r.url, optional: r.optional })), files: d.files.slice(0, 20).map((f) => f.name), description: text }, null, 2)
      },
    },
    {
      // Claude Code's --permission-prompt-tool: its questions before editing or running something.
      name: 'approve',
      description: 'Asks the user in Himo whether a tool may run. Only Claude Code calls this.',
      inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
      async run(a) {
        const input = (a.input ?? {}) as Record<string, unknown>
        const ask = item('approval', { tool: toolName(String(a.tool_name)), detail: approvalDetail(String(a.tool_name), input, folderOf(p.gameId).modDir(p.modKey)), status: 'waiting' })
        p.items.push(ask)
        publish(p)
        const allow = await new Promise<boolean>((resolveIt) => l.approvals.set(ask.id, resolveIt))
        l.approvals.delete(ask.id)
        ask.status = allow ? 'allowed' : 'denied'
        publish(p)
        return JSON.stringify(allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user said no. Ask them what they’d like instead.' })
      },
    },
  ]
}

/** A path as the user thinks of it: relative to the mod's folder when it's in it. */
function shortPath(modDir: string, f: unknown): string {
  const s = String(f ?? '')
  let real = modDir
  try { real = realpathSync(modDir) } catch { /* as given */ }
  for (const base of [modDir, real]) {
    const r = relative(base, s)
    if (r && !r.startsWith('..') && !resolve(r).startsWith('..') && !/^[a-z]:/i.test(r) && !r.startsWith(sep)) return r.split(sep).join('/')
  }
  return s
}

function approvalDetail(tool: string, input: Record<string, unknown>, modDir: string): string {
  const rel = (f: unknown): string => shortPath(modDir, f)
  if (tool === 'Bash') return String(input.command ?? '').slice(0, 2000)
  if (tool === 'Write') return `${rel(input.file_path)}\n\n${String(input.content ?? '').slice(0, 1500)}`
  if (tool === 'Edit' || tool === 'MultiEdit') return `${rel(input.file_path)}\n\n- ${String(input.old_string ?? '').slice(0, 700)}\n+ ${String(input.new_string ?? '').slice(0, 700)}`
  return JSON.stringify(input, null, 2).slice(0, 2000)
}

function readPart(file: string, offset: number, length: number): Buffer {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = readSync(fd, buf, 0, length, offset)
    return buf.subarray(0, n)
  } finally { closeSync(fd) }
}

/** A path inside a folder: never outside it, also through links. */
function inside(root: string, rel: string): string {
  const target = resolve(root, rel.replace(/^[/\\]+/, ''))
  const realRoot = realpathSync(root)
  let real = target
  try { real = realpathSync(target) } catch { /* doesn't exist yet */ }
  const ok = (r: string, base: string): boolean => r === base || r.startsWith(base.endsWith(sep) ? base : base + sep)
  if (!ok(target, resolve(root)) || (existsSync(target) && !ok(real, realRoot))) throw new Error('That path is outside the folder.')
  return target
}
