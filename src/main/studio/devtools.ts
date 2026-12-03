// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gunzipSync } from 'node:zlib'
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
/** A file the tool loads that Himo puts in place beforehand (so the tool never downloads it itself). */
interface Support { url: string; sha256: string; name: string; from: { zipEntry: string } | { gzip: true } }
interface Tool {
  name: string
  what: string
  site: string
  version: string
  /** By `${platform}-${arch}`; Windows on Arm runs the x64 build. */
  releases: Record<string, Release>
  /** How to get it where there's no release for this computer. */
  otherwise: string
  /** Kept in the tool's own temp folder (TMP/TEMP when it runs), by platform. */
  support?: Record<string, Support[]>
  /** Said before installing: what else it downloads. */
  note?: string
  /** Its program's name, when not the tool's id. */
  program?: string
  /** Made of many files (libraries beside the program): the whole folder is kept. */
  folder?: boolean
  /** Microsoft's .NET runtime it runs on, by platform: downloaded with it (Microsoft's own build,
   *  pinned by hash) into its folder, so nothing needs installing system-wide. */
  dotnet?: Record<string, Release & { url: string }>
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
  cue4parse: {
    name: 'CUE4Parse.CLI',
    what: 'Turns the meshes and textures in a mod’s .pak into models and pictures Himo can show.',
    site: 'https://github.com/joric/CUE4Parse.CLI',
    version: 'cli-0.2.0',
    releases: {
      'win32-x64': { file: 'CUE4Parse.CLI-0.2.0-Win64-bin.zip', sha256: '547f3c584fafb9ea0e0628eceb6a680f9ef0d71814605f4a8896612adaf8347e' },
    },
    otherwise: 'CUE4Parse.CLI only has a Windows build for now.',
    // The libraries it would otherwise download into the shared temp folder each time it starts.
    support: {
      'win32-x64': [
        { url: 'https://github.com/WorkingRobot/OodleUE/releases/download/2026-06-04-1357/clang-cl-x64-release.zip', sha256: '37f816a3e8f5a65a11f6defc8c28c0508287602767741ba4803c6a21a62a877b', name: 'oodle-data-shared.dll', from: { zipEntry: 'bin/oodle-data-shared.dll' } },
        { url: 'https://github.com/NotOfficer/Zlib-ng.NET/releases/download/1.0.0/zlib-ng2.dll.gz', sha256: 'e11f814f64821c482fb81c05fb20d9e5a3be0feb0e2f8fd9480d1f341163e2c1', name: 'zlib-ng2.dll', from: { gzip: true } },
      ],
    },
    note: 'Also downloads Oodle and zlib-ng, the decompression libraries it needs (the same ones FModel uses).',
  },
  assetstudio: {
    name: 'AssetStudioModCLI',
    what: 'Turns the models and textures in a Unity game’s asset bundles into files Himo can show.',
    site: 'https://github.com/aelurum/AssetStudio',
    version: 'v0.20.0',
    releases: {
      // The .NET Framework build: Windows 10 and 11 come with what it runs on.
      'win32-x64': { file: 'AssetStudioModCLI_net472_win32_64.zip', sha256: '4246505506cfa0fdcbdf9b5fe300ca5177ab180b915079150a1f1e476f57a4ec' },
    },
    otherwise: 'AssetStudioModCLI needs Microsoft’s .NET runtime on this computer, so Himo only installs it on Windows for now.',
    note: 'It isn’t signed, so Windows 11’s Smart App Control may refuse to run it. If it does, Himo says so; there’s no way around that short of turning Smart App Control off.',
    program: 'AssetStudioModCLI',
    folder: true,
  },
  wolvenkit: {
    name: 'WolvenKit',
    what: 'Turns the meshes and textures in Cyberpunk 2077 mods’ .archive files into models and pictures Himo can show.',
    site: 'https://github.com/WolvenKit/WolvenKit',
    version: '9.1.1',
    releases: {
      'win32-x64': { file: 'WolvenKit.Console-9.1.1.zip', sha256: 'a14eae46931251635256e7b209cd4aa998ae5039a5fbd506fefaab671bf7f451' },
      'linux-x64': { file: 'WolvenKit.ConsoleLinux-9.1.1.zip', sha256: 'e6b7bcd109318e6762294bbf859bae31ab907c344815afe007b61a0abb80c2cc' },
    },
    otherwise: 'WolvenKit has command-line builds for Windows and Linux (x64) only.',
    program: 'WolvenKit.CLI',
    folder: true,
    dotnet: {
      'win32-x64': { file: 'dotnet-runtime-10.0.15-win-x64.zip', url: 'https://builds.dotnet.microsoft.com/dotnet/Runtime/10.0.15/dotnet-runtime-10.0.15-win-x64.zip', sha256: 'c9f219ad2ec570478f4b1950ae56f88a48e76cabba75e7f54764a1d8a9009e87' },
      'linux-x64': { file: 'dotnet-runtime-10.0.15-linux-x64.tar.gz', url: 'https://builds.dotnet.microsoft.com/dotnet/Runtime/10.0.15/dotnet-runtime-10.0.15-linux-x64.tar.gz', sha256: '6fd6f9029008e0985271f3bd285de9efe249e38438cd2ea431e3f8a5b2420815' },
    },
    note: 'Also downloads Microsoft’s .NET 10 runtime (about 30 MB), which WolvenKit runs on, into its own folder. WolvenKit isn’t signed, so Windows 11’s Smart App Control may refuse to run it.',
  },
}

