import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Box, ChevronDown, ChevronRight, Eye, FileArchive, FileText, Film, Image, Layers, Music, Puzzle, Search, Shapes, Table } from 'lucide-react'
import type { InstalledMod } from '@shared/types'
import { errorText, himo, useSettings } from '../lib/api'
import { toast } from '../App'
import { assetSummary, KIND_LABELS, pakAssets, type AssetKind, type PakAsset } from '../lib/assets'
import { exportUrl, modUrl, previewKind } from '../lib/preview'
import { FileView } from './studio/Preview'
import { ToolRow, useStudioTools } from './studio/Tools'
import { Button, cx, Dialog, Input, Spinner } from './ui'

const KIND_ICONS: Record<AssetKind, React.ReactNode> = {
  mesh: <Box className="size-3.5" />, texture: <Image className="size-3.5" />, material: <Layers className="size-3.5" />, animation: <Film className="size-3.5" />,
  sound: <Music className="size-3.5" />, blueprint: <Puzzle className="size-3.5" />, data: <Table className="size-3.5" />, other: <Shapes className="size-3.5" />,
}

const isArchive = (path: string): boolean => /\.(pak|utoc)$/i.test(path)
const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`)

type Pick = { type: 'file'; path: string } | { type: 'asset'; archive: string; asset: PakAsset }

/**
 * Inspect: what's in an installed mod, without changing it. Its files, with a viewer for
 * pictures, textures, models and sounds; and what each Unreal .pak or .utoc in it holds.
 */
export function InspectMod({ gameId, mod, onClose }: { gameId: string; mod: InstalledMod; onClose: () => void }) {
  const files = useQuery({ queryKey: ['mod-files', gameId, mod.key, mod.files], queryFn: () => himo.modFiles(gameId, mod.key) })
  const [filter, setFilter] = useState('')
  const [pick, setPick] = useState<Pick | null>(null)
  const list = files.data ?? []
  const archives = list.filter((f) => isArchive(f.path))
  const loose = list.filter((f) => !isArchive(f.path) && !/\.ucas$/i.test(f.path) && f.path.toLowerCase().includes(filter.toLowerCase()))
  const first = pick ?? (list.find((f) => previewKind(f.path)) ? { type: 'file' as const, path: list.find((f) => previewKind(f.path))!.path } : null)

  return (
    <Dialog open onClose={onClose} title={`Inside ${mod.name}`} wide>
      {files.isLoading ? <div className="flex justify-center py-10"><Spinner /></div>
        : files.error ? <p className="text-sm text-danger">{errorText(files.error)}</p>
        : list.length === 0 ? <p className="text-sm text-muted">This mod has no files.</p>
        : (
          <div className="grid h-[62vh] grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-4">
            <div className="flex min-h-0 flex-col">
              <Input icon={<Search className="size-3.5" />} placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-2 h-8 text-xs" />
              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                {archives.map((a, i) => <ArchiveGroup key={a.path} gameId={gameId} mod={mod} path={a.path} bytes={a.size} filter={filter} open={i === 0} pick={pick} onPick={setPick} />)}
                {loose.length > 0 && (
                  <>
                    {archives.length > 0 && <div className="mt-3 mb-1 px-1 text-[11px] font-semibold tracking-wider text-faint uppercase">Other files</div>}
                    {loose.slice(0, 1000).map((f) => {
                      const kind = previewKind(f.path)
                      const on = first?.type === 'file' && first.path === f.path
                      return (
                        <button key={f.path} onClick={() => setPick({ type: 'file', path: f.path })} className={cx('flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs', on ? 'bg-accent-soft/60' : 'hover:bg-surface-2')}>
                          {kind === 'image' || kind === 'texture' ? <Image className="size-3.5 shrink-0 text-accent" /> : kind === 'model' ? <Box className="size-3.5 shrink-0 text-accent" /> : kind === 'audio' ? <Music className="size-3.5 shrink-0 text-accent" /> : <FileText className="size-3.5 shrink-0 text-faint" />}
                          <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
                          <span className="shrink-0 text-[10px] text-faint">{size(f.size)}</span>
                        </button>
                      )
                    })}
                  </>
                )}
              </div>
            </div>
            <div className="min-h-0 overflow-y-auto">
              {!first ? <Overview gameId={gameId} mod={mod} />
                : first.type === 'file' ? <FilePane gameId={gameId} mod={mod} path={first.path} />
                : <AssetPane key={`${first.archive}|${first.asset.path}`} gameId={gameId} mod={mod} archive={first.archive} asset={first.asset} />}
            </div>
          </div>
        )}
    </Dialog>
  )
}

function ArchiveGroup({ gameId, mod, path, bytes, filter, open: startOpen, pick, onPick }: { gameId: string; mod: InstalledMod; path: string; bytes: number; filter: string; open: boolean; pick: Pick | null; onPick: (p: Pick) => void }) {
  const [open, setOpen] = useState(startOpen)
  const tools = useStudioTools()
  const listing = useQuery({ queryKey: ['mod-archive', gameId, mod.key, path, mod.files, tools.data?.map((t) => t.installed).join()], queryFn: () => himo.listModArchive(gameId, mod.key, path), enabled: open, staleTime: Infinity })
  const assets = useMemo(() => pakAssets(listing.data?.entries ?? []), [listing.data])
  const shown = assets.filter((a) => a.path.toLowerCase().includes(filter.toLowerCase()))
  const missing = tools.data?.find((t) => t.id === listing.data?.missing)
  return (
    <div className="mb-2 rounded-lg border border-line">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-2 py-2 text-left">
        {open ? <ChevronDown className="size-3.5 text-faint" /> : <ChevronRight className="size-3.5 text-faint" />}
        <FileArchive className="size-4 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-xs">{path}</span>
          <span className="block text-[11px] text-muted">{size(bytes)}{assets.length ? ` · ${assetSummary(assets)}` : ''}</span>
        </span>
      </button>
      {open && (
        <div className="border-t border-line px-1 py-1">
          {listing.isLoading ? <div className="flex justify-center py-3"><Spinner /></div>
            : listing.error ? <p className="p-2 text-xs text-danger">{errorText(listing.error)}</p>
            : missing ? (
              <div className="p-2">
                <p className="mb-2 text-xs text-muted">To see what’s inside, Himo needs {missing.name}.</p>
                <ToolRow tool={missing} compact />
              </div>
            )
            : listing.data?.error ? <p className="p-2 text-xs text-danger">{listing.data.error}</p>
            : shown.length === 0 ? <p className="p-2 text-xs text-muted">{assets.length ? 'Nothing matches the filter.' : 'It’s empty.'}</p>
            : shown.slice(0, 2000).map((a) => {
              const on = pick?.type === 'asset' && pick.archive === path && pick.asset.path === a.path
              return (
                <button key={a.path} onClick={() => onPick({ type: 'asset', archive: path, asset: a })} className={cx('flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left text-xs', on ? 'bg-accent-soft/60' : 'hover:bg-surface-2')}>
                  <span className="shrink-0 text-muted">{KIND_ICONS[a.kind]}</span>
                  <span className="min-w-0 flex-1 truncate font-mono" title={a.path}>{a.path.split('/').pop()!.replace(/\.(uasset|umap)$/i, '')}</span>
                  <span className="shrink-0 truncate text-[10px] text-faint">{a.path.split('/').slice(-2, -1)[0]}</span>
                </button>
              )
            })}
          {shown.length > 2000 && <p className="px-2 py-1 text-[11px] text-faint">and {shown.length - 2000} more; filter to find them.</p>}
        </div>
      )}
    </div>
  )
}

function FilePane({ gameId, mod, path }: { gameId: string; mod: InstalledMod; path: string }) {
  const kind = previewKind(path)
  const url = modUrl(gameId, mod.key, path)
  const text = useQuery({
    queryKey: ['mod-file-text', gameId, mod.key, path, mod.files],
    enabled: !kind,
    queryFn: async () => {
      const buf = new Uint8Array(await (await fetch(url)).arrayBuffer())
      if (buf.length > 1_000_000 || buf.subarray(0, 8000).includes(0)) return null
      return new TextDecoder().decode(buf)
    },
  })
  return (
    <div className="flex h-full flex-col gap-2">
      <div className="truncate font-mono text-xs text-muted">{path}</div>
      {kind ? <FileView url={url} path={path} className="min-h-0 flex-1" />
        : text.isLoading ? <div className="flex justify-center py-10"><Spinner /></div>
        : typeof text.data === 'string' ? <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap">{text.data}</pre>
        : <p className="text-sm text-muted">Himo can’t show this kind of file.</p>}
    </div>
  )
}

const ENGINES: Array<[string, string]> = [
  ['GAME_UE5_LATEST', 'Unreal 5 (newest)'], ['GAME_UE5_6', 'Unreal 5.6'], ['GAME_UE5_5', 'Unreal 5.5'], ['GAME_UE5_4', 'Unreal 5.4'], ['GAME_UE5_3', 'Unreal 5.3'],
  ['GAME_UE5_2', 'Unreal 5.2'], ['GAME_UE5_1', 'Unreal 5.1'], ['GAME_UE5_0', 'Unreal 5.0'], ['GAME_UE4_27', 'Unreal 4.27'], ['GAME_UE4_26', 'Unreal 4.26'],
  ['GAME_UE4_25', 'Unreal 4.25'], ['GAME_UE4_24', 'Unreal 4.24'], ['GAME_UE4_23', 'Unreal 4.23'], ['GAME_UE4_22', 'Unreal 4.22'], ['GAME_UE4_21', 'Unreal 4.21'], ['GAME_UE4_20', 'Unreal 4.20'],
]

function AssetPane({ gameId, mod, archive, asset }: { gameId: string; mod: InstalledMod; archive: string; asset: PakAsset }) {
  const [one] = KIND_LABELS[asset.kind]
  const settings = useSettings()
  const tools = useStudioTools()
  const options = settings.data?.inspect?.[gameId] ?? {}
  const viewable = /\.uasset$/i.test(asset.path) && (asset.kind === 'mesh' || asset.kind === 'texture' || asset.kind === 'other')
  const [asked, setAsked] = useState(asset.kind === 'mesh' || asset.kind === 'texture')
  const preview = useQuery({
    queryKey: ['mod-asset', gameId, mod.key, mod.files, archive, asset.path, options.engine, options.mappings, tools.data?.find((t) => t.id === 'cue4parse')?.installed],
    queryFn: () => himo.previewModAsset(gameId, mod.key, archive, asset.path),
    enabled: viewable && asked && !/\.utoc$/i.test(archive),
    staleTime: Infinity,
    retry: false,
  })
  const missing = tools.data?.find((t) => t.id === preview.data?.missing)
  const shown = preview.data?.id ? preview.data.files[0] : undefined
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-2 text-sm font-medium"><span className="text-accent">{KIND_ICONS[asset.kind]}</span><span className="truncate">{asset.path.split('/').pop()!.replace(/\.(uasset|umap)$/i, '')}</span></div>
      {viewable && !/\.utoc$/i.test(archive) && (
        !asked ? <Button size="sm" className="self-start" icon={<Eye className="size-3.5" />} onClick={() => setAsked(true)}>Try to Show It</Button>
          : preview.isLoading ? <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg bg-surface-2 text-xs text-muted"><Spinner />Reading it out of the pak…</div>
          : missing ? <div className="rounded-lg border border-line p-3"><p className="mb-2 text-xs text-muted">To show what’s in a .pak, Himo needs {missing.name}.</p><ToolRow tool={missing} compact />{missing.note && !missing.installed && <p className="mt-2 text-[11px] text-faint">{missing.note}</p>}</div>
          : preview.error ? <p className="text-xs text-danger">{errorText(preview.error)}</p>
          : preview.data?.error ? <p className="rounded-lg bg-surface-2 p-3 text-xs text-muted">{preview.data.error}</p>
          : shown && preview.data?.id ? (
            <>
              <FileView url={exportUrl(preview.data.id, shown)} path={shown} className="h-80 min-h-64 flex-1" />
              {preview.data.files.length > 1 && <p className="text-[11px] text-faint">Also made: {preview.data.files.slice(1, 6).map((f) => f.split('/').pop()).join(', ')}{preview.data.files.length > 6 ? '…' : ''}</p>}
            </>
          ) : null
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-faint">Probably</dt><dd>{asset.kind === 'other' ? 'an Unreal asset' : `a ${one}`} <span className="text-faint">(from its name and folder)</span></dd>
        <dt className="text-faint">In</dt><dd className="font-mono break-all">{archive}</dd>
        <dt className="text-faint">Path</dt><dd className="font-mono break-all">{asset.path}</dd>
        {asset.parts.length > 1 && <><dt className="text-faint">Files</dt><dd className="font-mono">{asset.parts.map((p) => p.split('/').pop()).join(', ')}</dd></>}
      </dl>
      {viewable && <ReadOptions gameId={gameId} engine={options.engine} mappings={options.mappings} />}
      {/\.utoc$/i.test(archive) && <p className="text-xs text-muted">Unreal 5 IoStore mods (.utoc) can only be read with the game’s own files, so Himo lists what’s in them but can’t show it.</p>}
    </div>
  )
}

/** How a game's mods are read: its Unreal version, and its mappings file if it needs one. */
function ReadOptions({ gameId, engine, mappings }: { gameId: string; engine?: string; mappings?: string }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  async function save(next: { engine?: string; mappings?: string }) {
    try { client.setQueryData(['settings'], await himo.setInspectOptions(gameId, { engine, mappings, ...next })) } catch (e) { toast('error', errorText(e)) }
  }
  return (
    <div className="rounded-lg border border-line">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted hover:text-text">
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}Options for reading this game’s mods
        <span className="ml-auto text-faint">{ENGINES.find(([v]) => v === engine)?.[1] ?? 'Unreal 5 (newest)'}{mappings ? ' · mappings' : ''}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-line p-3 text-xs">
          <label className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-muted">Unreal version</span>
            <select value={engine ?? 'GAME_UE5_LATEST'} onChange={(e) => void save({ engine: e.target.value })} className="h-8 flex-1 rounded-md border border-line bg-surface px-2">
              {ENGINES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </label>
          <div className="flex items-center gap-3">
            <span className="w-28 shrink-0 text-muted">Mappings file</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={mappings}>{mappings ? mappings.split(/[\\/]/).pop() : 'None'}</span>
            <Button size="sm" onClick={() => void himo.pickMappings().then((m) => { if (m) void save({ mappings: m }) })}>Choose…</Button>
            {mappings && <Button size="sm" variant="ghost" onClick={() => void save({ mappings: '' })}>Clear</Button>}
          </div>
          <p className="text-faint">If a mesh won’t show, the version may be wrong. Many Unreal 5 games also need a mappings file (.usmap), which modding communities publish per game.</p>
        </div>
      )}
    </div>
  )
}

function Overview({ gameId, mod }: { gameId: string; mod: InstalledMod }) {
  void gameId
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">Pick a file to look at it. {mod.files} file{mod.files === 1 ? '' : 's'} in this mod.</div>
}
