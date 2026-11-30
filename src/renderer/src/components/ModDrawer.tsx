import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, ExternalLink, Heart, Package, X } from 'lucide-react'
import type { Game, ModSummary } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { ago, bytes, count } from '../lib/format'
import { descriptionHtml } from '../lib/markup'
import { Badge, Button, cx, IconButton, Spinner } from './ui'
import { toast } from '../App'

/** A mod's page: pictures, description, its files and an Install button. */
export function ModDrawer({ game, mod, installed, onClose }: { game: Game; mod: ModSummary | null; installed: boolean; onClose: () => void }) {
  const detail = useQuery({
    queryKey: ['mod', game.id, mod?.source, mod?.id],
    enabled: !!mod,
    queryFn: () => himo.modDetail(game.id, mod!.source, mod!.id),
  })
  const [fileId, setFileId] = useState<string | undefined>()
  const [installing, setInstalling] = useState(false)
  const [image, setImage] = useState(0)
  useEffect(() => { setFileId(undefined); setImage(0) }, [mod?.source, mod?.id])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const d = detail.data
  const html = useMemo(() => (d ? descriptionHtml(d.description, d.descriptionFormat) : ''), [d])
  const chosen = fileId ?? d?.files[0]?.id

  async function install() {
    if (!mod) return
    if (d?.installVia === 'steam') {
      // Steam installs Workshop items: the item opens in Steam, where Subscribe adds it.
      void himo.openUrl(`steam://url/CommunityFilePage/${mod.id}`)
      return
    }
    setInstalling(true)
    try {
      await himo.install(game.id, mod.source, mod.id, chosen)
      toast('info', `Installing ${mod.name} — see Downloads for progress.`)
      onClose()
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setInstalling(false)
    }
  }

  return (
    <div className={cx('fixed inset-0 z-40 transition-opacity', mod ? 'opacity-100' : 'pointer-events-none opacity-0')}>
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <aside className={cx('absolute top-0 right-0 flex h-full w-[min(720px,92vw)] flex-col border-l border-line bg-surface shadow-2xl transition-transform duration-200', mod ? 'translate-x-0' : 'translate-x-full')}>
        {mod && (
          <>
            <div className="flex items-start gap-3 border-b border-line px-6 pt-12 pb-4">
              <div className="min-w-0 flex-1">
                <h2 className="text-xl font-bold tracking-tight">{mod.name}</h2>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted">
                  <span>by {mod.author || 'unknown'}</span>
                  {mod.version && <span>v{mod.version}</span>}
                  {mod.downloads !== undefined && <span className="flex items-center gap-1"><Download className="size-3.5" />{count(mod.downloads)}</span>}
                  {mod.likes !== undefined && <span className="flex items-center gap-1"><Heart className="size-3.5" />{count(mod.likes)}</span>}
                  {mod.updated && <span>updated {ago(mod.updated)}</span>}
                  {mod.adult && <Badge tone="warn">18+</Badge>}
                </div>
              </div>
              <IconButton label="Open on the site" onClick={() => void himo.openUrl(mod.url)}><ExternalLink className="size-4" /></IconButton>
              <IconButton label="Close" onClick={onClose}><X className="size-4" /></IconButton>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {detail.isLoading ? (
                <div className="flex justify-center py-20"><Spinner /></div>
              ) : detail.error ? (
                <div className="text-sm text-danger">{errorText(detail.error)}</div>
              ) : d && (
                <div className="flex flex-col gap-5">
                  {d.images.length > 0 && (
                    <div>
                      <img src={d.images[image]} alt="" className="aspect-video w-full rounded-xl bg-surface-2 object-contain" />
                      {d.images.length > 1 && (
                        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                          {d.images.map((src, i) => (
                            <button key={src} onClick={() => setImage(i)} className={cx('h-14 w-24 shrink-0 overflow-hidden rounded-md border-2', i === image ? 'border-accent' : 'border-transparent opacity-70 hover:opacity-100')}>
                              <img src={src} alt="" className="size-full object-cover" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {d.dependencies.length > 0 && (
                    <div className="rounded-xl bg-surface-2 p-3 text-sm">
                      <div className="mb-1.5 flex items-center gap-1.5 font-medium"><Package className="size-4" /> Needs (installed with it)</div>
                      <div className="flex flex-wrap gap-1.5">{d.dependencies.map((dep) => <Badge key={dep}>{dep}</Badge>)}</div>
                    </div>
                  )}

                  {d.files.length > 1 && (
                    <div>
                      <div className="mb-2 text-sm font-semibold">Files</div>
                      <div className="flex flex-col gap-1.5">
                        {d.files.slice(0, 12).map((f) => (
                          <label key={f.id} className={cx('flex cursor-default items-start gap-3 rounded-lg border px-3 py-2 text-sm', chosen === f.id ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-surface-2')}>
                            <input type="radio" name="file" className="mt-1 accent-[var(--accent)]" checked={chosen === f.id} onChange={() => setFileId(f.id)} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-medium">{f.name}</span>
                                {f.category && <Badge>{f.category}</Badge>}
                              </div>
                              <div className="text-xs text-muted">{[f.version && `v${f.version}`, bytes(f.size), f.uploaded && ago(f.uploaded)].filter(Boolean).join(' · ')}</div>
                              {f.description && <div className="mt-0.5 line-clamp-2 text-xs text-faint">{f.description.replace(/\[[^\]]+\]/g, '')}</div>}
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Sanitised in descriptionHtml (DOMPurify): no scripts, styles, frames or forms. */}
                  <div className="prose-mod text-sm" dangerouslySetInnerHTML={{ __html: html }} />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">
              {installed && <span className="mr-auto text-sm text-ok">Installed. Installing again updates it.</span>}
              {d?.installVia === 'steam' && <span className="mr-auto text-sm text-muted">Steam downloads Workshop items and keeps them up to date.</span>}
              <Button onClick={onClose}>Close</Button>
              <Button variant="primary" icon={<Download className="size-4" />} busy={installing} disabled={!d} onClick={install}>{d?.installVia === 'steam' ? 'Subscribe in Steam' : installed ? 'Reinstall' : 'Install'}</Button>
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
