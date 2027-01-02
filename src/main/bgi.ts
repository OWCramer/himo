// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.
//
// The formats here were worked out by GARbro (https://github.com/morkt/GARbro), whose decoders these
// follow. Copyright (c) 2014-2020 morkt, used under the MIT License:
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
//   associated documentation files (the "Software"), to deal in the Software without restriction,
//   including without limitation the rights to use, copy, modify, merge, publish, distribute,
//   sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions: The above copyright notice and this
//   permission notice shall be included in all copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
//   NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
//   OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

/**
 * BGI's archives (.arc; the engine is also called Ethornell, or Buriko), which visual novels such as
 * OshiRabu come in. The layout, older and newer:
 *
 *   "PackFile    "  <count>  then for each file a name (16 bytes), offset, size, 8 unused
 *   "BURIKO ARC20"  <count>  then for each file a name (96 bytes), offset, size, 24 unused
 *   <files>                  offsets count from here
 *
 * The names have no extension: what a file is shows in its first bytes. It may be wrapped first, in
 * "BSE 1." (its first 64 bytes scrambled) and then "DSC FORMAT 1.00" (compressed); both carry their key.
 * Pictures are BGI's own two kinds, turned into .png here; sounds are .ogg after a short header.
 */

export type BgiKind = 'picture' | 'sound' | 'script' | 'other'
/** `path` is the name with an extension that says what it is, each only once in an archive. */
export interface BgiEntry { path: string; kind: BgiKind; offset: number; size: number }

export class BgiError extends Error {}

const DAMAGED = 'That file is damaged, or of a kind Himo doesn’t know.'
const CUT = 'The archive is cut short: it may not have downloaded fully.'
const MAX_FILES = 0xfffff
const MAX_FILE = 512 << 20
/** More than any game's pictures, and not enough to run Himo out of memory. */
const MAX_PIXELS = 64 << 20
/** Enough of a file to unwrap its first bytes: DSC's 544-byte table, and BSE's header before it. */
const PEEK = 1024

const ascii = (b: Buffer, text: string, at = 0): boolean => b.length >= at + text.length && b.toString('latin1', at, at + text.length) === text

/** How its list is laid out; null when it isn't this engine's (others call their archives .arc too). */
function rowOf(head: Buffer): { row: number; name: number } | null {
  return ascii(head, 'PackFile    ') ? { row: 0x20, name: 0x10 } : ascii(head, 'BURIKO ARC20') ? { row: 0x80, name: 0x60 } : null
}

