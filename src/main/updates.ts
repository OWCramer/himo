// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '@shared/types'
import { paths, settings } from './store'

const { autoUpdater } = electronUpdater

/**
 * Himo's own updates, from the GitHub releases electron-builder publishes. The Windows
 * installer and the Linux AppImage update in place. macOS only lets an app replace itself when
 * it's signed with a Developer ID, and the .deb belongs to the system's package manager, so
 * those copies only say an update exists and open the release page.
 *
 * Two channels. Release follows GitHub's latest release. Dev follows main: every push there
 * publishes a pre-release versioned <next patch>-beta.<run>, newer than the last release and
 * older than the next, so dev users get each change and then the release it ships in. Moving
 * from dev back to release never downgrades: the next release is newer than any dev build.
 */
const RELEASE_PAGE = (version?: string): string => `https://github.com/OWCramer/himo/releases/${version ? `tag/v${version}` : 'latest'}`
const manual = (process.platform === 'darwin' && import.meta.env.MAIN_VITE_MAC_SIGNED !== 'true') || (process.platform === 'linux' && !process.env.APPIMAGE)

let state: UpdateState = { status: 'idle', manual, channel: 'release' }

/** Points the updater at the channel in Settings. */
function applyChannel(): void {
  const dev = settings().updateChannel === 'dev'
  autoUpdater.allowPrerelease = dev
  // 'latest' rather than null: electron-updater won't clear a channel once one is set.
  autoUpdater.channel = dev ? 'beta' : 'latest'
  // Setting a channel turns on downgrades; never go back to an older build (a release can
  // reach GitHub just after the dev build of the same change, which is numbered higher).
  autoUpdater.allowDowngrade = false
  state = { ...state, channel: dev ? 'dev' : 'release' }
}

/** Switches channel and looks for an update on it. */
export async function changeChannel(): Promise<UpdateState> {
  applyChannel()
  set({ status: 'idle', version: undefined, progress: undefined, error: undefined })
  return check()
}
let publish: (s: UpdateState) => void = () => {}

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch }
  publish(state)
}

/** What the updater did, for when an update doesn't go through (kept small). */
const updaterLog = (): string => join(paths.data, 'updater.log')
function note(level: string, message: unknown): void {
  try {
    if (existsSync(updaterLog()) && statSync(updaterLog()).size > 512_000) rmSync(updaterLog())
    appendFileSync(updaterLog(), `${new Date().toISOString()} ${level} ${String(message)}\n`)
  } catch { /* nowhere to write */ }
}

/** Set just before restarting to install: if Himo opens again on the old version, the installer didn't run. */
const installingFile = (): string => join(paths.data, 'installing-update.json')

export function initUpdates(onChange: (s: UpdateState) => void): void {
  publish = onChange
  applyChannel()
  if (!app.isPackaged) return
  autoUpdater.logger = { info: (m: unknown) => note('info', m), warn: (m: unknown) => note('warn', m), error: (m: unknown) => note('error', m), debug: () => {} }
  try {
    const tried = JSON.parse(readFileSync(installingFile(), 'utf8')) as { version: string }
    rmSync(installingFile(), { force: true })
    if (tried.version !== app.getVersion()) {
      note('error', `Restarted to install ${tried.version}, but this is still ${app.getVersion()}: the installer didn't run.`)
      state = { ...state, installFailed: tried.version, url: RELEASE_PAGE(tried.version) }
    }
  } catch { /* no update was being installed */ }
  autoUpdater.autoDownload = !manual
  autoUpdater.autoInstallOnAppQuit = !manual
  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }))
  autoUpdater.on('update-not-available', () => set({ status: 'none' }))
  autoUpdater.on('update-available', (info) => set({ status: manual ? 'available' : 'downloading', version: info.version, url: RELEASE_PAGE(info.version) }))
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: p.percent / 100 }))
  autoUpdater.on('update-downloaded', (info) => {
    set({ status: 'ready', version: info.version, progress: 1 })
    // Installing on quit would fail the same way; the banner offers the download instead.
    if (state.installFailed === info.version) autoUpdater.autoInstallOnAppQuit = false
  })
  autoUpdater.on('error', (e) => set({ status: 'error', error: friendly(e) }))
  void check()
  // And every six hours for those who leave it open.
  setInterval(() => void check(), 6 * 3_600_000).unref()
}

export async function check(): Promise<UpdateState> {
  if (!app.isPackaged) return { ...state, status: 'none' }
  try { await autoUpdater.checkForUpdates() } catch (e) { set({ status: 'error', error: friendly(e as Error) }) }
  return state
}

/** A line for Settings, not electron-updater's whole message (which carries HTTP headers and a stack). */
function friendly(e: Error & { code?: string }): string {
  const text = e.message ?? String(e)
  if (e.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || /Cannot find .*\.yml/.test(text)) return 'The newest build is still being published. Try again in a few minutes.'
  if (e.code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS') return 'No builds are published on this channel yet.'
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|ERR_INTERNET|net::/i.test(text)) return 'Couldn’t reach GitHub. Check the connection and try again.'
  if (/\b(403|429)\b/.test(text)) return 'GitHub is limiting requests right now. Try again later.'
  const line = text.split('\n')[0]!.replace(/\s*HttpError:.*/, '')
  return line.length > 160 ? `${line.slice(0, 157)}…` : line
}

/** Restarts into the downloaded update. */
export function installNow(): void {
  if (state.status !== 'ready') return
  try { writeFileSync(installingFile(), JSON.stringify({ version: state.version })) } catch { /* only for the message */ }
  autoUpdater.quitAndInstall(false, true)
}

export function updateState(): UpdateState { return state }
