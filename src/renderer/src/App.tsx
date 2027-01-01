import { useCallback, useEffect, useState } from 'react'
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { CircleUserRound, Download, Library, Settings as SettingsIcon, Sparkles, X } from 'lucide-react'
import type { HimoEvents, UpdateState } from '@shared/types'
import { himo, useAccount, useGames, useHimoEvent, useJobs, useLiveUpdates } from './lib/api'
import { GameArt } from './components/GameArt'
import { Button, cx, Dialog, IconButton, Ribbon } from './components/ui'
import { LibraryPage } from './pages/Library'
import { GamePage } from './pages/Game'
import { ModForMePage } from './pages/ModForMe'
import { DownloadsPage } from './pages/Downloads'
import { StudioHome, StudioProjectPage } from './pages/Studio'
import { AccountPage } from './pages/Account'
import { SettingsPage } from './pages/Settings'
import { ModDrawer } from './components/ModDrawer'
import { Onboarding } from './components/Sources'
import { AgentRequests } from './components/Agents'
import { Installers } from './components/InstallerDialog'

const mac = himo.platform === 'darwin'

export function App() {
  useLiveUpdates()
  const navigate = useNavigate()
  useHimoEvent('navigate', useCallback((to: string) => navigate(to), [navigate]))
  return (
    <div className="flex h-full">
      <Sidebar />
      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* The window's title bar: drag here to move it (its buttons are drawn over the right end). */}
        <div className="drag absolute inset-x-0 top-0 z-10 h-10" />
        <UpdateBanner />
        <div className="relative min-h-0 flex-1">
        {/* Behind the page: a banner drawn here reaches under the scrollbar to the window's edge (see Backdrop). */}
        <div id="backdrop" className="pointer-events-none absolute inset-0 overflow-hidden" />
        <div id="scroller" className="relative h-full overflow-y-auto [scrollbar-gutter:stable]">
          <Routes>
            <Route path="/" element={<LibraryPage />} />
            <Route path="/game/:id" element={<GamePage />} />
            <Route path="/game/:id/for-me" element={<ModForMePage />} />
            <Route path="/downloads" element={<DownloadsPage />} />
            <Route path="/studio" element={<StudioHome />} />
            <Route path="/studio/:id" element={<StudioProjectPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </div>
        </div>
      </main>
      <ModDrawer />
      <ConfirmInstall />
      <Installers />
      <AgentRequests />
      <Onboarding />
      <ScrollMemory />
      <Toasts />
    </div>
  )
}

/** Each page's scroll, by its address: back on a page (a game's Browse list after Downloads),
 *  it's where it was. Content can still be arriving, so it tries for a moment, until the user
 *  scrolls themselves. */
const scrolls = new Map<string, number>()
function ScrollMemory() {
  const loc = useLocation()
  const where = loc.pathname + loc.search
  useEffect(() => {
    const el = document.getElementById('scroller')
    if (!el) return
    const saved = scrolls.get(where) ?? 0
    let tries = 0
    let timer = 0
    let user = false
    const restore = (): void => {
      if (user) return
      el.scrollTop = saved
      if (Math.abs(el.scrollTop - saved) > 2 && tries++ < 25) timer = window.setTimeout(restore, 100)
    }
    timer = window.setTimeout(restore, 0)
    const stop = (): void => { user = true }
    const onScroll = (): void => { scrolls.set(where, el.scrollTop) }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('pointerdown', stop)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', stop)
      el.removeEventListener('pointerdown', stop)
    }
  }, [where])
  return null
}

