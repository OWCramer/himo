import { useDeferredValue, useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Box, ChevronDown, ChevronRight, Eye, Play, FileArchive, FileText, Film, Image, Layers, Music, Power, Puzzle, Search, Shapes, Table, Trash2 } from 'lucide-react'
import type { AssetPreview, GameDetail, InstalledMod } from '@shared/types'
import { errorText, himo, useGame, useSettings } from '../lib/api'
import { toast } from '../App'
import { assetSummary, filesVersion, KIND_LABELS, pakAssets, type AssetKind, type PakAsset } from '../lib/assets'
import { exportUrl, isColourPicture, modUrl, previewKind, textOf } from '../lib/preview'
import { FileView } from './studio/Preview'
import { ToolRow, useStudioTools } from './studio/Tools'
import { Button, cx, Dialog, Input, Spinner } from './ui'

const KIND_ICONS: Record<AssetKind, React.ReactNode> = {
  mesh: <Box className="size-3.5" />, texture: <Image className="size-3.5" />, material: <Layers className="size-3.5" />, animation: <Film className="size-3.5" />,
  sound: <Music className="size-3.5" />, blueprint: <Puzzle className="size-3.5" />, data: <Table className="size-3.5" />, other: <Shapes className="size-3.5" />,
}

const isArchive = (path: string): boolean => /\.(pak|utoc|rpa|xp3|arc|archive|ba2|bsa)$/i.test(path)
const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`)

type Pick = { type: 'file'; path: string } | { type: 'asset'; archive: string; asset: PakAsset; unity?: boolean }

/** A loose file picked: a Bethesda mesh (.nif) is read like an archive's, everything else shown as it is. */
const pickOf = (path: string): Pick => (/\.nif$/i.test(path) ? { type: 'asset', archive: path, asset: { path, kind: 'mesh', parts: [path] } } : { type: 'file', path })

/**
 * Inspect: what's in an installed mod, without changing it. Its files, with a viewer for
 * pictures, textures, models and sounds; and what each Unreal .pak or .utoc in it holds.
 */
export function InspectMod({ gameId, mod: given, onClose }: { gameId: string; mod: InstalledMod; onClose: () => void }) {
  const client = useQueryClient()
  const game = useGame(gameId)
  // As it is now (turning files off or deleting them changes it).
  const mod = game.data?.mods.find((m) => m.key === given.key) ?? given
  // Kept on screen while it refreshes, so the list doesn't blink (and lose what's open) after a change.
  const files = useQuery({ queryKey: ['mod-files', gameId, mod.key, mod.files], queryFn: () => himo.modFiles(gameId, mod.key), placeholderData: keepPreviousData, staleTime: 0 })
  const [typed, setFilter] = useState('')
  // A long list catches up with the typing, rather than holding it up.
  const filter = useDeferredValue(typed.trim().toLowerCase())
  const [most, setMost] = useState(ROWS)
  const [pick, setPick] = useState<Pick | null>(null)
  const [deleting, setDeleting] = useState<string[] | null>(null)
  const list = files.data ?? []
  // Everything read from the mod goes by this, so nothing from before an update or an edit is shown.
  const version = useMemo(() => filesVersion(files.data ?? []), [files.data])
  const off = new Set(mod.off ?? [])
  // A .pak goes with its .utoc, .ucas and .sig: turned off or deleted together.
  const bundle = (path: string): string[] => {
    const base = path.replace(/\.(pak|utoc|ucas|sig)$/i, '')
    return base === path ? [path] : list.map((f) => f.path).filter((f) => f.replace(/\.(pak|utoc|ucas|sig)$/i, '') === base)
  }
  async function change(work: () => Promise<GameDetail>, done: string) {
    try {
      client.setQueryData(['game', gameId], await work())
      await client.invalidateQueries({ queryKey: ['mod-files', gameId, mod.key] })
      toast('success', done)
    } catch (e) { toast('error', errorText(e)) }
  }
  const toggle = (path: string): void => {
    const paths = bundle(path)
    const turningOff = !paths.every((p) => off.has(p))
    const next = new Set(off)
    for (const p of paths) { if (turningOff) next.add(p); else next.delete(p) }
    void change(() => himo.setModFilesOff(gameId, mod.key, [...next]), `${path.split('/').pop()} ${turningOff ? 'is off: it stays in the mod but not in the game' : 'is on again'}.`)
  }
  const actions = (path: string) => <FileActions off={bundle(path).every((p) => off.has(p))} onToggle={() => toggle(path)} onDelete={() => setDeleting(bundle(path))} />
  const archives = list.filter((f) => isArchive(f.path) || f.unity)
  const loose = list.filter((f) => !isArchive(f.path) && !f.unity && !/\.ucas$/i.test(f.path) && f.path.toLowerCase().includes(filter))
  // Nothing open until the user picks something (nor once it's gone from the mod).
  const first = pick && list.some((f) => f.path === (pick.type === 'file' ? pick.path : pick.archive)) ? pick : null

  return (
    <Dialog open onClose={onClose} title={`Inside ${mod.name}`} huge>
      {files.isLoading ? <div className="flex justify-center py-10"><Spinner /></div>
        : files.error ? <Failed error={errorText(files.error)} onRetry={() => void files.refetch()} />
        : list.length === 0 ? <p className="text-sm text-muted">This mod has no files.</p>
        : (
          <div className="grid h-full grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-5">
            <div className="flex min-h-0 flex-col">
              <Input icon={<Search className="size-3.5" />} placeholder="Filter (in the archives you’ve opened, too)" aria-label="Filter the files" value={typed} onChange={(e) => { setFilter(e.target.value); setMost(ROWS) }} className="mb-2 h-8 text-xs" />
              <div className="min-h-0 flex-1 overflow-y-auto pr-1" onKeyDown={moveInList}>
                {archives.map((a) => <ArchiveGroup key={a.path} gameId={gameId} mod={mod} version={version} path={a.path} unity={!!a.unity} bytes={a.size} filter={filter} open={false} pick={pick} onPick={setPick} off={off.has(a.path)} actions={actions(a.path)} />)}
                {loose.length > 0 && (
                  <>
                    {archives.length > 0 && <div className="mt-3 mb-1 px-1 text-[11px] font-semibold tracking-wider text-faint uppercase">Other files</div>}
                    {loose.slice(0, most).map((f) => {
                      const kind = previewKind(f.path)
                      const on = (first?.type === 'file' && first.path === f.path) || (first?.type === 'asset' && first.archive === f.path)
                      return (
                        <div key={f.path} onClick={() => setPick(pickOf(f.path))} className={cx('group/row flex w-full min-w-0 cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs', on ? 'bg-accent-soft/60' : 'hover:bg-surface-2')}>
                          <button data-row aria-current={on} title={f.path} onClick={(e) => { e.stopPropagation(); setPick(pickOf(f.path)) }} className={cx('flex min-w-0 flex-1 items-center gap-2 text-left', off.has(f.path) && 'opacity-45')}>
                            {kind === 'image' || kind === 'texture' ? <Image className="size-3.5 shrink-0 text-accent" /> : kind === 'model' ? <Box className="size-3.5 shrink-0 text-accent" /> : kind === 'audio' ? <Music className="size-3.5 shrink-0 text-accent" /> : <FileText className="size-3.5 shrink-0 text-faint" />}
                            <span className={cx('min-w-0 flex-1 truncate font-mono', off.has(f.path) && 'line-through')}>{f.path}</span>
                            {off.has(f.path) && <span className="shrink-0 text-[10px] font-medium text-faint uppercase">off</span>}
                            <span className="shrink-0 text-[10px] text-faint">{size(f.size)}</span>
                          </button>
                          {actions(f.path)}
                        </div>
                      )
                    })}
                    <More left={loose.length - most} onMore={() => setMost((n) => n + ROWS)} />
                  </>
                )}
                {!loose.length && !archives.length && <p className="p-2 text-xs text-muted">Nothing matches the filter.</p>}
                {list.length >= 20_000 && <p className="px-2 py-1 text-[11px] text-faint">This mod has so many files that only the first 20,000 are listed.</p>}
              </div>
            </div>
            <div className="min-h-0 overflow-y-auto">
              {!first ? <Overview gameId={gameId} mod={mod} />
                : first.type === 'file' ? <FilePane key={`${first.path}|${version}`} gameId={gameId} mod={mod} version={version} path={first.path} />
                : <AssetPane key={`${first.archive}|${first.asset.path}`} gameId={gameId} mod={mod} version={version} archive={first.archive} asset={first.asset} unity={!!first.unity} />}
            </div>
          </div>
        )}
      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.length === 1 ? deleting[0]!.split('/').pop() : `${deleting?.length} files`}?`}
        footer={<><Button onClick={() => setDeleting(null)}>Cancel</Button><Button variant="danger" onClick={() => { const d = deleting!; setDeleting(null); setPick(null); void change(() => himo.deleteModFiles(gameId, mod.key, d), d.length === 1 ? 'Deleted.' : `Deleted ${d.length} files.`) }}>Delete</Button></>}
      >
        <p className="text-sm text-muted">{deleting && deleting.length > 1 ? <>{deleting.map((d) => d.split('/').pop()).join(', ')} go from the mod and the game. </> : 'It goes from the mod and the game. '}Reinstalling or updating the mod brings it back. To keep it but leave it out of the game, turn it off instead.</p>
      </Dialog>
    </Dialog>
  )
}

