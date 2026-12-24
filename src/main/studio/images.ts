// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StudioImage } from '@shared/types'

/**
 * Pictures the user puts in a message: kept in Himo's data folder by their content's hash, so
 * they never go into the mod (and so the game). The agent gets copies in the work folder, which
 * it can read already; what the chat shows stays Himo's own, whatever the agent does to its copy.
 */
const MAX_IMAGE = 5 << 20 // what the agents' models take, and Himo's read_file sends
export const MAX_IMAGES = 8
/** In the work folder. */
export const ATTACHED = 'attached-pictures'

/** What a picture is by its first bytes, never by its name. */
export function pictureType(b: Uint8Array): 'png' | 'jpg' | 'webp' | 'gif' | null {
  const text = (from: number, to: number): string => Buffer.from(b.subarray(from, to)).toString('latin1')
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp'
  if (/^GIF8[79]a$/.test(text(0, 6))) return 'gif'
  return null
}

export function saveImage(dir: string, name: string, bytes: Uint8Array): StudioImage {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('That picture is empty.')
  if (bytes.length > MAX_IMAGE) throw new Error('That picture is too big (over 5 MB). Make it smaller, or crop it to what matters, and add it again.')
  const type = pictureType(bytes)
  if (!type) throw new Error('Himo can’t use that file as a picture. Add a PNG, JPEG, WebP or GIF.')
  const file = `${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${type}`
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, file))) writeFileSync(join(dir, file), bytes)
  // Shown to the user and told to the agent: one plain line.
  return { file, name: String(name ?? '').replace(/[\p{Cc}<>]+/gu, ' ').trim().slice(0, 80) || 'Picture' }
}

/** A project's picture by its file name (which comes from the window); null if there's none. */
export function imagePath(dir: string, file: string): string | null {
  if (!/^[a-f0-9]{16}\.(png|jpg|webp|gif)$/.test(file)) return null
  const path = join(dir, file)
  return existsSync(path) ? path : null
}

export function giveImages(dir: string, workDir: string, images: StudioImage[]): void {
  if (!images.length) return
  mkdirSync(join(workDir, ATTACHED), { recursive: true })
  for (const i of images) copyFileSync(join(dir, i.file), join(workDir, ATTACHED, i.file))
}
