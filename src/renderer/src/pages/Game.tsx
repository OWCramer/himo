import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ExternalLink, FolderOpen, ImageIcon, Info, Link2, Loader2, Play, Trash2, Wand2 } from 'lucide-react'
import type { Game, RemoteSource } from '@shared/types'
import { errorText, himo, useGame } from '../lib/api'
import { toast } from '../App'
import { GameArt } from '../components/GameArt'
import { Backdrop } from '../components/Backdrop'
import { ModList } from '../components/ModList'
import { Browse } from '../components/Browse'
import { Plugins } from '../components/Plugins'
import { SteamPatches, useSteamPatches } from '../components/SteamPatches'
import { Badge, Button, cx, Dialog, Empty, Segmented, Spinner } from '../components/ui'
import { FindOnSites, LinkDialog, type Site } from '../components/SitePicker'

/** Each game's page as the user left it (its address's query), for this run of Himo. */
const lastView = new Map<string, string>()

export function GamePage() {
  const id = decodeURIComponent(useParams().id ?? '')
  const { data, isLoading, error } = useGame(id)
  // Where the user is in the game's page (its tab, and in Browse the site, search, sort and 18+)
  // lives in the address, so going back returns to it; and it's remembered per game, so coming
  // back from elsewhere (Downloads, another game) lands there too.
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    if (params.toString()) return
    const last = lastView.get(id)
    if (last) setParams(last, { replace: true })
  }, [id, params, setParams])
  const tab: 'mods' | 'browse' = params.get('tab') === 'browse' ? 'browse' : 'mods'
  const view = (patch: Record<string, string | null>): void => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) { if (v === null || v === '') next.delete(k); else next.set(k, v) }
    lastView.set(id, next.toString())
    setParams(next, { replace: true })
  }
  const setTab = (t: 'mods' | 'browse'): void => view({ tab: t === 'browse' ? 'browse' : null })
  const [linking, setLinking] = useState<{ site?: Site } | null>(null)
  const [artwork, setArtwork] = useState(false)

  const navigate = useNavigate()
  const client = useQueryClient()
  const steamPatches = useSteamPatches(data?.game)
  const forMe = useQuery({ queryKey: ['mod-for-me', id], queryFn: () => himo.modForMe(id) })
  async function removeGame() {
    try {
      await himo.removeCustomGame(id)
      client.setQueryData(['games'], await himo.listGames())
      navigate('/')
    } catch (e) { toast('error', errorText(e)) }
  }

  if (isLoading) return <div className="flex justify-center py-24"><Spinner /></div>
  if (error || !data) return <Empty title="Game not found">{String(error ?? '')}</Empty>
  const { game } = data
  const installed = data.mods.length + steamPatches.filter((m) => m.dlc?.state === 'installed').length
  const fromSteam = <SteamPatches game={game} patches={steamPatches} />
  const ext = data.bethesda?.extender
  const withExtender = himo.platform === 'win32' && ext?.installed && ext.works ? ext.name : undefined

  return (
    <div className="pb-12">
      {/* The banner, behind the page so it reaches the window's edge under the scrollbar. */}
      <Backdrop>
        <div className="relative h-60 overflow-hidden">
          <GameArt game={game} kind="hero" className="absolute inset-0 size-full" />
          <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/70 to-bg/10" />
        </div>
      </Backdrop>
      <header className="relative h-60">
        <div className="absolute inset-x-0 bottom-0 mx-auto flex max-w-[1400px] items-end gap-5 px-8 pb-5">
          <GameArt game={game} className="hidden h-36 w-24 shrink-0 rounded-lg border border-line shadow-xl sm:block" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-3xl font-bold tracking-tight">{game.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <SourceChips game={game} />
              {game.store !== 'steam' && <Badge>{{ epic: 'Epic Games', gog: 'GOG', custom: 'Added by you', steam: 'Steam' }[game.store]}</Badge>}
              {game.bottle && <Badge>Bottle: {game.bottle}</Badge>}
              {game.windowsBuild && himo.platform === 'linux' && <Badge>Proton</Badge>}
              <button className="ml-1 inline-flex items-center gap-1 text-xs text-muted hover:text-accent" onClick={() => setLinking({})}>
                <Link2 className="size-3.5" /> Link sites
              </button>
              <button className="ml-1 inline-flex items-center gap-1 text-xs text-muted hover:text-accent" onClick={() => setArtwork(true)}>
                <ImageIcon className="size-3.5" /> Change artwork
              </button>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button icon={forMe.data?.status === 'working' ? <Loader2 className="size-4 animate-spin" /> : <Wand2 className="size-4" />} title="Your Claude Code or Codex finds mods to your taste, and installs the ones you tick" onClick={() => navigate(`/game/${encodeURIComponent(game.id)}/for-me`)}>{forMe.data?.status === 'plan' ? 'See Its Picks' : forMe.data?.status === 'working' ? 'Modding…' : 'Mod It for Me'}</Button>
            <Button icon={<FolderOpen className="size-4" />} onClick={() => void himo.openFolder(game.id, 'game')}>Game Folder</Button>
            {game.store === 'custom' && <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => void removeGame()}>Remove</Button>}
            {withExtender
              ? <Button variant="primary" icon={<Play className="size-4" />} title={`Starts it with ${withExtender}, which your mods need`} onClick={() => void himo.playWithExtender(game.id).catch((e) => toast('error', errorText(e)))}>Play</Button>
              : game.launch && <Button variant="primary" icon={<Play className="size-4" />} onClick={() => void himo.openUrl(game.launch!)}>Play</Button>}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1400px] px-8">
        {game.profile.note && (
          <div className="mt-4 flex gap-2.5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">
            <Info className="mt-0.5 size-4 shrink-0" /> <span>{game.profile.note}</span>
          </div>
        )}
        {!game.links.nexus && !game.links.gamebanana && !game.links.thunderstore && (
          <FindOnSites game={game} onSearch={(site) => setLinking({ site })} />
        )}
        <div className="mt-5 mb-5">
          <Segmented value={tab} onChange={setTab} options={[{ value: 'mods', label: `Installed${installed ? ` · ${installed}` : ''}` }, { value: 'browse', label: 'Browse' }]} />
        </div>
        {tab === 'mods' ? <>{!data.mods.length && fromSteam}<ModList detail={data} onBrowse={() => setTab('browse')} />{data.mods.length > 0 && fromSteam}{data.bethesda && <Plugins detail={data} />}</> : <Browse game={game} installed={data.mods} view={params} onView={view} />}
      </div>
      <LinkDialog game={game} open={!!linking} start={linking?.site} onClose={() => setLinking(null)} />
      <ArtworkDialog game={game} open={artwork} onClose={() => setArtwork(false)} />
    </div>
  )
}

