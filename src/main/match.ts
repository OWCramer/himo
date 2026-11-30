// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * Matching a Steam game's name to the name a mod site uses. Sites write the same game
 * differently ("NieR:Automata™" on Steam, "NieR: Automata" on Nexus; "NieR Replicant™
 * ver.1.22474487139..." and "NieR Replicant"), so names are compared as words, without
 * punctuation, trademark signs, or edition and version suffixes.
 */

/** Lowercase words: no ™/®/©, accents, or punctuation ("NieR:Automata™" → "nier automata"). */
export function words(name: string): string {
  return name
    .replace(/[™®©]/g, '') // Before NFKD, which spells ™ as "TM".
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const EDITION = /\b(game of the year|goty|definitive|special|anniversary|deluxe|enhanced|complete|ultimate|legendary|premium|directors cut|remastered|hd remaster|hd)( edition)?\b|\bedition\b/g

/** The name without edition and version words ("… Special Edition", "… ver.1.22"). */
export function baseName(name: string): string {
  return words(name)
    .replace(/\bver(sion)?\s*\d[\d\s]*$/, '')
    .replace(EDITION, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The words that make up a name, as one string: how close two names are once spacing goes. */
const compact = (s: string): string => s.replace(/ /g, '')

/**
 * How well a site's name matches a Steam game's, from 0 to 1.
 *   1     the same words ("NieR:Automata™" / "NieR: Automata")
 *   0.95  the same once editions and versions are dropped ("Skyrim Special Edition" / "Skyrim")
 *   ≤0.85 one name begins the other, or most of their words are shared (suggestions only:
 *         "Hollow Knight" begins "Hollow Knight: Silksong", which is a different game)
 */
export function score(steamName: string, siteName: string): number {
  const a = words(steamName)
  const b = words(siteName)
  if (!a || !b) return 0
  if (compact(a) === compact(b)) return 1
  const ba = baseName(steamName)
  const bb = baseName(siteName)
  if (ba && compact(ba) === compact(bb)) return 0.95
  const [short, long] = compact(ba).length <= compact(bb).length ? [compact(ba), compact(bb)] : [compact(bb), compact(ba)]
  const prefix = short.length >= 4 && long.startsWith(short) ? 0.6 + 0.25 * (short.length / long.length) : 0
  const ta = new Set(ba.split(' '))
  const tb = new Set(bb.split(' '))
  const shared = [...ta].filter((t) => tb.has(t)).length
  const dice = (2 * shared) / (ta.size + tb.size)
  return Math.max(prefix, dice * 0.85)
}

/** Above this, Himo links a game by itself; anything lower is only suggested. */
export const AUTO_LINK = 0.95

/** Names to search a site with, most specific first: the name, its main title, its first words. */
export function searchTerms(name: string): string[] {
  const plain = words(name)
  const main = words(name.split(/\s*[:–—]\s*|\s+-\s+/)[0] ?? name)
  const base = baseName(name)
  const firstTwo = plain.split(' ').slice(0, 2).join(' ')
  return [...new Set([plain, base, main, firstTwo].filter((t) => t.length >= 3))]
}

/** Ranks candidates by score against a game's name, best first, dropping poor ones. */
export function rank<T extends { name: string }>(steamName: string, candidates: T[], min = 0.35): Array<T & { score: number }> {
  return candidates
    .map((c) => ({ ...c, score: score(steamName, c.name) }))
    .filter((c) => c.score >= min)
    .sort((x, y) => y.score - x.score)
}

/**
 * Candidates for a picker: ranked against `target`, and any whose name contains the words
 * typed. Ties go to the one with more mods. Poor matches are dropped.
 */
export function pick<T extends { name: string; mods?: number }>(target: string, candidates: T[], limit = 8): Array<T & { score: number }> {
  const typed = words(target)
  return candidates
    .map((c) => ({ ...c, score: Math.max(score(target, c.name), typed.length >= 3 && words(c.name).includes(typed) ? 0.6 : 0) }))
    .filter((c) => c.score >= 0.35)
    .sort((x, y) => y.score - x.score || (y.mods ?? 0) - (x.mods ?? 0))
    .slice(0, limit)
}
