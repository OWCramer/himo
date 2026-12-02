// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { StudioToolId, StudioToolStatus } from '@shared/types'
import { extract } from '../archive'
import { USER_AGENT } from '../download/downloader'
import { paths } from '../store'
import { findProgram } from './agents'

/**
 * Programs AI Studio can use on a mod's files that Himo doesn't ship: Unreal's .pak tools. The
 * user installs one from its own GitHub release with a click; Himo pins the version and checks
 * the download against the hash written here, so a changed file is refused.
 */
interface Release { file: string; sha256: string }
interface Tool {
  name: string
  what: string
  site: string
  version: string
  /** By `${platform}-${arch}`; Windows on Arm runs the x64 build. */
  releases: Record<string, Release>
  /** How to get it where there's no release for this computer. */
  otherwise: string
}

export const DEV_TOOLS: Record<StudioToolId, Tool> = {
  repak: {
    name: 'repak',
    what: 'Opens and makes Unreal Engine .pak files.',
    site: 'https://github.com/trumank/repak',
    version: 'v0.2.3',
    releases: {
      'win32-x64': { file: 'repak_cli-x86_64-pc-windows-msvc.zip', sha256: '6720d602144d75df477a99d5bedb6ea780997546afc335901d4937cafeaa73fa' },
      'linux-x64': { file: 'repak_cli-x86_64-unknown-linux-gnu.tar.xz', sha256: '933bdb8e26f34e8fd70ea50201efca39df041de58aa83b1cd6eb83da124a2046' },
    },
    otherwise: 'repak has no ready-made build for this computer. With Rust installed: cargo install --git https://github.com/trumank/repak repak_cli (Himo finds it after).',
  },
  retoc: {
    name: 'retoc',
    what: 'Opens and makes Unreal Engine 5 IoStore files (.utoc/.ucas).',
    site: 'https://github.com/trumank/retoc',
    version: 'v0.1.5',
    releases: {
      'win32-x64': { file: 'retoc_cli-x86_64-pc-windows-msvc.zip', sha256: 'cc036b06ad3bdcf7003690b00d82719980c374e48a95bf0654f9959148d263aa' },
      'linux-x64': { file: 'retoc_cli-x86_64-unknown-linux-gnu.tar.xz', sha256: '3c309a4aea0c6d0a5c6ee31b1d1b32768eb86ac67e3a1890d677eabe6ce26b36' },
      'linux-arm64': { file: 'retoc_cli-aarch64-unknown-linux-gnu.tar.xz', sha256: 'a2dfe8e8f89963953c8e71fe54fda8871a994150ed6ebf5e3496fd663aaddda4' },
      'darwin-x64': { file: 'retoc_cli-x86_64-apple-darwin.tar.xz', sha256: 'd75b050499b6eda1687c4a577cdb5482718d1f526677d7f47f3ac8dd067c5fc3' },
      'darwin-arm64': { file: 'retoc_cli-aarch64-apple-darwin.tar.xz', sha256: '07d490455012c4851a20df07380fe3bf470ed49f20c465a8af327328e735b935' },
    },
    otherwise: 'retoc has no ready-made build for this computer. With Rust installed: cargo install --git https://github.com/trumank/retoc retoc_cli (Himo finds it after).',
  },
}

const exe = (id: StudioToolId): string => (process.platform === 'win32' ? `${id}.exe` : id)
const toolDir = (id: StudioToolId): string => join(paths.data, 'tools', id, DEV_TOOLS[id].version)
const platformKey = (): string => `${process.platform}-${process.platform === 'win32' && process.arch === 'arm64' ? 'x64' : process.arch}`

/** The tool's program: Himo's copy, else one the user installed themselves. */
export function devToolPath(id: StudioToolId): string | undefined {
  const own = join(toolDir(id), exe(id))
  if (existsSync(own)) return own
  return findProgram(id)
}

export function devTools(): StudioToolStatus[] {
  return (Object.keys(DEV_TOOLS) as StudioToolId[]).map((id) => {
    const t = DEV_TOOLS[id]
    const path = devToolPath(id)
    return { id, name: t.name, what: t.what, site: t.site, installed: !!path, own: !!path && path.startsWith(join(paths.data, 'tools')), canInstall: !!t.releases[platformKey()], otherwise: t.otherwise }
  })
}

const installing = new Map<StudioToolId, Promise<StudioToolStatus[]>>()

/** Downloads the tool's pinned release, checks its hash, and unpacks its program. */
export function installDevTool(id: StudioToolId): Promise<StudioToolStatus[]> {
  if (!(id in DEV_TOOLS)) return Promise.reject(new Error('Unknown tool.'))
  const running = installing.get(id)
  if (running) return running
  const work = (async () => {
    const t = DEV_TOOLS[id]
    const release = t.releases[platformKey()]
    if (!release) throw new Error(t.otherwise)
    const dir = toolDir(id)
    const tmp = `${dir}.part`
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
    try {
      const archive = join(tmp, release.file)
      const res = await fetch(`${t.site}/releases/download/${t.version}/${release.file}`, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' })
      if (!res.ok || !res.body) throw new Error(`Couldn’t download ${t.name} (HTTP ${res.status}).`)
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(archive))
      const hash = createHash('sha256').update(readFileSync(archive)).digest('hex')
      if (hash !== release.sha256) throw new Error(`The ${t.name} download didn’t match the one Himo knows, so it wasn’t used.`)
      const out = join(tmp, 'x')
      let files = await extract(archive, out)
      // A .tar.xz comes out of 7-Zip as a .tar first.
      const tar = files.find((f) => f.endsWith('.tar'))
      if (tar) files = await extract(join(out, tar), join(tmp, 'y')).then((f) => f.map((x) => `../y/${x}`))
      const found = files.find((f) => f.split('/').pop() === exe(id))
      if (!found) throw new Error(`The ${t.name} download had no ${exe(id)} in it.`)
      const program = join(out, ...found.split('/'))
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      renameSync(program, join(dir, exe(id)))
      if (process.platform !== 'win32') chmodSync(join(dir, exe(id)), 0o755)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    return devTools()
  })()
  installing.set(id, work)
  return work.finally(() => installing.delete(id))
}

/** Runs a tool; its output (trimmed to the end) or why it failed. */
export function runDevTool(id: StudioToolId, args: string[], cwd: string, timeoutMs = 10 * 60_000): Promise<string> {
  const program = devToolPath(id)
  if (!program) return Promise.reject(new MissingTool(id))
  return new Promise((resolve, reject) => {
    execFile(program, args, { cwd, timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true }, (err, stdout, stderr) => {
      const out = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
      const tail = out.length > 6000 ? `…${out.slice(-6000)}` : out
      if (err) reject(new Error(`${DEV_TOOLS[id].name} failed: ${tail || err.message}`))
      else resolve(tail)
    })
  })
}

export class MissingTool extends Error {
  constructor(readonly tool: StudioToolId) {
    super(`${DEV_TOOLS[tool].name} isn’t installed. Himo has shown the user a button to install it; ask them to, then try again.`)
  }
}

export const isFile = (f: string): boolean => { try { return statSync(f).isFile() } catch { return false } }
