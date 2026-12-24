// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * LZ4, for Bethesda's archives: Skyrim SE's .bsa files are LZ4 frames, Starfield's .ba2 LZ4
 * blocks. Decompression only, with every length checked against the buffers.
 */

const damaged = (): never => { throw new Error('The compressed data is damaged.') }

/** LZ4 packs 255 to 1 at best: a size past that is made up, and not worth making room for. */
function fits(src: Buffer, size: number): void { if (size > src.length * 255) damaged() }

/** Decodes one block into `out` from `start`; matches may reach back into what's already there
 *  (a frame's earlier blocks, when they're linked). Returns where it stopped. */
function blockInto(src: Buffer, out: Buffer, start: number): number {
  let i = 0
  let o = start
  while (i < src.length) {
    const token = src[i++]!
    let literals = token >> 4
    if (literals === 15) { let b; do { if (i >= src.length) damaged(); b = src[i++]!; literals += b } while (b === 255) }
    if (i + literals > src.length || o + literals > out.length) damaged()
    src.copy(out, o, i, i + literals)
    i += literals
    o += literals
    if (i >= src.length) break // the last sequence has no match
    if (i + 2 > src.length) damaged()
    const offset = src[i]! | (src[i + 1]! << 8)
    i += 2
    if (offset === 0 || offset > o) damaged()
    let length = (token & 15) + 4
    if ((token & 15) === 15) { let b; do { if (i >= src.length) damaged(); b = src[i++]!; length += b } while (b === 255) }
    if (o + length > out.length) damaged()
    // Byte by byte: a match may overlap what it's copying.
    for (let k = 0; k < length; k++, o++) out[o] = out[o - offset]!
  }
  return o
}

/** One LZ4 block, whose size once decompressed is known. */
export function lz4Block(src: Buffer, size: number): Buffer {
  fits(src, size)
  const out = Buffer.alloc(size)
  const end = blockInto(src, out, 0)
  return end === size ? out : out.subarray(0, end)
}

/** An LZ4 frame (magic 0x184D2204), whose size once decompressed is known. */
export function lz4Frame(src: Buffer, size: number): Buffer {
  if (src.length < 7 || src.readUInt32LE(0) !== 0x184d2204) throw new Error('Not LZ4 data.')
  fits(src, size)
  const flg = src[4]!
  let i = 6 + ((flg & 0x08) ? 8 : 0) + ((flg & 0x01) ? 4 : 0) + 1 // FLG, BD, content size, dictionary id, header checksum
  const blockChecksum = (flg & 0x10) !== 0
  const out = Buffer.alloc(size)
  let o = 0
  while (i + 4 <= src.length && o < size) {
    const word = src.readUInt32LE(i)
    i += 4
    if (word === 0) break
    const length = word & 0x7fffffff
    if (i + length > src.length) damaged()
    const block = src.subarray(i, i + length)
    if (word & 0x80000000) { // stored as it is
      if (o + length > size) damaged()
      block.copy(out, o)
      o += length
    } else o = blockInto(block, out, o)
    i += length + (blockChecksum ? 4 : 0)
  }
  return o === size ? out : out.subarray(0, o)
}
