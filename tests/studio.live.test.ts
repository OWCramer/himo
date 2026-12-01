import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { paths } from '../src/main/store'

// The real Claude Code (HIMO_LIVE_AGENT=claude) or Codex (=codex), on the fake Skyrim.
const agent = process.env.HIMO_LIVE_AGENT as 'claude' | 'codex' | undefined

it.skipIf(!agent)('a real agent edits a fork through Himo', async () => {
  const steam = mkdtempSync(join(tmpdir(), 'himo-steam-'))
  paths.data = mkdtempSync(join(tmpdir(), 'himo-data-'))
  execFileSync(process.execPath, ['scripts/fake-steam.mjs', steam])
  process.env.HIMO_STEAM_ROOT = steam
  const games = await import('../src/main/games')
  const studio = await import('../src/main/studio/studio')
  await games.scan()
  const p = await studio.create('489830', 'Live test', agent!, 'a1b2c3d4')
  await studio.send(p.id, 'Use Himo’s list_mods tool to count the installed mods. Then create a file named note.txt in this folder containing just the word red. Reply in one short sentence.', ['e5f6a7b8'])
  const end = Date.now() + 240_000
  while (studio.project(p.id).running) {
    for (const i of studio.project(p.id).items) if (i.kind === 'approval' && i.status === 'waiting') studio.answer(p.id, i.id, true)
    if (Date.now() > end) throw new Error('Timed out')
    await new Promise((r) => setTimeout(r, 200))
  }
  const now = studio.project(p.id)
  if (process.env.HIMO_LIVE_OUT) (await import('node:fs')).writeFileSync(process.env.HIMO_LIVE_OUT, JSON.stringify(now.items.map((i) => ({ ...i, at: undefined, id: undefined })), null, 1))
  const file = join(games.folderOf('489830').modDir(p.modKey), 'note.txt')
  expect(existsSync(file) && readFileSync(file, 'utf8').trim().toLowerCase()).toBe('red')
  expect(now.sessionId).toBeTruthy()
  expect(now.items.some((i) => i.kind === 'changes')).toBe(true)
}, 300_000)