/** The user's own pictures for a game: its cover, banner and wide header. */
type ArtKind = 'capsule' | 'header' | 'hero'

const ART_KINDS: Array<[ArtKind, string, string]> = [
  ['capsule', 'Cover', 'Tall (600×900) — the library'],
  ['hero', 'Banner', 'Wide (3840×1240) — the top of this page'],
  ['header', 'Header', 'Wide (920×430) — the sidebar'],
]

/** The game's pictures: each from a file, or picked from SteamGridDB's. */
function ArtworkDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const client = useQueryClient()
  const [browsing, setBrowsing] = useState<ArtKind | null>(null)
  useEffect(() => { if (!open) setBrowsing(null) }, [open])
  async function done(work: Promise<Game>): Promise<boolean> {
    try { await work; await client.invalidateQueries({ queryKey: ['games'] }); await client.invalidateQueries({ queryKey: ['game', game.id] }); return true }
    catch (e) { toast('error', errorText(e)); return false }
  }
  const label = browsing && ART_KINDS.find(([k]) => k === browsing)![1]
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide={!!browsing}
      title={browsing ? `${label} from SteamGridDB` : 'Artwork'}
      footer={browsing
        ? <Button icon={<ArrowLeft className="size-4" />} onClick={() => setBrowsing(null)}>Back</Button>
        : <><Button variant="ghost" onClick={() => void done(himo.clearCustomArt(game.id))}>Use the Defaults</Button><Button variant="primary" onClick={onClose}>Done</Button></>}
    >
      {browsing ? (
        <SteamGridDbPicker game={game} kind={browsing} onPick={async (url) => { if (await done(himo.setCustomArtFromSteamGridDb(game.id, browsing, url))) setBrowsing(null) }} onClose={onClose} />
      ) : (
        <div className="flex flex-col gap-3">
          {ART_KINDS.map(([kind, name, detail]) => (
            <div key={kind} className="flex items-center gap-3">
              <GameArt game={game} kind={kind} label={false} className={cx('shrink-0 rounded-md border border-line', kind === 'capsule' ? 'h-24 w-16' : 'h-12 w-28')} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{name}</div>
                <div className="text-xs text-muted">{detail}</div>
              </div>
              <Button size="sm" onClick={() => setBrowsing(kind)}>SteamGridDB</Button>
              <Button size="sm" onClick={() => void done(himo.setCustomArt(game.id, kind))}>From a File…</Button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}

function SteamGridDbPicker({ game, kind, onPick, onClose }: { game: Game; kind: ArtKind; onPick: (url: string) => Promise<void>; onClose: () => void }) {
  const navigate = useNavigate()
  const hasKey = useQuery({ queryKey: ['steamgriddb'], queryFn: () => himo.hasSteamGridDbKey() })
  const choices = useQuery({ queryKey: ['sgdb-art', game.id, kind], enabled: hasKey.data === true, queryFn: () => himo.steamGridDbArt(game.id, kind), staleTime: 10 * 60_000 })
  const [saving, setSaving] = useState<string | null>(null)

  if (hasKey.data === false) {
    return (
      <div className="flex flex-col items-start gap-3 py-2 text-sm">
        <p className="text-muted">Picking from SteamGridDB needs a free SteamGridDB API key, added in Settings.</p>
        <Button onClick={() => { onClose(); navigate('/settings') }}>Open Settings</Button>
      </div>
    )
  }
  if (hasKey.isLoading || choices.isLoading) return <div className="flex justify-center py-12"><Spinner /></div>
  if (choices.error) return <div className="text-sm text-danger">{errorText(choices.error)}</div>
  if (!choices.data?.length) return <div className="py-6 text-sm text-muted">SteamGridDB has no {kind === 'capsule' ? 'covers' : kind === 'hero' ? 'banners' : 'headers'} for {game.name}.</div>
  return (
    <div className={cx('grid gap-2', kind === 'capsule' ? 'grid-cols-5' : kind === 'hero' ? 'grid-cols-2' : 'grid-cols-3')}>
      {choices.data.map((c) => (
        <button
          key={c.id}
          disabled={!!saving}
          title={c.author ? `by ${c.author}` : undefined}
          onClick={async () => { setSaving(c.url); try { await onPick(c.url) } finally { setSaving(null) } }}
          className={cx('relative overflow-hidden rounded-md border-2 border-transparent bg-surface-2 hover:border-accent disabled:opacity-60', kind === 'capsule' ? 'aspect-[2/3]' : kind === 'hero' ? 'aspect-[31/10]' : 'aspect-[92/43]')}
        >
          <img src={c.thumb} alt="" loading="lazy" className="size-full object-cover" />
          {saving === c.url && <div className="absolute inset-0 flex items-center justify-center bg-black/40"><Spinner /></div>}
        </button>
      ))}
    </div>
  )
}

const SITE_URL: Record<'nexus' | 'gamebanana' | 'thunderstore', (v: string | number) => string> = {
  nexus: (d) => `https://www.nexusmods.com/${d}`,
  gamebanana: (id) => `https://gamebanana.com/games/${id}`,
  thunderstore: (c) => `https://thunderstore.io/c/${c}/`,
}

function SourceChips({ game }: { game: Game }) {
  const chips: Array<[RemoteSource, string, string | undefined]> = [
    ['nexus', 'Nexus Mods', game.links.nexus ? SITE_URL.nexus(game.links.nexus) : undefined],
    ['gamebanana', 'GameBanana', game.links.gamebanana ? SITE_URL.gamebanana(game.links.gamebanana) : undefined],
    ['thunderstore', 'Thunderstore', game.links.thunderstore ? SITE_URL.thunderstore(game.links.thunderstore) : undefined],
    ['shiori', 'Shiori', game.links.shiori ? 'https://github.com/OWCramer/shiori-patches' : undefined],
  ]
  return (
    <>
      {chips.filter(([, , url]) => url).map(([source, label, url]) => (
        <button key={source} onClick={() => void himo.openUrl(url!)} className="inline-flex items-center gap-1 rounded-md bg-surface/80 px-2 py-0.5 text-xs font-medium text-text backdrop-blur hover:bg-surface">
          {label} <ExternalLink className="size-3 text-faint" />
        </button>
      ))}
    </>
  )
}
