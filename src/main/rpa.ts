// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { inflateSync } from 'node:zlib'

/**
 * Ren'Py archives (.rpa): a game's or a mod's pictures, sounds and scripts packed into one file.
 * Read here rather than with a separate tool (they're all Python). The layout:
 *
 *   RPA-3.0 <index offset, hex> <key, hex>\n   header (RPA-3.2 has one more field; RPA-2.0 no key)
 *   <files>
 *   <index>   zlib-compressed Python pickle: { name: [(offset, length, prefix?)] }, offset and
 *             length XORed with the key since 3.0; `prefix` is the file's first bytes
 *
 * RPA-1.0 keeps the index in a .rpi beside it. Some games change the header to put extractors
 * off; those are reported as unreadable.
 */

export interface RpaEntry { path: string; offset: number; length: number; prefix: Buffer }

export class RpaError extends Error {}

// An index this big is millions of files: more than any game has, and enough to run Himo out of memory.
const MAX_INDEX = 32 << 20
const MAX_ITEMS = 2_000_000
// Longer than any file's path, and than the few bytes Ren'Py keeps of a file's start.
const MAX_NAME = 4096
const MAX_PREFIX = 1024

export function readRpa(file: string): RpaEntry[] {
  let header: string
  let indexBytes: Buffer
  let key = 0n
  if (/\.rpi$/i.test(file) || (!readHead(file).startsWith('RPA-') && existsSync(file.replace(/\.rpa$/i, '.rpi')))) {
    // RPA-1.0: the whole .rpi is the index.
    const rpi = /\.rpi$/i.test(file) ? file : file.replace(/\.rpa$/i, '.rpi')
    indexBytes = readPart(rpi, 0, statSync(rpi).size)
  } else {
    header = readHead(file)
    const fields = header.trim().split(/\s+/)
    const version = fields[0]
    if (version !== 'RPA-2.0' && version !== 'RPA-3.0' && version !== 'RPA-3.2') {
      throw new RpaError(`This archive’s format (${header.slice(0, 12).replace(/[^\x20-\x7e]/g, '?')}…) is one this game made its own, so Himo can’t read it.`)
    }
    const offset = Number.parseInt(fields[1] ?? '', 16)
    if (!Number.isFinite(offset)) throw new RpaError('The archive’s header is damaged.')
    for (const sub of fields.slice(version === 'RPA-3.2' ? 3 : 2)) key ^= BigInt(`0x${sub}`)
    const size = statSync(file).size
    if (offset <= 0 || offset >= size || size - offset > MAX_INDEX) throw new RpaError('The archive’s header is damaged.')
    indexBytes = readPart(file, offset, size - offset)
  }
  let raw: Buffer
  try { raw = inflateSync(indexBytes, { maxOutputLength: MAX_INDEX }) } catch { throw new RpaError('The archive’s index is damaged.') }
  const index = unpickle(raw)
  if (!index || typeof index !== 'object' || Array.isArray(index) || index instanceof Buffer) throw new RpaError('The archive’s index isn’t one Himo knows.')
  const out: RpaEntry[] = []
  for (const [name, parts] of Object.entries(index as Record<string, unknown>)) {
    const first = Array.isArray(parts) ? parts[0] : undefined
    if (!Array.isArray(first)) continue
    // Numbers only: a list here would be written out as text, which a hostile one makes endless.
    if (!isNumber(first[0]) || !isNumber(first[1])) continue
    const offset = Number(BigInt(first[0]) ^ key)
    const length = Number(BigInt(first[1]) ^ key)
    if ((first[2] instanceof Buffer || typeof first[2] === 'string') && first[2].length > MAX_PREFIX) throw new RpaError('The archive’s index is damaged.')
    const prefix = first[2] instanceof Buffer ? first[2] : typeof first[2] === 'string' ? Buffer.from(first[2], 'latin1') : Buffer.alloc(0)
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0) continue
    out.push({ path: name.replace(/\\/g, '/'), offset, length, prefix })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/** One file out of the archive. */
export function readRpaFile(file: string, entry: RpaEntry): Buffer {
  // No bigger than what's in the archive after the file's start (an index can claim anything).
  const rest = Math.max(0, Math.min(entry.length - entry.prefix.length, statSync(file).size - entry.offset))
  return Buffer.concat([entry.prefix, readPart(file, entry.offset, rest)])
}

/** Unpacks the archive's files (or those whose path contains `filter`) under `target`. */
export function extractRpa(file: string, target: string, filter?: string): string[] {
  const base = resolve(target)
  const done: string[] = []
  // An index can name the same bytes over and over, to fill the disk: a real one holds each once.
  let room = statSync(file).size * 2 + (64 << 20)
  for (const e of readRpa(file)) {
    if (filter && !e.path.toLowerCase().includes(filter.toLowerCase())) continue
    const to = resolve(base, ...e.path.split('/').filter((p) => p && p !== '.'))
    if (!to.startsWith(base + sep)) continue // a name that would land outside
    mkdirSync(dirname(to), { recursive: true })
    const data = readRpaFile(file, e)
    if ((room -= data.length) < 0) throw new RpaError('The archive says it holds far more than it can, so Himo stopped unpacking it.')
    writeFileSync(to, data)
    done.push(e.path)
  }
  return done
}

function readHead(file: string): string {
  const buf = readPart(file, 0, Math.min(256, statSync(file).size))
  const nl = buf.indexOf(10)
  return buf.subarray(0, nl < 0 ? buf.length : nl).toString('latin1')
}

function readPart(file: string, offset: number, length: number): Buffer {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, offset + got)
      if (n === 0) break
      got += n
    }
    return got === length ? buf : buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

