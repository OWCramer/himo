// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { atLeast } from '../mods/fomod'
import type { BethesdaGame } from './games'

/**
 * Which version things are for. A Bethesda game's script extender works with one version of the game
 * only, and so do many of its .dll mods, so a game update stops them (or the game) until each has
 * a new one. Himo reads what the files say themselves: the game's .exe its version, the extender's
 * .dll the version in its name, a .dll mod the block of data the extender checks before loading it.
 */

/** Something read from a file, kept until the file changes. */
export function perFile<T>(read: (path: string) => T): (path: string) => T | undefined {
  const kept = new Map<string, { stamp: string; value: T }>()
  return (path) => {
    let stamp: string
    try { const s = statSync(path); stamp = `${s.size}|${s.mtimeMs}` } catch { return undefined }
    const old = kept.get(path)
    if (old?.stamp === stamp) return old.value
    try {
      const value = read(path)
      if (kept.size > 5000) kept.clear()
      kept.set(path, { stamp, value })
      return value
    } catch { return undefined }
  }
}

/** A Windows program's headers and sections, read a part at a time (a game's .exe is large). */
interface Pe { built: number; bits64: boolean; at(rva: number, length: number): Buffer; exports: [number, number]; imports: [number, number]; resources: [number, number] }
function withPe<T>(path: string, use: (pe: Pe) => T): T {
  const fd = openSync(path, 'r')
  try {
    const read = (offset: number, length: number): Buffer => { const b = Buffer.alloc(length); return b.subarray(0, readSync(fd, b, 0, length, offset)) }
    const dos = read(0, 64)
    if (dos.length < 64 || dos.toString('latin1', 0, 2) !== 'MZ') throw new Error('not a program')
    const start = dos.readUInt32LE(60)
    const head = read(start, 24)
    if (head.toString('latin1', 0, 4) !== 'PE\0\0') throw new Error('not a program')
    const optional = read(start + 24, head.readUInt16LE(20))
    const bits64 = optional.readUInt16LE(0) === 0x20b
    const dirs = bits64 ? 112 : 96
    const dir = (i: number): [number, number] => (optional.length >= dirs + i * 8 + 8 ? [optional.readUInt32LE(dirs + i * 8), optional.readUInt32LE(dirs + i * 8 + 4)] : [0, 0])
    const count = head.readUInt16LE(6)
    const table = read(start + 24 + head.readUInt16LE(20), count * 40)
    const sections = Array.from({ length: Math.floor(table.length / 40) }, (_, i) => ({ rva: table.readUInt32LE(i * 40 + 12), size: table.readUInt32LE(i * 40 + 16), raw: table.readUInt32LE(i * 40 + 20) }))
    return use({
      built: head.readUInt32LE(8), bits64, exports: dir(0), imports: dir(1), resources: dir(2),
      at(rva, length) {
        const s = sections.find((x) => rva >= x.rva && rva < x.rva + x.size)
        return s ? read(s.raw + rva - s.rva, Math.min(length, s.size - (rva - s.rva), 64 * 1024 * 1024)) : Buffer.alloc(0)
      },
    })
  } finally { closeSync(fd) }
}

/** Whether a program is 64-bit, and the .dll files Windows loads for it at its start (in lower case). */
export const programInfo = perFile((path): { bits64: boolean; imports: string[] } => withPe(path, (pe) => {
  const imports: string[] = []
  const table = pe.at(pe.imports[0], Math.max(pe.imports[1], 20))
  for (let i = 0; i + 20 <= table.length; i += 20) {
    const at = table.readUInt32LE(i + 12)
    if (!at) break
    const name = pe.at(at, 260)
    const end = name.indexOf(0)
    imports.push(name.toString('latin1', 0, end < 0 ? 0 : end).toLowerCase())
  }
  return { bits64: pe.bits64, imports }
}))

/** A program's file version, "1.10.163.0". */
export const fileVersion = perFile((path): string | undefined => withPe(path, (pe) => {
  const res = pe.at(pe.resources[0], pe.resources[1])
  const at = res.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]))
  if (at < 0 || at + 16 > res.length) return undefined
  const high = res.readUInt32LE(at + 8)
  const low = res.readUInt32LE(at + 12)
  return [high >>> 16, high & 0xffff, low >>> 16, low & 0xffff].join('.')
}))

interface Dll { names: Set<string>; built: number; bits64: boolean; data?: Buffer; library: boolean }
/** What an extender's .dll plugin exports, and the data it describes itself with. */
const readDll = perFile((path): Dll => withPe(path, (pe) => {
  const names = new Set<string>()
  let data: Buffer | undefined
  const dir = pe.at(pe.exports[0], 40)
  if (dir.length === 40) {
    const n = Math.min(dir.readUInt32LE(24), 20_000)
    const functions = pe.at(dir.readUInt32LE(28), Math.min(dir.readUInt32LE(20), 65536) * 4)
    const nameAt = pe.at(dir.readUInt32LE(32), n * 4)
    const ordinals = pe.at(dir.readUInt32LE(36), n * 2)
    for (let i = 0; i * 4 + 4 <= nameAt.length && i * 2 + 2 <= ordinals.length; i++) {
      const name = pe.at(nameAt.readUInt32LE(i * 4), 128).toString('latin1').split('\0')[0]!
      names.add(name)
      const fn = ordinals.readUInt16LE(i * 2) * 4
      if (/^(F4SE|SKSE)Plugin_Version$/.test(name) && fn + 4 <= functions.length) data = pe.at(functions.readUInt32LE(fn), 1400)
    }
  }
  // An older plugin doesn't say it uses the Address Library, but has the name of its file in it.
  const fd = openSync(path, 'r')
  let library = false
  try {
    const all = Buffer.alloc(Math.min(statSync(path).size, 64 * 1024 * 1024))
    const text = all.subarray(0, readSync(fd, all, 0, all.length, 0))
    library = /plugins[\\/]{1,2}version(lib)?-/i.test(text.toString('latin1')) || /p\0l\0u\0g\0i\0n\0s\0[\\/]\0([\\/]\0)?v\0e\0r\0s\0i\0o\0n\0(l\0i\0b\0)?-\0/i.test(text.toString('latin1'))
  } finally { closeSync(fd) }
  return { names, built: pe.built, bits64: pe.bits64, data: data && data.length >= 850 ? data : undefined, library }
}))

