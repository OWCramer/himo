// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { cbcDecrypt, base64Url, ctrDecipher, fileMac, parseMegaLink, splitKey } from './mega'

export class DownloadError extends Error {}

export interface DownloadResult {
  file: string
  /** The name the server (or the link) gives the file. */
  name: string
  size: number
}

export type Progress = (written: number, total: number) => void

export const USER_AGENT = 'Himo/0.1 (+https://github.com/OWCramer/himo)'
const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

/** How a link downloads: a plain file, Google Drive, MEGA or WeTransfer; `page` opens in the browser. */
export type Host = 'direct' | 'gdrive' | 'mega' | 'wetransfer' | 'page'

const FILE_EXTENSIONS = ['.zip', '.7z', '.rar', '.exe', '.rpa', '.xp3', '.arc', '.001', '.pak']

/** The host a link really downloads through, whatever a list calls it. */
export function resolveHost(host: string, url: string): Host {
  if (host === 'direct' || host === 'gdrive' || host === 'mega' || host === 'wetransfer') return host
  let uri: URL
  try { uri = new URL(url) } catch { return 'page' }
  const domain = uri.hostname.toLowerCase()
  if (dropboxFile(url)) return 'direct'
  if (parseMegaLink(url)) return 'mega'
  if (domain === 'drive.google.com' && /\/file\/d\/[\w-]+/.test(uri.pathname)) return 'gdrive'
  if (domain === 'wetransfer.com' || domain === 'we.tl' || domain.endsWith('.wetransfer.com')) return 'wetransfer'
  if (FILE_EXTENSIONS.some((e) => uri.pathname.toLowerCase().endsWith(e))) return 'direct'
  return 'page'
}

/** A Dropbox share link as the link that answers with the file (dl=1). */
export function dropboxFile(url: string): string | null {
  let uri: URL
  try { uri = new URL(url) } catch { return null }
  const host = uri.hostname.toLowerCase()
  if (host.endsWith('dropboxusercontent.com')) return url
  if (!(host === 'dropbox.com' || host.endsWith('.dropbox.com'))) return null
  if (!(uri.pathname.startsWith('/s/') || uri.pathname.startsWith('/scl/fi/'))) return null
  uri.searchParams.delete('raw')
  uri.searchParams.set('dl', '1')
  return uri.toString()
}

export function safeFileName(name: string | null | undefined): string | null {
  if (!name?.trim()) return null
  let last = name.replaceAll('\\', '/').split('/').pop()!.replaceAll('\0', '').trim()
  last = last.replace(/[<>:"|?*\x00-\x1f]/g, '_')
  return last === '' || last === '.' || last === '..' ? null : last
}

export async function hashFile(path: string, algorithm: 'sha256' | 'sha512' | 'md5' = 'sha256'): Promise<string> {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Downloads `url` to `destination`, resuming a partial file there. */
export function download(host: Host, url: string, destination: string, progress: Progress, signal: AbortSignal, headers: Record<string, string> = {}): Promise<DownloadResult> {
  switch (host) {
    case 'direct': {
      const link = dropboxFile(url) ?? url
      return fetchFile(link, destination, lastSegment(link), progress, signal, { headers })
    }
    case 'gdrive': return drive(url, destination, progress, signal)
    case 'mega': return mega(url, destination, progress, signal)
    case 'wetransfer': return weTransfer(url, destination, progress, signal)
    default: throw new DownloadError("This link opens a web page, so it can't be downloaded here.")
  }
}

function lastSegment(url: string): string {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || 'download') } catch { return 'download' }
}

interface FetchOptions {
  headers?: Record<string, string>
  decrypt?: (offset: number) => (chunk: Buffer) => Buffer
  size?: number
}

async function fetchFile(url: string, destination: string, name: string, progress: Progress, signal: AbortSignal, options: FetchOptions = {}): Promise<DownloadResult> {
  mkdirSync(dirname(destination), { recursive: true })
  let existing = existsSync(destination) ? statSync(destination).size : 0
  const headers: Record<string, string> = { 'User-Agent': BROWSER_AGENT, ...options.headers }
  if (existing > 0) headers.Range = `bytes=${existing}-`
  let response: Response
  try { response = await fetch(url, { headers, signal, redirect: 'follow' }) } catch (e) {
    if (signal.aborted) throw e
    throw new DownloadError(`Couldn't connect: ${(e as Error).message}`)
  }
  if (response.status === 416) return result(destination, name)
  if (response.status === 404 || response.status === 410) throw new DownloadError(`The file is no longer there (HTTP ${response.status}).`)
  if (!response.ok || !response.body) throw new DownloadError(`The server returned an error (${response.status}).`)
  if (response.status === 200 && existing > 0) existing = 0 // The server ignored the Range.
  if (response.headers.get('content-type')?.startsWith('text/html')) throw new DownloadError('The link opened a web page instead of the file.')
  const length = Number(response.headers.get('content-length') ?? 0)
  const expected = options.size || (length ? existing + length : 0)
  const served = safeFileName(contentDispositionName(response.headers.get('content-disposition')))
  const transform = options.decrypt?.(existing)
  const output = createWriteStream(destination, { flags: existing > 0 ? 'r+' : 'w', start: existing })
  // A disk that's full, or a file that can't be made: without this the write below would wait forever.
  let failed: Error | undefined
  output.on('error', (e) => { failed ??= e })
  const room = (): Promise<void> => new Promise((resolve) => {
    const done = (): void => { output.off('drain', done); output.off('close', done); resolve() }
    output.on('drain', done)
    output.on('close', done)
  })
  let written = existing
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const data = transform ? transform(Buffer.from(chunk)) : chunk
      if (!failed && !output.write(data) && !output.destroyed) await room()
      if (failed) throw failed
      written += chunk.length
      progress(written, expected)
    }
  } finally {
    await new Promise<void>((r) => { if (output.closed) r(); else { output.once('close', () => r()); output.end() } })
  }
  if (failed) throw failed
  if (expected > 0 && written < expected) throw new DownloadError('The download stopped before the end.')
  return result(destination, served ?? name)
}

