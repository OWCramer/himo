import { lazy, Suspense, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { StudioProject } from '@shared/types'
import { errorText, himo } from '../../lib/api'
import { diffLines } from '../../lib/diff'
import { cx, Dialog, Segmented, Spinner } from '../ui'
import { previewKind, studioUrl } from '../../lib/preview'

export { previewKind, studioUrl }

const ModelView = lazy(() => import('./three').then((m) => ({ default: m.ModelView })))
const TextureView = lazy(() => import('./three').then((m) => ({ default: m.TextureView })))

/** The right viewer for a file. */
export function FileView({ url, path, className = 'h-80', textures, game, pictures, onDressed }: { url: string; path: string; className?: string; textures?: Record<string, { color?: string; normal?: string }>; game?: boolean; pictures?: Record<string, string>; onDressed?: (pairs: Array<[string, string]>) => void }) {
  const kind = previewKind(path)
  const fallback = <div className={cx('flex items-center justify-center rounded-lg bg-surface-2', className)}><Spinner /></div>
  if (kind === 'image') return <Picture key={url} url={url} path={path} className={className} />
  if (kind === 'texture') return <Suspense fallback={fallback}><TextureView url={url} path={path} className={className} /></Suspense>
  if (kind === 'model') return <Suspense fallback={fallback}><ModelView url={url} path={path} className={className} textures={textures} game={game} pictures={pictures} onDressed={onDressed} /></Suspense>
  if (kind === 'audio') return <div className="rounded-lg bg-surface-2 p-3"><audio controls src={url} className="w-full" /></div>
  return <div className={cx('flex items-center justify-center rounded-lg bg-surface-2 text-sm text-muted', className)}>Himo can’t show this kind of file.</div>
}

function Picture({ url, path, className }: { url: string; path: string; className: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className={cx('checker flex items-center justify-center overflow-hidden rounded-lg', className)}>
      {failed ? <p className="p-4 text-center text-xs text-danger">This picture couldn’t be opened: it may be damaged, or not really a picture.</p>
        : <img src={url} alt={path} onError={() => setFailed(true)} className="max-h-full max-w-full object-contain" />}
    </div>
  )
}

export interface OpenFile {
  path: string
  /** Points in the mod's history to compare (a change), or "now"/"work" alone. */
  before?: string
  after?: string
  change?: 'added' | 'changed' | 'removed'
}

/** A file, big: its viewer, before and after a change when there was one, or its text compared line by line. */
export function FileDialog({ project, open, onClose }: { project: StudioProject; open: OpenFile | null; onClose: () => void }) {
  return (
    <Dialog open={!!open} onClose={onClose} title={open?.path ?? ''} wide>
      {open && <FileBody key={`${open.path}|${open.before}|${open.after}`} project={project} file={open} />}
    </Dialog>
  )
}

function FileBody({ project, file }: { project: StudioProject; file: OpenFile }) {
  const kind = previewKind(file.path)
  const hasBefore = !!file.before && file.change !== 'added'
  const hasAfter = !!file.after && file.change !== 'removed'
  const [side, setSide] = useState<'after' | 'before' | 'both'>(hasAfter ? 'after' : 'before')
  if (!kind) return <TextDiff project={project} file={file} />
  const url = (rev: string) => studioUrl(project.id, rev, file.path)
  if (!hasBefore || !file.before) return <FileView url={url(file.after ?? 'now')} path={file.path} className="h-[60vh]" />
  if (!hasAfter || !file.after) return <><p className="mb-2 text-xs text-muted">Removed in this change. As it was:</p><FileView url={url(file.before)} path={file.path} className="h-[60vh]" /></>
  return (
    <div className="flex flex-col gap-3">
      <Segmented value={side} onChange={setSide} options={[{ value: 'after', label: 'After' }, { value: 'before', label: 'Before' }, ...(kind === 'audio' ? [] : [{ value: 'both' as const, label: 'Side by side' }])]} />
      {side === 'both'
        ? <div className="grid grid-cols-2 gap-3"><div><div className="mb-1 text-xs text-faint">Before</div><FileView url={url(file.before)} path={file.path} className="h-[52vh]" /></div><div><div className="mb-1 text-xs text-faint">After</div><FileView url={url(file.after)} path={file.path} className="h-[52vh]" /></div></div>
        : <FileView key={side} url={url(side === 'after' ? file.after : file.before)} path={file.path} className="h-[56vh]" />}
    </div>
  )
}

function TextDiff({ project, file }: { project: StudioProject; file: OpenFile }) {
  const fromChange = !!file.before && !!file.after
  const diff = useQuery({
    queryKey: ['studio-file-text', project.id, file.before, file.after, file.path],
    queryFn: async (): Promise<{ before: string | null; after: string | null }> => {
      if (fromChange) {
        const c = project.items.find((i) => i.kind === 'changes' && i.before === file.before && i.after === file.after)
        if (c) return himo.studioDiff(project.id, c.id, file.path)
      }
      const res = await fetch(studioUrl(project.id, file.after ?? 'now', file.path))
      const buf = new Uint8Array(await res.arrayBuffer())
      if (buf.length > 2_000_000 || buf.subarray(0, 8000).includes(0)) return { before: null, after: null }
      const text = new TextDecoder().decode(buf)
      return { before: text, after: text }
    },
  })
  const lines = useMemo(() => (diff.data && diff.data.before !== null && diff.data.after !== null ? diffLines(diff.data.before, diff.data.after) : null), [diff.data])
  if (diff.isLoading) return <div className="flex justify-center py-10"><Spinner /></div>
  if (diff.error) return <p className="text-sm text-danger">{errorText(diff.error)}</p>
  if (diff.data && (diff.data.before === null || diff.data.after === null)) return <p className="text-sm text-muted">This isn’t a text file, a picture, a model or a sound, so there’s nothing to show here. Try the mod in the game to see it.</p>
  if (!fromChange && diff.data?.after != null) return <pre className="max-h-[60vh] overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap">{diff.data.after.slice(0, 500_000)}</pre>
  if (!lines) return <p className="text-sm text-muted">This file is too big to compare here.</p>
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-lg bg-surface-2 py-2 font-mono text-[11px] leading-5">
      {lines.map((l, k) => (
        <div key={k} className={cx('px-3 whitespace-pre-wrap', l.type === 'add' && 'bg-ok/15', l.type === 'del' && 'bg-danger/15', l.type === 'gap' && 'py-0.5 text-center text-faint italic')}>
          {l.type === 'gap' ? `· · · ${l.text} · · ·` : `${l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '} ${l.text}`}
        </div>
      ))}
    </pre>
  )
}