function Sidebar() {
  const { data: games } = useGames()
  const { data: jobs } = useJobs()
  const { data: account } = useAccount()
  const active = jobs?.filter((j) => !['done', 'failed', 'cancelled'].includes(j.status)).length ?? 0
  const modded = (games ?? []).filter((g) => g.mods > 0 || g.steamPatches)
  const item = ({ isActive }: { isActive: boolean }) =>
    cx('flex h-9 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors', isActive ? 'bg-surface text-text shadow-sm dark:bg-surface-3' : 'text-muted hover:bg-surface/60 hover:text-text')
  return (
    <aside className={cx('flex w-60 shrink-0 flex-col border-r border-line bg-surface-2/60', mac ? 'pt-10' : 'pt-0')}>
      <div className={cx('drag flex items-center gap-2 px-5', mac ? 'pb-4' : 'h-14')}>
        <Ribbon className="size-6 text-accent" />
        <span className="text-lg font-bold tracking-tight">Himo</span>
        <span className="text-sm text-faint">紐</span>
      </div>
      <nav className="flex flex-col gap-0.5 px-3">
        <NavLink to="/" end className={item}><Library className="size-4" /> Library</NavLink>
        <NavLink to="/studio" className={item}><Sparkles className="size-4" /> AI Studio</NavLink>
        <NavLink to="/downloads" className={item}>
          <Download className="size-4" /> Downloads
          {active > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[11px] font-semibold text-white">{active}</span>}
        </NavLink>
        {account?.configured && (
          <NavLink to="/account" className={item}>
            {account.user?.avatar ? <img src={account.user.avatar} alt="" className="size-4 rounded-full" /> : <CircleUserRound className="size-4" />}
            {account.user ? account.user.name : 'Account'}
          </NavLink>
        )}
        <NavLink to="/settings" className={item}><SettingsIcon className="size-4" /> Settings</NavLink>
      </nav>
      {modded.length > 0 && (
        <>
          <div className="mt-6 px-6 pb-1.5 text-[11px] font-semibold tracking-wider text-faint uppercase">Modded</div>
          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-4">
            {modded.map((g) => (
              <NavLink key={g.id} to={`/game/${encodeURIComponent(g.id)}`} className={({ isActive }) => cx('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors', isActive ? 'bg-surface text-text shadow-sm dark:bg-surface-3' : 'text-muted hover:bg-surface/60 hover:text-text')}>
                <GameArt game={g} label={false} kind="header" className="h-6 w-12 shrink-0 rounded" />
                <span className="truncate">{g.name}</span>
                <span className="ml-auto text-xs text-faint">{g.enabled + (g.steamPatches ?? 0)}</span>
              </NavLink>
            ))}
          </div>
        </>
      )}
    </aside>
  )
}

function UpdateBanner() {
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [dismissed, setDismissed] = useState(false)
  useHimoEvent('update', setUpdate)
  if (!update || dismissed) return null
  if (update.installFailed) {
    return (
      <div className="relative z-20 mx-6 mt-11 mb-1 flex items-center gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-sm shadow-sm">
        <Sparkles className="size-4 text-warn" />
        <span className="flex-1">Himo {update.installFailed} didn’t install: Windows didn’t let its installer run. Download it and run it yourself; if Windows Security says it blocked it, allow it there.</span>
        <Button size="sm" variant="primary" onClick={() => void himo.openUrl(update.url ?? 'https://github.com/OWCramer/himo/releases')}>Download</Button>
        <IconButton label="Dismiss" onClick={() => setDismissed(true)}><X className="size-4" /></IconButton>
      </div>
    )
  }
  if (!(update.status === 'ready' || (update.status === 'available' && update.manual))) return null
  return (
    // Below the title-bar strip: the window's buttons and drag area cover the top 40px.
    <div className="relative z-20 mx-6 mt-11 mb-1 flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-4 py-2.5 text-sm shadow-sm">
      <Sparkles className="size-4 text-accent" />
      <span className="flex-1">
        {update.status === 'ready' ? `Himo ${update.version} is ready to install.` : `Himo ${update.version} is available.`}
      </span>
      {update.status === 'ready'
        ? <Button size="sm" variant="primary" onClick={() => void himo.installUpdate()}>Restart Now</Button>
        : <Button size="sm" variant="primary" onClick={() => void himo.openUrl(update.url ?? 'https://github.com/OWCramer/himo/releases/latest')}>Download</Button>}
      <IconButton label="Dismiss" onClick={() => setDismissed(true)}><X className="size-4" /></IconButton>
    </div>
  )
}

type Toast = HimoEvents['toast'] & { id: number }

let pushToast: (t: HimoEvents['toast']) => void = () => {}
/** Shows a short message in the corner (errors stay until closed). */
export function toast(kind: Toast['kind'], message: string): void { pushToast({ kind, message }) }

function Toasts() {
  const [toasts, setToasts] = useState<Toast[]>([])
  const add = useCallback((t: HimoEvents['toast']) => {
    const id = Date.now() + Math.random()
    setToasts((all) => [...all.slice(-3), { ...t, id }])
    if (t.kind !== 'error') setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 4000)
  }, [])
  useEffect(() => { pushToast = add }, [add])
  useHimoEvent('toast', add)
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-50 flex w-80 flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className={cx('pointer-events-auto flex items-start gap-2 rounded-xl border bg-surface p-3 text-sm shadow-lg', t.kind === 'error' ? 'border-danger/40' : 'border-line')}>
          <span className={cx('mt-1.5 size-2 shrink-0 rounded-full', t.kind === 'error' ? 'bg-danger' : t.kind === 'success' ? 'bg-ok' : 'bg-accent')} />
          <span className="selectable flex-1">{t.message}</span>
          <button aria-label="Dismiss" className="text-faint hover:text-text" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}><X className="size-3.5" /></button>
        </div>
      ))}
    </div>
  )
}

/** A download a web page asked for (Nexus's "Mod Manager Download", GameBanana's 1-Click Install)
 *  that Himo didn't start: shown before anything downloads. */
function ConfirmInstall() {
  const [ask, setAsk] = useState<HimoEvents['confirm-install'] | null>(null)
  useHimoEvent('confirm-install', setAsk)
  const mod = useQuery({
    queryKey: ['mod', ask?.gameId, ask?.source, ask?.modId],
    enabled: !!ask,
    queryFn: () => himo.modDetail(ask!.gameId, ask!.source, ask!.modId),
  })
  const answer = (install: boolean): void => {
    if (ask) void himo.confirmInstall(ask.token, install)
    setAsk(null)
  }
  const file = mod.data?.files.find((f) => f.id === ask?.fileId)
  return (
    <Dialog open={!!ask} onClose={() => answer(false)} title={`Install from ${ask?.source === 'gamebanana' ? 'GameBanana' : 'Nexus Mods'}?`} footer={<><Button onClick={() => answer(false)}>Cancel</Button><Button variant="primary" onClick={() => answer(true)}>Install</Button></>}>
      <p className="text-sm">
        <b>{mod.data?.name ?? `Mod ${ask?.modId}`}</b>{file ? ` (${file.name})` : ''} for <b>{ask?.gameName}</b>
        {mod.data?.author ? <span className="text-muted"> · by {mod.data.author}</span> : null}
      </p>
      <p className="mt-2 text-xs text-muted">A download link from your browser. Only install it if you clicked it.</p>
    </Dialog>
  )
}
