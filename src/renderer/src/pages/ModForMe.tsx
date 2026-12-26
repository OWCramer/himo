import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, CircleAlert, ExternalLink, Loader2, Play, RotateCcw, Square, Undo2, Wand2 } from 'lucide-react'
import type { GameDetail, Job, ModForMe, ModForMeAnswers, ModForMeWant, ModPick, StudioAgentId, StudioItem } from '@shared/types'
import { errorText, himo, useGame, useJobs, useSettings } from '../lib/api'
import { bytes, plural } from '../lib/format'
import { AssistantText, NoAgent, SITES, useAgents } from './Studio'
import { Badge, Button, Card, cx, Dialog, Empty, IconButton, Segmented, Spinner, Switch } from '../components/ui'
import { toast } from '../App'

const WANTS: Array<[ModForMeWant, string]> = [
  ['graphics', 'Better graphics'], ['performance', 'Smoother, fewer bugs'], ['motion', 'Physics & animation'], ['looks', 'Outfits & looks'],
  ['sound', 'Sound & music'], ['interface', 'Menus & convenience'], ['content', 'New content'], ['gameplay', 'Changes to how it plays'],
]
const START: ModForMeAnswers = { want: ['graphics', 'performance'], amount: 'good', firstTime: true, noCheats: true, adult: 'none', notes: '', plan: true }

/** "Mod It for Me": a few questions, then the user's own agent looks for mods, they tick the ones they want, and it installs them. */
export function ModForMePage() {
  const id = decodeURIComponent(useParams().id ?? '')
  const navigate = useNavigate()
  const { data, isLoading } = useGame(id)
  const run = useQuery({ queryKey: ['mod-for-me', id], queryFn: () => himo.modForMe(id) })
  if (isLoading || run.isLoading) return <div className="flex justify-center py-24"><Spinner /></div>
  if (!data) return <Empty title="Game not found" />
  return (
    <div className="mx-auto max-w-[920px] px-8 pt-14 pb-12">
      <div className="mb-6 flex items-start gap-3">
        <IconButton label={`Back to ${data.game.name}`} className="mt-0.5" onClick={() => navigate(`/game/${encodeURIComponent(id)}`)}><ArrowLeft className="size-4" /></IconButton>
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Wand2 className="size-6 shrink-0 text-accent" /><span className="truncate">Mod {data.game.name} for me</span></h1>
          <p className="mt-1 text-sm text-muted">Say what you’d like. Your own Claude Code or Codex finds mods that fit, checks that they work together, and installs them.</p>
        </div>
      </div>
      {run.data ? <Running m={run.data} detail={data} /> : <Questions detail={data} />}
    </div>
  )
}

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><div className="mb-2 text-sm font-semibold">{title}</div>{children}</div>
}

