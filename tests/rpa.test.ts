import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
})