// Just enough of Python's pickle to read an index: dicts, lists, tuples, numbers, strings and
// bytes, in the protocols Ren'Py 6–8 write (2 to 5). Nothing here runs code.

export function unpickle(data: Buffer): unknown {
  const stack: unknown[] = []
  const marks: number[] = []
  const memo = new Map<number, unknown>()
  let i = 0
  let made = 0
  const count = (): void => { if (++made > MAX_ITEMS) throw new RpaError('The archive’s index is too big to read.') }
  const u8 = (): number => { if (i >= data.length) throw new RpaError('The archive’s index is cut short.'); return data[i++]! }
  const take = (n: number): Buffer => { if (i + n > data.length) throw new RpaError('The archive’s index is cut short.'); const b = data.subarray(i, i + n); i += n; return b }
  const u32 = (): number => take(4).readUInt32LE(0)
  const popMark = (): unknown[] => { const m = marks.pop(); if (m === undefined) throw new RpaError('The archive’s index is malformed.'); return stack.splice(m) }
  const long = (b: Buffer): bigint | number => {
    if (b.length === 0) return 0
    let v = 0n
    for (let k = b.length - 1; k >= 0; k--) v = (v << 8n) | BigInt(b[k]!)
    if (b[b.length - 1]! & 0x80) v -= 1n << BigInt(b.length * 8)
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v
  }
  const top = (): unknown => stack[stack.length - 1]
  const setItems = (dict: Record<string, unknown>, items: unknown[]): void => {
    for (let k = 0; k + 1 < items.length; k += 2) dict[keyOf(items[k])] = items[k + 1]
  }
  for (;;) {
    const op = u8()
    count()
    switch (op) {
      case 0x80: u8(); break // PROTO
      case 0x95: take(8); break // FRAME
      case 0x2e: return stack.pop() // STOP
      case 0x28: marks.push(stack.length); break // MARK
      case 0x7d: stack.push(Object.create(null)); break // EMPTY_DICT (no prototype: a key named __proto__ is just a key)
      case 0x5d: stack.push([]); break // EMPTY_LIST
      case 0x29: stack.push([]); break // EMPTY_TUPLE
      case 0x4e: stack.push(null); break // NONE
      case 0x88: stack.push(true); break
      case 0x89: stack.push(false); break
      case 0x4b: stack.push(u8()); break // BININT1
      case 0x4d: stack.push(take(2).readUInt16LE(0)); break // BININT2
      case 0x4a: stack.push(take(4).readInt32LE(0)); break // BININT
      case 0x8a: stack.push(long(take(u8()))); break // LONG1
      case 0x8b: { const n = u32(); if (n > 16) throw new RpaError('The archive’s index has a number too big to be an offset.'); stack.push(long(take(n))); break } // LONG4
      case 0x58: stack.push(take(u32()).toString('utf8')); break // BINUNICODE
      case 0x8c: stack.push(take(u8()).toString('utf8')); break // SHORT_BINUNICODE
      case 0x8d: stack.push(take(Number(take(8).readBigUInt64LE(0))).toString('utf8')); break // BINUNICODE8
      case 0x55: stack.push(Buffer.from(take(u8()))); break // SHORT_BINSTRING (Python 2 str)
      case 0x54: stack.push(Buffer.from(take(u32()))); break // BINSTRING
      case 0x43: stack.push(Buffer.from(take(u8()))); break // SHORT_BINBYTES
      case 0x42: stack.push(Buffer.from(take(u32()))); break // BINBYTES
      case 0x8e: stack.push(Buffer.from(take(Number(take(8).readBigUInt64LE(0))))); break // BINBYTES8
      case 0x85: stack.push([stack.pop()]); break // TUPLE1
      case 0x86: { const b = stack.pop(); const a = stack.pop(); stack.push([a, b]); break } // TUPLE2
      case 0x87: { const c = stack.pop(); const b = stack.pop(); const a = stack.pop(); stack.push([a, b, c]); break } // TUPLE3
      case 0x74: stack.push(popMark()); break // TUPLE
      case 0x6c: stack.push(popMark()); break // LIST
      case 0x64: { const d = Object.create(null) as Record<string, unknown>; setItems(d, popMark()); stack.push(d); break } // DICT
      case 0x61: { const v = stack.pop(); (top() as unknown[]).push(v); break } // APPEND
      case 0x65: { const items = popMark(); (top() as unknown[]).push(...items); break } // APPENDS
      case 0x73: { const v = stack.pop(); const k = stack.pop(); (top() as Record<string, unknown>)[keyOf(k)] = v; break } // SETITEM
      case 0x75: { const items = popMark(); setItems(top() as Record<string, unknown>, items); break } // SETITEMS
      case 0x71: memo.set(u8(), top()); break // BINPUT
      case 0x72: memo.set(u32(), top()); break // LONG_BINPUT
      case 0x94: memo.set(memo.size, top()); break // MEMOIZE
      case 0x68: stack.push(memo.get(u8())); break // BINGET
      case 0x6a: stack.push(memo.get(u32())); break // LONG_BINGET
      default:
        // Anything else (an object to build, code to call) isn't part of an archive's index.
        throw new RpaError('The archive’s index has something Himo doesn’t read, so it was left alone.')
    }
  }
}

const isNumber = (v: unknown): v is number | bigint => typeof v === 'bigint' || Number.isInteger(v)

/** A dict's key: only what an index has. (Lists shared inside lists would take forever to write out.) */
function keyOf(k: unknown): string {
  if ((k instanceof Buffer || typeof k === 'string') && k.length <= MAX_NAME) return k.toString()
  if (typeof k === 'number') return String(k)
  throw new RpaError('The archive’s index isn’t one Himo knows.')
}
