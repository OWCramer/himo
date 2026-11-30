import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleSlash, Download, ExternalLink, Heart, X } from 'lucide-react'
import { SOURCE_NAMES, type Requirement } from '@shared/types'
import { errorText, himo, useGame } from '../lib/api'
import { ago, bytes, count } from '../lib/format'
import { descriptionHtml } from '../lib/markup'
import { followLink, useViewer, viewer } from '../lib/viewer'
import { Badge, Button, cx, IconButton, Spinner } from './ui'
import { toast } from '../App'

const key = (r: Requirement): string => r.loader ?? `${r.source ?? ''}:${r.modId ?? r.url ?? r.name}`

/** A requirement Himo can install along with the mod: a loader, a mod on a site it knows, or a GitHub project. */
const installable = (r: Requirement): boolean => !!(r.loader || (r.source && r.modId) || (r.url && /^https:\/\/github\.com\//i.test(r.url)))

/**
 * A mod's page, over whatever page is open: pictures, what it needs, its files, its description,
 * and Install. Links to other mods (in the description, or a requirement) open here too, with
 * Back to return.
 */
export function ModDrawer() {
  const { current, depth } = useViewer()
  const game = useGame(current?.gameId)
  const detail = useQuery({
    queryKey: ['mod', current?.gameId, current?.source, current?.modId],
    enabled: !!current,
    queryFn: () => himo.modDetail(current!.gameId, current!.source, current!.modId),
  })
  const [fileId, setFileId] = useState<string | undefined>()
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const [installing, setInstalling] = useState(false)
  const [image, setImage] = useState(0)
  useEffect(() => { setFileId(undefined); setImage(0); setSkip(new Set()) }, [current?.source, current?.modId])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') viewer.close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const d = detail.data
  const head = d ?? current?.summary
  const html = useMemo(() => (d ? descriptionHtml(d.description, d.descriptionFormat) : ''), [d])
  const chosen = fileId ?? d?.files[0]?.id
  const installed = !!current && !!game.data?.mods.some((m) => m.source === current.source && m.sourceId === current.modId)
  const missing = (d?.requirements ?? []).filter((r) => r.status === 'missing' && installable(r))
  const withIt = missing.filter((r) => !skip.has(key(r)) && !r.optional)

  async function install() {
    if (!current || !d) return
    if (d.installVia === 'steam') {
      // Steam installs Workshop items: the item opens in Steam, where Subscribe adds it.
      void himo.openUrl(`steam://url/CommunityFilePage/${current.modId}`)
      return
    }
    setInstalling(true)
    try {
      await himo.install(current.gameId, current.source, current.modId, chosen, withIt)
      toast('info', withIt.length ? `Installing ${d.name} after ${withIt.map((r) => r.name).join(', ')}. See Downloads.` : `Installing ${d.name}. See Downloads.`)
      viewer.close()
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setInstalling(false)
    }
  }

  /** Links in a description: a mod Himo can show opens here; the rest in the browser. */
  function onDescriptionClick(e: MouseEvent<HTMLDivElement>) {
    const a = (e.target as HTMLElement).closest('a')
    if (!a?.href) return
    e.preventDefault()
    void followLink(a.href, current?.gameId)
  }

  function openRequirement(r: Requirement) {
    if (!current) return
    if (r.source && r.modId) viewer.push({ gameId: current.gameId, source: r.source, modId: r.modId })
    else if (r.url) void followLink(r.url, current.gameId)
  }

  return (
    <div className={cx('fixed inset-0 z-40 transition-opacity', current ? 'opacity-100' : 'pointer-events-none opacity-0')}>
      <div className="absolute inset-0 bg-black/30" onClick={() => viewer.close()} />
      <aside className={cx('absolute top-0 right-0 flex h-full w-[min(720px,92vw)] flex-col border-l border-line bg-surface shadow-2xl transition-transform duration-200', current ? 'translate-x-0' : 'translate-x-full')}>
        {current && (
          <>
            <div className="flex items-start gap-3 border-b border-line px-6 pt-12 pb-4">
              {depth > 1 && <IconButton label="Back" onClick={() => viewer.back()}><ArrowLeft className="size-4" /></IconButton>}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium text-faint">{SOURCE_NAMES[current.source]}{game.data && current.gameId ? ` · ${game.data.game.name}` : ''}</div>
                <h2 className="text-xl font-bold tracking-tight">{head?.name ?? ' '}</h2>
                {head && (
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-muted">
                    {head.author && <span>by {head.author}</span>}
                    {head.version && <span>v{head.version}</span>}
                    {head.downloads !== undefined && <span className="flex items-center gap-1"><Download className="size-3.5" />{count(head.downloads)}</span>}
                    {head.likes !== undefined && <span className="flex items-center gap-1"><Heart className="size-3.5" />{count(head.likes)}</span>}
                    {head.updated && <span>updated {ago(head.updated)}</span>}
                    {head.adult && <Badge tone="warn">18+</Badge>}
                  </div>
                )}
              </div>
              {head?.url && <IconButton label="Open on the site" onClick={() => void himo.openUrl(head.url)}><ExternalLink className="size-4" /></IconButton>}
              <IconButton label="Close" onClick={() => viewer.close()}><X className="size-4" /></IconButton>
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

                  {d.requirements.length > 0 && (
                    <div className="rounded-xl border border-line p-3">
                      <div className="mb-2 text-sm font-semibold">Requires</div>
                      <div className="flex flex-col gap-1">
                        {d.requirements.map((r) => (
                          <RequirementRow
                            key={key(r)}
                            requirement={r}
                            checked={!skip.has(key(r)) && !r.optional}
                            canInstall={installable(r) && r.status === 'missing' && d.installVia !== 'steam'}
                            onToggle={(on) => setSkip((s) => { const n = new Set(s); if (on) n.delete(key(r)); else n.add(key(r)); return n })}
                            onOpen={() => openRequirement(r)}
                          />
                        ))}
                      </div>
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
                  <div className="prose-mod text-sm" onClick={onDescriptionClick} dangerouslySetInnerHTML={{ __html: html }} />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">
              {installed && <span className="mr-auto text-sm text-ok">Installed. Installing again updates it.</span>}
              {!installed && withIt.length > 0 && <span className="mr-auto text-sm text-muted">Also installs {withIt.map((r) => r.name).join(', ')} first.</span>}
              {d?.installVia === 'steam' && <span className="mr-auto text-sm text-muted">Steam downloads Workshop items and keeps them up to date.</span>}
              <Button onClick={() => viewer.close()}>Close</Button>
              <Button variant="primary" icon={<Download className="size-4" />} busy={installing} disabled={!d || !current.gameId} onClick={install}>{d?.installVia === 'steam' ? 'Subscribe in Steam' : installed ? 'Reinstall' : 'Install'}</Button>
            </div>
          </>
        )}
      </aside>
    </div>
  )
}

function RequirementRow({ requirement: r, checked, canInstall, onToggle, onOpen }: { requirement: Requirement; checked: boolean; canInstall: boolean; onToggle: (on: boolean) => void; onOpen: () => void }) {
  const status = r.status === 'installed' ? <Badge tone="ok"><CheckCircle2 className="size-3" />Installed</Badge>
    : r.status === 'disabled' ? <Badge tone="warn"><CircleSlash className="size-3" />Turned off</Badge>
    : r.status === 'missing' ? <Badge tone="warn"><AlertTriangle className="size-3" />Missing</Badge>
    : r.url ? <Badge>On another site</Badge> : null
  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-surface-2">
      {canInstall
        ? <input type="checkbox" className="accent-[var(--accent)]" checked={checked} onChange={(e) => onToggle(e.target.checked)} title="Install it with this mod" />
        : <span className="w-[13px]" />}
      <div className="min-w-0 flex-1">
        <button className={cx('truncate text-left text-sm font-medium', (r.source || r.url) && 'hover:text-accent hover:underline')} onClick={onOpen} disabled={!r.source && !r.url}>
          {r.name}
        </button>
        <div className="truncate text-xs text-muted">
          {[r.loader ? 'Mod loader, from its GitHub releases' : r.source ? SOURCE_NAMES[r.source] : r.url?.replace(/^https?:\/\/(www\.)?/, '').split('/')[0], r.optional && 'optional', r.notes].filter(Boolean).join(' · ')}
        </div>
      </div>
      {status}
    </div>
  )
}
