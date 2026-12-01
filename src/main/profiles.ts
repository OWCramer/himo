// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomUUID } from 'node:crypto'
import type { Profile, Profiles } from '@shared/types'
import type { GameState } from './mods/staging'

/**
 * Profiles: several setups of one game's mods. A profile is which installed mods are on and in
 * what order; the mods are shared. The live state (each mod's enabled and priority) is always the
 * active profile's, so the rest of Himo needn't know profiles exist; switching saves the live
 * state into the active profile and applies the other one's.
 */
export const DEFAULT_PROFILE = 'default'

const snapshot = (state: GameState): Profile['mods'] => state.mods.map(({ key, enabled, priority }) => ({ key, enabled, priority }))

/** The game's profiles, with the active one up to date (one "Default" when none were made). */
export function currentProfiles(state: GameState): Profiles {
  const profiles = state.profiles ?? { active: DEFAULT_PROFILE, list: [{ id: DEFAULT_PROFILE, name: 'Default', mods: [] }] }
  return { ...profiles, list: profiles.list.map((p) => (p.id === profiles.active ? { ...p, mods: snapshot(state) } : p)) }
}

/** Makes `id` the active profile: its mods on, in its order; mods it doesn't list (installed
 *  since it was last used) off, below the rest. */
export function applyProfile(state: GameState, id: string): GameState {
  const profiles = currentProfiles(state)
  const target = profiles.list.find((p) => p.id === id)
  if (!target) throw new Error('That profile doesn’t exist any more.')
  const saved = new Map(target.mods.map((m) => [m.key, m]))
  const lowest = Math.min(0, ...target.mods.map((m) => m.priority))
  const mods = state.mods.map((m, i) => {
    const s = saved.get(m.key)
    return s ? { ...m, enabled: s.enabled, priority: s.priority } : { ...m, enabled: false, priority: lowest - 1 - i }
  })
  // Mods since uninstalled drop out of every profile.
  const keys = new Set(state.mods.map((m) => m.key))
  const list = profiles.list.map((p) => ({ ...p, mods: p.mods.filter((m) => keys.has(m.key)) }))
  return { ...state, mods, profiles: { active: id, list } }
}

export function addProfile(state: GameState, name: string, copyCurrent: boolean): { state: GameState; id: string } {
  const profiles = currentProfiles(state)
  const id = randomUUID().slice(0, 8)
  const mods = copyCurrent ? snapshot(state) : state.mods.map(({ key, priority }) => ({ key, enabled: false, priority }))
  return { state: { ...state, profiles: { ...profiles, list: [...profiles.list, { id, name: cleanName(name, profiles), mods }] } }, id }
}

export function renameProfile(state: GameState, id: string, name: string): GameState {
  const profiles = currentProfiles(state)
  if (!profiles.list.some((p) => p.id === id)) throw new Error('That profile doesn’t exist any more.')
  return { ...state, profiles: { ...profiles, list: profiles.list.map((p) => (p.id === id ? { ...p, name: cleanName(name, profiles, id) } : p)) } }
}

/** Removes a profile that isn't the active one (switch away first). */
export function removeProfile(state: GameState, id: string): GameState {
  const profiles = currentProfiles(state)
  if (profiles.list.length <= 1) throw new Error('A game always has one profile.')
  if (profiles.active === id) throw new Error('Switch to another profile first.')
  return { ...state, profiles: { ...profiles, list: profiles.list.filter((p) => p.id !== id) } }
}

function cleanName(name: string, profiles: Profiles, self?: string): string {
  const base = name.replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!base) throw new Error('Give the profile a name.')
  const taken = (n: string) => profiles.list.some((p) => p.id !== self && p.name.toLowerCase() === n.toLowerCase())
  if (!taken(base)) return base
  for (let i = 2; ; i++) if (!taken(`${base} ${i}`)) return `${base} ${i}`
}
