// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

/**
 * KiriKiri's archives (.xp3), which many Japanese visual novels and their patches come in. The layout:
 *
 *   "XP3\r\n \n\x1a\x8bg\x01" <index offset, 8 bytes>
 *   <files, in pieces, each as it is or zlib-compressed>
 *   <index>   a byte of flags (1: zlib-compressed, 0x80: only says where the next index is), its
 *             size (packed and unpacked when compressed), then a "File" part for each file, made of
 *             "info" (flags, sizes, name), "segm" (its pieces) and "adlr" (its Adler-32 checksum)
 *
 * Many games encrypt what's in the files (each in its own way), not the list. The checksum is of the
 * file as it was before that, so it says which can be read: the "protected" flag in "info" doesn't, as
 * some tools set it on files they leave as they are. Encrypted files are left alone.
 */

interface Piece { packed: boolean; offset: number; size: number; stored: number }
export interface Xp3Entry { path: string; size: number; flagged: boolean; pieces: Piece[]; adler?: number }

export class Xp3Error extends Error {}

const MAGIC = Buffer.from('5850330d0a200a1a8b6701', 'hex')
// Far more than any game's list, and not enough to run Himo out of memory.
const MAX_INDEX = 64 << 20
const MAX_FILE = 512 << 20
const DAMAGED = 'The archive’s list of files is damaged.'
/** The first "file" of many archives: a notice to whoever unpacks them. */
const NOTICE = /^\$\$\$ This is a protected archive/

export function readXp3(file: string): Xp3Entry[] {
  return withFile(file, (fd, end) => {
    if (!part(fd, 0, 11, end).equals(MAGIC)) throw new Xp3Error('This isn’t an .xp3 archive Himo knows: the game may have made its own kind.')
    let at = number(part(fd, 11, 8, end), 0)
    const out = new Map<string, Xp3Entry>()
    // An archive has one index, or one that points to the next.
    for (let hops = 0; ; hops++) {
      if (hops > 16) throw new Xp3Error(DAMAGED)
      const flags = part(fd, at, 1, end)[0]!
      const packed = (flags & 7) === 1
      if ((flags & 7) > 1) throw new Xp3Error('The archive’s list of files is packed in a way Himo doesn’t know.')
      const size = number(part(fd, at + 1, 8, end), 0)
      const from = at + (packed ? 17 : 9)
      if (size > MAX_INDEX) throw new Xp3Error(DAMAGED)
      let index = part(fd, from, size, end)
      if (packed) try { index = inflateSync(index, { maxOutputLength: MAX_INDEX }) } catch { throw new Xp3Error(DAMAGED) }
      for (const [tag, body] of parts(index)) {
        const entry = tag === 'File' ? entryOf(body) : null
        if (entry && !NOTICE.test(entry.path)) out.set(entry.path, entry)
      }
      if (!(flags & 0x80)) break
      at = number(part(fd, from + size, 8, end), 0)
    }
    return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  })
}

/** One file out of the archive; null when it's encrypted. */
export function readXp3File(file: string, entry: Xp3Entry): Buffer | null {
  if (entry.size > MAX_FILE) throw new Xp3Error('That file is too big to show here.')
  const data = withFile(file, (fd, end) => {
    const got: Buffer[] = []
    let left = entry.size
    for (const p of entry.pieces) {
      // A list can claim anything: never more than the file's own size.
      if ((left -= p.size) < 0) throw new Xp3Error(DAMAGED)
      const raw = part(fd, p.offset, p.stored, end)
      if (!p.packed) { if (p.stored !== p.size) throw new Xp3Error(DAMAGED); got.push(raw); continue }
      try { got.push(inflateSync(raw, { maxOutputLength: Math.max(1, p.size) })) } catch {
        // Encrypted after it was packed, or damaged: neither can be read.
        if (entry.flagged) return null
        throw new Xp3Error('That file is damaged, or encrypted by the game.')
      }
    }
    return Buffer.concat(got)
  })
  if (!data) return null
  return entry.adler === undefined ? (entry.flagged ? null : data) : adler32(data) === entry.adler ? data : null
}

/** Whether what's in the archive is encrypted, going by a few of its smallest files. */
export function xp3Encrypted(file: string, entries: Xp3Entry[]): boolean {
  const some = entries.filter((e) => e.size > 0 && e.size < 16 << 20).sort((a, b) => a.size - b.size).slice(0, 3)
  // All too big to try (videos): what the archive says itself.
  if (!some.length) return entries.length > 0 && entries.every((e) => e.flagged)
  return some.every((e) => { try { return readXp3File(file, e) === null } catch { return false } })
}

function entryOf(body: Buffer): Xp3Entry | null {
  let info: { flagged: boolean; size: number; path: string } | undefined
  let adler: number | undefined
  const pieces: Piece[] = []
  for (const [tag, b] of parts(body)) {
    if (tag === 'info' && b.length >= 22) {
      const chars = b.readUInt16LE(20)
      info = { flagged: b.readUInt32LE(0) !== 0, size: number(b, 4), path: b.subarray(22, 22 + chars * 2).toString('utf16le').replace(/\0+$/, '').replace(/\\/g, '/') }
    } else if (tag === 'segm') {
      for (let i = 0; i + 28 <= b.length; i += 28) pieces.push({ packed: (b.readUInt32LE(i) & 7) !== 0, offset: number(b, i + 4), size: number(b, i + 12), stored: number(b, i + 20) })
    } else if (tag === 'adlr' && b.length >= 4) adler = b.readUInt32LE(0)
  }
  return info?.path ? { ...info, pieces, adler } : null
}

/** A list's parts: four letters, a size, and that many bytes. */
function* parts(b: Buffer): Generator<[string, Buffer]> {
  for (let i = 0; i + 12 <= b.length;) {
    const size = number(b, i + 4)
    if (i + 12 + size > b.length) throw new Xp3Error(DAMAGED)
    yield [b.toString('latin1', i, i + 4), b.subarray(i + 12, i + 12 + size)]
    i += 12 + size
  }
}

function number(b: Buffer, at: number): number {
  const n = Number(b.readBigUInt64LE(at))
  if (!Number.isSafeInteger(n)) throw new Xp3Error(DAMAGED)
  return n
}

export function adler32(data: Buffer): number {
  let a = 1
  let b = 0
  for (let i = 0; i < data.length;) {
    // As many as fit before the sums have to be brought back down.
    for (const stop = Math.min(i + 3800, data.length); i < stop; i++) { a += data[i]!; b += a }
    a %= 65521
    b %= 65521
  }
  return b * 65536 + a
}

function withFile<T>(file: string, use: (fd: number, size: number) => T): T {
  const fd = openSync(file, 'r')
  try { return use(fd, fstatSync(fd).size) } finally { closeSync(fd) }
}

function part(fd: number, offset: number, length: number, end: number): Buffer {
  if (offset + length > end) throw new Xp3Error('The archive is cut short: it may not have downloaded fully.')
  const buf = Buffer.alloc(length)
  for (let got = 0; got < length;) {
    const n = readSync(fd, buf, got, length - got, offset + got)
    if (n === 0) throw new Xp3Error('The archive is cut short: it may not have downloaded fully.')
    got += n
  }
  return buf
}