export function readBgi(file: string): BgiEntry[] {
  return withFile(file, (fd, end) => {
    const head = part(fd, 0, 16, end)
    const shape = rowOf(head)
    if (!shape) throw new BgiError('Himo doesn’t know this kind of .arc archive: several engines use that name, and it reads BGI’s (Ethornell).')
    const count = head.readUInt32LE(12)
    if (count > MAX_FILES) throw new BgiError('The archive’s list of files is damaged.')
    const index = part(fd, 16, count * shape.row, end)
    const base = 16 + index.length
    const names = new Set<string>()
    const out: BgiEntry[] = []
    for (let i = 0; i < index.length; i += shape.row) {
      const raw = index.subarray(i, i + shape.name)
      const stop = raw.indexOf(0)
      const name = new TextDecoder('shift_jis').decode(stop < 0 ? raw : raw.subarray(0, stop)).replace(/\\/g, '/') || 'file'
      const offset = base + index.readUInt32LE(i + shape.name)
      const size = index.readUInt32LE(i + shape.name + 4)
      if (offset + size > end) throw new BgiError(CUT)
      let kind: BgiKind = 'other'
      let ext = ''
      try { [kind, ext] = kindOf(unwrap(part(fd, offset, Math.min(size, PEEK), end), 64)) } catch { /* listed all the same */ }
      const full = ext && !name.toLowerCase().endsWith(ext) ? name + ext : name
      let path = full
      for (let n = 2; names.has(path.toLowerCase()); n++) path = ext ? `${full.slice(0, -ext.length)} (${n})${ext}` : `${full} (${n})`
      names.add(path.toLowerCase())
      out.push({ path, kind, offset, size })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  })
}

/** One file out of the archive, as something other programs open: pictures as .png, sounds as .ogg. */
export function readBgiFile(file: string, entry: BgiEntry): Buffer {
  if (entry.size > MAX_FILE) throw new BgiError('That file is too big to show here.')
  const data = unwrap(withFile(file, (fd, end) => part(fd, entry.offset, entry.size, end)))
  if (isSound(data)) return data.subarray(data.readUInt32LE(0))
  if (ascii(data, CBG)) return compressedPicture(data)
  if (isPicture(data)) return plainPicture(data)
  return data
}

function kindOf(b: Buffer): [BgiKind, string] {
  if (ascii(b, CBG) || isPicture(b)) return ['picture', '.png']
  if (isSound(b)) return ['sound', '.ogg']
  if (ascii(b, 'BurikoCompiledScript')) return ['script', '']
  if (b.length > 4 && b.readUInt32BE(0) === 0x89504e47) return ['picture', '.png']
  if (b.length > 4 && b.readUInt32BE(0) >>> 8 === 0xffd8ff) return ['picture', '.jpg']
  if (ascii(b, 'OggS')) return ['sound', '.ogg']
  if (ascii(b, 'RIFF') && ascii(b, 'WAVE', 8)) return ['sound', '.wav']
  return ['other', '']
}

const CBG = 'CompressedBG___'
const isSound = (b: Buffer): boolean => ascii(b, 'bw  ', 4) && b.readUInt32LE(0) >= 8 && b.readUInt32LE(0) <= 0x1000
/** A plain picture has no mark of its own: its header's numbers have to make sense. */
function isPicture(b: Buffer): boolean {
  return b.length > 16 && b.readInt16LE(0) > 0 && b.readInt16LE(2) > 0 && [8, 24, 32].includes(b.readInt16LE(4))
    && b.readUInt16LE(6) <= 1 && b.readBigUInt64LE(8) === 0n
}

// What files are wrapped in

/** The file without its wrapping; with `most`, only about that many of its first bytes. */
function unwrap(b: Buffer, most = Infinity): Buffer {
  let data = b
  if (b.length >= 0x50 && ascii(b, 'BSE 1.')) {
    const version = b.readUInt16LE(8)
    if (version === 0x100 || version === 0x101) data = unscramble(b, version)
  }
  return data.length > 0x220 && ascii(data, 'DSC FORMAT 1.00\0') ? decompress(data, most) : data
}

function unscramble(b: Buffer, version: number): Buffer {
  let key = b.readInt32LE(12)
  const next = (): number => {
    const v = version === 0x100
      ? ((Math.imul(key, 257) >> 8) + Math.imul(key, 97) + 23) ^ 0xa6cd9b75
      : ((Math.imul(key, 127) >> 7) + Math.imul(key, 83) + 53) ^ 0xb97a7e5c
    key = (v >>> 16) | (v << 16)
    return key
  }
  const out = Buffer.from(b.subarray(0x10))
  const done = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    let at = next() & 63
    while (done[at]) at = (at + 1) & 63
    const shift = next() & 7
    const right = (next() & 1) === 0
    const v = (out[at]! - next()) & 0xff
    out[at] = right ? (v >> shift) | (v << (8 - shift)) : (v << shift) | (v >> (8 - shift))
    done[at] = 1
  }
  return out
}

/** The numbers BGI hides its tables with, one for each byte. */
function keystream(key: number): () => number {
  return () => {
    const low = 20021 * (key & 0xffff)
    const v = (Math.imul(key >>> 16, 20021) + Math.imul(key, 346) + (low >>> 16)) & 0xffff
    key = ((v << 16) + (low & 0xffff) + 1) >>> 0
    return v & 0xff
  }
}

/** Bits, the highest of each byte first. */
class Bits {
  private bit = 0
  constructor(private readonly b: Uint8Array, private at: number, private readonly end: number) {}
  next(): number {
    if (this.at >= this.end) throw new BgiError(DAMAGED)
    const v = (this.b[this.at]! >> (7 - this.bit)) & 1
    if (++this.bit === 8) { this.bit = 0; this.at++ }
    return v
  }
  get(count: number): number { let v = 0; while (count-- > 0) v = (v << 1) | this.next(); return v }
  align(): void { if (this.bit) { this.bit = 0; this.at++ } }
}

