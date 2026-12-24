// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { USER_AGENT } from '../download/downloader'
import { paths, readJson, writeJson } from '../store'

export class SourceError extends Error {
  constructor(message: string, readonly status?: number, readonly detail?: string) { super(message) }
}

export async function getJson<T>(url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(init.headers as Record<string, string>) },
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    throw new SourceError(`Couldn't reach ${new URL(url).hostname}: ${(e as Error).message}`)
  }
  if (!response.ok) {
    let detail = ''
    try { const said = (await response.json()) as { message?: string; detail?: string }; detail = said.message ?? said.detail ?? '' } catch { /* not JSON */ }
    if (response.status === 429) {
      const wait = Number(response.headers.get('retry-after'))
      throw new SourceError(`${new URL(url).hostname} is limiting how often it can be asked. Try again in ${wait > 0 ? `${Math.ceil(wait)} seconds` : 'a few minutes'}.`, 429)
    }
    throw new SourceError(`${new URL(url).hostname} answered ${response.status}${detail ? `: ${detail}` : ''}`, response.status, detail)
  }
  return (await response.json()) as T
}

/** A JSON value kept on disk for `maxAgeMs`; the stale copy is used when the site is down. */
export async function cached<T>(name: string, maxAgeMs: number, fetcher: () => Promise<T>): Promise<T> {
  const file = join(paths.cache, `${name}.json`)
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < maxAgeMs) return readJson<T>(file, undefined as T)
  try {
    const value = await fetcher()
    writeJson(file, value)
    return value
  } catch (e) {
    if (existsSync(file)) return readJson<T>(file, undefined as T)
    throw e
  }
}
