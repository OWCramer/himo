import { himo } from './api'

/** A picture in the message being written (not kept by Himo until it's sent). */
export interface Picture { id: string; name: string; data: Blob; url: string }

export const MAX_PICTURES = 8
const MAX_BYTES = 5 << 20
/** The longest side a bigger picture is made smaller to; the models don't see more than this. */
const MAX_SIDE = 2560

/** A file as a picture both agents can read: as it is, or (another format, too big) converted. */
export async function toPicture(file: File): Promise<Picture> {
  const name = file.name || 'Picture'
  const usable = /^image\/(png|jpeg|webp|gif)$/.test(file.type) && file.size <= MAX_BYTES
  const data = usable ? file : await convert(file).catch(() => null)
  if (!data) throw new Error(`Himo can’t use “${name}” as a picture. Add a PNG, JPEG, WebP or GIF.`)
  if (data.size > MAX_BYTES) throw new Error(`“${name}” is too big (over 5 MB). Crop it to what matters, and add it again.`)
  return { id: crypto.randomUUID(), name, data, url: URL.createObjectURL(data) }
}

async function convert(file: File): Promise<Blob | null> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const as = (type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality))
  const png = await as('image/png')
  return png && png.size <= MAX_BYTES ? png : as('image/jpeg', 0.9)
}

/** Gives the project the message's pictures; what to send them as. */
export async function uploadPictures(projectId: string, pictures: Picture[]): Promise<string[]> {
  const files: string[] = []
  for (const p of pictures) files.push((await himo.studioAddImage(projectId, p.name, new Uint8Array(await p.data.arrayBuffer()))).file)
  return files
}

export function forget(pictures: Picture[]): void { for (const p of pictures) URL.revokeObjectURL(p.url) }
