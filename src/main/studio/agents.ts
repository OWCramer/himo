// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { StudioAgent, StudioAgentId } from '@shared/types'
import { friendlyError } from '../errors'
import { devEnv } from '../store'

/**
 * The coding agents AI Studio runs: the user's own Claude Code (`claude`) or Codex (`codex`),
 * signed in with their own account. Himo never calls a model itself. An app started from the
 * Dock or Start menu doesn't get the shell's PATH, so the usual install folders are searched too.
 */
export const NAMES: Record<StudioAgentId, string> = { claude: 'Claude Code', codex: 'Codex' }
const GET: Record<StudioAgentId, string> = { claude: 'claude.com/product/claude-code', codex: 'developers.openai.com/codex/cli' }

export function notInstalled(id: StudioAgentId): string {
  return `${NAMES[id]} isn’t installed on this computer (or Himo can’t find it). Install it from ${GET[id]}, sign in, then try again.`
}

/** The agent no longer has the conversation Himo asked it to go on with (Claude Code deletes old ones). */
export const sessionGone = (raw: string): boolean => /no (conversation|saved session|rollout|session)s? found|(session|thread|conversation)( id)?[^\n]{0,80} (not found|does not exist|doesn't exist)/i.test(raw)
export const chatTooLong = (raw: string): boolean => /prompt is too long|context[ _](window|length)|ran out of room/i.test(raw)

/** What an agent said when it failed, as what's wrong and what to do; its own words follow, in case
 *  Himo read them wrong. */
export function explainFailure(id: StudioAgentId, e: Error): string {
  const raw = ((e as NodeJS.ErrnoException).code ? friendlyError(e) : e.message).trim()
  const name = NAMES[id]
  const says = /not logged in|\/login|codex login|invalid api key|authentication_error|unauthori[sz]ed|\b401\b|(oauth|refresh|access) token/i.test(raw)
    ? `${name} isn’t signed in. Open a terminal, run ${id === 'claude' ? '“claude” and type /login' : '“codex login”'}, then send your message again.`
    : chatTooLong(raw)
      ? `This chat got too long for ${name}. Send your message again: it starts afresh, with the latest messages from here.`
      : /hit your[^\n]{0,40}limit|(usage|rate)[ _-]?limit|limit reached|quota|too many requests|credit balance|\b429\b/i.test(raw)
        ? `You’ve reached a limit of your ${name} account. Send your message again once it resets.`
        : /unknown option|unexpected argument|unrecognized (option|argument|subcommand)/i.test(raw)
          ? `This ${name} is too old for Himo. Update it (in a terminal: ${id === 'claude' ? '“claude update”' : '“npm install -g @openai/codex@latest”'}), then send your message again.`
          : /ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|connection error|fetch failed|stream disconnected|error sending request|overloaded|\b(502|503|529)\b/i.test(raw)
            ? `${name} couldn’t reach its service. Check your internet connection, then send your message again.`
            : ''
  return says ? `${says}\n(${name} said: ${raw.slice(0, 300)})` : raw
}

function searchDirs(): string[] {
  const home = homedir()
  const fromPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const extra = process.platform === 'win32'
    ? [join(home, '.local', 'bin'), join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'npm'), join(process.env.LOCALAPPDATA ?? '', 'Programs', 'claude'), join(home, 'scoop', 'shims')]
    : [join(home, '.local', 'bin'), join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin')]
  return [...new Set([...extra, ...fromPath])]
}

const EXTS = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']

/** The agent's program, if it's installed. Tests can point at a stand-in with HIMO_AGENT_<ID>. */
export function findAgent(id: StudioAgentId): string | undefined {
  const override = devEnv(`HIMO_AGENT_${id.toUpperCase()}`)
  if (override) return existsSync(override) ? override : undefined
  return findProgram(id)
}

/** A program on PATH or in the usual install folders (Cargo's too). */
export function findProgram(name: string): string | undefined {
  for (const dir of [...searchDirs(), join(homedir(), '.cargo', 'bin')]) {
    for (const ext of EXTS) {
      const file = join(dir, name + ext)
      try { if (statSync(file).isFile()) return file } catch { /* not here */ }
    }
  }
  return undefined
}

/** The names of the MCP servers in the user's own Codex settings. */
export function codexServers(): string[] {
  try {
    const text = readFileSync(join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'), 'utf8')
    return [...new Set([...text.matchAll(/^\s*\[\s*mcp_servers\s*\.\s*["']?([\w-]+)["']?\s*[.\]]/gm)].map((m) => m[1]!))]
  } catch { return [] }
}

let cache: { at: number; agents: StudioAgent[] } | null = null

export async function agents(fresh = false): Promise<StudioAgent[]> {
  if (!fresh && cache && Date.now() - cache.at < 60_000) return cache.agents
  const list = await Promise.all((['claude', 'codex'] as const).map(async (id): Promise<StudioAgent> => {
    const path = findAgent(id)
    if (!path) return { id, name: NAMES[id] }
    const version = await new Promise<string | undefined>((resolve) => {
      const child = execFile(path, ['--version'], { cwd: homedir(), timeout: 15_000, windowsHide: true, shell: needsShell(path) }, (err, out) => resolve(err ? undefined : out.trim().split('\n')[0]?.slice(0, 60)))
      child.stdin?.end()
    })
    return { id, name: NAMES[id], path, version }
  }))
  cache = { at: Date.now(), agents: list }
  return list
}

/** npm's .cmd launchers on Windows only start through the shell. */
function needsShell(path: string): boolean {
  return process.platform === 'win32' && /\.(cmd|bat)$/i.test(path)
}

/** Starts an agent. The user's words go in on stdin, never on the command line, so nothing they
 *  type is read by a shell. */
export function startAgent(path: string, args: string[], options: SpawnOptions): ChildProcess {
  if (!needsShell(path)) return spawn(path, args, { ...options, windowsHide: true })
  for (const a of args) if (/["%^&|<>!\r\n]/.test(a)) throw new Error('Himo can’t start this copy of the agent safely: a folder on the way (your user name, perhaps) has one of these characters: " % ^ & | < > !. Installing the agent without npm, from its own site, avoids this.')
  const quote = (a: string): string => (/[\s()]/.test(a) || a === '' ? `"${a}"` : a)
  return spawn(quote(path), args.map(quote), { ...options, shell: true, windowsHide: true })
}
