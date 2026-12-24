// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { lz4Block, lz4Frame } from './lz4'

/**
 * Bethesda's archives, read by Himo itself (no tool to install): .ba2 (Fallout 4, Fallout 76,
 * Starfield) and .bsa (Oblivion, Fallout 3 and New Vegas, Skyrim and Skyrim SE). An entry is a
 * file in it by its path (lower-case folders as the game stores them, forward slashes); reading
 * one gives its bytes, a texture in a .ba2 rebuilt as the .dds it was made from.
 */

export class BethArchiveError extends Error {}

interface Chunk { offset: number; packed: number; size: number }
export interface BethEntry {
  path: string
  size: number
  /** GNRL files and .bsa files: one piece. DX10 textures: their chunks, and what the DDS header needs. */
  chunks: Chunk[]
  texture?: { width: number; height: number; mips: number; format: number; cube: boolean }
  /** .bsa: compressed with zlib, or an LZ4 frame (Skyrim SE); its data starts with its own path. */
  bsa?: { compressed: boolean; lz4: boolean; embedsName: boolean }
}

export interface BethArchive { file: string; kind: 'ba2' | 'bsa'; lz4Blocks: boolean; entries: BethEntry[] }

const MAX_FILES = 1_000_000
/** The biggest file to unpack, all its pieces together: far more than a mesh or a texture needs. */
const MAX_FILE = 256 << 20

function reader(file: string) {
  const fd = openSync(file, 'r')
  const size = statSync(file).size
  const read = (offset: number, length: number): Buffer => {
    if (offset < 0 || length < 0 || offset + length > size) throw new BethArchiveError('The archive is cut short.')
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) { const n = readSync(fd, buf, got, length - got, offset + got); if (n <= 0) break; got += n }
    return buf
  }
  return { read, size, close: () => closeSync(fd) }
}

const cache = new Map<string, BethArchive>()

/** The archive's index (kept while the file is the same). */
export function readArchive(file: string): BethArchive {
  const st = statSync(file)
  const key = `${file}|${st.size}|${st.mtimeMs}`
  const have = cache.get(key)
  if (have) return have
  const r = reader(file)
  try {
    const magic = r.read(0, 4).toString('latin1')
    const archive = magic === 'BTDX' ? readBa2(file, r) : magic === 'BSA\0' ? readBsa(file, r) : null
    if (!archive) throw new BethArchiveError('This isn’t a Bethesda archive Himo knows.')
    if (cache.size > 64) cache.clear()
    cache.set(key, archive)
    return archive
  } finally {
    r.close()
  }
}

function readBa2(file: string, r: ReturnType<typeof reader>): BethArchive {
  const h = r.read(0, 36 > r.size ? 24 : 36)
  const version = h.readUInt32LE(4)
  const type = h.toString('latin1', 8, 12)
  const count = h.readUInt32LE(12)
  const names = Number(h.readBigUInt64LE(16))
  if (count > MAX_FILES) throw new BethArchiveError('The archive says it has more files than it can.')
  // Starfield's: 8 more bytes (v2), and a compression method too (v3: 3 is LZ4).
  let at = version === 2 ? 32 : version === 3 ? 36 : 24
  const lz4Blocks = version === 3 && h.readUInt32LE(32) === 3
  const entries: BethEntry[] = []
  if (type === 'GNRL') {
    const table = r.read(at, count * 36)
    for (let n = 0; n < count; n++) {
      const b = n * 36
      entries.push({ path: '', size: table.readUInt32LE(b + 28), chunks: [{ offset: Number(table.readBigUInt64LE(b + 16)), packed: table.readUInt32LE(b + 24), size: table.readUInt32LE(b + 28) }] })
    }
  } else if (type === 'DX10') {
    for (let n = 0; n < count; n++) {
      const e = r.read(at, 24)
      const chunkCount = e[13]!
      const height = e.readUInt16LE(16)
      const width = e.readUInt16LE(18)
      const mips = e[20]!
      const format = e[21]!
      const cube = (e.readUInt16LE(22) & 1) !== 0
      at += 24
      const chunks: Chunk[] = []
      const ct = r.read(at, chunkCount * 24)
      for (let c = 0; c < chunkCount; c++) chunks.push({ offset: Number(ct.readBigUInt64LE(c * 24)), packed: ct.readUInt32LE(c * 24 + 8), size: ct.readUInt32LE(c * 24 + 12) })
      at += chunkCount * 24
      entries.push({ path: '', size: chunks.reduce((s, c) => s + c.size, 0) + 148, chunks, texture: { width, height, mips, format, cube } })
    }
  } else throw new BethArchiveError(`This .ba2 is of a kind Himo doesn’t read (${type.replace(/[^\x20-\x7e]/g, '?')}).`)
  // The names, one after another at the end: a length, then the path.
  if (names > 0 && names < r.size) {
    const table = r.read(names, r.size - names)
    let p = 0
    for (const e of entries) {
      if (p + 2 > table.length) break
      const len = table.readUInt16LE(p)
      e.path = table.toString('latin1', p + 2, p + 2 + len).replace(/\\/g, '/')
      p += 2 + len
    }
  }
  return { file, kind: 'ba2', lz4Blocks, entries }
}

