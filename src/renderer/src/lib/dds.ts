import * as THREE from 'three'

const S3TC = { DXT1: THREE.RGBA_S3TC_DXT1_Format, DXT3: THREE.RGBA_S3TC_DXT3_Format, DXT5: THREE.RGBA_S3TC_DXT5_Format }

/** How Himo marks a Unity texture's .dds (src/main/unity/texture.ts): its bottom row is first. */
const BOTTOM_UP = 'HIMO bottom-up'

/** A DDS file's first picture: its format as WebGL knows it, or RGBA pixels. Handles BC1–BC7. */
export function parseDds(buf: ArrayBuffer): { width: number; height: number; format: THREE.CompressedPixelFormat | typeof THREE.RGBAFormat; data: Uint8Array; block: number; label: string; bottomUp: boolean } {
  if (buf.byteLength < 128) throw new Error('not a DDS file')
  const h = new Int32Array(buf, 0, 32)
  if (h[0] !== 0x20534444) throw new Error('not a DDS file')
  const bottomUp = String.fromCharCode(...new Uint8Array(buf, 32, BOTTOM_UP.length)) === BOTTOM_UP
  const height = h[3]!
  const width = h[4]!
  const pfFlags = h[20]!
  const fourCC = String.fromCharCode(h[21]! & 0xff, (h[21]! >> 8) & 0xff, (h[21]! >> 16) & 0xff, (h[21]! >> 24) & 0xff)
  let offset = 128
  let format: THREE.CompressedPixelFormat | typeof THREE.RGBAFormat
  let block = 16
  let label = fourCC
  const blocks = (b: number) => Math.max(1, Math.ceil(width / 4)) * Math.max(1, Math.ceil(height / 4)) * b
  if (pfFlags & 0x4) {
    if (fourCC === 'DX10') {
      const dxgi = new Uint32Array(buf, 128, 1)[0]!
      offset += 20
      const table: Record<number, [THREE.CompressedPixelFormat | typeof THREE.RGBAFormat, number, string]> = {
        71: [S3TC.DXT1, 8, 'BC1'], 72: [S3TC.DXT1, 8, 'BC1'], 74: [S3TC.DXT3, 16, 'BC2'], 75: [S3TC.DXT3, 16, 'BC2'], 77: [S3TC.DXT5, 16, 'BC3'], 78: [S3TC.DXT5, 16, 'BC3'],
        80: [THREE.RED_RGTC1_Format, 8, 'BC4'], 81: [THREE.SIGNED_RED_RGTC1_Format, 8, 'BC4'], 83: [THREE.RED_GREEN_RGTC2_Format, 16, 'BC5'], 84: [THREE.SIGNED_RED_GREEN_RGTC2_Format, 16, 'BC5'],
        95: [THREE.RGB_BPTC_UNSIGNED_Format, 16, 'BC6H'], 96: [THREE.RGB_BPTC_SIGNED_Format, 16, 'BC6H'], 97: [THREE.RGBA_BPTC_Format, 16, 'BC7'], 98: [THREE.RGBA_BPTC_Format, 16, 'BC7'],
        28: [THREE.RGBAFormat, 0, 'RGBA8'], 29: [THREE.RGBAFormat, 0, 'RGBA8'], 87: [THREE.RGBAFormat, -1, 'BGRA8'], 91: [THREE.RGBAFormat, -1, 'BGRA8'],
      }
      const f = table[dxgi]
      if (!f) throw new Error(`DXGI format ${dxgi} isn’t one Himo can show`)
      ;[format, block, label] = f
    } else if (fourCC in S3TC) { format = S3TC[fourCC as keyof typeof S3TC]; block = fourCC === 'DXT1' ? 8 : 16 }
    else if (fourCC === 'ATI1' || fourCC === 'BC4U') { format = THREE.RED_RGTC1_Format; block = 8; label = 'BC4' }
    else if (fourCC === 'ATI2' || fourCC === 'BC5U') { format = THREE.RED_GREEN_RGTC2_Format; block = 16; label = 'BC5' }
    else throw new Error(`${fourCC} textures aren’t ones Himo can show`)
  } else if (pfFlags & 0x40 && h[22] === 32) {
    // Uncompressed 32-bit: masks say where each channel is.
    format = THREE.RGBAFormat
    block = h[23] === 0xff0000 ? -1 : 0
    label = block === -1 ? 'BGRA8' : 'RGBA8'
  } else throw new Error('this kind of DDS isn’t one Himo can show')

  if (block <= 0) {
    const px = new Uint8Array(buf, offset, width * height * 4).slice()
    if (block === -1) for (let i = 0; i < px.length; i += 4) { const r = px[i]!; px[i] = px[i + 2]!; px[i + 2] = r }
    return { width, height, format, data: px, block: 0, label, bottomUp }
  }
  return { width, height, format, data: new Uint8Array(buf, offset, blocks(block)), block, label, bottomUp }
}