function Questions({ detail }: { detail: GameDetail }) {
  const { game } = detail
  const client = useQueryClient()
  const agents = useAgents()
  const settings = useSettings()
  const pc = useQuery({ queryKey: ['pc'], queryFn: () => himo.pcSummary(), staleTime: Infinity })
  const nexus = useQuery({ queryKey: ['nexus'], queryFn: () => himo.nexusStatus(), staleTime: Infinity, gcTime: Infinity, enabled: !!game.links.nexus })
  const [a, setA] = useState<ModForMeAnswers>(START)
  const [picked, setPicked] = useState<StudioAgentId>()
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<ModForMeAnswers>): void => setA((x) => ({ ...x, ...patch }))
  const installed = (agents.data ?? []).filter((x) => x.path)
  const agent = picked ?? installed[0]?.id
  if (agents.isLoading) return <div className="flex justify-center py-16"><Spinner /></div>
  if (!agent) return <NoAgent what="This" agents={agents.data ?? []} onCheck={() => void agents.refetch()} checking={agents.isFetching} />
  async function start() {
    setBusy(true)
    try { client.setQueryData(['mod-for-me', game.id], await himo.modForMeStart(game.id, a, agent!)) } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Card className="p-6">
      <div className="flex flex-col gap-6">
        <Row title="What would you like?">
          <div className="flex flex-wrap gap-2">
            {WANTS.map(([w, label]) => {
              const on = a.want.includes(w)
              return <button key={w} aria-pressed={on} onClick={() => set({ want: on ? a.want.filter((x) => x !== w) : [...a.want, w] })} className={cx('inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm', on ? 'border-accent/60 bg-accent-soft text-accent' : 'border-line text-muted hover:border-accent/40 hover:text-text')}>{on && <Check className="size-3.5" />}{label}</button>
            })}
          </div>
        </Row>
        <Row title="How many mods?">
          <Segmented value={a.amount} onChange={(amount) => set({ amount })} options={[{ value: 'few', label: 'Just the essentials' }, { value: 'good', label: 'A good set' }, { value: 'lots', label: 'As many as fit' }]} />
        </Row>
        <div className="grid gap-6 sm:grid-cols-2">
          <Row title="Have you played it before?">
            <Segmented value={a.firstTime ? 'first' : 'again'} onChange={(v) => set({ firstTime: v === 'first' })} options={[{ value: 'first', label: 'First time' }, { value: 'again', label: 'Yes' }]} />
            <p className="mt-1.5 text-xs text-muted">{a.firstTime ? 'Keeps the story as it was made, and avoids spoilers.' : 'Mods can change the story too.'}</p>
          </Row>
          <Row title="Mods that make it easier?">
            <Segmented value={a.noCheats ? 'no' : 'yes'} onChange={(v) => set({ noCheats: v === 'no' })} options={[{ value: 'no', label: 'No cheats' }, { value: 'yes', label: 'Fine by me' }]} />
          </Row>
          {settings.data?.showAdult && (
            <Row title="18+ mods?">
              <Segmented value={a.adult} onChange={(adult) => set({ adult })} options={[{ value: 'none', label: 'None' }, { value: 'some', label: 'If they fit' }, { value: 'more', label: 'Include some' }]} />
            </Row>
          )}
          {installed.length > 1 && (
            <Row title="Who should do it?">
              <Segmented value={agent} onChange={setPicked} options={installed.map((x) => ({ value: x.id, label: x.name }))} />
            </Row>
          )}
        </div>
        <Row title="Anything else?">
          <textarea aria-label="Anything else?" rows={3} maxLength={4000} value={a.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="A mod you’ve heard about, a style you like, something to leave alone…" className="w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none placeholder:text-faint focus:border-accent/60 focus:ring-2 focus:ring-accent/15" />
        </Row>
        <div className="flex items-center gap-4 rounded-lg border border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Show me the list first</div>
            <div className="mt-0.5 text-xs text-muted">{a.plan ? 'Nothing is installed until you’ve ticked the mods you want.' : 'It installs what it picks without asking. A mod page written to trick it could get something installed you wouldn’t have chosen.'}</div>
          </div>
          <Switch label="Show me the list first" checked={a.plan} onChange={(plan) => set({ plan })} />
        </div>
        <div className="flex items-end gap-4">
          <p className="min-w-0 flex-1 text-xs text-faint">
            {pc.data && <>It’s told what your PC has, to pick what runs well: {pc.data}. </>}It uses your {installed.find((x) => x.id === agent)?.name} account.
            {nexus.data && !nexus.data.premium && ' Without Nexus Premium, you’ll click “Slow download” on Nexus Mods for each mod from there.'}
          </p>
          <Button variant="primary" icon={<Wand2 className="size-4" />} busy={busy} disabled={!a.want.length && !a.notes.trim()} onClick={() => void start()}>{a.plan ? 'Find Mods' : 'Mod It'}</Button>
        </div>
      </div>
    </Card>
  )
}

