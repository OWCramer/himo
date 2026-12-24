// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { open, stat } from 'node:fs/promises'
import { lz4Block } from '../bethesda/lz4'
import { lzma } from './lzma'

/**
 * Unity's asset bundles (UnityFS, Unity 5.3 on): a few files in one, cut into blocks that are each
 * compressed on their own (LZ4, or LZMA for the whole). Only the blocks a read touches are
 * decompressed, so a big bundle's list doesn't need its textures. The layout, big-endian:
 *
 *   UnityFS\0 <version> <player>\0 <Unity's version>\0 <size, 8> <list, packed> <list, whole> <flags>
 *   <list>    compressed: a hash, the blocks (whole, packed, flags) and the files (offset, size, name)
 *   <blocks>  (or the list comes after them, by a flag)
 */

/** Why Himo can't read a bundle, in words for the user. */
export class UnityError extends Error {}

export interface BundleFile { path: string; offset: number; size: number }
interface Block { at: number; packed: number; start: number; size: number; method: number }

// More than any bundle's list has, and more than one file in it needs to show.
const MAX_LIST = 64 << 20
const MAX_BLOCK = 512 << 20
export const MAX_READ = 256 << 20
/** Decompressed blocks kept, so reading one object after another doesn't start over. */
const KEEP = 64 << 20

export class Bundle {
  private kept = new Map<number, Promise<Buffer>>()
  private keptBytes = 0

  private constructor(private file: string, readonly version: string, private blocks: Block[], readonly files: BundleFile[]) {}

  static async open(file: string): Promise<Bundle> {
    const { size } = await stat(file)
    const head = await part(file, 0, Math.min(size, 512))
    if (head.toString('latin1', 0, 8) !== 'UnityFS\0') throw new UnityError('This is one of Unity’s older kinds of bundle (from before Unity 5.3), which Himo doesn’t read by itself.')
    let at = 8
    const text = (buf: Buffer): string => {
      const end = buf.indexOf(0, at)
      if (end < 0) throw new UnityError('The bundle is cut short.')
      const s = buf.toString('utf8', at, end)
      at = end + 1
      return s
    }
    const format = head.readUInt32BE(at)
    at += 4
    text(head) // the player's version ("5.x.x")
    const version = text(head)
    if (at + 20 > head.length) throw new UnityError('The bundle is cut short.')
    const packed = head.readUInt32BE(at + 8)
    const whole = head.readUInt32BE(at + 12)
    const flags = head.readUInt32BE(at + 16)
    at += 20
    if (format < 6 || format > 8) throw new UnityError(`This bundle is of a version (${format}) Himo doesn’t read by itself.`)
    if (packed > size || packed > MAX_LIST || whole > MAX_LIST) throw new UnityError('The bundle’s header is damaged.')
    // Aligned since version 7, and in the last releases of 2019.4, which didn't change the number.
    const next = (16 - (at % 16)) % 16
    if (format >= 7 || (/^2019\.4\./.test(version) && head.subarray(at, at + next).every((b) => b === 0))) at += next
    const atEnd = (flags & 0x80) !== 0
    const list = await unpack(await part(file, atEnd ? size - packed : at, packed), whole, flags & 0x3f)
    let data = atEnd ? at : at + packed
    if (flags & 0x200) data += (16 - (data % 16)) % 16

    at = 16 // the hash
    const need = (n: number): void => { if (n < 0 || at + n > list.length) throw new UnityError('The bundle’s list of files is damaged.') }
    need(4)
    const blockCount = list.readUInt32BE(at)
    at += 4
    need(blockCount * 10 + 4)
    const blocks: Block[] = []
    let total = 0
    for (let n = 0; n < blockCount; n++, at += 10) {
      const b = { at: data, packed: list.readUInt32BE(at + 4), start: total, size: list.readUInt32BE(at), method: list.readUInt16BE(at + 8) & 0x3f }
      if (b.size > MAX_BLOCK || b.at + b.packed > size) throw new UnityError('The bundle is cut short or damaged.')
      data += b.packed
      total += b.size
      if (b.size) blocks.push(b)
    }
    const fileCount = list.readUInt32BE(at)
    at += 4
    need(fileCount * 21)
    const files: BundleFile[] = []
    for (let n = 0; n < fileCount; n++) {
      need(20)
      const offset = Number(list.readBigUInt64BE(at))
      const length = Number(list.readBigUInt64BE(at + 8))
      at += 20
      const path = text(list)
      if (offset + length > total) throw new UnityError('The bundle’s list of files is damaged.')
      files.push({ path, offset, size: length })
    }
    return new Bundle(file, version, blocks, files)
  }

