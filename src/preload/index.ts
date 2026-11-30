// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { API_METHODS, type HimoApi, type HimoEvents } from '@shared/types'

/** The window's only way into the main process: the methods of HimoApi, and its events. */
const api = Object.fromEntries(API_METHODS.map((m) => [m, (...args: unknown[]) => ipcRenderer.invoke(m, ...args)])) as unknown as HimoApi

function on<K extends keyof HimoEvents>(event: K, listener: (payload: HimoEvents[K]) => void): () => void {
  const wrapped = (_e: IpcRendererEvent, payload: HimoEvents[K]): void => listener(payload)
  ipcRenderer.on(`event:${event}`, wrapped)
  return () => ipcRenderer.removeListener(`event:${event}`, wrapped)
}

contextBridge.exposeInMainWorld('himo', { ...api, on, platform: process.platform })
