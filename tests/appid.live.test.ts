import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { paths } from '../src/main/store'
import { steamAppIdFor } from '../src/main/launchers/steamMatch'
it.skipIf(process.env.HIMO_LIVE !== '1')('finds the Steam copy of a game from another launcher', async () => {
  paths.data = mkdtempSync(join(tmpdir(), 'himo-live-'))
  expect(await steamAppIdFor('Hades')).toBe(1145360) // not Hades II
  expect(await steamAppIdFor('Cyberpunk 2077')).toBe(1091500)
  expect(await steamAppIdFor('Alan Wake 2')).toBe(0) // not on Steam
}, 60_000)
