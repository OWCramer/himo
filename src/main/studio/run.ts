// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import type { StudioAgentId, StudioItem } from '@shared/types'
import { windowsProgram } from '../store'
import { NAMES, startAgent } from './agents'

/** Running the user's agent and turning what it says into a chat: for AI Studio, and for "Mod It for Me". */
export interface Chat { agent: StudioAgentId; sessionId?: string; items: StudioItem[] }
export interface Run {
  child?: ChildProcess
  stopped?: boolean
  /** What the agent said went wrong. */
  error?: string
}

export const item = <T extends StudioItem['kind']>(kind: T, fields: Omit<Extract<StudioItem, { kind: T }>, 'kind' | 'id' | 'at'>): Extract<StudioItem, { kind: T }> =>
  ({ kind, id: randomUUID().slice(0, 12), at: new Date().toISOString(), ...fields }) as Extract<StudioItem, { kind: T }>

/** Ends the agent and what it started. */
export function stopChild(l: Run): void {
  const pid = l.child?.pid
  if (pid && process.platform === 'win32') execFile(windowsProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  else if (l.child) {
    const { child } = l
    child.kill('SIGTERM')
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 5000).unref()
  }
}

/** Claude Code's JSON stream (`claude -p --output-format stream-json`), an event at a time. */
export function claudeEvents(p: Chat, l: Run, show: { publish: () => void; detail: (input: unknown) => string | undefined }): (event: unknown) => void {
  let current: Extract<StudioItem, { kind: 'assistant' }> | null = null
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return (event) => {
    const e = event as { type?: string; subtype?: string; session_id?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; message?: { content?: Array<Record<string, unknown>> }; is_error?: boolean; result?: string; errors?: string[] }
    if (e.session_id && !p.sessionId) p.sessionId = e.session_id
    if (e.type === 'stream_event') {
      if (e.event?.type === 'message_start') current = null
      if (e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta' && e.event.delta.text) {
        if (!current) { current = item('assistant', { text: '' }); p.items.push(current) }
        current.text += e.event.delta.text
        show.publish()
      }
    } else if (e.type === 'assistant') {
      const content = e.message?.content ?? []
      const text = content.filter((c) => c.type === 'text').map((c) => String(c.text ?? '')).join('')
      if (text) {
        if (current) current.text = text
        else { current = item('assistant', { text }); p.items.push(current) }
      }
      for (const c of content.filter((x) => x.type === 'tool_use' && !HIDDEN_TOOLS.has(String(x.name)))) {
        const t = item('tool', { name: toolName(String(c.name)), detail: show.detail(c.input), status: 'running' })
        toolItems.set(String(c.id), t)
        p.items.push(t)
      }
      current = null
      show.publish()
    } else if (e.type === 'user') {
      for (const c of (e.message?.content ?? []).filter((x) => x.type === 'tool_result')) {
        const t = toolItems.get(String(c.tool_use_id))
        if (t) t.status = c.is_error ? 'failed' : 'done'
      }
      show.publish()
    } else if (e.type === 'result' && (e.is_error || e.subtype?.startsWith('error'))) {
      l.error = e.result || e.errors?.join('\n') || 'Claude Code stopped before it finished. Send a message to carry on.'
      // It says some errors in the chat as well; the note says it better.
      const last = p.items.at(-1)
      if (last?.kind === 'assistant' && last.text.trim() === l.error.trim()) p.items.pop()
    }
  }
}