/** A Huffman tree: `next[node * 2 + bit]` is another node, or ~value at the end of a branch. */
function token(next: Int32Array, root: number, bits: Bits): number {
  let n = root
  do {
    n = next[n * 2 + bits.next()]!
    if (n === NOWHERE) throw new BgiError(DAMAGED)
  } while (n >= 0)
  return ~n
}
const NOWHERE = -0x80000000

function decompress(b: Buffer, most: number): Buffer {
  const size = b.readUInt32LE(0x14)
  const count = b.readUInt32LE(0x18)
  if (size > MAX_FILE) throw new BgiError('That file is too big to show here.')
  const next = keystream(b.readUInt32LE(0x10))
  const depths: number[][] = Array.from({ length: 256 }, () => [])
  for (let i = 0; i < 512; i++) depths[(b[0x20 + i]! - next()) & 0xff]!.push(i)
  // Codes of each length in turn: the values first, then branches for the longer ones.
  const tree = new Int32Array(2048).fill(NOWHERE)
  let nodes = 1
  let open = [0]
  for (let depth = 1; depth < 256 && open.length; depth++) {
    const slots = open.flatMap((n) => [n * 2, n * 2 + 1])
    const values = depths[depth]!
    if (values.length > slots.length) throw new BgiError(DAMAGED)
    values.forEach((v, i) => { tree[slots[i]!] = ~v })
    if (depths.slice(depth + 1).every((d) => !d.length)) break
    open = slots.slice(values.length).map((slot) => {
      if (nodes >= 1024) throw new BgiError(DAMAGED)
      return (tree[slot] = nodes++)
    })
  }
  const bits = new Bits(b, 0x220, b.length)
  const out = Buffer.alloc(Math.min(size, most))
  let at = 0
  for (let i = 0; i < count && at < out.length; i++) {
    const code = token(tree, 0, bits)
    if (code < 256) { out[at++] = code; continue }
    // A piece of what's already out, again (it may run into itself).
    let from = at - bits.get(12) - 2
    if (from < 0) throw new BgiError(DAMAGED)
    for (let n = (code & 0xff) + 2; n > 0 && at < out.length; n--) out[at++] = out[from++]!
  }
  return out
}

// Pictures

function checkSize(width: number, height: number): void {
  if (!width || !height || width * height > MAX_PIXELS) throw new BgiError(DAMAGED)
}

function plainPicture(b: Buffer): Buffer {
  const [width, height, step] = [b.readUInt16LE(0), b.readUInt16LE(2), b.readUInt16LE(4) / 8]
  checkSize(width, height)
  const size = width * height * step
  if (b.length < 16 + size) throw new BgiError(DAMAGED)
  if (!b.readUInt16LE(6)) return png(b.subarray(16, 16 + size), width, height, step, width)
  // Each colour on its own, as differences, left to right and then back again.
  const out = Buffer.alloc(size)
  let src = 16
  for (let c = 0; c < step; c++) {
    let v = 0
    for (let y = 0; y < height; y++) {
      for (let i = 0; i < width; i++) {
        v = (v + b[src++]!) & 0xff
        out[(y * width + (y & 1 ? width - 1 - i : i)) * step + c] = v
      }
    }
  }
  return png(out, width, height, step, width)
}