/** Its work so far: what was said, the list to tick, and what to do next. */
function Running({ m, detail }: { m: ModForMe; detail: GameDetail }) {
  const { game } = detail
  const client = useQueryClient()
  const jobs = useJobs()
  const [off, setOff] = useState<{ of: string; ids: Set<string> }>({ of: '', ids: new Set() })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [undoing, setUndoing] = useState(false)
  const working = m.status === 'working'
  // A new list starts with everything ticked.
  const listId = m.picks.map((p) => p.id).join()
  const unticked = off.of === listId ? off.ids : new Set<string>()
  const chosen = m.picks.filter((p) => !unticked.has(p.id))
  const toggle = (id: string): void => { const ids = new Set(unticked); if (ids.has(id)) ids.delete(id); else ids.add(id); setOff({ of: listId, ids }) }
  async function act(name: string, work: () => Promise<ModForMe | void>): Promise<boolean> {
    setBusy(name)
    try { const next = await work(); if (next) client.setQueryData(['mod-for-me', game.id], next); return true } catch (e) { toast('error', errorText(e)); return false } finally { setBusy('') }
  }
  const step = m.items.findLast((i) => i.kind === 'tool')
  const looked = m.items.filter((i) => i.kind === 'tool').length
  const added = detail.mods.filter((x) => m.added.includes(x.key)).length
  const mine = (jobs.data ?? []).filter((j) => j.gameId === game.id && !['done', 'failed', 'cancelled'].includes(j.status))
  const waiting = mine.find((j) => j.status === 'waiting')

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex items-center gap-3 px-4 py-3">
        {working ? <Loader2 className="size-5 shrink-0 animate-spin text-accent" /> : m.status === 'failed' ? <CircleAlert className="size-5 shrink-0 text-danger" /> : <Check className="size-5 shrink-0 text-ok" />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{TITLE(m, added)}</div>
          <div className="truncate text-xs text-muted">{working ? (step?.kind === 'tool' ? `${step.name}${step.detail ? ` · ${step.detail}` : ''}` : 'Getting started…') : looked ? `${plural(looked, 'step')} taken` : ''}</div>
        </div>
        {working ? <Button icon={<Square className="size-3.5" />} onClick={() => void act('stop', () => himo.modForMeStop(game.id))}>Stop</Button> : (
          <>
            {added > 0 && <Button variant="ghost" icon={<Undo2 className="size-4" />} busy={busy === 'undo'} onClick={() => setUndoing(true)}>Undo</Button>}
            <Button variant="ghost" icon={<RotateCcw className="size-4" />} busy={busy === 'close'} title="Clears this and asks again. Its mods stay." onClick={() => void act('close', async () => { await himo.modForMeClose(game.id); client.setQueryData(['mod-for-me', game.id], null) })}>Start Over</Button>
            {m.status === 'done' && added > 0 && game.launch && <Button variant="primary" icon={<Play className="size-4" />} onClick={() => void himo.openUrl(game.launch!)}>Play</Button>}
          </>
        )}
      </Card>

      {waiting && <div className="rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">{waiting.title}: {waiting.message}</div>}
      {mine.length > 0 && !waiting && <Link to="/downloads" className="text-xs text-muted hover:text-accent">{mine.length === 1 ? progress(mine[0]!) : `${mine.length} going`} · see Downloads</Link>}

      {m.items.filter((i) => i.kind !== 'tool').map((i) => <Said key={i.id} item={i} />)}

      {m.picks.length > 0 && <Picks m={m} detail={detail} chosen={chosen} onToggle={toggle} />}

      {m.open && !working && (
        <div className="sticky bottom-4 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-lg">
          <div className="min-w-0 flex-1 text-sm text-muted">{chosen.length} of {m.picks.length} ticked{chosen.some((p) => p.size) ? ` · about ${bytes(chosen.reduce((n, p) => n + (p.size ?? 0), 0))} to download` : ''}</div>
          <Button variant="ghost" onClick={() => setOff({ of: listId, ids: chosen.length ? new Set(m.picks.map((p) => p.id)) : new Set() })}>{chosen.length ? 'Untick All' : 'Tick All'}</Button>
          <Button variant="primary" icon={<Wand2 className="size-4" />} busy={busy === 'install'} disabled={!chosen.length} onClick={() => void act('install', () => himo.modForMeInstall(game.id, chosen.map((p) => p.id)))}>Install {plural(chosen.length, 'mod')}</Button>
        </div>
      )}

      {!working && (
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void act('say', () => himo.modForMeSay(game.id, text)).then((ok) => { if (ok) setText('') }) }}>
          <textarea aria-label="Ask for a change" rows={2} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} placeholder={m.open ? 'Or ask for a change: “more music, no outfits”…' : 'Ask for more, or for a change…'} className="min-w-0 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none placeholder:text-faint focus:border-accent/60 focus:ring-2 focus:ring-accent/15" />
          <Button type="submit" busy={busy === 'say'} disabled={!text.trim()}>Send</Button>
        </form>
      )}

      <Dialog open={undoing} onClose={() => setUndoing(false)} title={`Take out ${plural(added, 'mod')}?`} footer={<><Button onClick={() => setUndoing(false)}>Cancel</Button><Button variant="primary" className="!bg-danger" onClick={() => { setUndoing(false); void act('undo', () => himo.modForMeUndo(game.id)) }}>Take Them Out</Button></>}>
        <p className="text-sm text-muted">Uninstalls the mods this added. The ones you had before stay as they are.</p>
      </Dialog>
    </div>
  )
}

