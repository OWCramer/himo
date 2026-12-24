// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { InstalledMod, ModUpdate } from '@shared/types'
import { folderOf, games, nameMods, toGame } from './games'
import { othersOf } from './mods/same'
import { newestOf, type PageFile } from './sources/files'
import { gbFile } from './sources/gamebanana'
import { getJson } from './sources/http'
import { nexusPages } from './sources/nexus'
import { shioriFileId } from './sources/shiori'
import { sourceOn } from './store'

/**
 * Newer versions of installed mods. Nexus and GameBanana answer for many mods in one request;
 * Thunderstore and GitHub one at a time. A mod counts as updated when:
 *   Nexus          the author uploaded a newer version of the installed file (another file on the
 *                  same page isn't one, nor is a new version number for the page as a whole)
 *   GameBanana     the same: a newer upload of the installed file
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

/** Marks each file of the pages that has a newer version, and keeps the names the site has for them. */
function check(targets: Array<{ gid: string; m: InstalledMod }>, pageOf: (gid: string, m: InstalledMod) => { name?: string; files: Array<PageFile & { version?: string }> } | undefined, mark: Mark): void {
  const names = new Map<string, Map<string, { modName?: string; fileName?: string }>>()
  for (const { gid, m } of targets) {
    const page = pageOf(gid, m)
    if (!page) continue
    const fileName = page.files.find((f) => f.id === m.fileId)?.name
    if ((page.name && !m.modName) || (fileName && !m.fileName)) names.set(gid, (names.get(gid) ?? new Map()).set(m.key, { modName: page.name, fileName }))
    // The newest of the file the user has, never another file of the same mod.
    const newest = newestOf(page.files, { ...m, from: m.fileId, others: othersOf(targets.filter((t) => t.gid === gid).map((t) => t.m), m) })
    if (newest && newest.id !== m.fileId) mark(gid, m, { version: newest.version || undefined, fileId: newest.id })
  }
  for (const [gid, of] of names) void nameMods(gid, of).catch(() => {})
}

async function nexusPass(targets: Target[], mark: Mark): Promise<void> {
  for (const { gid, mods } of targets) {
    const domain = toGame(gid).links.nexus
    const mine = mods.filter((m) => m.source === 'nexus' && m.fileId)
    const ids = [...new Set(mine.map((m) => m.sourceId))]
    if (!domain) continue
    for (let i = 0; i < ids.length; i += 15) {
      const chunk = ids.slice(i, i + 15)
      // One Nexus can't answer for mustn't hide the rest: then each is asked about by itself.
      const pages = await nexusPages(domain, chunk).catch(async () => {
        const each = new Map<string, Page>()
        for (const id of chunk) for (const [k, v] of await nexusPages(domain, [id]).catch(() => new Map<string, Page>())) each.set(k, v)
        return each
      })
      check(mine.filter((m) => chunk.includes(m.sourceId)).map((m) => ({ gid, m })), (_g, m) => { const p = pages.get(m.sourceId); return p?.files.length ? p : undefined }, mark)
    }
  }
}
type Page = { name?: string; files: Array<PageFile & { version?: string }> }

interface GbMulti { _idRow: number; _sName?: string; _sVersion?: string; _aFiles?: Array<{ _idRow: number; _sFile?: string; _tsDateAdded?: number }> }

async function gamebananaPass(targets: Target[], mark: Mark): Promise<void> {
  const wanted = targets.flatMap(({ gid, mods }) => mods.filter((m) => m.source === 'gamebanana' && m.fileId).map((m) => ({ gid, m })))
  for (let i = 0; i < wanted.length; i += 50) {
    const chunk = wanted.slice(i, i + 50)
    const ids = [...new Set(chunk.map((w) => w.m.sourceId))].join(',')
    const rows = await getJson<GbMulti[]>(`https://gamebanana.com/apiv11/Mod/Multi?_csvRowIds=${ids}&_csvProperties=_idRow,_sName,_sVersion,_aFiles`).catch(() => [])
    check(chunk, (_g, m) => {
      const row = rows.find((r) => String(r._idRow) === m.sourceId)
      return row?._aFiles?.length ? { name: row._sName, files: row._aFiles.map((f) => ({ ...gbFile(f), version: row._sVersion })) } : undefined
    }, mark)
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