function compressedPicture(b: Buffer): Buffer {
  if (b.length < 0x30) throw new BgiError(DAMAGED)
  const [width, height, bpp] = [b.readUInt16LE(0x10), b.readUInt16LE(0x12), b.readInt32LE(0x14)]
  const version = b.readUInt16LE(0x2e)
  checkSize(width, height)
  if (version > 2 || ![8, 16, 24, 32].includes(bpp) || (version === 2 && bpp === 16)) throw new BgiError('That picture is of a kind Himo can’t show yet.')
  // The tables, hidden, with their own checks.
  const end = 0x30 + b.readUInt32LE(0x28)
  if (end > b.length) throw new BgiError(DAMAGED)
  const table = Buffer.from(b.subarray(0x30, end))
  const next = keystream(b.readUInt32LE(0x24))
  let sum = 0
  let xor = 0
  for (let i = 0; i < table.length; i++) { const v = (table[i]! - next()) & 0xff; table[i] = v; sum = (sum + v) & 0xff; xor ^= v }
  if (sum !== b[0x2c] || xor !== b[0x2d]) throw new BgiError(DAMAGED)
  return version === 2 ? blocks(b, table, end, width, height, bpp) : lossless(b, table, end, width, height, bpp / 8)
}

/** A number in 7-bit pieces, the lowest first. */
function varint(b: Uint8Array, pos: { at: number }): number {
  let v = 0
  for (let shift = 0; ; shift += 7) {
    if (pos.at >= b.length || shift > 28) throw new BgiError(DAMAGED)
    const c = b[pos.at++]!
    v |= (c & 0x7f) << shift
    if (!(c & 0x80)) return v >>> 0
  }
}

/** A Huffman tree from how often each value comes up. The two kinds of picture settle ties differently. */
function treeOf(b: Uint8Array, pos: { at: number }, length: number, second: boolean): { next: Int32Array; root: number } {
  const weight = Array.from({ length }, () => varint(b, pos))
  const total = weight.reduce((a, w) => a + w, 0)
  const live = weight.map((w) => w > 0)
  const next = new Int32Array(length * 4).fill(NOWHERE)
  for (;;) {
    const id = weight.length
    let sum = 0
    for (let side = 0; side < 2; side++) {
      let best = -1
      let n = 0
      if (second) {
        best = live.indexOf(true)
        n = Math.max(best < 0 ? live.length : best + 1, side + 1)
      }
      for (; n < live.length; n++) if (live[n] && (best < 0 || weight[n]! < weight[best]!)) best = n
      if (best < 0) continue
      live[best] = false
      sum += weight[best]!
      next[id * 2 + side] = best < length ? ~best : best
    }
    weight.push(sum)
    live.push(true)
    if (sum >= total) return { next, root: id }
  }
}

/** The first kind: packed bytes with runs of zeros taken out, each pixel the difference from its neighbours'. */
function lossless(b: Buffer, table: Buffer, start: number, width: number, height: number, step: number): Buffer {
  const middle = b.readUInt32LE(0x20)
  if (middle > MAX_FILE) throw new BgiError(DAMAGED)
  const { next, root } = treeOf(table, { at: 0 }, 256, false)
  const bits = new Bits(b, start, b.length)
  const packed = Buffer.alloc(middle)
  for (let i = 0; i < middle; i++) packed[i] = token(next, root, bits)
  const stride = width * step
  const out = Buffer.alloc(stride * height)
  const pos = { at: 0 }
  for (let at = 0, zeros = false; at < out.length && pos.at < packed.length; zeros = !zeros) {
    const count = varint(packed, pos)
    if (at + count > out.length) break
    if (!zeros) {
      if (pos.at + count > packed.length) break
      packed.copy(out, at, pos.at, pos.at + count)
      pos.at += count
    }
    at += count
  }
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < stride; x++, i++) {
      const left = x >= step ? out[i - step]! : 0
      const up = y ? out[i - stride]! : 0
      out[i] = out[i]! + (x >= step && y ? (left + up) >> 1 : left + up)
    }
  }
  if (step !== 2) return png(out, width, height, step, width)
  // 16 bits a pixel: 5 of blue, 6 of green, 5 of red.
  const wide = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    const v = out.readUInt16LE(i * 2)
    wide[i * 3] = ((v & 31) * 255) / 31
    wide[i * 3 + 1] = (((v >> 5) & 63) * 255) / 63
    wide[i * 3 + 2] = ((v >> 11) * 255) / 31
  }
  return png(wide, width, height, 3, width)
}

/** The order a block's 64 numbers come in, and the scale of each (both as in JPEG). */
const ORDER = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]
const SCALE = [1, 1.3870399, 1.30656302, 1.17587554, 1, 0.78569496, 0.54119611, 0.27589938]