const TITLE = (m: ModForMe, added: number): string => {
  if (m.status === 'working') return m.phase === 'look' ? 'Looking for mods…' : 'Installing…'
  if (m.status === 'plan') return 'Here’s what it found. Tick the ones you want.'
  if (m.status === 'failed') return 'It ran into a problem'
  if (m.status === 'stopped') return `Stopped${added ? `, with ${plural(added, 'mod')} added` : ''}`
  return added ? `Done: ${plural(added, 'mod')} added` : 'Done'
}

const progress = (j: Job): string => `${j.title}${j.status === 'downloading' && j.total ? ` · ${bytes(j.written)} of ${bytes(j.total)}${j.speed ? ` · ${bytes(j.speed)}/s` : ''}` : ''}`

function Said({ item: i }: { item: StudioItem }) {
  if (i.kind === 'user') return <div className="selectable ml-auto max-w-[80%] rounded-2xl bg-accent-soft px-4 py-2 text-sm whitespace-pre-wrap">{i.text}</div>
  if (i.kind === 'assistant') return i.text.trim() ? <AssistantText text={i.text} /> : null
  if (i.kind === 'note') return <div className={cx('selectable text-sm whitespace-pre-wrap', i.tone === 'error' ? 'text-danger' : 'text-muted')}>{i.text}</div>
  return null
}

function Picks({ m, detail, chosen, onToggle }: { m: ModForMe; detail: GameDetail; chosen: ModPick[]; onToggle: (id: string) => void }) {
  const groups = useMemo(() => {
    const by = new Map<string, ModPick[]>()
    for (const p of m.picks) by.set(p.group, [...(by.get(p.group) ?? []), p])
    return [...by]
  }, [m.picks])
  const choosing = m.open && m.status !== 'working'
  const has = (p: ModPick): boolean => detail.mods.some((x) => x.source === p.site && x.sourceId.toLowerCase() === p.modId.toLowerCase() && (!p.file || x.fileId === p.file))
  return (
    <div className="flex flex-col gap-5">
      {groups.map(([group, picks]) => (
        <section key={group}>
          <h2 className="mb-2 text-sm font-semibold">{group}</h2>
          <Card className="divide-y divide-line">
            {picks.map((p) => {
              const on = choosing ? chosen.includes(p) : p.on
              return (
                <div key={p.id} className={cx('flex items-start gap-3 px-4 py-3', !on && 'opacity-55')}>
                  {choosing
                    ? <input type="checkbox" aria-label={p.name} checked={on} onChange={() => onToggle(p.id)} className="mt-1 size-4 shrink-0 accent-accent" />
                    : <span className="mt-1 flex size-4 shrink-0 items-center justify-center">{has(p) ? <Check className="size-4 text-ok" /> : on && m.status === 'working' ? <span className="size-1.5 rounded-full bg-faint" /> : null}</span>}
                  {p.thumbnail ? <img src={p.thumbnail} alt="" loading="lazy" className="h-12 w-20 shrink-0 rounded-md bg-surface-2 object-cover" /> : <span className="h-12 w-20 shrink-0 rounded-md bg-surface-2" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <button className="truncate text-left text-sm font-medium hover:text-accent" onClick={() => void himo.openUrl(p.url)}>{p.name}</button>
                      <ExternalLink className="size-3 shrink-0 text-faint" />
                      {p.adult && <Badge tone="warn">18+</Badge>}
                    </div>
                    <div className="truncate text-xs text-faint">{[p.fileName, p.version, p.author && `by ${p.author}`, SITES[p.site], p.size ? bytes(p.size) : ''].filter(Boolean).join(' · ')}</div>
                    <p className="mt-1 text-sm text-muted">{p.why}</p>
                    {p.needs.some((n) => !n.byHand) && <p className="mt-0.5 text-xs text-muted">Also installs {p.needs.filter((n) => !n.byHand).map((n) => n.name).join(', ')}</p>}
                    {p.needs.some((n) => n.byHand) && <p className="mt-0.5 text-xs text-warn">You’d have to get {p.needs.filter((n) => n.byHand).map((n) => n.name).join(', ')} yourself</p>}
                  </div>
                </div>
              )
            })}
          </Card>
        </section>
      ))}
    </div>
  )
}
