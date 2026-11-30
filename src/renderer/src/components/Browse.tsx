import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Download, Heart, Search, SearchX } from 'lucide-react'
import { SOURCE_NAMES, type BrowseQuery, type Game, type InstalledMod, type ModSummary, type RemoteSource } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { ago, count } from '../lib/format'
import { Badge, Empty, Input, Segmented, Spinner, cx } from './ui'
import { ModDrawer } from './ModDrawer'

export function Browse({ game, installed }: { game: Game; installed: InstalledMod[] }) {
  const modioKey = useQuery({ queryKey: ['service-key', 'modio'], queryFn: () => himo.hasServiceKey('modio') })
  const sources = useMemo(() => {
    const all: RemoteSource[] = []
    if (game.links.shiori) all.push('shiori')
    if (game.links.thunderstore) all.push('thunderstore')
    if (game.links.nexus) all.push('nexus')
    if (game.links.gamebanana) all.push('gamebanana')
    if (game.links.modworkshop) all.push('modworkshop')
    if (game.links.modio || modioKey.data) all.push('modio')
    // Every Steam game can have a Workshop; the tab says when it doesn't, or needs a key.
    all.push('workshop')
    return all
  }, [game.links, modioKey.data])
  const [source, setSource] = useState<RemoteSource | undefined>(sources[0])
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [sort, setSort] = useState<NonNullable<BrowseQuery['sort']>>('popular')
  const [open, setOpen] = useState<ModSummary | null>(null)

  useEffect(() => { if (!source || !sources.includes(source)) setSource(sources[0]) }, [sources, source])
  useEffect(() => { const t = setTimeout(() => setDebounced(query), 350); return () => clearTimeout(t) }, [query])

  const list = useInfiniteQuery({
    queryKey: ['browse', game.id, source, debounced, sort],
    enabled: !!source,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => himo.browse(game.id, source!, { query: debounced, sort, page: pageParam }),
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length : undefined),
  })

  if (sources.length === 0) {
    return <Empty icon={<SearchX className="size-10" />} title="No mod sites linked">Himo didn’t find this game on Nexus Mods, GameBanana or Thunderstore. Use <b>Link sites</b> above to point it at the right pages.</Empty>
  }

  // Lists can shift between pages (a mod updated meanwhile); show each mod once.
  const items = [...new Map((list.data?.pages.flatMap((p) => p.items) ?? []).map((m) => [`${m.source}:${m.id}`, m])).values()]
  const unavailable = list.data?.pages[0]?.unavailable
  const isInstalled = (m: ModSummary) => installed.some((i) => i.source === m.source && i.sourceId === m.id)

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented value={source ?? sources[0]!} onChange={setSource} options={sources.map((s) => ({ value: s, label: SOURCE_NAMES[s] }))} />
        <Input icon={<Search className="size-4" />} placeholder={`Search ${SOURCE_NAMES[source ?? sources[0]!]}`} value={query} onChange={(e) => setQuery(e.target.value)} className="w-72" />
        {source !== 'shiori' && (
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-9 rounded-lg border border-line bg-surface px-2 text-sm outline-none">
            <option value="popular">Most downloaded</option>
            <option value="updated">Recently updated</option>
            <option value="new">Newest</option>
          </select>
        )}
      </div>

      {list.isLoading ? (
        <div className="flex justify-center py-20"><Spinner /></div>
      ) : list.error ? (
        <Empty title="Couldn’t load mods">{errorText(list.error)}</Empty>
      ) : unavailable ? (
        <Empty title="Nothing here">{unavailable}</Empty>
      ) : items.length === 0 ? (
        <Empty title="No mods found">{debounced ? 'Try other words.' : 'This site has no mods for the game yet.'}</Empty>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {items.map((m) => <ModCard key={`${m.source}:${m.id}`} mod={m} installed={isInstalled(m)} onOpen={() => setOpen(m)} />)}
          </div>
          <LoadMore hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onLoad={() => void list.fetchNextPage()} pages={list.data?.pages.length ?? 0} />
        </>
      )}
      <ModDrawer game={game} mod={open} installed={open ? isInstalled(open) : false} onClose={() => setOpen(null)} />
    </div>
  )
}

function ModCard({ mod, installed, onOpen }: { mod: ModSummary; installed: boolean; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="group flex flex-col overflow-hidden rounded-xl border border-line bg-surface text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md">
      <div className={cx('relative aspect-video w-full overflow-hidden bg-surface-2', mod.source === 'thunderstore' && 'flex items-center justify-center')}>
        {mod.thumbnail
          ? <img src={mod.thumbnail} alt="" loading="lazy" className={cx(mod.source === 'thunderstore' ? 'size-24 rounded-lg' : 'size-full object-cover')} />
          : <div className="flex size-full items-center justify-center p-4 text-center text-sm font-semibold text-faint">{mod.name}</div>}
        <div className="absolute top-2 right-2 flex gap-1">
          {mod.adult && <Badge tone="warn">18+</Badge>}
          {installed && <Badge tone="ok">Installed</Badge>}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="line-clamp-1 font-semibold">{mod.name}</div>
        <div className="line-clamp-2 min-h-[2.5em] text-xs text-muted">{mod.summary}</div>
        <div className="mt-auto flex items-center gap-3 pt-2 text-xs text-faint">
          <span className="truncate">{mod.author}</span>
          <span className="ml-auto flex shrink-0 items-center gap-3">
            {mod.downloads !== undefined && <span className="flex items-center gap-1"><Download className="size-3" />{count(mod.downloads)}</span>}
            {mod.likes !== undefined && <span className="flex items-center gap-1"><Heart className="size-3" />{count(mod.likes)}</span>}
            {mod.updated && <span>{ago(mod.updated)}</span>}
          </span>
        </div>
      </div>
    </button>
  )
}

/**
 * Infinite scrolling: the next page loads as this nears the bottom of the window. It keeps loading
 * while it's still in view, because a page can come back short (18+ mods filtered out of it).
 */
function LoadMore({ hasMore, loading, failed, onLoad, pages }: { hasMore: boolean; loading: boolean; failed: boolean; onLoad: () => void; pages: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      root: document.getElementById('scroller'),
      rootMargin: '0px 0px 800px 0px',
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (visible && hasMore && !loading && !failed) onLoad()
  }, [visible, hasMore, loading, failed, pages, onLoad])
  return (
    <div ref={ref} className="flex h-20 items-center justify-center">
      {loading ? <Spinner /> : failed ? (
        <button className="text-sm text-accent hover:underline" onClick={onLoad}>Couldn’t load more. Try again</button>
      ) : !hasMore && pages > 1 ? <span className="text-sm text-faint">That’s everything.</span> : null}
    </div>
  )
}
