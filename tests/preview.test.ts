import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { parseDds } from '../src/renderer/src/lib/dds'
import { previewKind, studioUrl } from '../src/renderer/src/lib/preview'

/** A DDS header (and DX10 header) for a width×height picture, followed by `body`. */
function dds(width: number, height: number, opts: { fourCC?: string; dxgi?: number; bgra?: boolean }, body: Uint8Array): ArrayBuffer {
  const extra = opts.dxgi !== undefined ? 20 : 0
  const buf = new ArrayBuffer(128 + extra + body.length)
  const h = new Int32Array(buf, 0, 32)
  h[0] = 0x20534444
  h[1] = 124
  h[3] = height
  h[4] = width
  if (opts.fourCC) {
    h[20] = 0x4
    const c = opts.fourCC
    h[21] = c.charCodeAt(0) | (c.charCodeAt(1) << 8) | (c.charCodeAt(2) << 16) | (c.charCodeAt(3) << 24)
  } else {
    h[20] = 0x41
    h[22] = 32
    h[23] = opts.bgra ? 0xff0000 : 0xff
  }
  if (extra) new Uint32Array(buf, 128, 5)[0] = opts.dxgi!
  new Uint8Array(buf, 128 + extra).set(body)
  return buf
}

describe('texture previews', () => {
  it('reads BC7, DXT1 and uncompressed DDS files', () => {
    const bc7 = parseDds(dds(8, 4, { fourCC: 'DX10', dxgi: 98 }, new Uint8Array(32)))
    expect(bc7).toMatchObject({ width: 8, height: 4, format: THREE.RGBA_BPTC_Format, block: 16, label: 'BC7' })
    expect(bc7.data.length).toBe(32)
    const dxt1 = parseDds(dds(4, 4, { fourCC: 'DXT1' }, new Uint8Array(8)))
    expect(dxt1).toMatchObject({ format: THREE.RGBA_S3TC_DXT1_Format, block: 8 })
    const bgra = parseDds(dds(1, 1, { bgra: true }, new Uint8Array([1, 2, 3, 4])))
    expect([...bgra.data]).toEqual([3, 2, 1, 4])
    expect(() => parseDds(new ArrayBuffer(128))).toThrow(/not a DDS/)
    expect(() => parseDds(dds(4, 4, { fourCC: 'DX10', dxgi: 1 }, new Uint8Array(16)))).toThrow(/DXGI format 1/)
  })

  it('picks a viewer by file type and builds preview links', () => {
    expect(['a.PNG', 'b.dds', 'c.glb', 'd.ogg', 'e.esp'].map(previewKind)).toEqual(['image', 'texture', 'model', 'audio', null])
    expect(studioUrl('abc123abc123', 't1-b', 'Data/My File #1.png')).toBe('himo-studio://abc123abc123/t1-b/Data/My%20File%20%231.png')
  })
})
