import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { FolderOpen, Gamepad2, Plus, RefreshCw, Search } from 'lucide-react'
import type { Game } from '@shared/types'
import { errorText, himo, useGames } from '../lib/api'
import { GameArt } from '../components/GameArt'
import { Badge, Button, Dialog, Empty, Input, Segmented, Spinner } from '../components/ui'
import { toast } from '../App'

export function LibraryPage() {
  const { data: games, isLoading } = useGames()
  const client = useQueryClient()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'modded' | 'moddable'>('all')
  const [refreshing, setRefreshing] = useState(false)
  const [adding, setAdding] = useState(false)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (games ?? [])
      .filter((g) => !q || g.name.toLowerCase().includes(q))
      .filter((g) => filter === 'all' || (filter === 'modded' ? g.mods > 0 || !!g.steamPatches : sources(g) > 0))
  }, [games, query, filter])

  async function refresh() {
    setRefreshing(true)
    try { client.setQueryData(['games'], await himo.listGames(true)) } finally { setRefreshing(false) }
  }

  return (
    <div className="mx-auto max-w-[1400px] px-8 pt-14 pb-12">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold tracking-tight">Library</h1>
        <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'modded', label: 'Modded' }, { value: 'moddable', label: 'Has mods' }]} />
        <Input icon={<Search className="size-4" />} placeholder="Search games" value={query} onChange={(e) => setQuery(e.target.value)} className="w-60" />
        <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add a Game</Button>
        <Button icon={<RefreshCw className="size-4" />} busy={refreshing} onClick={refresh}>Refresh</Button>
      </div>

      <AddGame open={adding} onClose={() => setAdding(false)} />

      {isLoading ? (
        <div className="flex justify-center py-24"><Spinner /></div>
      ) : (games ?? []).length === 0 ? (
        <Empty icon={<Gamepad2 className="size-10" />} title="No games found">
          Install a game in Steam, Epic, GOG or Heroic, or add its folder.
        </Empty>
      ) : shown.length === 0 ? (
        <Empty title="Nothing matches">Try another search or filter.</Empty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
          {shown.map((g) => <GameTile key={g.id} game={g} />)}
        </div>
      )}
    </div>
  )
}

const STORE_NAMES: Record<Game['store'], string> = { steam: 'Steam', epic: 'Epic', gog: 'GOG', custom: 'Added' }

/** A game Himo doesn't find by itself: its folder, and the name to show. */
function AddGame({ open, onClose }: { open: boolean; onClose: () => void }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  async function choose() {
    const picked = await himo.pickFolder()
    if (!picked) return
    setPath(picked)
    if (!name) setName(picked.split(/[\\/]/).pop() ?? '')
  }
  async function add() {
    setBusy(true)
    try {
      const game = await himo.addCustomGame(name, path)
      client.setQueryData(['games'], await himo.listGames())
      onClose()
      setName(''); setPath('')
      navigate(`/game/${encodeURIComponent(game.id)}`)
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Add a game" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={!path || !name.trim()} onClick={add}>Add</Button></>}>
      <p className="mb-4 text-sm text-muted">For a game Himo doesn’t find. Use its exact name so mod sites match it.</p>
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Input placeholder="The game’s folder" value={path} readOnly className="flex-1" />
          <Button icon={<FolderOpen className="size-4" />} onClick={() => void choose()}>Choose…</Button>
        </div>
        <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </Dialog>
  )
}

function sources(g: Game): number {
  return [g.links.nexus, g.links.gamebanana, g.links.thunderstore, g.links.shiori].filter(Boolean).length
}

function GameTile({ game }: { game: Game }) {
  return (
    <Link to={`/game/${encodeURIComponent(game.id)}`} className="group flex flex-col gap-2 outline-none">
      <div className="relative aspect-[2/3] overflow-hidden rounded-xl border border-line bg-surface-2 shadow-sm transition-all group-hover:-translate-y-0.5 group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-accent">
        <GameArt game={game} className="size-full" />
        {(game.mods > 0 || !!game.steamPatches) && (
          <div className="absolute top-2 left-0">
            {/* A ribbon bookmark on games that have mods. */}
            <div className="rounded-r-md bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow">{game.enabled + (game.steamPatches ?? 0)}/{game.mods + (game.steamPatches ?? 0)}</div>
          </div>
        )}
      </div>
      <div className="min-w-0 px-0.5">
        <div className="truncate text-sm font-medium">{game.name}</div>
        <div className="flex gap-1 pt-1">
          {game.store !== 'steam' && <Badge>{STORE_NAMES[game.store]}</Badge>}
          {game.bottle && <Badge>{game.bottle}</Badge>}
          {sources(game) === 0 && <span className="text-xs text-faint">No mod sites linked</span>}
          {game.links.nexus && <Badge>Nexus</Badge>}
          {game.links.gamebanana && <Badge>GB</Badge>}
          {game.links.thunderstore && <Badge>TS</Badge>}
          {game.links.shiori && <Badge tone="accent">Shiori</Badge>}
        </div>
      </div>
    </Link>
  )
}
