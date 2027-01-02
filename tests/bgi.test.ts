import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readBgi, readBgiFile } from '../src/main/bgi'

const u16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b }
const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const padded = (s: string | Buffer, n: number): Buffer => Buffer.concat([Buffer.from(s as string), Buffer.alloc(n)]).subarray(0, n)

function arc(files: Array<[string | Buffer, Buffer]>, { old = false, cut = 0 } = {}): string {
  let at = 0
  const rows = files.map(([name, data]) => {
    const row = Buffer.concat([padded(name, old ? 16 : 96), u32(at), u32(data.length), Buffer.alloc(old ? 8 : 24)])
    at += data.length
    return row
  })
  const all = Buffer.concat([Buffer.from(old ? 'PackFile    ' : 'BURIKO ARC20'), u32(files.length), ...rows, ...files.map((f) => f[1])])
  const path = join(mkdtempSync(join(tmpdir(), 'himo-bgi-')), 'data02000.arc')
  writeFileSync(path, all.subarray(0, all.length - cut))
  return path
}
const only = (data: Buffer): Buffer => { const f = arc([['a', data]]); return readBgiFile(f, readBgi(f)[0]!) }

/** The numbers tables are hidden with, written the plain way. */
function keys(start: number): () => number {
  let key = BigInt(start)
  return () => {
    const low = 20021n * (key & 0xffffn)
    const v = ((key >> 16n) * 20021n + key * 346n + (low >> 16n)) & 0xffffn
    key = ((v << 16n) + (low & 0xffffn) + 1n) & 0xffffffffn
    return Number(v & 0xffn)
  }
}
const hide = (b: Buffer, key: number): Buffer => { const next = keys(key); return Buffer.from(b.map((x) => x + next())) }
const bitsOf = (s: string): Buffer => Buffer.from((s.match(/.{1,8}/g) ?? []).map((x) => parseInt(x.padEnd(8, '0'), 2)))
const bin = (n: number, width: number): string => (width ? n.toString(2).padStart(width, '0') : '')

/** DSC: every value has a 9-bit code, so each code is the value itself. */
function dsc(tokens: Array<number | [count: number, back: number]>, size: number): Buffer {
  const bits = tokens.map((t) => (typeof t === 'number' ? bin(t, 9) : bin(256 + t[0] - 2, 9) + bin(t[1] - 2, 12))).join('')
  const body = Buffer.concat([hide(Buffer.alloc(512, 9), 0x1234567), bitsOf(bits)])
  return Buffer.concat([Buffer.from('DSC FORMAT 1.00\0'), u32(0x1234567), u32(size), u32(tokens.length), u32(0), body])
}

/** A .png's size and pixels (unfiltered rows, as Himo writes them). */
function pixels(png: Buffer): { width: number; height: number; type: number; rows: Buffer } {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const length = png.readUInt32BE(33)
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20), type: png[25]!, rows: inflateSync(png.subarray(41, 41 + length)) }
}

/** A compressed picture's start, with its tables hidden and checked. */
function cbg(width: number, height: number, bpp: number, version: number, middle: number, table: Buffer, rest: Buffer): Buffer {
  const sum = table.reduce((a, x) => (a + x) & 255, 0)
  const xor = table.reduce((a, x) => a ^ x, 0)
  return Buffer.concat([padded('CompressedBG___', 16), u16(width), u16(height), u32(bpp), Buffer.alloc(8), u32(middle), u32(99), u32(table.length), Buffer.from([sum, xor]), u16(version), hide(table, 99), rest])
}