/** Rows shown at first, and more each time: a window of tens of thousands of them is slow. */
const ROWS = 1000

/** Up and down (and Home and End) between the rows of the list, as in any file list. */
function moveInList(e: React.KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
  const at = rows.findIndex((r) => r === document.activeElement || (r.parentElement?.contains(document.activeElement) && r.parentElement.classList.contains('group/row')))
  if (at < 0) return
  e.preventDefault()
  rows[e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
}

function More({ left, onMore }: { left: number; onMore: () => void }) {
  if (left <= 0) return null
  return <div className="flex items-center gap-2 px-2 py-1 text-[11px] text-faint">{left.toLocaleString()} more<Button size="sm" variant="ghost" onClick={onMore}>Show More</Button></div>
}

/** What went wrong, and another go at it. */
function Failed({ error, onRetry }: { error: string; onRetry: () => void }) {
  return <div className="flex flex-col items-start gap-2 p-2"><p className="text-xs text-danger">{error}</p><Button size="sm" onClick={onRetry}>Try Again</Button></div>
}

/** Turn a file off (it stays in the mod but not the game) or on, and delete it. */
function FileActions({ off, onToggle, onDelete }: { off: boolean; onToggle: () => void; onDelete: () => void }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
      <button title={off ? 'Turn on (put it in the game)' : 'Turn off (keep it, but not in the game)'} aria-label={off ? 'Turn on' : 'Turn off'} onClick={(e) => { e.stopPropagation(); onToggle() }} className={cx('flex size-6 items-center justify-center rounded hover:bg-surface-3', off ? 'text-accent' : 'text-muted hover:text-text')}><Power className="size-3.5" /></button>
      <button title="Delete from the mod" aria-label="Delete" onClick={(e) => { e.stopPropagation(); onDelete() }} className="flex size-6 items-center justify-center rounded text-muted hover:bg-surface-3 hover:text-danger"><Trash2 className="size-3.5" /></button>
    </span>
  )
}

