// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * LZMA, for Unity's bundles: decompression only, of the bare stream they keep (5 bytes of
 * settings, then the data), whose size once decompressed is known. Written so it can stop and
 * carry on, as a big bundle takes seconds and the window mustn't freeze meanwhile. Every
 * distance and length is checked against the buffers.
 */

const damaged = (): never => { throw new Error('The compressed data is damaged.') }

/** Decodes `src` into `out`, a part at a time: each call goes on to about `until`, and says when it's done. */
function decoder(src: Buffer, out: Buffer): (until: number) => boolean {
  if (src.length < 10) damaged()
  let d = src[0]!
  if (d >= 9 * 5 * 5) damaged()
  const lc = d % 9
  d = Math.floor(d / 9)
  const lpMask = (1 << (d % 5)) - 1
  const pbMask = (1 << Math.floor(d / 5)) - 1

  // The range decoder: 1 to 4 are the dictionary's size, which `out` itself stands in for.
  let pos = 10
  let range = 0xffffffff
  let code = src.readUInt32BE(6)
  if (src[5] !== 0) damaged()

  const probs = (n: number): Uint16Array => new Uint16Array(n).fill(1024)
  const isMatch = probs(12 << 4)
  const isRep = probs(12)
  const isRep0 = probs(12)
  const isRep1 = probs(12)
  const isRep2 = probs(12)
  const isRep0Long = probs(12 << 4)
  const slots = probs(4 << 6)
  const special = probs(128)
  const aligned = probs(16)
  const literals = probs(0x300 << (lc + (d % 5)))
  // A length's: [0] and [1] choose, then 16 trees of 8, 16 of 8, and one of 256.
  const matchLength = probs(2 + 128 + 128 + 256)
  const repLength = probs(2 + 128 + 128 + 256)

  const bit = (p: Uint16Array, i: number): number => {
    if (range < 0x1000000) {
      if (pos >= src.length) damaged()
      range = (range << 8) >>> 0
      code = ((code << 8) | src[pos++]!) >>> 0
    }
    const v = p[i]!
    const bound = (range >>> 11) * v
    if (code < bound) { range = bound; p[i] = v + ((2048 - v) >>> 5); return 0 }
    range -= bound
    code -= bound
    p[i] = v - (v >>> 5)
    return 1
  }
  const direct = (count: number): number => {
    let v = 0
    for (; count > 0; count--) {
      if (range < 0x1000000) {
        if (pos >= src.length) damaged()
        range = (range << 8) >>> 0
        code = ((code << 8) | src[pos++]!) >>> 0
      }
      range >>>= 1
      if (code >= range) { code -= range; v = v * 2 + 1 } else v *= 2
    }
    return v
  }
  const tree = (p: Uint16Array, at: number, bits: number): number => {
    let m = 1
    for (let n = 0; n < bits; n++) m = (m << 1) | bit(p, at + m)
    return m - (1 << bits)
  }
  const reverse = (p: Uint16Array, at: number, bits: number): number => {
    let m = 1
    let v = 0
    for (let n = 0; n < bits; n++) { const b = bit(p, at + m); m = (m << 1) | b; v |= b << n }
    return v
  }
  const length = (p: Uint16Array, posState: number): number => {
    if (!bit(p, 0)) return tree(p, 2 + (posState << 3), 3)
    if (!bit(p, 1)) return 8 + tree(p, 130 + (posState << 3), 3)
    return 16 + tree(p, 258, 8)
  }

  let o = 0
  let state = 0
  let rep0 = 0
  let rep1 = 0
  let rep2 = 0
  let rep3 = 0
  return (until) => {
    const stop = Math.min(until, out.length)
    while (o < stop) {
      const posState = o & pbMask
      if (!bit(isMatch, (state << 4) + posState)) {
        const before = o ? out[o - 1]! : 0
        const at = 0x300 * (((o & lpMask) << lc) + (before >> (8 - lc)))
        let symbol = 1
        if (state >= 7) {
          if (rep0 >= o) damaged()
          let match = out[o - rep0 - 1]!
          while (symbol < 0x100) {
            const m = (match >> 7) & 1
            match = (match << 1) & 0xff
            const b = bit(literals, at + ((1 + m) << 8) + symbol)
            symbol = (symbol << 1) | b
            if (m !== b) break
          }
        }
        while (symbol < 0x100) symbol = (symbol << 1) | bit(literals, at + symbol)
        out[o++] = symbol & 0xff
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6
        continue
      }
      let len: number
      if (bit(isRep, state)) {
        if (!bit(isRep0, state)) {
          if (!bit(isRep0Long, (state << 4) + posState)) {
            if (rep0 >= o) damaged()
            out[o] = out[o - rep0 - 1]!
            o++
            state = state < 7 ? 9 : 11
            continue
          }
        } else {
          let dist: number
          if (!bit(isRep1, state)) dist = rep1
          else {
            if (!bit(isRep2, state)) dist = rep2
            else { dist = rep3; rep3 = rep2 }
            rep2 = rep1
          }
          rep1 = rep0
          rep0 = dist
        }
        len = length(repLength, posState)
        state = state < 7 ? 8 : 11
      } else {
        rep3 = rep2
        rep2 = rep1
        rep1 = rep0
        len = length(matchLength, posState)
        state = state < 7 ? 7 : 10
        const slot = tree(slots, Math.min(len, 3) << 6, 6)
        if (slot < 4) rep0 = slot
        else {
          const bits = (slot >> 1) - 1
          rep0 = (2 | (slot & 1)) * 2 ** bits
          if (slot < 14) rep0 += reverse(special, rep0 - slot, bits)
          else rep0 += direct(bits - 4) * 16 + reverse(aligned, 0, 4)
        }
        if (rep0 === 0xffffffff) damaged() // the end mark, before the end
      }
      len += 2
      if (rep0 >= o || o + len > out.length) damaged()
      // Byte by byte: a match may overlap what it's copying.
      for (const end = o + len; o < end; o++) out[o] = out[o - rep0 - 1]!
    }
    return o >= out.length
  }
}

/** A whole LZMA stream, letting other work run every so often. */
export async function lzma(src: Buffer, size: number): Promise<Buffer> {
  const out = Buffer.alloc(size)
  if (!size) return out
  const run = decoder(src, out)
  for (let until = 1 << 20; !run(until); until += 1 << 20) await new Promise<void>((next) => setImmediate(next))
  return out
}