/** The second kind, much like a JPEG: blocks of 8 by 8, a row of them at a time; then how see-through it is. */
function blocks(b: Buffer, table: Buffer, start: number, realWidth: number, realHeight: number, bpp: number): Buffer {
  if (table.length < 128) throw new BgiError(DAMAGED)
  const scale = Float32Array.from({ length: 128 }, (_, i) => table[i]! * SCALE[(i >> 3) & 7]! * SCALE[i & 7]!)
  const width = (realWidth + 7) & ~7
  const height = (realHeight + 7) & ~7
  const body = b.subarray(start)
  const pos = { at: 0 }
  const first = treeOf(body, pos, 0x10, true)
  const rest = treeOf(body, pos, 0xb0, true)
  const rows = height / 8
  if (pos.at + (rows + 1) * 4 > body.length) throw new BgiError(DAMAGED)
  const offsets = Array.from({ length: rows + 1 }, (_, i) => body.readUInt32LE(pos.at + i * 4))
  const skip = ((width >> 3) + 7) >> 3
  const out = Buffer.alloc(width * height * 4, 255)
  const channels = bpp === 8 ? 1 : 3
  const pixels = [new Uint8Array(64), new Uint8Array(64), new Uint8Array(64)]
  const signed = (bits: Bits, count: number): number => {
    const v = bits.get(count)
    return count && !(v >> (count - 1)) ? v - (1 << count) + 1 : v
  }
  for (let row = 0; row < rows; row++) {
    const from = { at: offsets[row]! + skip }
    const end = row + 1 === rows ? body.length : Math.min(offsets[row + 1]!, body.length)
    const size = varint(body, from)
    if (size !== width * 8 * channels) throw new BgiError(DAMAGED)
    const data = new Int16Array(size)
    const bits = new Bits(body, from.at, end)
    let level = 0
    for (let i = 0; i < size; i += 64) data[i] = level += signed(bits, token(first.next, first.root, bits))
    bits.align()
    for (let i = 0; i < size; i += 64) {
      for (let n = 1; n < 64;) {
        const code = token(rest.next, rest.root, bits)
        if (code === 0) break
        if (code === 15) { n += 16; continue }
        n += code & 15
        if (n > 63) break
        data[i + ORDER[n++]!] = signed(bits, code >> 4)
      }
    }
    for (let block = 0; block < width / 8; block++) {
      for (let c = 0; c < channels; c++) untransform(data, block * 64 + c * width * 8, scale, c ? 64 : 0, pixels[c]!)
      for (let j = 0; j < 64; j++) {
        const at = ((row * 8 + (j >> 3)) * width + block * 8 + (j & 7)) * 4
        const y = pixels[0]![j]!
        if (channels === 1) { out[at] = out[at + 1] = out[at + 2] = y; continue }
        const cb = pixels[1]![j]!
        const cr = pixels[2]![j]!
        out[at] = byte(y + 1.772 * cb - 226.316)
        out[at + 1] = byte(y - 0.34414 * cb - 0.71414 * cr + 135.95984)
        out[at + 2] = byte(y + 1.402 * cr - 178.956)
      }
    }
  }
  if (bpp === 32) alpha(body, offsets[rows]!, out, width)
  return png(out, realWidth, realHeight, 4, width)
}

const byte = (v: number): number => (v >= 255 ? 255 : v <= 0 ? 0 : v | 0)

/** How see-through each pixel is: as it is, or a run of it from a little before. */
function alpha(b: Buffer, at: number, out: Buffer, width: number): void {
  if (at + 4 > b.length || b.readUInt32LE(at) !== 1) return
  at += 4
  for (let dst = 3, ctl = 1; dst < out.length;) {
    if (ctl === 1) ctl = (b[at++] ?? 0) | 0x100
    const run = ctl & 1
    ctl >>= 1
    if (at + run >= b.length) throw new BgiError(DAMAGED)
    if (!run) { out[dst] = b[at++]!; dst += 4; continue }
    const v = b.readUInt16LE(at)
    at += 2
    const x = (v & 63) > 31 ? (v & 63) - 64 : v & 63
    const y = (v >> 6) & 7 ? ((v >> 6) & 7) - 8 : 0
    let src = dst + (x + y * width) * 4
    if (src < 0 || src >= dst) throw new BgiError(DAMAGED)
    for (let n = (v >> 9) + 3; n > 0 && dst < out.length; n--, src += 4, dst += 4) out[dst] = out[src]!
  }
}