  /** Part of a file in the bundle. */
  async read(f: BundleFile, offset: number, length: number): Promise<Buffer> {
    if (!(offset >= 0) || !(length >= 0) || offset + length > f.size) throw new UnityError('Something in the bundle points outside it: it’s damaged.')
    if (length > MAX_READ) throw new UnityError('That’s too big to show here.')
    const out = Buffer.alloc(length)
    let from = f.offset + offset
    const end = from + length
    for (let n = this.blockAt(from); from < end; n++) {
      const b = this.blocks[n]!
      const data = await this.block(n)
      from += data.copy(out, length - (end - from), from - b.start, Math.min(b.size, end - b.start))
    }
    return out
  }

  /** The file a stream's path ("archive:/CAB-1/CAB-1.resS") or a reference to another file names. */
  named(path: string): BundleFile | undefined {
    const name = path.split('/').pop()!.toLowerCase()
    return this.files.find((f) => f.path.split('/').pop()!.toLowerCase() === name)
  }

  private blockAt(offset: number): number {
    let lo = 0
    let hi = this.blocks.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.blocks[mid]!.start <= offset) lo = mid; else hi = mid - 1 }
    return lo
  }

  private block(n: number): Promise<Buffer> {
    const have = this.kept.get(n)
    if (have) return have
    const b = this.blocks[n]!
    const work = part(this.file, b.at, b.packed).then((data) => unpack(data, b.size, b.method))
    this.kept.set(n, work)
    this.keptBytes += b.size
    work.catch(() => { if (this.kept.delete(n)) this.keptBytes -= b.size })
    // The oldest go first, but never the one just asked for (a whole bundle can be one block).
    for (const old of this.kept.keys()) {
      if (this.keptBytes <= KEEP || old === n) break
      this.kept.delete(old)
      this.keptBytes -= this.blocks[old]!.size
    }
    return work
  }
}

async function unpack(data: Buffer, size: number, method: number): Promise<Buffer> {
  let out: Buffer
  try {
    if (method === 0) out = data
    else if (method === 1) {
      // Real data packs far less than this: a small file that says otherwise only wants the memory.
      if (size > 16 << 20 && size > data.length * 1000) throw new Error('Nothing packs that much.')
      out = await lzma(data, size)
    }
    else if (method === 2 || method === 3) {
      if (size > data.length * 255) throw new Error('LZ4 can’t pack that much.')
      out = lz4Block(data, size)
    } else throw new UnityError('This bundle is compressed in a way Himo doesn’t read (some games use their own).')
  } catch (e) {
    if (e instanceof UnityError) throw e
    throw new UnityError('The bundle’s data is damaged, or the game locked it.')
  }
  if (out.length !== size) throw new UnityError('The bundle’s data is damaged, or the game locked it.')
  return out
}

/** Part of the file on disk, opened only for the read (so the mod can still be moved or deleted). */
async function part(file: string, offset: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length)
  const f = await open(file, 'r')
  try {
    let got = 0
    while (got < length) {
      const { bytesRead } = await f.read(buf, got, length - got, offset + got)
      if (!bytesRead) throw new UnityError('The bundle is cut short.')
      got += bytesRead
    }
    return buf
  } finally {
    await f.close()
  }
}
