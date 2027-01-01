import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, CircleSlash, Download, ExternalLink, Heart, X } from 'lucide-react'
import { SOURCE_NAMES, type Requirement } from '@shared/types'
import { errorText, himo, useGame } from '../lib/api'
import { ago, bytes, count } from '../lib/format'
import { descriptionHtml } from '../lib/markup'
import { followLink, useViewer, viewer } from '../lib/viewer'
import { Badge, Button, cx, Dialog, IconButton, Spinner } from './ui'
import { toast } from '../App'

const key = (r: Requirement): string => r.loader ?? `${r.source ?? ''}:${r.modId ?? r.url ?? r.name}`

/** A requirement Himo can install along with the mod: a loader, a mod on a site it knows, or a GitHub project. */
const installable = (r: Requirement): boolean => !!(r.loader || (r.source && r.modId) || (r.url && /^https:\/\/github\.com\//i.test(r.url)))

/** Something the mod needs that Himo won't install with it: worth a word before installing. */
const needsAttention = (r: Requirement, skipped: boolean): boolean =>
  !r.optional && (r.status === 'manual' || r.status === 'disabled' || (r.status === 'missing' && (!installable(r) || skipped)))

const WIDTH_KEY = 'himo.drawerWidth'
const MIN_WIDTH = 420
const savedWidth = (): number => { try { return Number(localStorage.getItem(WIDTH_KEY)) || 720 } catch { return 720 } }
const clampWidth = (w: number): number => Math.round(Math.max(MIN_WIDTH, Math.min(w, window.innerWidth - 160)))

/**
 * A mod's page, over whatever page is open: pictures, what it needs, its files, its description,
 * and Install. Links to other mods (in the description, or a requirement) open here too; Back
 * (the arrow, the mouse's back button, Alt+Left) returns to the one before, and closes the pane
 * from the first; Forward (the mouse's forward button, Alt+Right) goes the other way. With no
 * pane open they move between the app's pages instead. The left edge drags to resize it.
 */
export function ModDrawer() {
  const { current, depth } = useViewer()
  const game = useGame(current?.gameId)
  const detail = useQuery({
    queryKey: ['mod', current?.gameId, current?.source, current?.modId],
    enabled: !!current,
    queryFn: () => himo.modDetail(current!.gameId, current!.source, current!.modId),
  })
  const [picked, setPicked] = useState<string[] | undefined>()
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const [installing, setInstalling] = useState(false)
  const [image, setImage] = useState(0)
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null)
  const [warning, setWarning] = useState<Requirement[] | null>(null)
  const [runAsk, setRunAsk] = useState(false)
  const [width, setWidth] = useState(() => clampWidth(savedWidth()))
  const [dragging, setDragging] = useState(false)
  const layers = useRef({ lightbox: false, warning: false })
  layers.current = { lightbox: !!lightbox, warning: !!warning }
  useEffect(() => { setPicked(undefined); setImage(0); setSkip(new Set()); setLightbox(null); setWarning(null) }, [current?.source, current?.modId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (layers.current.lightbox || layers.current.warning) return
      if ((e.altKey && e.key === 'ArrowRight') || (e.metaKey && e.key === ']')) { e.preventDefault(); forward(); return }
      if ((e.altKey && e.key === 'ArrowLeft') || (e.metaKey && e.key === '[')) { e.preventDefault(); back(); return }
      if (!viewer.isOpen()) return
      if (e.key === 'Escape') viewer.close()
    }
    // Back and Forward, like a browser's: through the mod pages while one is open (or one Back
    // just closed, on this page), otherwise through the app's pages.
    const back = () => { if (viewer.isOpen()) viewer.back(); else history.back() }
    const forward = () => {
      if (viewer.canForward()) viewer.forward()
      else if (!viewer.isOpen()) history.forward()
    }
    const onMouse = (e: globalThis.MouseEvent) => {
      if (layers.current.lightbox) return
      if (e.button === 4) { e.preventDefault(); forward() }
      else if (e.button === 3) { e.preventDefault(); back() }
    }
    const onResize = () => setWidth((w) => clampWidth(w))
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  function startResize(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    setDragging(true)
    const move = (ev: globalThis.PointerEvent) => setWidth(clampWidth(window.innerWidth - ev.clientX))
    const up = () => {
      handle.removeEventListener('pointermove', move)
      setDragging(false)
      setWidth((w) => { try { localStorage.setItem(WIDTH_KEY, String(w)) } catch { /* not kept */ } return w })
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up, { once: true })
    handle.addEventListener('pointercancel', up, { once: true })
  }

  const d = detail.data
  const head = d ?? current?.summary
  const html = useMemo(() => (d ? descriptionHtml(d.description, d.descriptionFormat) : ''), [d])
  const chosen = picked ?? (d?.files[0] ? [d.files[0].id] : [])
  const here = current ? (game.data?.mods ?? []).filter((m) => m.source === current.source && m.sourceId.toLowerCase() === current.modId.toLowerCase()) : []
  const installed = here.length > 0
  // On a page with several files, each is a mod of its own: what's said is about the chosen ones.
  const perFile = current?.source === 'nexus' || current?.source === 'gamebanana'
  const picks = (d?.files ?? []).filter((f) => chosen.includes(f.id))
  const has = (id: string) => here.some((m) => m.fileId === id)
  const older = (f: { id: string; older?: string[] }) => (perFile && !has(f.id) ? here.find((m) => m.fileId && f.older?.includes(m.fileId)) : undefined)
  const again = perFile && picks.length ? picks.every((f) => has(f.id)) : installed
  const updating = picks.length > 0 && picks.every((f) => older(f))
  const missing = (d?.requirements ?? []).filter((r) => r.status === 'missing' && installable(r))
  const withIt = missing.filter((r) => !skip.has(key(r)) && !r.optional)
  const toggleFile = (id: string, on: boolean) => setPicked(on ? [...chosen.filter((f) => f !== id), id] : chosen.filter((f) => f !== id))

  /** Install, after a word about anything the mod needs that won't come with it. */
  function askInstall() {
    // A patch that runs a program: the user agrees to that first.
    if (d?.runs && !runAsk) { setRunAsk(true); return }
    setRunAsk(false)
    const needed = (d?.requirements ?? []).filter((r) => needsAttention(r, skip.has(key(r))))
    if (needed.length) setWarning(needed)
    else void install()
  }

  async function install() {
    if (!current || !d) return
    setWarning(null)
    setInstalling(true)
    try {
      const files = d.files.length ? d.files.filter((f) => chosen.includes(f.id)).map((f) => f.id) : [undefined]
      // Several files: each is installed as its own entry, the requirements with the first.
      for (const [i, file] of files.entries()) {
        await himo.install(current.gameId, current.source, current.modId, file, i === 0 ? withIt : [], files.length > 1, !!d.runs)
      }
      const what = files.length > 1 ? `${files.length} files of ${d.name}` : d.name
      toast('info', withIt.length ? `Installing ${what} and ${withIt.map((r) => r.name).join(', ')}.` : `Installing ${what}.`)
      viewer.close()
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setInstalling(false)
    }
  }

  /** Links in a description: a mod Himo can show opens here; the rest in the browser. */
  function onDescriptionClick(e: MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    const a = target.closest('a')
    // A picture that isn't a link opens full size.
    if (!a && target instanceof HTMLImageElement && target.src) {
      const all = [...e.currentTarget.querySelectorAll('img')].filter((i) => !i.closest('a')).map((i) => i.src)
      setLightbox({ images: all, index: Math.max(0, all.indexOf(target.src)) })
      return
    }
    if (!a?.href) return
    e.preventDefault()
    void followLink(a.href, current?.gameId)
  }

  /** A requirement's page: its link says which game it's for (Himo shows it if that game is here). */
  function openRequirement(r: Requirement) {
    if (!current) return
    if (r.url) void followLink(r.url, current.gameId)
    else if (r.source && r.modId) viewer.push({ gameId: current.gameId, source: r.source, modId: r.modId })
  }

  return (
    <div className={cx('fixed inset-0 z-40 transition-opacity', current ? 'opacity-100' : 'pointer-events-none opacity-0')}>
      <div className="absolute inset-0 bg-black/30" onClick={() => viewer.close()} />
      <aside
        data-mod-pane
        style={{ width }}
        className={cx('absolute top-0 right-0 flex h-full max-w-[calc(100vw-48px)] flex-col border-l border-line bg-surface shadow-2xl', !dragging && 'transition-transform duration-200', current ? 'translate-x-0' : 'translate-x-full')}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize"
          title="Drag to resize"
          onPointerDown={startResize}
          onDoubleClick={() => { setWidth(clampWidth(720)); try { localStorage.removeItem(WIDTH_KEY) } catch { /* fine */ } }}
          className={cx('absolute top-0 -left-1 z-10 h-full w-2 cursor-col-resize hover:bg-accent/30', dragging && 'bg-accent/40')}
        />
        {current && (
          <>
            <div className="flex items-start gap-3 border-b border-line px-6 pt-12 pb-4">
              <IconButton label={depth > 1 ? 'Back' : 'Close'} onClick={() => viewer.back()}><ArrowLeft className="size-4" /></IconButton>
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
                      <button className="block w-full cursor-zoom-in" onClick={() => setLightbox({ images: d.images, index: image })} title="View full size">
                        <img src={d.images[image]} alt="" className="aspect-video w-full rounded-xl bg-surface-2 object-contain" />
                      </button>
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

                  {d.dlc && (
                    <div className="rounded-xl border border-line p-3">
                      <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
                        Steam DLC
                        {d.dlc.state === 'installed' && <Badge tone="ok"><CheckCircle2 className="size-3" />Installed by Steam</Badge>}
                        {d.dlc.state === 'off' && <Badge tone="warn"><CircleSlash className="size-3" />Off in Steam</Badge>}
                      </div>
                      <div className="text-sm text-muted">
                        {d.dlc.state === 'installed' ? 'This patch is already in your game. To turn it off, open the game’s Properties in Steam, then DLC.'
                          : d.dlc.state === 'off' ? 'It’s switched off. To turn it on, open the game’s Properties in Steam, then DLC.'
                          : d.dlc.state === 'unseen' ? 'Himo doesn’t see it in your game. Get it on Steam, and Steam installs it. Some DLC has no files of its own; Himo can’t see those even when you have them.'
                          : 'Steam installs this patch, into the Steam version of the game.'}
                      </div>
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
                            canInstall={installable(r) && r.status === 'missing'}
                            onToggle={(on) => setSkip((s) => { const n = new Set(s); if (on) n.delete(key(r)); else n.add(key(r)); return n })}
                            onOpen={() => openRequirement(r)}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {d.files.length > 1 && (
                    <div>
                      <div className="mb-2 flex items-baseline justify-between gap-3">
                        <span className="text-sm font-semibold">Files</span>
                        <span className="text-xs text-faint">Pick one or more; each installs as its own mod.</span>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {d.files.slice(0, 30).map((f) => (
                          <label key={f.id} className={cx('flex cursor-default items-start gap-3 rounded-lg border px-3 py-2 text-sm', chosen.includes(f.id) ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-surface-2')}>
                            <input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={chosen.includes(f.id)} onChange={(e) => toggleFile(f.id, e.target.checked)} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-medium">{f.name}</span>
                                {f.category && <Badge>{f.category}</Badge>}
                                {perFile && has(f.id) && <Badge tone="ok"><CheckCircle2 className="size-3" />Installed</Badge>}
                                {older(f) && <Badge tone="warn">Replaces your {older(f)!.version ? `v${older(f)!.version!.replace(/^v(?=\d)/i, '')}` : 'older one'}</Badge>}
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
              {installed && <span className="mr-auto text-sm text-ok">Installed</span>}
              {!installed && withIt.length > 0 && <span className="mr-auto text-sm text-muted">Also installs {withIt.map((r) => r.name).join(', ')}</span>}
              <Button onClick={() => viewer.close()}>Close</Button>
              {head?.dlc ? (
                <Button variant={head.dlc.state === 'installed' ? undefined : 'primary'} icon={<ExternalLink className="size-4" />} onClick={() => void himo.openUrl(`https://store.steampowered.com/app/${head.dlc!.appId}/`)}>View on Steam</Button>
              ) : <Button variant="primary" icon={<Download className="size-4" />} busy={installing} disabled={!d || !current.gameId || (!!d.files.length && chosen.length === 0)} onClick={askInstall}>
                {chosen.length > 1 ? `Install ${chosen.length} files` : updating ? 'Update' : again ? 'Reinstall' : 'Install'}
              </Button>}
            </div>
          </>
        )}
      </aside>

      <Dialog
        open={runAsk}
        onClose={() => setRunAsk(false)}
        title={`${d?.name ?? 'This patch'} may run a program`}
        footer={<><Button onClick={() => setRunAsk(false)}>Cancel</Button><Button variant="primary" onClick={() => askInstall()}>Install</Button></>}
      >
        <p className="mb-2 text-sm">It comes as an installer: <span className="font-mono">{d?.runs}</span>. Himo takes the patch’s files out of it if it can. If it can’t, it runs the installer, which puts them in the game’s folder by itself.</p>
        <p className="text-sm text-muted">Himo checks it’s the exact file the Shiori list was made with, and keeps track of the files added so the patch can be removed like any other. Only run programs from people you trust.</p>
      </Dialog>

      <Dialog
        open={!!warning}
        onClose={() => setWarning(null)}
        title={`${d?.name ?? 'This mod'} needs more`}
        footer={<><Button onClick={() => setWarning(null)}>Cancel</Button><Button variant="primary" onClick={() => void install()}>Install anyway</Button></>}
      >
        <p className="mb-3 text-sm text-muted">It may not work until these are installed, and Himo can’t install them for you:</p>
        <div className="flex flex-col gap-1">
          {(warning ?? []).map((r) => (
            <div key={key(r)} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-surface-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{r.name}</div>
                <div className="truncate text-xs text-muted">{r.status === 'disabled' ? 'Installed, but turned off' : r.notes ?? (r.url ? r.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : 'Not installed')}</div>
              </div>
              {r.url && <Button icon={<ExternalLink className="size-3.5" />} onClick={() => void himo.openUrl(r.url!)}>Open page</Button>}
            </div>
          ))}
        </div>
      </Dialog>

      {lightbox && <Lightbox {...lightbox} onIndex={(index) => setLightbox({ ...lightbox, index })} onClose={() => setLightbox(null)} />}
    </div>
  )
}

/** A picture full size, over everything. Arrows (or the keys) step through the rest. */
function Lightbox({ images, index, onIndex, onClose }: { images: string[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const step = (by: number) => onIndex((index + by + images.length) % images.length)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      else if (e.key === 'ArrowLeft' && images.length > 1) step(-1)
      else if (e.key === 'ArrowRight' && images.length > 1) step(1)
    }
    const onMouse = (e: globalThis.MouseEvent) => { if (e.button === 3) { e.preventDefault(); onClose() } }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mouseup', onMouse) }
  })
  return (
    <div data-lightbox className="fixed inset-0 z-50 flex items-center justify-center bg-black/90" onClick={onClose}>
      <img src={images[index]} alt="" className="max-h-[calc(100vh-96px)] max-w-[calc(100vw-160px)] object-contain" onClick={(e) => e.stopPropagation()} />
      <button className="absolute top-10 right-4 rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white" onClick={onClose} aria-label="Close"><X className="size-6" /></button>
      {images.length > 1 && (
        <>
          <button className="absolute left-4 rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white" onClick={(e) => { e.stopPropagation(); step(-1) }} aria-label="Previous"><ChevronLeft className="size-8" /></button>
          <button className="absolute right-4 rounded-full p-2 text-white/80 hover:bg-white/10 hover:text-white" onClick={(e) => { e.stopPropagation(); step(1) }} aria-label="Next"><ChevronRight className="size-8" /></button>
          <div className="absolute bottom-4 text-sm text-white/70">{index + 1} / {images.length}</div>
        </>
      )}
    </div>
  )
}

function RequirementRow({ requirement: r, checked, canInstall, onToggle, onOpen }: { requirement: Requirement; checked: boolean; canInstall: boolean; onToggle: (on: boolean) => void; onOpen: () => void }) {
  const status = r.status === 'installed' ? <Badge tone="ok"><CheckCircle2 className="size-3" />Installed</Badge>
    : r.status === 'disabled' ? <Badge tone="warn"><CircleSlash className="size-3" />Turned off</Badge>
    : r.status === 'missing' ? <Badge tone="warn"><AlertTriangle className="size-3" />Missing</Badge>
    : r.status === 'manual' ? <span title="Himo can’t install this one. Open its page to get it."><Badge tone="warn"><AlertTriangle className="size-3" />Not installed</Badge></span>
    : null
  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-surface-2">
      {canInstall
        ? <input type="checkbox" className="accent-[var(--accent)]" checked={checked} onChange={(e) => onToggle(e.target.checked)} title="Install with this mod" />
        : <span className="w-[13px]" />}
      <div className="min-w-0 flex-1">
        <button className={cx('truncate text-left text-sm font-medium', (r.source || r.url) && 'hover:text-accent hover:underline')} onClick={onOpen} disabled={!r.source && !r.url}>
          {r.name}
        </button>
        <div className="truncate text-xs text-muted">
          {[r.loader ? 'Mod loader' : r.source ? SOURCE_NAMES[r.source] : r.notes === 'GameBanana tool' ? null : r.url?.replace(/^https?:\/\/(www\.)?/, '').split('/')[0], r.optional && 'optional', r.notes].filter(Boolean).join(' · ')}
        </div>
      </div>
      {status}
    </div>
  )
}
