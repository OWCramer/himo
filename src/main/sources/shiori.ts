// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary } from '@shared/types'
import { resolveHost } from '../download/downloader'
import { adultOk, settings } from '../store'
import { dlcState } from '../steam/library'
import { cached, getJson, SourceError } from './http'
import { NeedsBrowser, type ModSource, type ResolvedInstall } from './types'

/**
 * The Shiori patch list (github.com/OWCramer/shiori-patches): 18+ restorations, translations
 * and fixes for visual novels, by Steam app id. The same list Shiori and Shiori Patches read.
 */
const RAW = 'https://raw.githubusercontent.com/OWCramer/shiori-patches/main/'
const REPO = 'https://github.com/OWCramer/shiori-patches'
const SIX_HOURS = 6 * 3_600_000

interface PatchFile {
  host: string
  url: string
  name?: string
  size?: number
  sha256?: string
  installer?: boolean
  dlc?: number
  price?: string
  mirrors?: Array<{ host: string; url: string }>
}

export interface Patch {
  id: string
  name: string
  kind: string
  official?: boolean
  by: string
  source: { site: string; page: string }
  version?: string
  languages?: string[]
  adult?: boolean
  status?: string
  notes?: string
  install?: { into?: string; strip?: string }
  files: PatchFile[]
}

interface Listed { appid: number; title: string; patches: Patch[] }

export async function shioriIndex(): Promise<Record<string, { title: string; patches: number }>> {
  const index = await cached('shiori-index', SIX_HOURS, () => getJson<{ games: Record<string, { title: string; patches: number }> }>(RAW + 'index.json'))
  return index.games ?? {}
}

async function patches(appId: number): Promise<Patch[]> {
  const index = await shioriIndex()
  if (!index[String(appId)]) return []
  const game = await cached(`shiori-${appId}`, SIX_HOURS, () => getJson<Listed>(`${RAW}patches/${appId}.json`))
  return game.patches ?? []
}

/** A game's patches that are Steam DLC. */
export async function dlcPatches(appId: number): Promise<Array<{ dlc: number; adult: boolean }>> {
  return (await patches(appId)).flatMap((p) => { const dlc = p.files.find((f) => f.dlc)?.dlc; return dlc ? [{ dlc, adult: !!p.adult }] : [] })
}

const KINDS: Record<string, string> = {
  adult: '18+ patch', restoration: '18+ restoration', translation: 'Translation', fix: 'Fix', update: 'Update', voice: 'Voice patch', uncensor: 'Uncensor', other: 'Patch',
}

/** The Steam DLC a patch is, if it's one. */
function dlcOf(game: Game, p: Patch): ModSummary['dlc'] {
  const appId = p.files.find((f) => f.dlc)?.dlc
  return appId ? { appId, state: game.store === 'steam' ? dlcState(game.installPath, game.appId, appId) : undefined } : undefined
}

const storePage = (dlc: number): string => `https://store.steampowered.com/app/${dlc}/`

function summary(game: Game, p: Patch): ModSummary {
  const dlc = dlcOf(game, p)
  const size = p.files.every((f) => f.size) ? p.files.reduce((s, f) => s + (f.size ?? 0), 0) : undefined
  return {
    source: 'shiori',
    id: p.id,
    name: p.name,
    author: p.by,
    summary: [KINDS[p.kind] ?? p.kind, p.languages?.join(', '), p.official ? 'Official' : undefined, dlc ? 'Steam DLC' : undefined, size ? `${(size / 1e6).toFixed(0)} MB` : undefined].filter(Boolean).join(' · '),
    version: p.version,
    url: p.source.page || `${REPO}/blob/main/patches/${game.appId}.json`,
    adult: p.adult,
    dlc,
  }
}

async function patch(appId: number, id: string): Promise<Patch> {
  const p = (await patches(appId)).find((x) => x.id === id)
  if (!p) throw new SourceError('This patch was removed from the Shiori list.')
  return p
}

/** Identifies a patch's files: their hashes, or their links when not hashed. */
function fingerprint(p: Patch): string {
  return p.files.map((f) => f.sha256 ?? f.url).join(',').slice(0, 64)
}

/** A listed patch's fingerprint now (it changes when the list's files for it do). */
export async function shioriFileId(appId: number, id: string): Promise<string | undefined> {
  const p = (await patches(appId)).find((x) => x.id === id)
  return p ? fingerprint(p) : undefined
}

