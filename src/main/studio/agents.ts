// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { StudioAgent, StudioAgentId } from '@shared/types'
import { devEnv } from '../store'

/**
 * The coding agents AI Studio runs: the user's own Claude Code (`claude`) or Codex (`codex`),
 * signed in with their own account. Himo never calls a model itself. An app started from the
 * Dock or Start menu doesn't get the shell's PATH, so the usual install folders are searched too.
 */
const NAMES: Record<StudioAgentId, string> = { claude: 'Claude Code', codex: 'Codex' }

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
  for (const a of args) if (/["%^&|<>!\r\n]/.test(a)) throw new Error('Can’t pass that to the agent safely.')
  const quote = (a: string): string => (/[\s()]/.test(a) || a === '' ? `"${a}"` : a)
  return spawn(quote(path), args.map(quote), { ...options, shell: true, windowsHide: true })
}
