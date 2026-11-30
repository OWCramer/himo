// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import type { BrowseQuery, BrowseResult, Game, ModDetail, ModSummary } from '@shared/types'
import { resolveHost } from '../download/downloader'
import { settings } from '../store'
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

const KINDS: Record<string, string> = {
  restoration: '18+ restoration', translation: 'Translation', fix: 'Fix', update: 'Update', voice: 'Voice patch', uncensor: 'Uncensor', other: 'Patch',
}

function summary(appId: number, p: Patch): ModSummary {
  const size = p.files.every((f) => f.size) ? p.files.reduce((s, f) => s + (f.size ?? 0), 0) : undefined
  return {
    source: 'shiori',
    id: p.id,
    name: p.name,
    author: p.by,
    summary: [KINDS[p.kind] ?? p.kind, p.languages?.join(', '), p.official ? 'Official' : undefined, size ? `${(size / 1e6).toFixed(0)} MB` : undefined].filter(Boolean).join(' · '),
    version: p.version,
    url: p.source.page || `${REPO}/blob/main/patches/${appId}.json`,
    adult: p.adult,
  }
}

async function patch(appId: number, id: string): Promise<Patch> {
  const p = (await patches(appId)).find((x) => x.id === id)
  if (!p) throw new SourceError('This patch is no longer in the Shiori list.')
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

export const shiori: ModSource = {
  id: 'shiori',

  async browse(game: Game, query: BrowseQuery): Promise<BrowseResult> {
    const list = await patches(game.appId)
    if (list.length === 0) return { items: [], hasMore: false, unavailable: 'The Shiori list has no patches for this game.' }
    const q = query.query?.trim().toLowerCase()
    const shown = settings().showAdult ? list : list.filter((p) => !p.adult)
    if (shown.length === 0) {
      return { items: [], hasMore: false, unavailable: `The Shiori list has ${list.length === 1 ? 'an 18+ patch' : `${list.length} 18+ patches`} for this game. Turn on 18+ content in Settings to see ${list.length === 1 ? 'it' : 'them'}.` }
    }
    return { items: shown.map((p) => summary(game.appId, p)).filter((s) => !q || s.name.toLowerCase().includes(q) || s.author.toLowerCase().includes(q)), hasMore: false }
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
      ...summary(game.appId, p),
      description: lines.join('\n\n'),
      descriptionFormat: 'markdown',
      images: [],
      files: [{ id: 'all', name: p.files.length > 1 ? `${p.files.length} parts` : (p.files[0]?.name ?? p.name), size: p.files.reduce((s, f) => s + (f.size ?? 0), 0) || undefined, version: p.version }],
      requirements: [],
    }
  },

  async resolve(game: Game, modId: string): Promise<ResolvedInstall> {
    const p = await patch(game.appId, modId)
    const blocked = p.files.find((f) => f.dlc !== undefined || f.price !== undefined || resolveHost(f.host, f.url) === 'page' && !(f.mirrors ?? []).some((m) => resolveHost(m.host, m.url) !== 'page'))
    if (blocked) {
      const url = blocked.dlc !== undefined ? `https://store.steampowered.com/app/${blocked.dlc}/` : blocked.url
      throw new NeedsBrowser(url, blocked.dlc !== undefined
        ? 'This patch is Steam DLC: install it from its store page.'
        : 'This patch downloads from a web page. Download it there, then use Install from File.', '')
    }
    const installer = p.files.some((f) => f.installer || f.url.toLowerCase().endsWith('.exe') || f.name?.toLowerCase().endsWith('.exe'))
    if (installer && process.platform !== 'win32') {
      throw new SourceError('This patch is a Windows installer, which Himo only runs on Windows for now.')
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
