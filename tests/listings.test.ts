import { describe, expect, it, vi } from 'vitest'
import { filesVersion } from '../src/renderer/src/lib/assets'

const said = vi.hoisted(() => ({ stdout: '' }))
vi.mock('../src/main/studio/devtools', async (original) => ({
  ...(await original<object>()),
  // As the real ones: runDevTool keeps the end of what a tool said, runDevToolOutput all of it.
  runDevTool: () => Promise.resolve(said.stdout.slice(-6000)),
  runDevToolOutput: () => Promise.resolve({ stdout: said.stdout, stderr: '' }),
}))

describe('listing big archives', () => {
  it('lists every file of a .pak, .utoc or .archive, not just the last ones', async () => {
    const { listUnreal } = await import('../src/main/inspect')
    const { listRed } = await import('../src/main/redengine')
    const paths = Array.from({ length: 500 }, (_, n) => `base/characters/garment/a_long_folder_name/file_${n}.mesh`)
    said.stdout = paths.join('\n')
    expect((await listUnreal('/mod/a.pak')).entries).toEqual(paths)
    expect((await listUnreal('/mod/a.utoc')).entries).toEqual(paths)
    expect((await listRed('/mod/a.archive')).entries).toEqual(paths)
  })
})

describe('a mod’s files as they are now', () => {
  it('has a new version after any change, though there are as many files', () => {
    const files = [{ path: 'a.pak', size: 10, changed: 1 }, { path: 'b.txt', size: 5, changed: 1 }]
    const before = filesVersion(files)
    expect(filesVersion(files.map((f) => ({ ...f })))).toBe(before)
    expect(filesVersion([{ ...files[0]!, changed: 2 }, files[1]!])).not.toBe(before)
    expect(filesVersion([{ ...files[0]!, size: 11 }, files[1]!])).not.toBe(before)
    expect(filesVersion([{ ...files[0]!, path: 'c.pak' }, files[1]!])).not.toBe(before)
  })
})
