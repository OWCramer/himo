// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { type Bundle, MAX_READ, UnityError } from './bundle'
import { bytes, fields, num, str, type Value } from './serialized'

/**
 * Unity's Texture2D as a .dds, the kind of texture Himo's viewer already shows. The compressed
 * formats PC games use go in as they are; the plain ones are put in RGBA order. Unity keeps
 * pictures bottom row first, which a .dds has no way to say, so they're marked (BOTTOM_UP) for the
 * viewer to turn over; on a model they're right as they are, as Unity's UVs count from the bottom too.
 */

/** Unity's TextureFormat → the DDS (DXGI) format, and its bytes for each 4x4 block. */
const BLOCKS: Record<number, [number, number]> = { 10: [71, 8], 12: [77, 16], 24: [95, 16], 25: [98, 16], 26: [80, 8], 27: [83, 16] }

/** The plain ones: bytes a pixel, and where each goes in RGBA. */
type Pixel = (src: Buffer, from: number, out: Buffer, to: number) => void
const rgba = (out: Buffer, to: number, r: number, g: number, b: number, a: number): void => { out[to] = r; out[to + 1] = g; out[to + 2] = b; out[to + 3] = a }
const PLAIN: Record<number, [number, Pixel]> = {
  1: [1, (s, i, o, t) => rgba(o, t, 255, 255, 255, s[i]!)], // Alpha8
  2: [2, (s, i, o, t) => rgba(o, t, (s[i + 1]! & 15) * 17, (s[i]! >> 4) * 17, (s[i]! & 15) * 17, (s[i + 1]! >> 4) * 17)], // ARGB4444
  3: [3, (s, i, o, t) => rgba(o, t, s[i]!, s[i + 1]!, s[i + 2]!, 255)], // RGB24
  4: [4, (s, i, o, t) => rgba(o, t, s[i]!, s[i + 1]!, s[i + 2]!, s[i + 3]!)], // RGBA32
  5: [4, (s, i, o, t) => rgba(o, t, s[i + 1]!, s[i + 2]!, s[i + 3]!, s[i]!)], // ARGB32
  7: [2, (s, i, o, t) => { const v = s[i]! | (s[i + 1]! << 8); rgba(o, t, Math.round((v >> 11) * 255 / 31), Math.round(((v >> 5) & 63) * 255 / 63), Math.round((v & 31) * 255 / 31), 255) }], // RGB565
  13: [2, (s, i, o, t) => rgba(o, t, (s[i + 1]! >> 4) * 17, (s[i + 1]! & 15) * 17, (s[i]! >> 4) * 17, (s[i]! & 15) * 17)], // RGBA4444
  14: [4, (s, i, o, t) => rgba(o, t, s[i + 2]!, s[i + 1]!, s[i]!, s[i + 3]!)], // BGRA32
  62: [2, (s, i, o, t) => rgba(o, t, s[i]!, s[i + 1]!, 0, 255)], // RG16
  63: [1, (s, i, o, t) => rgba(o, t, s[i]!, s[i]!, s[i]!, 255)], // R8, as grey
}

const kindOf = (format: number): string =>
  format === 28 || format === 29 || format === 64 || format === 65 ? ' (Crunch)' : format >= 48 && format <= 59 || format >= 66 && format <= 71 ? ' (ASTC, for phones)'
    : format >= 30 && format <= 47 || format === 60 || format === 61 ? ' (one for phones)' : ''

export async function textureDds(bundle: Bundle, tex: Record<string, Value>): Promise<Buffer> {
  const width = num(tex.m_Width)
  const height = num(tex.m_Height)
  const format = num(tex.m_TextureFormat)
  if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384)) throw new UnityError('This texture is empty (the mod’s maker, or its code, fills it in while the game runs).')
  const block = BLOCKS[format]
  const plain = PLAIN[format]
  if (!block && !plain) throw new UnityError(`This texture is in a format Himo doesn’t read by itself${kindOf(format)}.`)
  // Only the full-size picture, which comes first; the smaller copies after it aren't needed.
  const size = block ? Math.ceil(width / 4) * Math.ceil(height / 4) * block[1] : width * height * plain![0]
  if (size > MAX_READ || width * height * 4 > MAX_READ) throw new UnityError('That texture is too big to show here.')
  const data = await streamed(bundle, bytes(tex['image data']), tex.m_StreamData, size)
  if (data.length < size) throw new UnityError('The texture is cut short: the bundle is damaged.')
  if (block) return Buffer.concat([header(width, height, block[0]), data.subarray(0, size)])
  const out = Buffer.allocUnsafe(width * height * 4)
  const [each, put] = plain!
  for (let from = 0, to = 0; to < out.length; from += each, to += 4) put(data, from, out, to)
  return Buffer.concat([header(width, height, 28), out])
}

/** Data an object keeps in itself, or in the bundle's file for big data (.resS) beside it: `most` of it. */
export async function streamed(bundle: Bundle, own: Buffer, stream: Value | undefined, most = MAX_READ): Promise<Buffer> {
  const { path, offset, size } = fields(stream)
  if (own.length || !str(path) || !num(size)) return own
  const file = bundle.named(str(path))
  if (!file) throw new UnityError('Its data is in another file that isn’t in this bundle.')
  return bundle.read(file, num(offset), Math.min(num(size), most))
}

/** A mark in the part of a DDS header programs may use as they like: this picture's bottom row is first. */
export const BOTTOM_UP = 'HIMO bottom-up'

function header(width: number, height: number, format: number): Buffer {
  const h = Buffer.alloc(148)
  h.write('DDS ', 0, 'latin1')
  h.writeUInt32LE(124, 4)
  h.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000, 8) // caps, height, width, pixel format
  h.writeUInt32LE(height, 12)
  h.writeUInt32LE(width, 16)
  h.writeUInt32LE(1, 28)
  h.write(BOTTOM_UP, 32, 'latin1')
  h.writeUInt32LE(32, 76)
  h.writeUInt32LE(0x4, 80) // has a four-character code
  h.write('DX10', 84, 'latin1')
  h.writeUInt32LE(0x1000, 108) // texture
  h.writeUInt32LE(format, 128)
  h.writeUInt32LE(3, 132) // 2D
  h.writeUInt32LE(1, 140) // one picture
  return h
}
