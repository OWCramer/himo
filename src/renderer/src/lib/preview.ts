export type PreviewKind = 'image' | 'texture' | 'model' | 'audio' | 'text'

/** How Himo shows a file, by its name; null when it can only compare text (or nothing). */
export function previewKind(path: string): PreviewKind | null {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image'
  if (['dds', 'tga'].includes(ext)) return 'texture'
  if (['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply'].includes(ext)) return 'model'
  if (['wav', 'ogg', 'mp3', 'flac'].includes(ext)) return 'audio'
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