function ArchiveGroup({ gameId, mod, version, path, unity, bytes, filter, open: startOpen, pick, onPick, off, actions }: { gameId: string; mod: InstalledMod; version: string; path: string; unity: boolean; bytes: number; filter: string; open: boolean; pick: Pick | null; onPick: (p: Pick) => void; off: boolean; actions: React.ReactNode }) {
  const [open, setOpen] = useState(startOpen)
  const tools = useStudioTools()
  const listing = useQuery({ queryKey: ['mod-archive', gameId, mod.key, path, version, tools.data?.map((t) => t.installed).join()], queryFn: () => himo.listModArchive(gameId, mod.key, path), enabled: open, staleTime: Infinity, placeholderData: keepPreviousData })
  const assets = useMemo(() => pakAssets(listing.data?.entries ?? []), [listing.data])
  const shown = useMemo(() => assets.filter((a) => a.path.toLowerCase().includes(filter)), [assets, filter])
  const [most, setMost] = useState(ROWS)
  const missing = tools.data?.find((t) => t.id === listing.data?.missing)
  return (
    <div className={cx('mb-2 rounded-lg border border-line', off && 'border-dashed')}>
      <div onClick={() => setOpen((o) => !o)} className="group/row flex cursor-pointer items-center gap-2 px-2 py-2">
        <button data-row aria-expanded={open} title={path} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }} className={cx('flex min-w-0 flex-1 items-center gap-2 text-left', off && 'opacity-50')}>
          {open ? <ChevronDown className="size-3.5 text-faint" /> : <ChevronRight className="size-3.5 text-faint" />}
          <FileArchive className="size-4 shrink-0 text-accent" />
          <span className="min-w-0 flex-1">
            <span className={cx('block truncate font-mono text-xs', off && 'line-through')}>{path}{unity && <span className="ml-1.5 font-sans text-[10px] text-faint">Unity bundle</span>}</span>
            <span className="block text-[11px] text-muted">{off ? 'Off: not in the game · ' : ''}{size(bytes)}{assets.length ? ` · ${assetSummary(assets)}` : ''}{filter && assets.length ? ` · ${shown.length.toLocaleString()} match${shown.length === 1 ? 'es' : ''}` : ''}</span>
          </span>
        </button>
        {actions}
      </div>
      {open && (
        <div className="border-t border-line px-1 py-1">
          {listing.isLoading ? <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted"><Spinner />Reading what’s in it…</div>
            : listing.error ? <Failed error={errorText(listing.error)} onRetry={() => void listing.refetch()} />
            : missing ? (
              <div className="p-2">
                <p className="mb-2 text-xs text-muted">{listing.data?.error ? `${listing.data.error} ${missing.name} may be able to.` : `To see what’s inside, Himo needs ${missing.name}.`}</p>
                <ToolRow tool={missing} compact />
              </div>
            )
            : listing.data?.error ? <Failed error={listing.data.error} onRetry={() => void listing.refetch()} />
            : shown.length === 0 ? <p className="p-2 text-xs text-muted">{assets.length ? 'Nothing matches the filter.' : listing.data?.note ?? 'It’s empty.'}</p>
            : <>{listing.data?.note && <p className="px-2 py-1.5 text-xs text-muted">{listing.data.note}</p>}{shown.slice(0, most).map((a) => {
              const on = pick?.type === 'asset' && pick.archive === path && pick.asset.path === a.path
              return (
                <button key={a.path} data-row aria-current={on} onClick={() => onPick({ type: 'asset', archive: path, asset: a, unity })} className={cx('flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs', on ? 'bg-accent-soft/60' : 'hover:bg-surface-2')}>
                  <span className="shrink-0 text-muted">{KIND_ICONS[a.kind]}</span>
                  <span className="min-w-0 flex-1 truncate font-mono" title={a.path}>{a.path.split('/').pop()!.replace(unity ? /\.[^.]+$/ : /\.(uasset|umap)$/i, '')}</span>
                  <span className="shrink-0 truncate text-[10px] text-faint">{a.path.split('/').slice(-2, -1)[0]}</span>
                </button>
              )
            })}</>}
          <More left={shown.length - most} onMore={() => setMost((n) => n + ROWS)} />
        </div>
      )}
    </div>
  )
}