const exe = (id: StudioToolId): string => { const name = DEV_TOOLS[id].program ?? id; return process.platform === 'win32' ? `${name}.exe` : name }
const toolDir = (id: StudioToolId): string => join(paths.data, 'tools', id, DEV_TOOLS[id].version)
const platformKey = (): string => `${process.platform}-${process.platform === 'win32' && process.arch === 'arm64' ? 'x64' : process.arch}`

/** The tool's program: Himo's copy, else one the user installed themselves. */
export function devToolPath(id: StudioToolId): string | undefined {
  const own = join(toolDir(id), exe(id))
  if (existsSync(own)) return own
  return DEV_TOOLS[id].support ? undefined : findProgram(id)
}

const tempOf = (id: StudioToolId): string => join(toolDir(id), 'tmp')
const dotnetOf = (id: StudioToolId): string => join(toolDir(id), 'dotnet')
function dotnetReady(id: StudioToolId): boolean {
  return !DEV_TOOLS[id].dotnet?.[platformKey()] || existsSync(join(dotnetOf(id), process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'))
}
function supportReady(id: StudioToolId): boolean {
  return (DEV_TOOLS[id].support?.[platformKey()] ?? []).every((f) => existsSync(join(tempOf(id), f.name)))
}

async function download(url: string, to: string, sha256: string, what: string): Promise<void> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Couldn’t download ${what} (HTTP ${res.status}).`)
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(to))
  const hash = createHash('sha256').update(readFileSync(to)).digest('hex')
  if (hash !== sha256) throw new Error(`The ${what} download didn’t match the one Himo knows, so it wasn’t used.`)
}

export function devTools(): StudioToolStatus[] {
  return (Object.keys(DEV_TOOLS) as StudioToolId[]).map((id) => {
    const t = DEV_TOOLS[id]
    const path = devToolPath(id)
    // A tool with support files counts as installed only when Himo set it up (they live beside it).
    const ready = !!path && (!t.support || (path.startsWith(join(paths.data, 'tools')) && supportReady(id))) && dotnetReady(id)
    return { id, name: t.name, what: t.what, site: t.site, installed: ready, own: !!path && path.startsWith(join(paths.data, 'tools')), canInstall: !!t.releases[platformKey()], otherwise: t.otherwise, note: t.note }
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
      await download(`${t.site}/releases/download/${t.version}/${release.file}`, archive, release.sha256, t.name)
      const out = join(tmp, 'x')
      let files = await extract(archive, out)
      // A .tar.xz comes out of 7-Zip as a .tar first.
      const tar = files.find((f) => f.endsWith('.tar'))
      if (tar) files = await extract(join(out, tar), join(tmp, 'y')).then((f) => f.map((x) => `../y/${x}`))
      const found = files.find((f) => f.split('/').pop() === exe(id))
      if (!found) throw new Error(`The ${t.name} download had no ${exe(id)} in it.`)
      const program = join(out, ...found.split('/'))
      rmSync(dir, { recursive: true, force: true })
      if (t.folder) {
        // The program with everything beside it (its libraries).
        mkdirSync(dirname(dir), { recursive: true })
        renameSync(dirname(program), dir)
      } else {
        mkdirSync(dir, { recursive: true })
        renameSync(program, join(dir, exe(id)))
      }
      if (process.platform !== 'win32') chmodSync(join(dir, exe(id)), 0o755)
      // The .NET runtime it runs on, Microsoft's build, in its folder.
      const runtime = t.dotnet?.[platformKey()]
      if (runtime) {
        const got = join(tmp, runtime.file)
        await download(runtime.url, got, runtime.sha256, '.NET runtime')
        let files = await extract(got, join(tmp, 'dotnet-x'))
        let root = join(tmp, 'dotnet-x')
        const tarball = files.find((f) => f.endsWith('.tar'))
        if (tarball) { root = join(tmp, 'dotnet-y'); files = await extract(join(tmp, 'dotnet-x', tarball), root) }
        if (!files.some((f) => /^dotnet(\.exe)?$/.test(f))) throw new Error('The .NET runtime download had no dotnet in it.')
        renameSync(root, dotnetOf(id))
        if (process.platform !== 'win32') chmodSync(join(dotnetOf(id), 'dotnet'), 0o755)
      }
      // Its libraries, checked like the tool, in its own temp folder.
      const support = t.support?.[platformKey()] ?? []
      if (support.length) mkdirSync(tempOf(id), { recursive: true })
      for (const [n, f] of support.entries()) {
        const got = join(tmp, `support-${n}`)
        await download(f.url, got, f.sha256, f.name)
        if ('gzip' in f.from) writeFileSync(join(tempOf(id), f.name), gunzipSync(readFileSync(got)))
        else {
          const entry = f.from.zipEntry
          const unpacked = await extract(got, join(tmp, `support-${n}-x`))
          if (!unpacked.includes(entry)) throw new Error(`The ${f.name} download had no ${entry} in it.`)
          renameSync(join(tmp, `support-${n}-x`, ...entry.split('/')), join(tempOf(id), f.name))
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    return devTools()
  })()
  installing.set(id, work)
  return work.finally(() => installing.delete(id))
}

/** Runs a tool; its output (trimmed to the end) or why it failed. */
export async function runDevTool(id: StudioToolId, args: string[], cwd: string, timeoutMs = 10 * 60_000): Promise<string> {
  const { stdout, stderr } = await runDevToolOutput(id, args, cwd, timeoutMs)
  const out = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
  return out.length > 6000 ? `…${out.slice(-6000)}` : out
}

/** Like runDevTool, with what it printed and what it complained about kept apart (whole). */
export function runDevToolOutput(id: StudioToolId, args: string[], cwd: string, timeoutMs = 10 * 60_000): Promise<{ stdout: string; stderr: string }> {
  const program = devToolPath(id)
  if (!program || (DEV_TOOLS[id].support && !supportReady(id)) || !dotnetReady(id)) return Promise.reject(new MissingTool(id))
  // A tool with support files gets its own temp folder: they're there, and nothing else can put a library there for it to load.
  let env: NodeJS.ProcessEnv = DEV_TOOLS[id].support ? { ...process.env, TMP: tempOf(id), TEMP: tempOf(id), TMPDIR: tempOf(id) } : process.env
  // On its own .NET runtime, never one found elsewhere on the computer.
  if (DEV_TOOLS[id].dotnet?.[platformKey()]) env = { ...env, DOTNET_ROOT: dotnetOf(id), DOTNET_ROOT_X64: dotnetOf(id), DOTNET_MULTILEVEL_LOOKUP: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' }
  // Run from an empty folder of Himo's, never the mod's: Windows looks for a program's libraries
  // in its current folder too, and a mod could bring one. Every path given to a tool is absolute.
  void cwd
  const here = join(paths.data, 'tools', '.run')
  mkdirSync(here, { recursive: true })
  return new Promise((resolve, reject) => {
    execFile(program, args, { cwd: here, env, timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        // Windows wouldn't start it: Smart App Control (or another app-control policy) blocks
        // programs that aren't signed or widely used. Nothing Himo can change for the user.
        const code = (err as NodeJS.ErrnoException).code
        if (process.platform === 'win32' && (code === 'UNKNOWN' || code === 'EACCES' || code === 'EPERM' || /application control|4551|blocked/i.test(err.message)) && !stdout && !stderr) {
          reject(new ToolBlocked(id))
          return
        }
        const out = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim()
        reject(new Error(`${DEV_TOOLS[id].name} failed: ${(out.length > 6000 ? `…${out.slice(-6000)}` : out) || err.message}`))
      } else resolve({ stdout, stderr })
    })
  })
}

export class ToolBlocked extends Error {
  constructor(readonly tool: StudioToolId) {
    super(`Windows blocked ${DEV_TOOLS[tool].name} from running. Smart App Control (Windows 11) only lets programs run that are signed or widely used, and this one isn’t, so Himo can’t use it on this PC. Turning Smart App Control off isn’t worth it for this.`)
  }
}

export class MissingTool extends Error {
  constructor(readonly tool: StudioToolId) {
    super(`${DEV_TOOLS[tool].name} isn’t installed. Himo has shown the user a button to install it; ask them to, then try again.`)
  }
}

export const isFile = (f: string): boolean => { try { return statSync(f).isFile() } catch { return false } }
