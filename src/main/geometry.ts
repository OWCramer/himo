// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/** What Himo's own mesh readers share: placing a model's parts, and unpacking how games keep them. */

/** 4x4, column by column as glTF has them. */
export type Mat = number[]

export function identity(): Mat { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }

export function multiply(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!
  return out
}

/** Positions (w 1) or directions (w 0) by a matrix, in place; directions made unit length again. */
export function transform(v: Float32Array, m: Mat, w: number): void {
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i]!, y = v[i + 1]!, z = v[i + 2]!
    let nx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! * w
    let ny = m[1]! * x + m[5]! * y + m[9]! * z + m[13]! * w
    let nz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! * w
    if (!w) { const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l }
    v[i] = nx; v[i + 1] = ny; v[i + 2] = nz
  }
}

/** Where something is, which way it's turned (a quaternion) and its size, as one matrix. */
export function placed(t: number[], q: number[], s: number[]): Mat {
  const [x, y, z, w] = q as [number, number, number, number]
  const [sx, sy, sz] = s as [number, number, number]
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0]!, t[1]!, t[2]!, 1,
  ]
}

/** A strip as triangles: each corner makes one with the two before it, every other one turned round. */
export function stripTriangles(n: number, at: (i: number) => number): Uint32Array {
  const out: number[] = []
  for (let i = 2; i < n; i++) {
    const a = at(i - 2), b = at(i - 1), c = at(i)
    if (a === b || b === c || a === c) continue // only there to join strips
    if (i % 2) out.push(b, a, c)
    else out.push(a, b, c)
  }
  return Uint32Array.from(out)
}

/** A 16-bit float. */
export function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const f = h & 0x3ff
  if (e === 0) return s * f * 2 ** -24
  if (e === 31) return f ? NaN : s * Infinity
  return s * (1 + f / 1024) * 2 ** (e - 15)
}