function FilePane({ gameId, mod, version, path }: { gameId: string; mod: InstalledMod; version: string; path: string }) {
  const kind = previewKind(path)
  const url = modUrl(gameId, mod.key, path)
  const text = useQuery({
    queryKey: ['mod-file-text', gameId, mod.key, path, version],
    enabled: !kind,
    queryFn: () => readText(url),
  })
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="truncate font-mono text-xs text-muted">{path}</div>
      {kind ? <FileView url={kind === 'image' ? `${url}?v=${version}` : url} path={path} className="min-h-0 flex-1" />
        : text.isLoading ? <div className="flex justify-center py-10"><Spinner /></div>
        : text.error ? <Failed error={errorText(text.error)} onRetry={() => void text.refetch()} />
        : typeof text.data === 'string' ? <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap">{text.data}</pre>
        : <p className="text-sm text-muted">Himo can’t show this file: it isn’t text, a picture, a model or a sound (or it’s text too long to show).</p>}
    </div>
  )
}

/** A file's text; null when it isn't text, or is too long to show. */
async function readText(url: string): Promise<string | null> {
  const res = await fetch(url)
  if (!res.ok) throw new Error('That file couldn’t be opened. It may have been changed or deleted meanwhile.')
  const buf = new Uint8Array(await res.arrayBuffer())
  return textOf(buf, url)
}

const ENGINES: Array<[string, string]> = [
  ['GAME_UE5_LATEST', 'Unreal 5 (newest)'], ['GAME_UE5_6', 'Unreal 5.6'], ['GAME_UE5_5', 'Unreal 5.5'], ['GAME_UE5_4', 'Unreal 5.4'], ['GAME_UE5_3', 'Unreal 5.3'],
  ['GAME_UE5_2', 'Unreal 5.2'], ['GAME_UE5_1', 'Unreal 5.1'], ['GAME_UE5_0', 'Unreal 5.0'], ['GAME_UE4_27', 'Unreal 4.27'], ['GAME_UE4_26', 'Unreal 4.26'],
  ['GAME_UE4_25', 'Unreal 4.25'], ['GAME_UE4_24', 'Unreal 4.24'], ['GAME_UE4_23', 'Unreal 4.23'], ['GAME_UE4_22', 'Unreal 4.22'], ['GAME_UE4_21', 'Unreal 4.21'], ['GAME_UE4_20', 'Unreal 4.20'], ['GAME_UE4_LATEST', 'Unreal 4 (other)'],
]

