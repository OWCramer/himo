// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { app } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '@shared/types'

const { autoUpdater } = electronUpdater

/**
 * Himo's own updates, from the GitHub releases electron-builder publishes. The Windows
 * installer and the Linux AppImage update in place. macOS only lets an app replace itself when
 * it's signed with a Developer ID, and the .deb belongs to the system's package manager, so
 * those copies only say an update exists and open the release page.
 */
const RELEASES = 'https://github.com/OWCramer/himo/releases/latest'
const manual = (process.platform === 'darwin' && import.meta.env.MAIN_VITE_MAC_SIGNED !== 'true') || (process.platform === 'linux' && !process.env.APPIMAGE)

let state: UpdateState = { status: 'idle', manual }
let publish: (s: UpdateState) => void = () => {}

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch }
  publish(state)
}

export function initUpdates(onChange: (s: UpdateState) => void): void {
  publish = onChange
  if (!app.isPackaged) return
  autoUpdater.autoDownload = !manual
  autoUpdater.autoInstallOnAppQuit = !manual
  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: undefined }))
  autoUpdater.on('update-not-available', () => set({ status: 'none' }))
  autoUpdater.on('update-available', (info) => set({ status: manual ? 'available' : 'downloading', version: info.version, url: RELEASES }))
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: p.percent / 100 }))
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version, progress: 1 }))
  autoUpdater.on('error', (e) => set({ status: 'error', error: e.message }))
  void check()
  // And every six hours for those who leave it open.
  setInterval(() => void check(), 6 * 3_600_000).unref()
}

export async function check(): Promise<UpdateState> {
  if (!app.isPackaged) return { status: 'none', manual }
  try { await autoUpdater.checkForUpdates() } catch (e) { set({ status: 'error', error: (e as Error).message }) }
  return state
}

/** Restarts into the downloaded update. */
export function installNow(): void {
  if (state.status === 'ready') autoUpdater.quitAndInstall(false, true)
}

export function updateState(): UpdateState { return state }
