export type PreviewKind = 'image' | 'texture' | 'model' | 'audio' | 'text'

/** How Himo shows a file, by its name; null when it can only compare text (or nothing). */
export function previewKind(path: string): PreviewKind | null {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image'
  if (['dds', 'tga'].includes(ext)) return 'texture'
  if (['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply'].includes(ext)) return 'model'
  if (['wav', 'ogg', 'opus', 'mp3', 'flac'].includes(ext)) return 'audio'
  return null
}

/** A Studio mod's file: `rev` is "now", "work" (the work folder) or a point in its history. */
export function studioUrl(projectId: string, rev: string, path: string): string {
  return `himo-studio://${projectId}/${encodeURIComponent(rev)}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** An installed mod's file (Inspect). */
export function modUrl(gameId: string, key: string, path: string): string {
  return `himo-mod://m/${encodeURIComponent(gameId)}/${encodeURIComponent(key)}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** A model or picture Inspect made from a mod's asset. */
export function exportUrl(id: string, path: string): string {
  return `himo-mod://x/${id}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** Words that say nothing about which part of a model a material or picture is for. */
const GENERIC = new Set(['mi', 'm', 'mat', 'material', 'mtl', 'sk', 'sm', 't', 'tex', 'texture', 'player', 'male', 'female', 'outfit', 'npc', 'base', 'png', 'd', 'b', 'bc', 'c', 'col', 'color', 'diffuse', 'albedo', 'basecolor', 'inst', 'instance', 'mesh', 'n', 'ncl'])
const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/).filter((w) => w && !/^\d+$/.test(w) && !/^v\d+$/.test(w) && !GENERIC.has(w))

/**
 * For a model whose materials didn't say which picture is theirs: each material's colour picture,
 * by the words their names share ("Hair" ↔ hair_ncl1_1.png). Only real matches; a material with
 * none stays plain. `pictures` are names without their extension.
 */
export function matchPictures(materials: string[], pictures: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const pw = pictures.map((p) => ({ p, w: words(p) }))
  for (const m of materials) {
    const mw = words(m)
    if (!mw.length) continue
    let best: { p: string; score: number } | undefined
    for (const { p, w } of pw) {
      const score = mw.filter((x) => w.some((y) => y === x || (x.length >= 4 && y.startsWith(x)) || (y.length >= 4 && x.startsWith(y)))).length
      if (score > 0 && (!best || score > best.score)) best = { p, score }
    }
    if (best) out[m] = best.p
  }
  // One picture nothing claimed, and parts with none: most likely theirs (a converted model's
  // second body picture is usually its clothes: cloth, skirt…).
  const unused = pictures.filter((p) => !Object.values(out).includes(p))
  const plain = materials.filter((m) => !out[m])
  if (unused.length === 1 && plain.length && Object.keys(out).length) for (const m of plain) out[m] = unused[0]!
  return out
}

/** Pictures that are a colour, not a normal map or a mask, by their names. */
export const isColourPicture = (name: string): boolean => !/_(n|nm|nrm|normal|m|mask|orm|rma|mra|s|spec|e|emissive|ao|r|rough(ness)?|h|height|id)$/i.test(name)

/**
 * A file as text; null when it isn't, or is too long to show. KiriKiri's scripts are often UTF-16, or in
 * Japan's older encoding (Shift-JIS), which only those (.ks, .tjs) are tried as.
 */
export function textOf(buf: Uint8Array, name: string): string | null {
  if (buf.length > 1_000_000) return null
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf)
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf)
  if (buf.subarray(0, 8000).includes(0)) return null
  if (/\.(ks|tjs)$/i.test(name)) try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { return new TextDecoder('shift_jis').decode(buf) }
  return new TextDecoder().decode(buf)
}
