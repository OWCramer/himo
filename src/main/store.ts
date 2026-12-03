// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { GameLinks, Settings } from '@shared/types'

/** The app's data folder (set from Electron's userData at start). */
export const paths = {
  data: '',
  /** The user's Documents folder (set at start), where games keep their settings. */
  documents: '',
  get settings() { return join(this.data, 'settings.json') },
  get secrets() { return join(this.data, 'secrets.json') },
  get cache() { return join(this.data, 'cache') },
  get log() { return join(this.data, 'error.log') },
}

/** A program that comes with Windows, by its full path (never one found in the current folder
 *  or on PATH under the same name). */
export function windowsProgram(name: string): string {
  return `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\${name}`
}

/** Set at start: whether this is an installed Himo rather than one run from its source. */
export const runtime = { packaged: false }

/**
 * Switches for tests and development: a stand-in Steam, a data folder, screenshots and a stand-in
 * agent (the packaged app's smoke test uses these), and a dev server's page. The last is ignored
 * by an installed Himo: it would load any page with Himo's API. The others only point Himo at
 * other files or programs, which whoever can set them could run anyway.
 */
const DEV_ONLY = new Set(['ELECTRON_RENDERER_URL'])
export function devEnv(name: string): string | undefined {
  return runtime.packaged && DEV_ONLY.has(name) ? undefined : process.env[name]
}

/** Whether adult mods may show in this listing: allowed in Settings, and not switched off in Browse. */
export function adultOk(query?: { adult?: boolean }): boolean {
  return settings().showAdult && query?.adult !== false
}

/** Whether Himo may use this mod site: the user answered the first-start question and left it on. */
export function sourceOn(source: string): boolean {
  const s = settings()
  if (!s.onboarded) return false
  return (s.sources as Record<string, boolean | undefined>)[source] !== false
}

export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return fallback }
}

/** Writes through a temporary file, so a crash never leaves half a file. */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(value, null, 2))
  renameSync(file + '.tmp', file)
}

const DEFAULTS: Settings = { theme: 'system', showAdult: false, autoDeploy: true, handleNxm: true, updateChannel: 'release', studioAsk: true, links: {}, modRoots: {}, customGames: [], sources: { nexus: true, thunderstore: true, gamebanana: true, shiori: true }, onboarded: false }

let current: Settings | null = null

export function settings(): Settings {
  current ??= { ...DEFAULTS, ...readJson<Partial<Settings>>(paths.settings, {}) }
  return current
}

export function updateSettings(patch: Partial<Settings>): Settings {
  current = { ...settings(), ...patch }
  writeJson(paths.settings, current)
  return current
}

export function setGameLinks(gameId: string, links: GameLinks): void {
  updateSettings({ links: { ...settings().links, [gameId]: links } })
}

/** Encrypts and decrypts with the OS's keychain (DPAPI, Keychain, libsecret). Set from main. */
export interface Cipher {
  available(): boolean
  encrypt(text: string): string
  decrypt(data: string): string
}

let cipher: Cipher | null = null
export function useCipher(c: Cipher): void { cipher = c }

/** API keys and the account session. Never synced and never sent anywhere but their own site. */
export const secrets = {
  get(name: string): string | undefined {
    const stored = readJson<Record<string, string>>(paths.secrets, {})[name]
    if (stored === undefined) return undefined
    try { return cipher?.available() ? cipher.decrypt(stored) : undefined } catch { return undefined }
  },
  set(name: string, value: string | null): void {
    const all = readJson<Record<string, string>>(paths.secrets, {})
    if (value === null) delete all[name]
    else {
      if (!cipher?.available()) throw new Error('No system keychain is available to store keys.')
      all[name] = cipher.encrypt(value)
    }
    writeJson(paths.secrets, all)
  },
}
