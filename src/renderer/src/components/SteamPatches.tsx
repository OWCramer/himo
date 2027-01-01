import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, CircleSlash, ExternalLink } from 'lucide-react'
import type { Game, ModSummary } from '@shared/types'
import { himo, useSettings } from '../lib/api'
import { viewer } from '../lib/viewer'
import { Badge, Card, cx, IconButton } from './ui'

/** The game's Shiori patches that are Steam DLC and here, on or switched off in Steam. */
export function useSteamPatches(game: Game | undefined): ModSummary[] {
  const settings = useSettings()
  const { data } = useQuery({
    // Under "browse", so changing the 18+ setting or the sites in use refreshes it too.
    queryKey: ['browse', game?.id, 'steam-dlc'],
    enabled: game?.store === 'steam' && !!game.links.shiori && !!settings.data && settings.data.sources.shiori !== false,
    queryFn: () => himo.browse(game!.id, 'shiori', { adult: true }),
    // The user may be coming back from switching one on or off in Steam.
    refetchOnWindowFocus: 'always',
  })
  return (data?.items ?? []).filter((m) => m.dlc?.state === 'installed' || m.dlc?.state === 'off')
}

/** Those patches in the Installed tab: only shown, since Steam installs, updates and removes them. */
export function SteamPatches({ game, patches }: { game: Game; patches: ModSummary[] }) {
  if (!patches.length) return null
  return (
    <Card className="my-4 overflow-hidden">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-[11px] font-semibold tracking-wider text-faint uppercase">
        From Steam
        <span className="ml-auto font-normal tracking-normal normal-case">Turn these on or off in Steam: the game’s Properties, then DLC.</span>
      </div>
      {patches.map((m) => {
        const off = m.dlc!.state === 'off'
        return (
          <div key={m.id} className={cx('flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0', off && 'opacity-60')}>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <button className="truncate font-medium hover:text-accent hover:underline" onClick={() => viewer.open({ gameId: game.id, source: m.source, modId: m.id, summary: m })}>{m.name}</button>
                {off ? <Badge tone="warn"><CircleSlash className="size-3" />Off in Steam</Badge> : <Badge tone="ok"><CheckCircle2 className="size-3" />Installed by Steam</Badge>}
              </div>
              <div className="truncate text-xs text-muted">{[m.author, m.summary].filter(Boolean).join(' · ')}</div>
            </div>
            <IconButton label="View on Steam" onClick={() => void himo.openUrl(`https://store.steampowered.com/app/${m.dlc!.appId}/`)}><ExternalLink className="size-4" /></IconButton>
          </div>
        )
      })}
    </Card>
  )
}
