import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ExternalLink, Search, SearchX } from 'lucide-react'
import { SOURCE_NAMES, type Game, type GameLinks, type LinkableSite, type SiteGame } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { count } from '../lib/format'
import { Badge, Button, Card, cx, Dialog, Input, Segmented, Spinner } from './ui'
import { toast } from '../App'

export type Site = LinkableSite
const SITES: Site[] = ['nexus', 'gamebanana', 'thunderstore', 'modworkshop', 'modio']

function linked(game: Game, site: Site): string | undefined {
  const v = game.links[site]
  return v === undefined ? undefined : String(v)
}

function asLinks(site: Site, id: string | undefined): GameLinks {
  if (site === 'gamebanana' || site === 'modworkshop' || site === 'modio') return { [site]: id ? Number(id) : undefined }
  return { [site]: id }
}

/** A site's page pasted in place of a search: nexusmods.com/<domain>, gamebanana.com/games/<id>, thunderstore.io/c/<community>. */
function fromUrl(site: Site, text: string): string | undefined {
  const m = site === 'nexus' ? /nexusmods\.com\/([\w-]+)/i.exec(text)
    : site === 'gamebanana' ? /gamebanana\.com\/games\/(\d+)/i.exec(text)
    : site === 'modworkshop' ? /modworkshop\.net\/g\/(\d+)/i.exec(text)
    : site === 'thunderstore' ? /thunderstore\.io\/c\/([\w-]+)/i.exec(text)
    : null // mod.io's links name a game, not its number: search for it instead.
  return m?.[1]
}

function useSiteGames(game: Game, site: Site, query: string) {
  return useQuery({
    queryKey: ['site-games', game.id, site, query],
    queryFn: () => himo.findSiteGames(game.id, site, query || undefined),
    staleTime: 10 * 60_000,
  })
}

async function link(game: Game, site: Site, id: string | undefined, client: ReturnType<typeof useQueryClient>): Promise<void> {
  try {
    await himo.setLinks(game.id, asLinks(site, id))
    await client.invalidateQueries({ queryKey: ['game', game.id] })
    await client.invalidateQueries({ queryKey: ['games'] })
    await client.invalidateQueries({ queryKey: ['browse', game.id] })
  } catch (e) {
    toast('error', errorText(e))
  }
}

/** One site's search: its games ranked against the Steam name (or what's typed), each one a click away from being linked. */
function SiteSearch({ game, site }: { game: Game; site: Site }) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  useEffect(() => { const t = setTimeout(() => setQuery(text.trim()), 350); return () => clearTimeout(t) }, [text])
  const pasted = fromUrl(site, text)
  const results = useSiteGames(game, site, pasted ? '' : query)
  const current = linked(game, site)
  return (
    <div className="flex flex-col gap-3">
      <Input icon={<Search className="size-4" />} placeholder={site === 'modio' ? 'Search mod.io' : `Search ${SOURCE_NAMES[site]}, or paste the game’s page`} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      {pasted ? (
        <Row name={pasted} detail="From the link you pasted" chosen={current === pasted} onChoose={() => void link(game, site, pasted, client)} />
      ) : results.isLoading ? (
        <div className="flex justify-center py-6"><Spinner /></div>
      ) : results.error ? (
        <div className="text-sm text-danger">{errorText(results.error)}</div>
      ) : (results.data ?? []).length === 0 ? (
        <div className="flex items-center gap-2 py-4 text-sm text-muted"><SearchX className="size-4" /> {site === 'modio' && !query ? 'No match by name. Search mod.io (it needs your API key in Settings).' : 'No games by that name. Try fewer words.'}</div>
      ) : (
        <div className="flex flex-col gap-1">
          {(results.data ?? []).map((g) => (
            <Row key={g.id} game={g} name={g.name} chosen={current === g.id} onChoose={() => void link(game, site, g.id, client)} />
          ))}
        </div>
      )}
      {current && (
        <button className="w-fit text-xs text-faint hover:text-danger" onClick={() => void link(game, site, undefined, client)}>Unlink {SOURCE_NAMES[site]}</button>
      )}
    </div>
  )
}

