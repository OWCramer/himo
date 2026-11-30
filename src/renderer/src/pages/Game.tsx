import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { ExternalLink, FolderOpen, Info, Link2, Play } from 'lucide-react'
import type { Game, GameLinks, RemoteSource } from '@shared/types'
import { himo, useGame } from '../lib/api'
import { GameArt } from '../components/GameArt'
import { ModList } from '../components/ModList'
import { Browse } from '../components/Browse'
import { Badge, Button, Dialog, Empty, Input, Segmented, Spinner } from '../components/ui'
import { toast } from '../App'

export function GamePage() {
  const id = decodeURIComponent(useParams().id ?? '')
  const { data, isLoading, error } = useGame(id)
  const [params] = useSearchParams()
  const [tab, setTab] = useState<'mods' | 'browse'>(params.get('tab') === 'browse' ? 'browse' : 'mods')
  // Each game opens on its installed mods (or the tab the link asks for).
  useEffect(() => setTab(params.get('tab') === 'browse' ? 'browse' : 'mods'), [id, params])
  const [linking, setLinking] = useState(false)

  if (isLoading) return <div className="flex justify-center py-24"><Spinner /></div>
  if (error || !data) return <Empty title="Game not found">{String(error ?? '')}</Empty>
  const { game } = data

  return (
    <div className="pb-12">
      <header className="relative h-60 overflow-hidden">
        <GameArt appId={game.appId} name={game.name} kind="hero" className="absolute inset-0 size-full" />
        <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/70 to-bg/10" />
        <div className="absolute inset-x-0 bottom-0 mx-auto flex max-w-[1400px] items-end gap-5 px-8 pb-5">
          <GameArt appId={game.appId} name={game.name} className="hidden h-36 w-24 shrink-0 rounded-lg border border-line shadow-xl sm:block" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-3xl font-bold tracking-tight">{game.name}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <SourceChips game={game} />
              {game.bottle && <Badge>Bottle: {game.bottle}</Badge>}
              {game.windowsBuild && himo.platform === 'linux' && <Badge>Proton</Badge>}
              <button className="ml-1 inline-flex items-center gap-1 text-xs text-muted hover:text-accent" onClick={() => setLinking(true)}>
                <Link2 className="size-3.5" /> Link sites
              </button>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button icon={<FolderOpen className="size-4" />} onClick={() => void himo.openFolder(game.id, 'game')}>Game Folder</Button>
            <Button variant="primary" icon={<Play className="size-4" />} onClick={() => void himo.openUrl(`steam://rungameid/${game.appId}`)}>Play</Button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1400px] px-8">
        {game.profile.note && (
          <div className="mt-4 flex gap-2.5 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">
            <Info className="mt-0.5 size-4 shrink-0" /> <span>{game.profile.note}</span>
          </div>
        )}
        <div className="mt-5 mb-5">
          <Segmented value={tab} onChange={setTab} options={[{ value: 'mods', label: `Installed${data.mods.length ? ` · ${data.mods.length}` : ''}` }, { value: 'browse', label: 'Browse' }]} />
        </div>
        {tab === 'mods' ? <ModList detail={data} onBrowse={() => setTab('browse')} /> : <Browse game={game} installed={data.mods} />}
      </div>
      <LinkDialog game={game} open={linking} onClose={() => setLinking(false)} />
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

/** Accepts a site's own URL as well as the bare id: nexusmods.com/<domain>, gamebanana.com/games/<id>, thunderstore.io/c/<community>. */
function parseLinks(nexus: string, gb: string, ts: string): GameLinks {
  const n = /nexusmods\.com\/([\w-]+)/i.exec(nexus)?.[1] ?? nexus.trim()
  const g = /gamebanana\.com\/games\/(\d+)/i.exec(gb)?.[1] ?? gb.trim()
  const t = /thunderstore\.io\/c\/([\w-]+)/i.exec(ts)?.[1] ?? ts.trim()
  return { nexus: n || undefined, gamebanana: g && /^\d+$/.test(g) ? Number(g) : undefined, thunderstore: t || undefined }
}

function LinkDialog({ game, open, onClose }: { game: Game; open: boolean; onClose: () => void }) {
  const [nexus, setNexus] = useState(game.links.nexus ?? '')
  const [gb, setGb] = useState(game.links.gamebanana ? String(game.links.gamebanana) : '')
  const [ts, setTs] = useState(game.links.thunderstore ?? '')
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      await himo.setLinks(game.id, parseLinks(nexus, gb, ts))
      onClose()
      toast('success', 'Saved the links.')
    } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Link mod sites" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={save}>Save</Button></>}>
      <p className="mb-4 text-sm text-muted">Himo matches games to mod sites by name. If it found the wrong page, or none, paste the game’s page from each site.</p>
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 text-sm font-medium">Nexus Mods<Input placeholder="nexusmods.com/skyrimspecialedition" value={nexus} onChange={(e) => setNexus(e.target.value)} /></label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">GameBanana<Input placeholder="gamebanana.com/games/8609" value={gb} onChange={(e) => setGb(e.target.value)} /></label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">Thunderstore<Input placeholder="thunderstore.io/c/lethal-company" value={ts} onChange={(e) => setTs(e.target.value)} /></label>
      </div>
    </Dialog>
  )
}
