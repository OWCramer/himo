import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Box, ChevronDown, ChevronRight, FileArchive, FileText, Film, Image, Layers, Music, Puzzle, Search, Shapes, Table } from 'lucide-react'
import type { InstalledMod } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { assetSummary, KIND_LABELS, pakAssets, type AssetKind, type PakAsset } from '../lib/assets'
import { modUrl, previewKind } from '../lib/preview'
import { FileView } from './studio/Preview'
import { ToolRow, useStudioTools } from './studio/Tools'
import { cx, Dialog, Input, Spinner } from './ui'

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
                : <AssetPane archive={first.archive} asset={first.asset} />}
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

function AssetPane({ archive, asset }: { archive: string; asset: PakAsset }) {
  const [one] = KIND_LABELS[asset.kind]
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-surface-2/60 p-4">
      <div className="flex items-center gap-2 text-sm font-medium"><span className="text-accent">{KIND_ICONS[asset.kind]}</span>{asset.path.split('/').pop()!.replace(/\.(uasset|umap)$/i, '')}</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-faint">Probably</dt><dd>{asset.kind === 'other' ? 'an Unreal asset' : `a ${one}`} <span className="text-faint">(from its name and folder)</span></dd>
        <dt className="text-faint">In</dt><dd className="font-mono break-all">{archive}</dd>
        <dt className="text-faint">Path</dt><dd className="font-mono break-all">{asset.path}</dd>
        {asset.parts.length > 1 && <><dt className="text-faint">Files</dt><dd className="font-mono">{asset.parts.map((p) => p.split('/').pop()).join(', ')}</dd></>}
      </dl>
      <p className="text-xs text-muted">This is a cooked Unreal asset, packed for the game. Mods that replace a game asset use the same path as the original, so the path says what this one changes.</p>
    </div>
  )
}

function Overview({ gameId, mod }: { gameId: string; mod: InstalledMod }) {
  void gameId
  return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">Pick a file to look at it. {mod.files} file{mod.files === 1 ? '' : 's'} in this mod.</div>
}
