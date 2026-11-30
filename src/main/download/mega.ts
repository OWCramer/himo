// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createCipheriv, createDecipheriv } from 'node:crypto'
import { open } from 'node:fs/promises'

/** MEGA's link format and file encryption: AES-128-CTR content, checked by a CBC-MAC. */

export function parseMegaLink(url: string): { id: string; key: string } | null {
  const m = /mega\.(?:co\.)?nz\/file\/([\w-]+)#([\w-]+)/.exec(url) ?? /mega\.(?:co\.)?nz\/#!([\w-]+)!([\w-]+)/.exec(url)
  return m ? { id: m[1]!, key: m[2]! } : null
}

export function base64Url(text: string): Buffer {
  return Buffer.from(text.replaceAll('-', '+').replaceAll('_', '/').replaceAll(',', ''), 'base64')
}

/** (AES key, CTR nonce, meta-MAC) from the 32-byte key in a MEGA link. */
export function splitKey(keyData: Buffer): { key: Buffer; nonce: Buffer; metaMac: Buffer } {
  const w = Array.from({ length: 8 }, (_, i) => keyData.readUInt32BE(i * 4))
  return {
    key: words(w[0]! ^ w[4]!, w[1]! ^ w[5]!, w[2]! ^ w[6]!, w[3]! ^ w[7]!),
    nonce: words(w[4]!, w[5]!),
    metaMac: words(w[6]!, w[7]!),
  }
}

function words(...ws: number[]): Buffer {
  const b = Buffer.alloc(ws.length * 4)
  ws.forEach((w, i) => b.writeUInt32BE(w >>> 0, i * 4))
  return b
}

export function cbcDecrypt(data: Buffer, key: Buffer): Buffer {
  const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16)).setAutoPadding(false)
  return Buffer.concat([d.update(data), d.final()])
}

/** A decrypting transform for MEGA's CTR stream from any byte offset (to resume). */
export function ctrDecipher(key: Buffer, nonce: Buffer, offset: number): (chunk: Buffer) => Buffer {
  const iv = Buffer.alloc(16)
  nonce.copy(iv, 0)
  iv.writeBigUInt64BE(BigInt(Math.floor(offset / 16)), 8)
  const d = createDecipheriv('aes-128-ctr', key, iv)
  // Skip into the first block when the offset isn't on a block boundary.
  const skip = offset % 16
  if (skip) d.update(Buffer.alloc(skip))
  return (chunk) => d.update(chunk)
}

/** MEGA's condensed MAC: a CBC-MAC per chunk (128 KB, 256 KB … up to 1 MB) seeded with the
 *  nonce twice, chained over the chunks with ECB, then folded to 8 bytes. */
export async function fileMac(path: string, key: Buffer, nonce: Buffer): Promise<Buffer> {
  const seed = Buffer.concat([nonce, nonce])
  let mac: Buffer = Buffer.alloc(16)
  let chunkSize = 128 * 1024
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(1024 * 1024 + 16)
    let position = 0
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, chunkSize, position)
      if (bytesRead === 0) break
      position += bytesRead
      const padded = Math.ceil(bytesRead / 16) * 16
      buffer.fill(0, bytesRead, padded)
      const c = createCipheriv('aes-128-cbc', key, seed).setAutoPadding(false)
      const encrypted = Buffer.concat([c.update(buffer.subarray(0, padded)), c.final()])
      const chunkMac = encrypted.subarray(padded - 16)
      const mixed = Buffer.alloc(16)
      for (let i = 0; i < 16; i++) mixed[i] = mac[i]! ^ chunkMac[i]!
      const e = createCipheriv('aes-128-ecb', key, null).setAutoPadding(false)
      mac = Buffer.concat([e.update(mixed), e.final()])
      if (chunkSize < 1024 * 1024) chunkSize += 128 * 1024
    }
  } finally {
    await file.close()
  }
  const w = Array.from({ length: 4 }, (_, i) => mac.readUInt32BE(i * 4))
  return words(w[0]! ^ w[1]!, w[2]! ^ w[3]!)
}
