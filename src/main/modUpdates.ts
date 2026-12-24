// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { InstalledMod, ModUpdate } from '@shared/types'
import { folderOf, games, toGame } from './games'
import { getJson } from './sources/http'
import { nexusModVersions } from './sources/nexus'
import { shioriFileId } from './sources/shiori'
import { partKey } from './sources/types'
import { sourceOn } from './store'

/**
 * Newer versions of installed mods. Nexus and GameBanana answer for many mods in one request;
 * Thunderstore and GitHub one at a time. A mod counts as updated when:
 *   Nexus          the mod's version is newer than the installed file's
 *   GameBanana     its newest file isn't the installed one
 *   Thunderstore   its latest version isn't the installed one
 *   Shiori         the patch's files changed
 *   GitHub link    the latest release is newer than the installed one
 * Found updates are kept by installed mod with the version they were found against, so
 * they disappear once that mod is updated.
 */
const found = new Map<string, { from: string | undefined; update: ModUpdate }>()
const norm = (v: string | undefined): string => (v ?? '').trim().replace(/^v(?=\d)/i, '').toLowerCase()

/**
 * Whether `latest` is a newer version than `installed`. Versions made of numbers compare as
 * numbers (1.10 > 1.9, 1 = 1.0, and 1 is older than 1.3: authors often leave a mod page's
 * version behind its files). Anything else counts as newer when it differs.
 */
export function isNewer(latest: string | undefined, installed: string | undefined): boolean {
  const a = norm(latest)
  const b = norm(installed)
  if (!a || a === b) return false
  const nums = (v: string): number[] | null => (/^\d+(\.\d+)*[a-z]?$/.test(v) ? v.replace(/[a-z]$/, '').split('.').map(Number) : null)
  const x = nums(a)
  const y = nums(b)
  if (!x || !y) return true
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0
  }
  // Same numbers: a letter after them (1.2b) is newer than none.
  return (/[a-z]$/.exec(a)?.[0] ?? '') > (/[a-z]$/.exec(b)?.[0] ?? '')
}

/** Updates for a game's mods, by mod key. */
export function updatesFor(gameId: string, mods: InstalledMod[]): Record<string, ModUpdate> {
  const out: Record<string, ModUpdate> = {}
  for (const m of mods) {
    const hit = found.get(`${gameId}|${m.key}`)
    if (hit && hit.from === (m.fileId ?? m.version)) out[m.key] = hit.update
  }
  return out
}

/** Looks for updates to the mods of the given games (all modded games by default). Returns how many it found. */
export async function checkUpdates(gameIds?: string[]): Promise<number> {
  // Mods from a site the user turned off aren't asked about.
  const targets = (gameIds ?? games().filter((g) => g.mods > 0).map((g) => g.id)).map((gid) => ({ gid, mods: folderOf(gid).load().mods.filter((m) => m.source === 'local' || m.source === 'fork' || m.source === 'link' || sourceOn(m.source)) }))
  for (const { gid, mods } of targets) for (const m of mods) found.delete(`${gid}|${m.key}`)
  const mark = (gid: string, m: InstalledMod, update: ModUpdate): void => { found.set(`${gid}|${m.key}`, { from: m.fileId ?? m.version, update }) }
  await Promise.all([nexusPass(targets, mark), gamebananaPass(targets, mark), onePass(targets, mark)])
  return targets.reduce((n, t) => n + Object.keys(updatesFor(t.gid, t.mods)).length, 0)
}

type Target = { gid: string; mods: InstalledMod[] }
type Mark = (gid: string, m: InstalledMod, update: ModUpdate) => void

async function nexusPass(targets: Target[], mark: Mark): Promise<void> {
  const wanted = targets.flatMap(({ gid, mods }) => {
    const domain = toGame(gid).links.nexus
    return domain ? mods.filter((m) => m.source === 'nexus' && m.version).map((m) => ({ gid, m, domain })) : []
  })
  for (let i = 0; i < wanted.length; i += 50) {
    const chunk = wanted.slice(i, i + 50)
    const versions = await nexusModVersions(chunk.map((w) => ({ domain: w.domain, modId: w.m.sourceId }))).catch(() => new Map<string, string>())
    for (const w of chunk) {
      const latest = versions.get(`${w.domain}:${w.m.sourceId}`)
      if (latest && isNewer(latest, w.m.version)) mark(w.gid, w.m, { version: latest })
    }
  }
}

interface GbMulti { _idRow: number; _sVersion?: string; _aFiles?: Array<{ _idRow: number; _sFile?: string; _tsDateAdded?: number }> }

async function gamebananaPass(targets: Target[], mark: Mark): Promise<void> {
  const wanted = targets.flatMap(({ gid, mods }) => mods.filter((m) => m.source === 'gamebanana' && m.fileId).map((m) => ({ gid, m })))
  for (let i = 0; i < wanted.length; i += 50) {
    const chunk = wanted.slice(i, i + 50)
    const ids = [...new Set(chunk.map((w) => w.m.sourceId))].join(',')
    const rows = await getJson<GbMulti[]>(`https://gamebanana.com/apiv11/Mod/Multi?_csvRowIds=${ids}&_csvProperties=_idRow,_sVersion,_aFiles`).catch(() => [])
    for (const w of chunk) {
      const row = rows.find((r) => String(r._idRow) === w.m.sourceId)
      // The newest copy of the file the user has, not a newer file beside it.
      const all = row?._aFiles ?? []
      const own = all.find((f) => String(f._idRow) === w.m.fileId)?._sFile
      const key = w.m.part ?? w.m.file ?? (own && partKey(own))
      const files = key ? all.filter((f) => partKey(f._sFile ?? '') === key) : all.slice(0, 1)
      const newest = [...files].sort((a, b) => (b._tsDateAdded ?? 0) - (a._tsDateAdded ?? 0))[0]
      if (newest && String(newest._idRow) !== w.m.fileId) mark(w.gid, w.m, { version: row?._sVersion || undefined })
    }
  }
}

/** Thunderstore, Shiori and GitHub links, a few at a time. */
async function onePass(targets: Target[], mark: Mark): Promise<void> {
  const jobs = targets.flatMap(({ gid, mods }) => mods.map((m) => async () => {
    if (m.source === 'thunderstore') {
      const [ns, name] = [m.sourceId.slice(0, m.sourceId.indexOf('-')), m.sourceId.slice(m.sourceId.indexOf('-') + 1)]
      const p = await getJson<{ latest: { version_number: string } }>(`https://thunderstore.io/api/experimental/package/${ns}/${name}/`)
      if (m.fileId && p.latest.version_number !== m.fileId) mark(gid, m, { version: p.latest.version_number })
    } else if (m.source === 'shiori') {
      const latest = await shioriFileId(toGame(gid).appId, m.sourceId)
      if (latest && m.fileId && latest !== m.fileId) mark(gid, m, {})
    } else if (m.source === 'link') {
      const repo = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(m.sourceId)
      if (!repo) return
      const r = await getJson<{ tag_name: string }>(`https://api.github.com/repos/${repo[1]}/${repo[2]}/releases/latest`)
      if (m.version && isNewer(r.tag_name, m.version)) mark(gid, m, { version: r.tag_name.replace(/^v(?=\d)/, '') })
    }
  }))
  for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((j) => j().catch(() => {})))
}