function AssetPane({ gameId, mod, version, archive, asset, unity }: { gameId: string; mod: InstalledMod; version: string; archive: string; asset: PakAsset; unity: boolean }) {
  const [one] = KIND_LABELS[asset.kind]
  const settings = useSettings()
  const tools = useStudioTools()
  const options = settings.data?.inspect?.[gameId] ?? {}
  // A Ren'Py, KiriKiri or BGI archive's files are plain files: shown as they are, at once.
  const rpa = /\.(rpa|xp3|arc)$/i.test(archive)
  // A Unity bundle's assets come out as they are (its models with their textures on), read by
  // Himo itself, or by AssetStudio for the few kinds it doesn't.
  // Cyberpunk's .archive: its meshes and textures (WolvenKit).
  const red = /\.archive$/i.test(archive)
  // Bethesda's (.ba2, .bsa, or a loose .nif): meshes and textures, read by Himo itself.
  const beth = /\.(ba2|bsa|nif)$/i.test(archive)
  const viewable = rpa || (beth ? /\.(nif|dds)$/i.test(asset.path) : red ? /\.(mesh|xbm)$/i.test(asset.path) : unity ? !/\.(mat|anim|shader)$/i.test(asset.path) : /\.uasset$/i.test(asset.path) && (asset.kind === 'mesh' || asset.kind === 'texture' || asset.kind === 'other'))
  const unreal = !rpa && !unity && !red && !beth
  const [asked, setAsked] = useState(rpa || asset.kind === 'mesh' || asset.kind === 'texture' || (unity && asset.kind === 'sound'))
  // IoStore mods (.utoc) are read along with the game's own files; a .pak mod's mesh can be too,
  // for the game's textures it uses.
  const ioStore = /\.utoc$/i.test(archive)
  const [withGame, setWithGame] = useState(false)
  const preview = useQuery({
    queryKey: ['mod-asset', gameId, mod.key, version, archive, asset.path, options.engine, options.mappings, options.aes, withGame, tools.data?.find((t) => t.id === (unity ? 'assetstudio' : red ? 'wolvenkit' : 'cue4parse'))?.installed],
    queryFn: () => himo.previewModAsset(gameId, mod.key, archive, asset.path, withGame || ioStore),
    enabled: viewable && asked,
    staleTime: Infinity,
    retry: false,
  })
  const missing = tools.data?.find((t) => t.id === preview.data?.missing)
  const shown = preview.data?.id ? preview.data.files[0] : undefined
  const [dressed, setDressed] = useState<Array<[string, string]> | null>(null)
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-2 text-sm font-medium"><span className="text-accent">{KIND_ICONS[asset.kind]}</span><span className="truncate">{asset.path.split('/').pop()!.replace(unity ? /\.[^.]+$/ : /\.(uasset|umap)$/i, '')}</span></div>
      {viewable && (
        !asked ? <Button size="sm" className="self-start" icon={<Eye className="size-3.5" />} onClick={() => setAsked(true)}>Try to Show It</Button>
          : preview.isLoading ? <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg bg-surface-2 text-xs text-muted"><Spinner />{withGame || ioStore ? 'Reading it along with the game’s files (this takes a while)…' : red ? 'Reading it out of the archive (with the game’s own textures, which takes a moment)…' : `Reading it out of the ${rpa ? 'archive' : unity ? 'bundle' : 'pak'}…`}</div>
          : missing ? <div className="rounded-lg border border-line p-3"><p className="mb-2 text-xs text-muted">{preview.data?.error ? `${preview.data.error} ${missing.name} may be able to.` : `To show what’s in a ${unity ? 'Unity bundle' : red ? 'Cyberpunk .archive' : '.pak'}, Himo needs ${missing.name}.`}</p><ToolRow tool={missing} compact />{missing.note && !missing.installed && <p className="mt-2 text-[11px] text-faint">{missing.note}</p>}</div>
          : preview.error ? <Failed error={errorText(preview.error)} onRetry={() => void preview.refetch()} />
          : preview.data?.error ? (
            <>
              <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">{preview.data.error}</p>
              {withGame && !ioStore && <Button size="sm" className="self-start" onClick={() => setWithGame(false)}>Show It Without the Game’s Files</Button>}
              {unreal && <MappingsHelp gameId={gameId} chosen={options.mappings} onRetry={() => void preview.refetch()} />}
            </>
          )
          : shown && preview.data?.id ? (
            <>
              {previewKind(shown) ? <FileView url={exportUrl(preview.data.id, shown)} path={shown} className="h-80 min-h-64 flex-1" textures={texturesOf(preview.data)} game pictures={picturesOf(preview.data)} onDressed={setDressed} /> : <TextOf url={exportUrl(preview.data.id, shown)} />}
              {preview.data.note && <p className="text-[11px] text-faint">{preview.data.note}</p>}
              {/\.(glb|gltf)$/i.test(shown) && <p className="text-[11px] text-faint">{textureNote(preview.data, dressed)}</p>}
              {/\.(glb|gltf)$/i.test(shown) && !preview.data.withGame && !preview.data.modUnreadable && unreal && plain(preview.data, dressed) && (
                <div className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs">
                  <span className="min-w-0 flex-1 text-muted">Its textures may be the game’s own. Himo can read the game’s files along with the mod to find them (slower; the mod has to be turned on).</span>
                  <Button size="sm" onClick={() => { setDressed(null); setWithGame(true) }}>Load the Game’s Textures</Button>
                </div>
              )}
              {preview.data.files.length > 1 && <p className="text-[11px] text-faint">Also made: {preview.data.files.slice(1, 6).map((f) => f.split('/').pop()).join(', ')}{preview.data.files.length > 6 ? '…' : ''}</p>}
            </>
          ) : null
      )}
      {!viewable && <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">Himo can’t show this kind of file yet.</p>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        {unity && <><dt className="text-faint">Type</dt><dd>{asset.path.split('/')[0]}</dd></>}
        {red && /^\d+$/.test(asset.path) && <><dt className="text-faint">Name</dt><dd className="text-muted">Not known: the archive keeps only a number for it (a file new in this mod, most likely).</dd></>}
        {unreal && <><dt className="text-faint">Probably</dt><dd>{asset.kind === 'other' ? 'an Unreal asset' : `a ${one}`} <span className="text-faint">(from its name and folder)</span></dd></>}
        <dt className="text-faint">In</dt><dd className="font-mono break-all">{archive}</dd>
        <dt className="text-faint">Path</dt><dd className="font-mono break-all">{asset.path}</dd>
        {asset.parts.length > 1 && <><dt className="text-faint">Files</dt><dd className="font-mono">{asset.parts.map((p) => p.split('/').pop()).join(', ')}</dd></>}
      </dl>
      {viewable && unreal && <ReadOptions gameId={gameId} engine={options.engine} mappings={options.mappings} aes={options.aes} />}
      {ioStore && <p className="text-[11px] text-faint">IoStore mods (.utoc) are read along with the game’s own files (the mod has to be turned on), so showing one takes a while. Only the mod’s own files are listed.</p>}
    </div>
  )
}