function readBsa(file: string, r: ReturnType<typeof reader>): BethArchive {
  const h = r.read(0, 36)
  const version = h.readUInt32LE(4)
  if (version !== 103 && version !== 104 && version !== 105) throw new BethArchiveError(`This .bsa’s version (${version}) isn’t one Himo reads.`)
  const flags = h.readUInt32LE(12)
  const folders = h.readUInt32LE(16)
  const files = h.readUInt32LE(20)
  const fileNamesLength = h.readUInt32LE(28)
  if (files > MAX_FILES || folders > MAX_FILES) throw new BethArchiveError('The archive says it has more files than it can.')
  const dirNames = (flags & 0x1) !== 0
  const compressedByDefault = (flags & 0x4) !== 0
  const embedsName = version !== 103 && (flags & 0x100) !== 0
  const folderSize = version === 105 ? 24 : 16
  const folderTable = r.read(36, folders * folderSize)
  let at = 36 + folders * folderSize
  const entries: BethEntry[] = []
  for (let f = 0; f < folders; f++) {
    const count = folderTable.readUInt32LE(f * folderSize + 8)
    let dir = ''
    if (dirNames) {
      const len = r.read(at, 1)[0]!
      dir = r.read(at + 1, len).toString('latin1').replace(/\0$/, '').replace(/\\/g, '/')
      at += 1 + len
    }
    const records = r.read(at, count * 16)
    at += count * 16
    for (let n = 0; n < count; n++) {
      const raw = records.readUInt32LE(n * 16 + 8)
      const offset = records.readUInt32LE(n * 16 + 12)
      const compressed = compressedByDefault !== ((raw & 0x40000000) !== 0)
      const packed = raw & 0x3fffffff
      entries.push({ path: dir, size: packed, chunks: [{ offset, packed, size: 0 }], bsa: { compressed, lz4: version === 105, embedsName } })
    }
  }
  // The file names, in the same order.
  const names = r.read(at, fileNamesLength).toString('latin1').split('\0')
  entries.forEach((e, n) => { e.path = e.path ? `${e.path}/${names[n] ?? ''}` : names[n] ?? '' })
  return { file, kind: 'bsa', lz4Blocks: false, entries }
}

/** One file's bytes (a .ba2 texture as a whole .dds). */
export function readEntry(archive: BethArchive, entry: BethEntry): Buffer {
  const r = reader(archive.file)
  try {
    if (archive.kind === 'bsa') {
      const c = entry.chunks[0]!
      if (c.packed > MAX_FILE) throw new BethArchiveError('That file is too big to show here.')
      let data = r.read(c.offset, c.packed)
      if (entry.bsa!.embedsName) data = data.subarray(1 + data[0]!) // its own path first
      if (!entry.bsa!.compressed) return data
      const size = data.readUInt32LE(0)
      if (size > MAX_FILE) throw new BethArchiveError('That file is too big to show here.')
      return entry.bsa!.lz4 ? lz4Frame(data.subarray(4), size) : inflateSync(data.subarray(4), { maxOutputLength: size })
    }
    // All its pieces together: each could be small enough, and be the same bytes over and over.
    if (entry.chunks.reduce((sum, c) => sum + c.size, 0) > MAX_FILE) throw new BethArchiveError('That file is too big to show here.')
    if (entry.chunks.reduce((sum, c) => sum + (c.packed || c.size), 0) > r.size) throw new BethArchiveError('The archive is damaged.')
    const parts = entry.chunks.map((c) => {
      if (!c.packed) return r.read(c.offset, c.size)
      const data = r.read(c.offset, c.packed)
      return archive.lz4Blocks ? lz4Block(data, c.size) : inflateSync(data, { maxOutputLength: c.size })
    })
    return entry.texture ? Buffer.concat([ddsHeader(entry.texture), ...parts]) : Buffer.concat(parts)
  } finally {
    r.close()
  }
}

/** A DDS header (with its DX10 part) for a texture a .ba2 keeps without one. */
function ddsHeader(t: NonNullable<BethEntry['texture']>): Buffer {
  const h = Buffer.alloc(148)
  h.write('DDS ', 0, 'latin1')
  h.writeUInt32LE(124, 4)
  h.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x20000 | 0x80000, 8) // caps, height, width, pixel format, mip count, linear size
  h.writeUInt32LE(t.height, 12)
  h.writeUInt32LE(t.width, 16)
  h.writeUInt32LE(Math.max(1, Math.ceil(t.width / 4)) * Math.max(1, Math.ceil(t.height / 4)) * 16, 20)
  h.writeUInt32LE(Math.max(1, t.mips), 28)
  h.writeUInt32LE(32, 76) // pixel format size
  h.writeUInt32LE(0x4, 80) // has a four-character code
  h.write('DX10', 84, 'latin1')
  h.writeUInt32LE(0x1000 | 0x8 | 0x400000, 108) // texture, complex, mipmaps
  if (t.cube) h.writeUInt32LE(0xfe00, 112)
  h.writeUInt32LE(t.format, 128) // DXGI format
  h.writeUInt32LE(3, 132) // 2D texture
  h.writeUInt32LE(t.cube ? 4 : 0, 136)
  h.writeUInt32LE(1, 140) // array size
  return h
}

/** A file in the archive by its path, any case, either slash. */
export function findEntry(archive: BethArchive, path: string): BethEntry | undefined {
  const want = path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()
  return archive.entries.find((e) => e.path.toLowerCase() === want)
}
