import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { adler32, readXp3, readXp3File, xp3Encrypted } from '../src/main/xp3'
import { textOf } from '../src/renderer/src/lib/preview'

const u16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }
const u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const u64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
const chunk = (tag: string, ...body: Buffer[]): Buffer => { const b = Buffer.concat(body); return Buffer.concat([Buffer.from(tag, 'latin1'), u64(b.length), b]) }

interface File { name: string; data: Buffer; pack?: boolean; flag?: boolean; lock?: number; size?: number; pieces?: number }
/** An archive as KiriKiri's own tool writes it: a first index that only points to the real one. */
function xp3(files: File[], { packIndex = true } = {}): string {
  const head = Buffer.from('5850330d0a200a1a8b6701', 'hex')
  const hop = Buffer.concat([u64(23), u32(1), Buffer.from([0x80]), u64(0)]) // offset, version, then the pointer
  let at = head.length + hop.length + 8
  const bodies: Buffer[] = []
  const index = Buffer.concat(files.map((f) => {
    const locked = f.lock ? Buffer.from(f.data.map((x) => x ^ f.lock!)) : f.data
    const step = Math.ceil(locked.length / (f.pieces ?? 1)) || 1
    const segs: Buffer[] = []
    for (let i = 0; i < locked.length; i += step) {
      const plain = locked.subarray(i, i + step)
      const stored = f.pack ? deflateSync(plain) : plain
      segs.push(u32(f.pack ? 1 : 0), u64(at), u64(plain.length), u64(stored.length))
      bodies.push(stored)
      at += stored.length
    }
    return chunk('File', chunk('time', u64(0)), chunk('adlr', u32(adler32(f.data))), chunk('segm', ...segs),
      chunk('info', u32(f.flag ? 0x80000000 : 0), u64(f.size ?? f.data.length), u64(f.data.length), u16(f.name.length), Buffer.from(f.name, 'utf16le'), Buffer.alloc(2)))
  }))
  const packed = deflateSync(index)
  const list = packIndex ? Buffer.concat([Buffer.from([1]), u64(packed.length), u64(index.length), packed]) : Buffer.concat([Buffer.from([0]), u64(index.length), index])
  const path = join(mkdtempSync(join(tmpdir(), 'himo-xp3-')), 'patch.xp3')
  writeFileSync(path, Buffer.concat([head, hop, u64(at), ...bodies, list]))
  return path
}
const script = { name: 'scenario\\プロローグ.ks', data: Buffer.from('*start\r\nこんにちは[p]\r\n'.repeat(50), 'utf8') }

describe('KiriKiri archives', () => {
  it.each([true, false])('lists and reads files, packed and not (packed list: %s)', (packIndex) => {
    const file = xp3([{ ...script, pack: true, pieces: 3 }, { name: 'bg.png', data: Buffer.from('89504e47', 'hex') }, { name: 'empty.txt', data: Buffer.alloc(0) }], { packIndex })
    const entries = readXp3(file)
    expect(entries.map((e) => e.path)).toEqual(['bg.png', 'empty.txt', 'scenario/プロローグ.ks'])
    expect(readXp3File(file, entries[2]!)).toEqual(script.data)
    expect(readXp3File(file, entries[0]!)!.toString('hex')).toBe('89504e47')
    expect(readXp3File(file, entries[1]!)!.length).toBe(0)
    expect(xp3Encrypted(file, entries)).toBe(false)
  })

  it('knows encrypted files by their checksum, not the flag, and leaves the notice out', () => {
    const notice = { name: '$$$ This is a protected archive. $$$', data: Buffer.from('x') }
    const locked = xp3([notice, { ...script, flag: true, lock: 0x2a, pack: true }])
    expect(readXp3(locked)).toHaveLength(1)
    expect(readXp3File(locked, readXp3(locked)[0]!)).toBeNull()
    expect(xp3Encrypted(locked, readXp3(locked))).toBe(true)
    // Flagged by the tool that made it, but as it was.
    const open = xp3([{ ...script, flag: true }])
    expect(readXp3File(open, readXp3(open)[0]!)).toEqual(script.data)
    expect(xp3Encrypted(open, readXp3(open))).toBe(false)
  })

  it('refuses what’s damaged or claims more than it holds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'himo-xp3-'))
    const odd = join(dir, 'odd.xp3')
    writeFileSync(odd, 'something else entirely, long enough')
    expect(() => readXp3(odd)).toThrow(/isn’t an .xp3/)
    writeFileSync(odd, Buffer.concat([Buffer.from('5850330d0a200a1a8b6701', 'hex'), u64(1 << 30), Buffer.alloc(64)]))
    expect(() => readXp3(odd)).toThrow(/cut short/)
    // An index that points to itself.
    writeFileSync(odd, Buffer.concat([Buffer.from('5850330d0a200a1a8b6701', 'hex'), u64(19), Buffer.from([0x80]), u64(0), u64(19)]))
    expect(() => readXp3(odd)).toThrow(/damaged/)
    const lies = xp3([{ name: 'a.bin', data: Buffer.alloc(100_000), pack: true, size: 10 }])
    expect(() => readXp3File(lies, readXp3(lies)[0]!)).toThrow(/damaged/)
  })
})

describe('a script’s text', () => {
  it('reads UTF-8, UTF-16 and Shift-JIS, and says when it isn’t text', () => {
    expect(textOf(Buffer.from('こんにちは'), 'a.ks')).toBe('こんにちは')
    expect(textOf(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('こんにちは', 'utf16le')]), 'a.tjs')).toBe('こんにちは')
    expect(textOf(Buffer.from('82b182f182c982bf82cd', 'hex'), 'a.ks')).toBe('こんにちは')
    expect(textOf(Buffer.from([1, 0, 2, 0]), 'a.ks')).toBeNull()
  })
})