function Row({ game, name, detail, chosen, onChoose }: { game?: SiteGame; name: string; detail?: string; chosen: boolean; onChoose: () => void }) {
  return (
    <div className={cx('flex items-center gap-3 rounded-lg border px-3 py-2', chosen ? 'border-accent bg-accent-soft/40' : 'border-line')}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{name}</span>
          {game && game.score >= 0.95 && <Badge tone="ok">Same name</Badge>}
        </div>
        <div className="text-xs text-muted">{detail ?? (game?.mods ? `${count(game.mods)} mods` : game?.url.replace(/^https:\/\/(www\.)?/, ''))}</div>
      </div>
      {game && <button title="Open on the site" className="text-faint hover:text-text" onClick={() => void himo.openUrl(game.url)}><ExternalLink className="size-4" /></button>}
      {chosen ? <Badge tone="accent"><Check className="size-3" />Linked</Badge> : <Button size="sm" onClick={onChoose}>Link</Button>}
    </div>
  )
}

export function LinkDialog({ game, open, onClose, start }: { game: Game; open: boolean; onClose: () => void; start?: Site }) {
  const [site, setSite] = useState<Site>(start ?? 'nexus')
  useEffect(() => { if (open && start) setSite(start) }, [open, start])
  return (
    <Dialog wide open={open} onClose={onClose} title={`Link ${game.name} to mod sites`} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <p className="mb-4 text-sm text-muted">Himo links a game by itself when a site has it under the same name. Pick the right game here when it didn’t, or when it picked wrong.</p>
      <div className="mb-4">
        <Segmented value={site} onChange={setSite} options={SITES.map((s) => ({ value: s, label: <span className="flex items-center gap-1.5">{SOURCE_NAMES[s]}{linked(game, s) && <Check className="size-3.5 text-ok" />}</span> }))} />
      </div>
      <SiteSearch key={site} game={game} site={site} />
    </Dialog>
  )
}

/** Shown on a game no mod site is linked to: each site's best guess, linked in a click. */
export function FindOnSites({ game, onSearch }: { game: Game; onSearch: (site?: Site) => void }) {
  const client = useQueryClient()
  const guesses = SITES.map((site) => ({ site, query: useSiteGames(game, site, '') }))
  const loading = guesses.some((g) => g.query.isLoading)
  const found = guesses.map((g) => ({ site: g.site, best: g.query.data?.[0] })).filter((g) => g.best && g.best.score >= 0.5)
  // A visual novel with Shiori patches usually has no other mod site: no need to say so.
  if (!loading && found.length === 0 && game.links.shiori) return null
  return (
    <Card className="mt-4 p-4">
      <div className="mb-1 font-semibold">Find {game.name} on mod sites</div>
      <p className="mb-3 text-sm text-muted">Himo didn’t find this game under the same name on a mod site.{found.length ? ' Are these it?' : ''}</p>
      {loading ? <Spinner /> : (
        <div className="flex flex-col gap-1.5">
          {found.map(({ site, best }) => (
            <div key={site} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2">
              <span className="w-28 shrink-0 text-xs font-semibold tracking-wide text-faint uppercase">{SOURCE_NAMES[site]}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{best!.name}</span>
              {best!.mods ? <span className="text-xs text-muted">{count(best!.mods)} mods</span> : null}
              <button title="Open on the site" className="text-faint hover:text-text" onClick={() => void himo.openUrl(best!.url)}><ExternalLink className="size-4" /></button>
              <Button size="sm" variant="primary" onClick={() => void link(game, site, best!.id, client)}>Link</Button>
              <Button size="sm" variant="ghost" onClick={() => onSearch(site)}>Other…</Button>
            </div>
          ))}
          {found.length === 0 && <div className="text-sm text-muted">No close matches.</div>}
        </div>
      )}
      <Button className="mt-3" icon={<Search className="size-4" />} onClick={() => onSearch()}>Search the sites…</Button>
    </Card>
  )
}