function contentDispositionName(header: string | null): string | null {
  if (!header) return null
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header)
  if (star) { try { return decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, '')) } catch { /* fall through */ } }
  return /filename\s*=\s*"?([^";]+)"?/i.exec(header)?.[1] ?? null
}

function result(file: string, name: string): DownloadResult {
  return { file, name: safeFileName(name) ?? 'download', size: statSync(file).size }
}

// Google Drive

export function driveFileId(url: string): string | null {
  const m = /\/file\/d\/([\w-]+)/.exec(url)
  if (m) return m[1]!
  try { return new URL(url).searchParams.get('id') } catch { return null }
}

async function drive(url: string, destination: string, progress: Progress, signal: AbortSignal): Promise<DownloadResult> {
  const id = driveFileId(url)
  if (!id) throw new DownloadError("This Google Drive link can't be downloaded here.")
  // confirm=t skips the "can't scan this file for viruses" page for large files.
  const direct = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`
  try {
    return await fetchFile(direct, destination, id, progress, signal)
  } catch (e) {
    if (!(e instanceof DownloadError) || !e.message.includes('web page')) throw e
    const page = await (await fetch(direct, { signal, headers: { 'User-Agent': BROWSER_AGENT } })).text()
    const action = /<form[^>]+action="([^"]+)"/.exec(page)
    if (!action) throw new DownloadError("Google Drive didn't give the file (it may be private or over its quota).")
    const fields = [...page.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => `${encodeURIComponent(m[1]!)}=${encodeURIComponent(m[2]!)}`).join('&')
    const target = action[1]!.replaceAll('&amp;', '&')
    return fetchFile(target + (target.includes('?') ? '&' : '?') + fields, destination, id, progress, signal)
  }
}

// WeTransfer

async function weTransfer(url: string, destination: string, progress: Progress, signal: AbortSignal): Promise<DownloadResult> {
  let resolved = url
  if (new URL(url).hostname.toLowerCase() === 'we.tl') resolved = (await fetch(url, { method: 'HEAD', redirect: 'follow', signal })).url
  const m = /\/downloads\/([0-9a-f]+)\/(?:[0-9a-f]+\/)?([0-9a-f]+)/.exec(resolved)
  if (!m) throw new DownloadError("This WeTransfer link can't be downloaded here.")
  const response = await fetch(`https://wetransfer.com/api/v4/transfers/${m[1]}/download`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ security_hash: m[2], intent: 'entire_transfer' }),
  })
  const direct = response.ok ? ((await response.json()) as { direct_link?: string }).direct_link : undefined
  if (!direct) throw new DownloadError(response.status === 404 ? 'The transfer has expired.' : `WeTransfer answered ${response.status}.`)
  return fetchFile(direct, destination, lastSegment(direct), progress, signal)
}

// MEGA

async function mega(url: string, destination: string, progress: Progress, signal: AbortSignal): Promise<DownloadResult> {
  const link = parseMegaLink(url)
  if (!link) throw new DownloadError("This MEGA link can't be downloaded here.")
  const keyData = base64Url(link.key)
  if (keyData.length !== 32) throw new DownloadError("This MEGA link's key is incomplete.")
  const { key, nonce, metaMac } = splitKey(keyData)
  const response = await fetch(`https://g.api.mega.co.nz/cs?id=${Math.floor(Math.random() * 1e6)}`, {
    method: 'POST',
    signal,
    body: JSON.stringify([{ a: 'g', g: 1, ssl: 2, p: link.id }]),
  })
  const body = (await response.json()) as unknown
  const first = Array.isArray(body) ? body[0] : body
  if (typeof first === 'number') {
    throw new DownloadError(first === -17 || first === -18
      ? "MEGA's download limit for this network is used up; try again in a few hours."
      : `The file is no longer there (MEGA error ${first}).`)
  }
  const info = first as { g?: string; s?: number; at?: string }
  if (!info?.g) throw new DownloadError('The file is no longer there (no download link).')
  let name = link.id
  try {
    const plain = cbcDecrypt(base64Url(info.at ?? ''), key).toString('utf8').replace(/\0+$/, '')
    if (plain.startsWith('MEGA{')) name = safeFileName((JSON.parse(plain.slice(4)) as { n?: string }).n) ?? name
  } catch { /* the name is only cosmetic */ }
  const got = await fetchFile(info.g, destination, name, progress, signal, { decrypt: (offset) => ctrDecipher(key, nonce, offset), size: info.s })
  if (!(await fileMac(got.file, key, nonce)).equals(metaMac)) {
    unlinkSync(got.file)
    throw new DownloadError("The file from MEGA didn't match its checksum; it was discarded.")
  }
  return { ...got, name }
}