/** A text file (a Ren'Py script), or word that it isn't one. */
function TextOf({ url }: { url: string }) {
  const text = useQuery({
    queryKey: ['text-of', url],
    queryFn: () => readText(url),
  })
  if (text.isLoading) return <div className="flex justify-center py-8"><Spinner /></div>
  if (text.error) return <Failed error={errorText(text.error)} onRetry={() => void text.refetch()} />
  if (typeof text.data !== 'string') return <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">Himo can’t show this file: it isn’t readable text{/\.rpyc?$/i.test(url) ? ' (compiled scripts, .rpyc, aren’t)' : ''}, or it’s too long to show here.</p>
  return <pre className="max-h-[52vh] min-h-40 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap">{text.data}</pre>
}

/**
 * When an Unreal mod won't show and the game has no mappings file (many Unreal 5 games need one):
 * the way to get one. UE4SS, installed by Himo, writes it by itself the first time the game runs.
 */
function MappingsHelp({ gameId, chosen, onRetry }: { gameId: string; chosen?: string; onRetry: () => void }) {
  const client = useQueryClient()
  const game = useGame(gameId)
  const found = useQuery({ queryKey: ['found-mappings', gameId], queryFn: () => himo.foundMappings(gameId), staleTime: 10_000 })
  const dump = useQuery({ queryKey: ['mappings-dump', gameId], queryFn: () => himo.mappingsDump(gameId), staleTime: 10_000 })
  const [busy, setBusy] = useState(false)
  if (chosen || found.isLoading || found.data || !game.data?.engine.unreal) return null
  const d = game.data
  const ue4ss = d.engine.ue4ss || d.mods.some((m) => m.loader === 'ue4ss' && m.enabled)
  const himoUe4ss = d.mods.some((m) => m.loader === 'ue4ss')
  async function install() {
    setBusy(true)
    try { await himo.installLoader(gameId, 'ue4ss'); toast('success', 'Installing UE4SS: see Downloads.') } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  async function check() {
    await client.invalidateQueries({ queryKey: ['found-mappings', gameId] })
    await client.invalidateQueries({ queryKey: ['mappings-dump', gameId] })
    const now = await himo.foundMappings(gameId)
    if (now) { toast('success', `Found ${now.split(/[\\/]/).pop()}.`); onRetry() } else toast('error', 'No mappings file in the game’s folder yet.')
  }
  async function enable() {
    setBusy(true)
    try { await himo.enableMappingsDump(gameId); await client.invalidateQueries({ queryKey: ['mappings-dump', gameId] }); toast('success', 'Added. Start the game once and wait at its menu.') }
    catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  async function retry() {
    try { await himo.retryMappingsDump(gameId); await client.invalidateQueries({ queryKey: ['mappings-dump', gameId] }) } catch (e) { toast('error', errorText(e)) }
  }
  if (dump.data === 'tried') {
    // The script asked UE4SS for the file and none turned up: UE4SS's dumper most likely crashed
    // the game (it does on games it doesn't fully support yet), so it isn't tried again by itself.
    return (
      <div className="rounded-lg border border-warn/40 bg-warn-soft p-3 text-xs">
        <div className="mb-1 text-sm font-medium">UE4SS couldn’t make {d.game.name}’s mappings file</div>
        <p className="mb-2 text-muted">It tried the last time the game ran, but no file turned up. That usually means UE4SS’s mappings tool crashed the game: this UE4SS doesn’t fully support this version of {d.game.name} yet. Himo won’t try again unless you ask, so the game starts normally.</p>
        <div className="mb-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void check()}>Check Again</Button>
          <Button size="sm" variant="ghost" onClick={() => void retry()}>Try Next Time the Game Runs</Button>
        </div>
        <p className="text-faint">Trying again may crash the game once more; it can work on a later try or after a UE4SS update. Or choose a .usmap someone shared for this game under Options below.</p>
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-accent/40 bg-accent-soft/30 p-3 text-xs">
      <div className="mb-1 text-sm font-medium">{d.game.name} probably needs a mappings file</div>
      <p className="mb-2 text-muted">Many Unreal 5 games can’t be read without one: it describes the game’s own code, so it’s made from the game while it runs.</p>
      <ol className="mb-3 list-decimal space-y-1 pl-4 text-muted">
        {!ue4ss && <li>Install UE4SS, the Unreal mod loader many mods need anyway. {!himoUe4ss && <Button size="sm" className="ml-1" busy={busy} onClick={() => void install()}>Install UE4SS</Button>}</li>}
        {himoUe4ss && dump.data === 'off' && (
          <li>
            Let Himo add a small UE4SS script that makes the file by itself, once, about 15 seconds after the game starts (UE4SS’s key for it, Ctrl+Numpad 6, isn’t on every keyboard). It only asks UE4SS for the file; delete it from the UE4SS mod to take it away.
            <Button size="sm" className="ml-1" busy={busy} onClick={() => void enable()}>Make It Automatically</Button>
          </li>
        )}
        <li>Start {d.game.name} and wait at its menu for about 20 seconds{dump.data === 'waiting' ? '' : ' (or press Ctrl+Numpad 6 there)'}. {d.game.launch && <Button size="sm" className="ml-1" icon={<Play className="size-3.5" />} onClick={() => void himo.openUrl(d.game.launch!)}>Play</Button>}</li>
        <li>Close it and check here. <Button size="sm" className="ml-1" onClick={() => void check()}>Check Again</Button></li>
      </ol>
      <p className="text-faint">Or choose a .usmap someone shared for this game under Options below.</p>
    </div>
  )
}

/** How a game's mods are read: its Unreal version, and its mappings file if it needs one. */
function ReadOptions({ gameId, engine, mappings, aes }: { gameId: string; engine?: string; mappings?: string; aes?: string }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const found = useQuery({ queryKey: ['found-mappings', gameId], queryFn: () => himo.foundMappings(gameId), staleTime: 60_000 })
  // The version the game's executable names, used until the user picks one.
  const detected = useQuery({ queryKey: ['detected-engine', gameId], queryFn: () => himo.detectedEngine(gameId), staleTime: Infinity })
  const label = (v: string | null | undefined): string | undefined => ENGINES.find(([x]) => x === v)?.[1]
  const [key, setKey] = useState(aes ?? '')
  async function save(next: { engine?: string; mappings?: string; aes?: string }) {
    try { client.setQueryData(['settings'], await himo.setInspectOptions(gameId, { engine, mappings, aes, ...next })) } catch (e) { toast('error', errorText(e)) }
  }
  return (
    <div className="rounded-lg border border-line">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted hover:text-text">
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}Options for reading this game’s mods
        <span className="ml-auto text-faint">{label(engine) ?? (label(detected.data) ? `${label(detected.data)} (the game’s)` : 'Unreal 5 (newest)')}{mappings || found.data ? ' · mappings' : ''}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-line p-3 text-xs">
          <label className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-muted">Unreal version</span>
            <select value={engine ?? ''} onChange={(e) => void save({ engine: e.target.value || undefined })} className="h-8 flex-1 rounded-md border border-line bg-surface px-2">
              <option value="">{label(detected.data) ? `${label(detected.data)} (found in the game)` : 'Unreal 5 (newest)'}</option>
              {ENGINES.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-muted">Mappings file</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={mappings ?? found.data ?? undefined}>{mappings ? mappings.split(/[\\/]/).pop() : found.data ? `${found.data.split(/[\\/]/).pop()} (found in the game’s folder)` : 'None'}</span>
            <Button size="sm" onClick={() => void himo.pickMappings().then((m) => { if (m) void save({ mappings: m }) })}>Choose…</Button>
            {mappings && <Button size="sm" variant="ghost" onClick={() => void save({ mappings: '' })}>Clear</Button>}
          </div>
          <div className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-muted">AES key</span>
            <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="0x… (only for games with encrypted files)" className="h-8 flex-1 font-mono text-[11px]" />
            <Button size="sm" disabled={key.trim() === (aes ?? '') || (key.trim() !== '' && !/^(0x)?[0-9a-f]{64}$/i.test(key.trim()))} onClick={() => void save({ aes: key.trim() })}>Save</Button>
          </div>
          <p className="text-faint">If a mesh won’t show, the version may be wrong. Many Unreal 5 games also need a mappings file (.usmap): modding communities often share one for a game, or make your own with UE4SS (install it from Himo and start the game, or press its “Generate .usmap” key, Ctrl+Numpad 6 by default). It writes a .usmap into its folder in the game, where Himo finds it by itself.</p>
        </div>
      )}
    </div>
  )
}

function Overview({ gameId, mod }: { gameId: string; mod: InstalledMod }) {
  void gameId
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">Pick a file to look at it. {mod.files} file{mod.files === 1 ? '' : 's'} in this mod.</div>
}

/** A mesh's pictures, as URLs the viewer can load. */
function texturesOf(p: AssetPreview): Record<string, { color?: string; normal?: string }> | undefined {
  if (!p.id || !p.materials) return undefined
  const url = (f?: string): string | undefined => f && exportUrl(p.id!, f)
  return Object.fromEntries(Object.entries(p.materials).map(([k, v]) => [k, { color: url(v.color), normal: url(v.normal) }]))
}

/** What went on the model, so a plain one can be told apart from one whose pictures didn't match. */
function textureNote(p: AssetPreview, dressed: Array<[string, string]> | null): string {
  const hits = (dressed ?? []).filter(([, f]) => f)
  if (hits.length) return `Textures, matched by name: ${hits.slice(0, 4).map(([m, f]) => `${m} ← ${f}`).join(' · ')}${hits.length > 4 ? '…' : ''}${hits.length < dressed!.length ? ` (plain: ${dressed!.filter(([, f]) => !f).map(([m]) => m).slice(0, 3).join(', ')})` : ''}`
  if (dressed?.length) return `Textures: none of its pictures’ names match its materials (${dressed.map(([m]) => m).slice(0, 4).join(', ')}), so it’s shown plain.`
  const m = Object.entries(p.materials ?? {}).filter(([k]) => k !== '*')
  const any = p.materials?.['*']
  const name0 = (f?: string): string => f?.split('/').pop()?.replace(/\.(png|dds)$/i, '') ?? '—'
  if (!m.length && any?.color) return `Textures: ${name0(any.color)} on the whole model (the only picture that came with it; its materials didn’t say where pictures go).`
  if (!m.length) return p.files.some((f) => /\.png$/i.test(f)) ? 'Textures: none matched to its materials, so it’s shown plain.' : 'Textures: none came with it, so it’s shown plain.'
  const name = (f?: string): string => f?.split('/').pop()?.replace(/\.(png|dds)$/i, '') ?? '—'
  return `Textures: ${m.slice(0, 4).map(([k, v]) => `${k} ← ${name(v.color)}${v.normal ? ` + ${name(v.normal)}` : ''}`).join(' · ')}${m.length > 4 ? '…' : ''}`
}

/** When nothing said where a mesh's pictures go: its colour pictures, for the viewer to match by name. */
function picturesOf(p: AssetPreview): Record<string, string> | undefined {
  if (!p.id || (p.materials && Object.keys(p.materials).length)) return undefined
  const out: Record<string, string> = {}
  for (const f of p.files) {
    const name = f.split('/').pop()!.replace(/\.png$/i, '')
    if (/\.png$/i.test(f) && isColourPicture(name)) out[name] = exportUrl(p.id, f)
  }
  return Object.keys(out).length ? out : undefined
}

/** A mesh shown without pictures: nothing placed one, and nothing matched by name. */
function plain(p: AssetPreview, dressed: Array<[string, string]> | null): boolean {
  return !(p.materials && Object.keys(p.materials).length) && !(dressed ?? []).some(([, f]) => f)
}