/** Codex's (`codex exec --json`). */
export function codexEvents(p: Chat, l: Run, show: { publish: () => void; path: (file: unknown) => string; detail?: (input: unknown) => string | undefined }): (event: unknown) => void {
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return (event) => {
    const e = event as { type?: string; thread_id?: string; item?: { id?: string; type?: string; text?: string; command?: string; status?: string; exit_code?: number; changes?: Array<{ path?: string }>; tool?: string; server?: string; arguments?: unknown }; error?: { message?: string }; message?: string }
    if (e.type === 'thread.started' && e.thread_id) p.sessionId = e.thread_id
    const it = e.item
    if (it && (e.type === 'item.started' || e.type === 'item.completed' || e.type === 'item.updated')) {
      if (it.type === 'agent_message' && e.type === 'item.completed' && it.text) p.items.push(item('assistant', { text: it.text }))
      else if (it.type === 'command_execution' || it.type === 'file_change' || it.type === 'mcp_tool_call') {
        const key = String(it.id)
        let t = toolItems.get(key)
        if (!t) {
          const name = it.type === 'command_execution' ? 'Run' : it.type === 'file_change' ? 'Edit' : toolName(`mcp__${it.server}__${it.tool}`)
          const detailText = it.type === 'command_execution' ? it.command : it.type === 'file_change' ? (it.changes ?? []).map((c) => show.path(c.path)).join(', ') : show.detail?.(it.arguments)
          t = item('tool', { name, detail: detailText?.slice(0, 200), status: 'running' })
          toolItems.set(key, t)
          p.items.push(t)
        }
        if (e.type === 'item.completed') t.status = it.status === 'failed' || (it.exit_code !== undefined && it.exit_code !== 0) ? 'failed' : 'done'
      }
      show.publish()
    } else if (e.type === 'turn.failed' || e.type === 'error') {
      // Said only if the turn doesn't get past it: Codex also reports each try to reconnect.
      l.error = e.error?.message ?? e.message ?? 'Codex stopped with an error. Send your message again.'
    } else if (e.type === 'turn.completed') l.error = undefined
  }
}

/** Runs the agent in `cwd`, the prompt on stdin, a JSON event per line of output. */
export function runProcess(p: Pick<Chat, 'agent'>, l: Run, cwd: string, program: string, args: string[], prompt: string, onEvent: (e: unknown) => void, env: Record<string, string> = {}): Promise<void> {
  return new Promise((done, fail) => {
    l.error = undefined
    if (l.stopped) return done() // Stop, before the agent had even started
    const child = startAgent(program, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    l.child = child
    let errors = ''
    let ended = false
    child.stderr?.on('data', (d) => { errors = (errors + d).slice(-4000) })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (ended || !line.startsWith('{')) return
      try { onEvent(JSON.parse(line)) } catch { /* not an event */ }
    })
    child.on('error', (e) => fail(new Error(`Couldn’t start the agent: ${e.message}`)))
    const end = (code: number | null): void => {
      if (ended) return
      ended = true
      if (l.stopped) done()
      else if (l.error) fail(new Error(l.error))
      else if (code === 0) done()
      else fail(new Error(errors.trim().split('\n').slice(-3).join('\n') || `${NAMES[p.agent]} stopped without saying why (exit code ${code}). Send your message again; if it keeps happening, run it once in a terminal to see what it says.`))
    }
    child.on('close', end)
    // Something the agent started and left running can hold its output open for good.
    child.on('exit', (code) => setTimeout(() => end(code), 5000).unref())
    // It may end before reading the message (signed out, say): how it ended says why.
    child.stdin?.on('error', () => {})
    child.stdin?.end(prompt)
  })
}

const FRIENDLY: Record<string, string> = { Read: 'Read', Write: 'Write', Edit: 'Edit', MultiEdit: 'Edit', Bash: 'Run', Glob: 'Find files', Grep: 'Search', LS: 'List', WebFetch: 'Fetch', WebSearch: 'Search the web', TodoWrite: 'Plan', NotebookEdit: 'Edit' }
export function toolName(name: string): string {
  const himo = /^mcp__himo(?:mods)?__(\w+)$/.exec(name)
  if (himo) return { game_info: 'Look at the game', list_mods: 'List mods', list_files: 'List files', read_file: 'Read', mod_page: 'Read the mod page', search_mods: 'Search mods', suggest_mod: 'Suggest a mod', show_file: 'Show', describe_change: 'Describe the change', pak_list: 'List .pak', pak_unpack: 'Unpack .pak', pak_pack: 'Pack .pak', rpa_list: 'List .rpa', rpa_extract: 'Unpack .rpa', iostore_list: 'List IoStore', iostore_unpack: 'Unpack IoStore', iostore_pack: 'Pack IoStore', get_mod: 'Read the mod page', list_installed_mods: 'Look at your mods', propose_mods: 'Make the list', install_mod: 'Install', request_status: 'Wait for installs', set_mod_enabled: 'Turn a mod on or off', choose_version: 'Choose a version', choose_options: 'Choose a mod’s options', check_game: 'Check the game', change_plugins: 'Sort the plugins', list_mod_files: 'Check for clashes', remove_mod: 'Remove a mod' }[himo[1]!] ?? himo[1]!
  return FRIENDLY[name] ?? name.replace(/^mcp__\w+__/, '')
}

/** Claude Code's own bookkeeping, not worth a line in the chat. */
const HIDDEN_TOOLS = new Set(['ToolSearch'])