const work = new Float32Array(64)

/** A block's 64 numbers back into pixels: JPEG's quick inverse transform (Arai, Agui and Nakajima's). */
function untransform(data: Int16Array, at: number, scale: Float32Array, from: number, out: Uint8Array): void {
  for (let i = 0; i < 64; i++) work[i] = data[at + i]! * scale[from + i]!
  for (let i = 0; i < 8; i++) pass(i, 8)
  for (let i = 0; i < 64; i += 8) pass(i, 1)
  for (let i = 0; i < 64; i++) { const v = 128 + (Math.trunc(work[i]!) >> 3); out[i] = v < 0 ? 0 : v > 255 ? 255 : v }
}

function pass(o: number, s: number): void {
  const a = work[o]! + work[o + 4 * s]!
  const b = work[o]! - work[o + 4 * s]!
  const c = work[o + 2 * s]! + work[o + 6 * s]!
  const d = (work[o + 2 * s]! - work[o + 6 * s]!) * 1.414213562 - c
  const e = work[o + s]! + work[o + 7 * s]!
  const f = work[o + s]! - work[o + 7 * s]!
  const g = work[o + 5 * s]! + work[o + 3 * s]!
  const h = work[o + 5 * s]! - work[o + 3 * s]!
  const z = (h + f) * 1.847759065
  const p = e + g
  const q = z - 2.61312593 * h - p
  const r = (e - g) * 1.414213562 - q
  const t = z - 1.0823922 * f - r
  work[o] = a + c + p
  work[o + 7 * s] = a + c - p
  work[o + s] = b + d + q
  work[o + 6 * s] = b + d - q
  work[o + 2 * s] = b - d + r
  work[o + 5 * s] = b - d - r
  work[o + 3 * s] = a - c + t
  work[o + 4 * s] = a - c - t
}

/** A .png of pixels given as grey, blue-green-red, or that and alpha; `across` is how wide the rows are kept. */
function png(pixels: Buffer, width: number, height: number, step: number, across: number): Buffer {
  const rows = Buffer.alloc((width * step + 1) * height)
  for (let y = 0, at = 0; y < height; y++) {
    rows[at++] = 0
    for (let x = 0, src = y * across * step; x < width; x++, src += step, at += step) {
      if (step === 1) { rows[at] = pixels[src]!; continue }
      rows[at] = pixels[src + 2]!
      rows[at + 1] = pixels[src + 1]!
      rows[at + 2] = pixels[src]!
      if (step === 4) rows[at + 3] = pixels[src + 3]!
    }
  }
  const piece = (tag: string, body: Buffer): Buffer => {
    const b = Buffer.alloc(body.length + 12)
    b.writeUInt32BE(body.length, 0)
    b.write(tag, 4, 'latin1')
    body.copy(b, 8)
    b.writeUInt32BE(crc32(b.subarray(4, body.length + 8)), body.length + 8)
    return b
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head[8] = 8
  head[9] = step === 1 ? 0 : step === 3 ? 2 : 6
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), piece('IHDR', head), piece('IDAT', deflateSync(rows, { level: 1 })), piece('IEND', Buffer.alloc(0))])
}

function withFile<T>(file: string, use: (fd: number, size: number) => T): T {
  const fd = openSync(file, 'r')
  try { return use(fd, fstatSync(fd).size) } finally { closeSync(fd) }
}

function part(fd: number, offset: number, length: number, end: number): Buffer {
  if (offset + length > end) throw new BgiError(CUT)
  const buf = Buffer.alloc(length)
  for (let got = 0; got < length;) {
    const n = readSync(fd, buf, got, length - got, offset + got)
    if (n === 0) throw new BgiError(CUT)
    got += n
  }
  return buf
}