const isProgram = (f: { installer?: boolean; url: string; name?: string }): boolean => !!f.installer || /\.exe$/i.test(f.url) || /\.exe$/i.test(f.name ?? '')

/** The program a patch runs when installed, and where it comes from, for the user to agree to. */
function runsOf(p: Patch): string | undefined {
  const f = p.files.find(isProgram)
  if (!f) return undefined
  let host = f.host
  try { host = new URL(f.url).hostname.replace(/^www\./, '') } catch { /* keep the list's name */ }
  return `${f.name ?? f.url.split('/').pop()?.split('?')[0] ?? 'an installer'}, from ${host}`
}

export const shiori: ModSource = {
  id: 'shiori',

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    const list = await patches(game.appId)
    if (list.length === 0) return { items: [], hasMore: false, unavailable: 'No Shiori patches for this game.' }
    const q = query.query?.trim().toLowerCase()
    const shown = adultOk(query) ? list : list.filter((p) => !p.adult)
    if (shown.length === 0) {
      return { items: [], hasMore: false, unavailable: `${list.length === 1 ? 'One 18+ patch is' : `${list.length} 18+ patches are`} hidden. ${settings().showAdult ? 'Turn on 18+ above to see them.' : 'Turn on 18+ content in Settings.'}` }
    }
    return { items: shown.map((p) => summary(game, p)).filter((s) => !q || s.name.toLowerCase().includes(q) || s.author.toLowerCase().includes(q)), hasMore: false }
  },

  async detail(game: Game, modId: string): Promise<ModDetail> {
    const p = await patch(game.appId, modId)
    const lines = [
      p.notes,
      p.status && p.status !== 'ok' ? `**Status:** ${p.status}` : undefined,
      p.languages?.length ? `**Languages:** ${p.languages.join(', ')}` : undefined,
      `**From:** [${p.source.site || 'source'}](${p.source.page})`,
    ].filter(Boolean)
    return {
      ...summary(game, p),
      description: lines.join('\n\n'),
      descriptionFormat: 'markdown',
      images: [],
      files: [{ id: 'all', name: p.files.length > 1 ? `${p.files.length} parts` : (p.files[0]?.name ?? p.name), size: p.files.reduce((s, f) => s + (f.size ?? 0), 0) || undefined, version: p.version }],
      requirements: [],
      runs: runsOf(p),
    }
  },

  async resolve(game: Game, modId: string): Promise<ResolvedInstall> {
    const p = await patch(game.appId, modId)
    const blocked = p.files.find((f) => f.dlc || f.price !== undefined || resolveHost(f.host, f.url) === 'page' && !(f.mirrors ?? []).some((m) => resolveHost(m.host, m.url) !== 'page'))
    if (blocked) {
      if (dlcOf(game, p)?.state === 'installed') throw new SourceError('This patch is Steam DLC, and Steam has already installed it.')
      throw new NeedsBrowser(blocked.dlc ? storePage(blocked.dlc) : blocked.url, blocked.dlc
        ? 'This patch is Steam DLC. Get it from its store page.'
        : 'Download this patch from its page, then use From File.', '')
    }
    const installer = p.files.some((f) => f.installer || f.url.toLowerCase().endsWith('.exe') || f.name?.toLowerCase().endsWith('.exe'))
    if (installer && process.platform !== 'win32') {
      throw new SourceError('This patch is a Windows installer and only installs on Windows.')
    }
    // A program Himo runs has to be exactly the one the list was checked with.
    if (installer && p.files.some((f) => isProgram(f) && !/^[a-f0-9]{64}$/i.test(f.sha256 ?? ''))) {
      throw new SourceError('This patch runs an installer, and its entry in the Shiori list has no checksum to make sure it’s the right file, so Himo won’t run it. Get it from its page instead.')
    }
    return {
      sourceId: p.id,
      fileId: fingerprint(p),
      name: p.name,
      version: p.version,
      author: p.by,
      url: p.source.page,
      downloads: p.files.map((f) => ({ host: f.host, url: f.url, mirrors: f.mirrors, name: f.name, size: f.size, sha256: f.sha256 })),
      hints: { into: p.install?.into, strip: p.install?.strip },
      installer,
    }
  },
}