export interface DllCheck { /** Why the extender won't load it with this version of the game. */ wrong?: 'older' | 'newer' | 'other'; library: boolean }

/** A game version as the extenders write it. */
export const packed = (version: string): number => { const [a = 0, b = 0, c = 0, d = 0] = version.split('.').map(Number); return ((a & 0xff) * 0x1000000 + ((b & 0xff) << 16) + ((c & 0xfff) << 4) + (d & 0xf)) >>> 0 }

/**
 * Whether a .dll in F4SE/Plugins or SKSE/Plugins loads with this version of the game: the same checks
 * the extenders make (PluginManager.cpp in github.com/ianpatt/f4se and skse64). Null when it isn't a plugin, or
 * Himo can't tell.
 */
export function checkDll(path: string, game: BethesdaGame, version: string): DllCheck | null {
  const kind = game.name === 'Fallout 4' ? 'F4SE' : game.name === 'Skyrim Special Edition' ? 'SKSE' : null
  const dll = kind && readDll(path)
  if (!kind || !dll || !dll.bits64) return null
  const has = (what: string): boolean => dll.names.has(`${kind}Plugin_${what}`)
  if (!has('Load') && !has('Query') && !has('Version') && !has('Preload')) return null
  const modern = atLeast(version, kind === 'F4SE' ? '1.10.980' : '1.6.317')
  if (!modern) return { wrong: has('Query') ? undefined : 'newer', library: dll.library }
  if (!has('Version')) return { wrong: 'older', library: dll.library }
  const d = dll.data
  if (!d) return { library: dll.library }
  const at = kind === 'F4SE' ? 520 : 772
  const [first, second] = [d.readUInt32LE(at), d.readUInt32LE(at + 4)]
  const listed: number[] = []
  for (let i = 0; i < 16; i++) { const v = d.readUInt32LE(at + 8 + i * 4); if (!v) break; listed.push(v) }
  if (listed.includes(packed(version))) return { library: kind === 'F4SE' ? (first & 6) !== 0 : (second & 1) !== 0 }
  const newest = Math.max(0, ...listed)
  const wrong = newest > packed(version) ? 'newer' as const : 'older' as const
  if (kind === 'F4SE') {
    // After 1.11 Himo doesn't know what counts as compatible, so it doesn't guess.
    if (atLeast(version, '1.12')) return { library: (first & 6) !== 0 }
    const anniversary = atLeast(version, '1.11.137')
    const free = (first & (anniversary ? 5 : 3)) !== 0 && (second & (anniversary ? 5 : 3)) !== 0 && d.readUInt32LE(at + 8 + 64 + 8) === 0
    if (free) return { library: (first & (anniversary ? 4 : 2)) !== 0 }
    return { wrong: (first | second) & (anniversary ? 0 : 4) ? 'newer' : wrong, library: (first & 6) !== 0 }
  }
  const [ex, independent] = [first, second]
  const library = (independent & 1) !== 0
  if (!(independent & 3)) return { wrong, library }
  if (atLeast(version, '1.6.629') && !(independent & 4) && !(ex & 1)) return { wrong: 'older', library }
  // 1.7.99 changed how the Address Library is written; plugins built before then can't read it.
  if (library && atLeast(version, '1.7.99') && !(ex & 2) && dll.built >= 520128000 && dll.built < 1748217600) return { wrong: 'older', library }
  return { library }
}

/** The version a .ba2 is written in: 7 and 8 came with Fallout 4's 2024 update, and older games can't read them. */
export const ba2Version = perFile((path): number | undefined => {
  const fd = openSync(path, 'r')
  try {
    const b = Buffer.alloc(8)
    return readSync(fd, b, 0, 8, 0) === 8 && b.toString('latin1', 0, 4) === 'BTDX' ? b.readUInt32LE(4) : undefined
  } finally { closeSync(fd) }
})

/** The game versions an extender's files are for, from their names (f4se_1_10_163.dll). */
export function extenderVersions(files: string[]): string[] {
  return [...new Set(files.flatMap((f) => { const m = /^(?:f4se|f4sevr|skse64|sksevr|sfse)_(\d+)_(\d+)_(\d+)(?:_\w+)?\.dll$/i.exec(f); return m ? [`${m[1]}.${m[2]}.${m[3]}`] : [] }))]
}

/** Of a page's files, the one made for a version of the game: by its version, name or description. */
export function madeFor<T extends { id: string; name: string; version?: string; description?: string }>(files: T[], version: string): T | undefined {
  const want = version.split('.').slice(0, 3).join('.')
  const exact = new RegExp(`(^|[^\\d.])${want.replaceAll('.', '[._ ]')}(?!\\d)`)
  const [byVersion, byText] = [files.filter((f) => exact.test(f.version ?? '')), files.filter((f) => exact.test(f.name) || exact.test(f.description ?? ''))]
  // Uploaded again: the last one is the one to have.
  return byVersion.at(-1) ?? byText.at(-1)
}
