import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { extractRpa, readRpa, readRpaFile, unpickle } from '../src/main/rpa'

// Made with Python's own pickle by scripts/make-rpa-fixtures.py: Ren'Py 6 (RPA-2.0), 7 (RPA-3.0,
// pickle protocol 2), 8 (RPA-3.0, protocol 5) and RPA-3.2.
const FIXTURES = ['renpy6.rpa', 'renpy7.rpa', 'renpy8.rpa', 'renpy32.rpa'].map((f) => join('tests', 'fixtures', f))

describe('Ren’Py archives', () => {
  it.each(FIXTURES)('reads %s', (file) => {
    const entries = readRpa(file)
    expect(entries.map((e) => e.path)).toEqual(['../escape.txt', 'images/bg room.png', 'script.rpy'])
    const script = entries.find((e) => e.path === 'script.rpy')!
    expect(readRpaFile(file, script).toString()).toBe('label start:\n    "Hello."\n')
    const png = readRpaFile(file, entries.find((e) => e.path === 'images/bg room.png')!)
    expect(png.subarray(0, 4).toString('hex')).toBe('89504e47')
    expect(png.length).toBe(70)
  })

  it('unpacks inside the folder only, and filters', () => {
    const out = mkdtempSync(join(tmpdir(), 'himo-rpa-'))
    const done = extractRpa(FIXTURES[2]!, join(out, 'x'))
    expect(done).toEqual(['images/bg room.png', 'script.rpy'])
    expect(readFileSync(join(out, 'x', 'script.rpy'), 'utf8')).toContain('label start')
    expect(existsSync(join(out, 'escape.txt'))).toBe(false)
    expect(extractRpa(FIXTURES[2]!, join(out, 'y'), '.RPY')).toEqual(['script.rpy'])
  })

  it('refuses what isn’t an archive index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'himo-rpa-'))
    writeFileSync(join(dir, 'odd.rpa'), 'ALT-1.0 0000000000000020 00000000\n' + 'x'.repeat(40))
    expect(() => readRpa(join(dir, 'odd.rpa'))).toThrow(/made its own/)
    // A pickle that would build an object (os.system): never run.
    expect(() => unpickle(Buffer.from('cos\nsystem\n(S\'echo hi\'\ntR.', 'latin1'))).toThrow(/doesn’t read/)
  })

  it('won’t write out lists inside lists (a few bytes that would take forever), or hand out big pieces over and over', () => {
    // [] in the memo, then sixty times: a list holding the last one twice.
    const nested = Buffer.concat([Buffer.from([0x5d, 0x71, 0]), ...Array.from({ length: 60 }, (_, n) => Buffer.from([0x5d, 0x71, n + 1, 0x28, 0x68, n, 0x68, n, 0x65]))])
    const index = (pickle: Buffer): string => {
      const file = join(mkdtempSync(join(tmpdir(), 'himo-rpa-')), 'x.rpa')
      writeFileSync(file, Buffer.concat([Buffer.from('RPA-3.0 0000000000000040 00000000\n'.padEnd(64, ' ')), deflateSync(pickle)]))
      return file
    }
    // As a key: { nested: 1 }.
    expect(() => readRpa(index(Buffer.concat([nested, Buffer.from([0x71, 100, 0x7d, 0x68, 100, 0x4b, 1, 0x73, 0x2e])])))).toThrow(/isn’t one Himo knows/)
    // As an offset: { 'a': [(nested, 1)] } is left out.
    const entry = (offset: Buffer, prefix: Buffer): Buffer => Buffer.concat([Buffer.from([0x7d, 0x8c, 1, 0x61, 0x5d]), offset, Buffer.from([0x4b, 1]), prefix, Buffer.from([0x87, 0x61, 0x73, 0x2e])])
    expect(readRpa(index(Buffer.concat([nested, entry(Buffer.from([0x68, 60]), Buffer.from([0x43, 0]))])))).toEqual([])
    // A start of a file far longer than Ren'Py keeps.
    const big = Buffer.concat([Buffer.from([0x42, 0, 0, 1, 0]), Buffer.alloc(1 << 16)])
    expect(() => readRpa(index(entry(Buffer.from([0x4b, 5]), big)))).toThrow(/damaged/)
  })
})