describe('BGI archives (.arc)', () => {
  it.each([true, false])('lists files by what they are, and gives sounds as .ogg (older kind: %s)', (old) => {
    const ogg = Buffer.from('OggS and the rest')
    const sound = Buffer.concat([u32(0x40), padded('bw  ', 0x3c), ogg])
    const picture = Buffer.concat([u16(1), u16(1), u16(24), u16(0), Buffer.alloc(8), Buffer.from([1, 2, 3])])
    // "bg" and the Japanese for "room", in Shift-JIS.
    const file = arc([['01_00', Buffer.from('BurikoCompiledScriptVer1.00\0')], [Buffer.from('62679594', 'hex'), picture], ['bgm', sound], ['BGM', sound], ['ipl._bp', Buffer.from('xyz')]], { old })
    const list = readBgi(file)
    expect(list.map((e) => [e.path, e.kind])).toEqual([['01_00', 'script'], ['BGM (2).ogg', 'sound'], ['bgm.ogg', 'sound'], ['bg部.png', 'picture'], ['ipl._bp', 'other']])
    expect(readBgiFile(file, list[2]!)).toEqual(ogg)
    expect(pixels(readBgiFile(file, list[3]!))).toEqual({ width: 1, height: 1, type: 2, rows: Buffer.from([0, 3, 2, 1]) })
  })

  it('unpacks compressed files, and knows what’s in them from their first bytes', () => {
    const text = 'OggS, again and again and again'
    expect(only(dsc([...Buffer.from('OggS, again and '), [15, 10]], text.length)).toString()).toBe(text)
    const file = arc([['se', dsc([...Buffer.from('OggS')], 4)]])
    expect(readBgi(file)[0]!.path).toBe('se.ogg')
    expect(() => only(dsc([65, [4, 9]], 5))).toThrow(/damaged/)
  })

  it.each([0x100, 0x101])('unscrambles files (version %i)', (version) => {
    // The same walk the other way: where each byte went, and what was done to it.
    const plain = Buffer.from(Array.from({ length: 64 }, (_, i) => i * 3 + 1))
    const mask = 0xffffffffn
    let key = BigInt.asIntN(32, 0x9abcdef0n)
    const next = (): number => {
      const int = (n: bigint): bigint => BigInt.asIntN(32, n)
      const v = version === 0x100 ? ((int(key * 257n) >> 8n) + key * 97n + 23n) ^ 0xa6cd9b75n : ((int(key * 127n) >> 7n) + key * 83n + 53n) ^ 0xb97a7e5cn
      const u = v & mask
      key = int((u >> 16n) | (u << 16n))
      return Number(key & 255n)
    }
    const out = Buffer.from(plain)
    const done = new Set<number>()
    for (let i = 0; i < 64; i++) {
      let at = next() & 63
      while (done.has(at)) at = (at + 1) & 63
      done.add(at)
      const shift = next() & 7
      const right = !(next() & 1)
      const v = plain[at]!
      out[at] = (right ? (v << shift) | (v >> (8 - shift)) : (v >> shift) | (v << (8 - shift))) + next()
    }
    const data = Buffer.concat([padded('BSE 1.0', 8), u16(version), u16(0), u32(0x9abcdef0), out, Buffer.from('tail, as it is')])
    expect(only(data)).toEqual(Buffer.concat([plain, Buffer.from('tail, as it is')]))
  })

  it('shows plain pictures whose colours are kept as differences', () => {
    // 2 by 2 grey: 10 20 / 40 30, read along and back.
    const b = Buffer.concat([u16(2), u16(2), u16(8), u16(1), Buffer.alloc(8), Buffer.from([10, 10, 10, 10])])
    expect(pixels(only(b))).toEqual({ width: 2, height: 2, type: 0, rows: Buffer.from([0, 10, 20, 0, 40, 30]) })
  })

  it('shows compressed pictures (the first kind)', () => {
    // 2 by 2, blue-green-red-alpha, each the difference from the average of its neighbours.
    const want = [[10, 20, 30, 255], [12, 20, 30, 255], [10, 24, 30, 128], [200, 1, 2, 0]]
    const diff = want.flatMap((p, i) => p.map((v, c) => {
      const left = i % 2 ? want[i - 1]![c]! : 0
      const up = i > 1 ? want[i - 2]![c]! : 0
      return (v - (i === 3 ? (left + up) >> 1 : left + up)) & 255
    }))
    const middle = [diff.length, ...diff]
    // Every value comes up once, so every code is the value's own 8 bits.
    const b = cbg(2, 2, 32, 1, middle.length, Buffer.alloc(256, 1), bitsOf(middle.map((v) => bin(v, 8)).join('')))
    const [p, q, r, s] = want.map(([blue, green, red, a]) => [red!, green!, blue!, a!])
    expect(pixels(only(b))).toEqual({ width: 2, height: 2, type: 6, rows: Buffer.from([0, ...p!, ...q!, 0, ...r!, ...s!]) })
    b[0x31]! ^= 1
    expect(() => only(b)).toThrow(/damaged/)
  })

  it('shows compressed pictures (the second kind, much like a JPEG), cut to their real size', () => {
    const [width, height] = [13, 5]
    const wide = 16
    const order = [0, 1, 8, 16, 9, 2, 3, 10]
    // Two blocks each of brightness, blue and red: a level, then a few waves.
    const levels = [200, -80, 40, -30, 25, 60]
    const waves = [[30, -20, 9], [], [5], [-12, 7], [0, 15], []]
    const size = (v: number): number => (v ? 32 - Math.clz32(Math.abs(v)) : 0)
    const coded = (v: number): string => bin(v < 0 ? v + (1 << size(v)) - 1 : v, size(v))
    // 16 values used once each: 4-bit codes. 0xb0 once each isn't a power of two: weights that make it one.
    let last = 0
    let bits = levels.map((v) => { const d = v - last; last = v; return bin(size(d), 4) + coded(d) }).join('')
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0')
    // Only the 64 codes needed here come up (0 to 63: none to skip or a few, and up to 3 bits…), so use 128: 7 bits each.
    bits += waves.map((w) => {
      let run = 0
      let s = ''
      for (const v of w) { if (!v) { run++; continue } s += bin((size(v) << 4) | run, 7) + coded(v); run = 0 }
      return s + bin(0, 7)
    }).join('')
    const varint = (n: number): Buffer => Buffer.from(n < 128 ? [n] : [(n & 127) | 128, n >> 7])
    const trees = Buffer.concat([Buffer.alloc(16, 1), Buffer.from(Array.from({ length: 0xb0 }, (_, i) => (i < 128 ? 1 : 0)))])
    const row = Buffer.concat([Buffer.alloc(1), varint(wide * 8 * 3), bitsOf(bits), Buffer.alloc(2)])
    const at = trees.length + 8
    // See-through: one value as it is, then a run of it from the pixel before (x -1, y 0).
    const alpha = Buffer.concat([u32(1), Buffer.from([0b10]), Buffer.from([77]), u16((125 << 9) | 63), Buffer.alloc(4)])
    const quant = Buffer.from(Array.from({ length: 128 }, (_, i) => (i < 64 ? 3 : 2)))
    const got = pixels(only(cbg(width, height, 32, 2, 0, quant, Buffer.concat([trees, u32(at), u32(at + row.length), row, alpha]))))
    expect([got.width, got.height, got.type]).toEqual([width, height, 6])
    // The same from the textbook: each pixel a sum of cosines.
    const sample = (channel: number, x: number, y: number): number => {
      const block = channel * 2 + (x >> 3)
      const c = new Array<number>(64).fill(0)
      c[0] = levels[block]!
      waves[block]!.forEach((v, i) => { c[order[i + 1]!] = v })
      let sum = 0
      for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
        sum += (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * c[v * 8 + u]! * (channel ? 2 : 3) * Math.cos(((2 * (x & 7) + 1) * u * Math.PI) / 16) * Math.cos(((2 * (y & 7) + 1) * v * Math.PI) / 16)
      }
      return Math.max(0, Math.min(255, 128 + sum / 4))
    }
    const clamp = (v: number): number => Math.max(0, Math.min(255, v))
    let worst = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const [l, cb, cr] = [sample(0, x, y), sample(1, x, y) - 128, sample(2, x, y) - 128]
      const want = [l + 1.402 * cr, l - 0.34414 * cb - 0.71414 * cr, l + 1.772 * cb].map(clamp)
      const i = y * (width * 4 + 1) + 1 + x * 4
      want.forEach((v, c) => { worst = Math.max(worst, Math.abs(v - got.rows[i + c]!)) })
      expect(got.rows[i + 3]).toBe(77)
    }
    expect(worst).toBeLessThan(4)
  })

  it('says what’s wrong with others', () => {
    const other = join(mkdtempSync(join(tmpdir(), 'himo-bgi-')), 'x.arc')
    writeFileSync(other, 'ARC\0 of some other engine')
    expect(() => readBgi(other)).toThrow(/several engines/)
    expect(() => readBgi(arc([['a', Buffer.alloc(50)]], { cut: 20 }))).toThrow(/cut short/)
    const big = Buffer.concat([padded('CompressedBG___', 16), u16(65535), u16(65535), u32(32), Buffer.alloc(40)])
    expect(() => only(big)).toThrow(/damaged/)
  })
})
