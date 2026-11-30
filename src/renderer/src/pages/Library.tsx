import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Gamepad2, RefreshCw, Search } from 'lucide-react'
import type { Game } from '@shared/types'
import { himo, useGames } from '../lib/api'
import { GameArt } from '../components/GameArt'
import { Badge, Button, Empty, Input, Segmented, Spinner } from '../components/ui'

export function LibraryPage() {
  const { data: games, isLoading } = useGames()
  const client = useQueryClient()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'modded' | 'moddable'>('all')
  const [refreshing, setRefreshing] = useState(false)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (games ?? [])
      .filter((g) => !q || g.name.toLowerCase().includes(q))
      .filter((g) => filter === 'all' || (filter === 'modded' ? g.mods > 0 : sources(g) > 0))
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
        <Button icon={<RefreshCw className="size-4" />} busy={refreshing} onClick={refresh}>Refresh</Button>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-24"><Spinner /></div>
      ) : (games ?? []).length === 0 ? (
        <Empty icon={<Gamepad2 className="size-10" />} title="No Steam games found">
          Himo looks for Steam’s libraries where Steam keeps them{himo.platform === 'darwin' ? ', in CrossOver and Whisky bottles too' : himo.platform === 'linux' ? ', Flatpak Steam included' : ''}. Install a game in Steam, then Refresh.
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

function sources(g: Game): number {
  return [g.links.nexus, g.links.gamebanana, g.links.thunderstore, g.links.modworkshop, g.links.modio, g.links.shiori].filter(Boolean).length
}

function GameTile({ game }: { game: Game }) {
  return (
    <Link to={`/game/${encodeURIComponent(game.id)}`} className="group flex flex-col gap-2 outline-none">
      <div className="relative aspect-[2/3] overflow-hidden rounded-xl border border-line bg-surface-2 shadow-sm transition-all group-hover:-translate-y-0.5 group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-accent">
        <GameArt appId={game.appId} name={game.name} className="size-full" />
        {game.mods > 0 && (
          <div className="absolute top-2 left-0">
            {/* A ribbon bookmark on games that have mods. */}
            <div className="rounded-r-md bg-accent px-2 py-0.5 text-[11px] font-semibold text-white shadow">{game.enabled}/{game.mods}</div>
          </div>
        )}
      </div>
      <div className="min-w-0 px-0.5">
        <div className="truncate text-sm font-medium">{game.name}</div>
        <div className="flex gap-1 pt-1">
          {game.bottle && <Badge>{game.bottle}</Badge>}
          {sources(game) === 0 && <span className="text-xs text-faint">No mod sites linked</span>}
          {game.links.nexus && <Badge>Nexus</Badge>}
          {game.links.gamebanana && <Badge>GB</Badge>}
          {game.links.thunderstore && <Badge>TS</Badge>}
          {game.links.modworkshop && <Badge>MWS</Badge>}
          {game.links.modio && <Badge>mod.io</Badge>}
          {game.links.shiori && <Badge tone="accent">Shiori</Badge>}
        </div>
      </div>
    </Link>
  )
}
