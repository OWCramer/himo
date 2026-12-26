import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowUp, AtSign, Bot, Check, ChevronDown, CircleAlert, CircleX, Download, ExternalLink, Eye, FileArchive, FileText, FolderOpen, GitFork, ImagePlus, Loader2, MessageSquare, Package, Play, Plus, Search, ShieldCheck, ShieldQuestion, Sparkles, Square, Trash2, Undo2, Wand2, X } from 'lucide-react'
import type { Game, InstalledMod, StudioAgent, StudioAgentId, StudioItem, StudioPermission, StudioProject, StudioSummary, StudioToolId } from '@shared/types'
import { errorText, himo, useGame, useGames, useSettings } from '../lib/api'
import { ago } from '../lib/format'
import { chatHtml } from '../lib/markup'
import { forget, MAX_PICTURES, toPicture, uploadPictures, type Picture } from '../lib/pictures'
import { FileDialog, FileView, previewKind, studioUrl, type OpenFile } from '../components/studio/Preview'
import { ToolRow, useStudioTools } from '../components/studio/Tools'
import { Badge, Button, Card, cx, Dialog, Empty, IconButton, Input, Segmented, Spinner } from '../components/ui'
import { GameArt } from '../components/GameArt'
import { toast } from '../App'

const AGENT_SITES: Record<StudioAgentId, string> = { claude: 'https://claude.com/product/claude-code', codex: 'https://developers.openai.com/codex/cli' }

/** A first message that couldn't be sent, for its project's page to show (the project is made by then). */
let unsent: { id: string; text: string; tags: InstalledMod[]; pictures: Picture[] } | null = null

export function useAgents() {
  return useQuery({ queryKey: ['studio-agents'], queryFn: () => himo.studioAgents(), staleTime: 60_000 })
}

/**
 * AI Studio's front page: your projects, by game, once there are any; otherwise (or with "New
 * Mod", or from a mod's "Edit in AI Studio") the steps to start one.
 */
export function StudioHome() {
  const [params] = useSearchParams()
  const projects = useQuery({ queryKey: ['studio-projects'], queryFn: () => himo.studioProjects() })
  if (projects.isLoading) return <div className="flex justify-center py-24"><Spinner /></div>
  const creating = params.has('new') || params.has('game') || !projects.data?.length
  return creating ? <StudioNew hasProjects={!!projects.data?.length} /> : <StudioList projects={projects.data!} />
}

function StudioHeader({ children, back }: { children?: React.ReactNode; back?: boolean }) {
  const navigate = useNavigate()
  return (
    <div className="mb-6 flex items-start gap-3">
      {back && <IconButton label="Your projects" className="mt-0.5" onClick={() => navigate('/studio')}><ArrowLeft className="size-4" /></IconButton>}
      <div className="min-w-0 flex-1">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Sparkles className="size-6 text-accent" /> AI Studio</h1>
        <p className="mt-1 text-sm text-muted">Change a mod, or make a new one, by describing it. It runs on your own Claude Code or Codex.</p>
      </div>
      {children}
    </div>
  )
}

function StudioList({ projects }: { projects: StudioSummary[] }) {
  const navigate = useNavigate()
  const games = useGames()
  // Games in the order of their latest project (projects come newest first).
  const groups = useMemo(() => {
    const byGame = new Map<string, StudioSummary[]>()
    for (const p of projects) byGame.set(p.gameId, [...(byGame.get(p.gameId) ?? []), p])
    return [...byGame.entries()]
  }, [projects])
  const gameOf = (id: string, name: string) => games.data?.find((g) => g.id === id) ?? { id, name, artVersion: 0 }

  return (
    <div className="mx-auto max-w-[920px] px-8 pt-14 pb-12">
      <StudioHeader>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => navigate('/studio?new')}>New Mod</Button>
      </StudioHeader>
      <div className="flex flex-col gap-8">
        {groups.map(([gameId, list]) => {
          const game = gameOf(gameId, list[0]!.gameName)
          return (
            <section key={gameId}>
              <div className="mb-2.5 flex items-center gap-2.5">
                <GameArt game={game} kind="header" label={false} className="h-6 w-12 shrink-0 rounded" />
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{game.name}</h2>
                <button className="inline-flex items-center gap-1 text-xs text-muted hover:text-text" onClick={() => navigate(`/studio?new&game=${encodeURIComponent(gameId)}`)}><Plus className="size-3.5" />New for this game</button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {list.map((p) => (
                  <Link key={p.id} to={`/studio/${p.id}`} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 hover:border-accent/40">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent"><MessageSquare className="size-4" /></span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="truncate text-xs text-muted">{p.agent === 'claude' ? 'Claude Code' : 'Codex'} · {ago(p.updatedAt)}</div>
                    </div>
                    {p.running && <Badge tone="accent"><Loader2 className="size-3 animate-spin" />Working</Badge>}
                  </Link>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

/** The steps to start a project: game, what to start from, what to do. */
function StudioNew({ hasProjects }: { hasProjects: boolean }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const [params] = useSearchParams()
  const agents = useAgents()
  const games = useGames()
  const installed = (agents.data ?? []).filter((a) => a.path)

  const [gameId, setGameId] = useState<string>(params.get('game') ?? '')
  const [from, setFrom] = useState<'copy' | 'new'>(params.get('mod') || !params.get('game') ? 'copy' : 'new')
  const [modKey, setModKey] = useState<string>(params.get('mod') ?? '')
  const [newCopy, setNewCopy] = useState(false)
  const [name, setName] = useState('')
  const [agent, setAgent] = useState<StudioAgentId | ''>('')
  const [prompt, setPrompt] = useState('')
  const [tags, setTags] = useState<InstalledMod[]>([])
  const [pictures, setPictures] = useState<Picture[]>([])
  const [withMod, setWithMod] = useState('')
  const [starting, setStarting] = useState(false)

  const sorted = useMemo(() => [...(games.data ?? [])].sort((a, b) => b.mods - a.mods || a.name.localeCompare(b.name)), [games.data])
  useEffect(() => { if (!gameId && sorted[0]) setGameId(sorted[0].id) }, [gameId, sorted])
  const game = useGame(gameId || undefined)
  const mods = game.data?.mods ?? []
  useEffect(() => { if (from === 'copy' && !mods.some((m) => m.key === modKey) && mods[0]) setModKey(mods[0].key) }, [from, mods, modKey])
  useEffect(() => { if (!agent && installed[0]) setAgent(installed[0].id) }, [agent, installed])
  const base = from === 'copy' ? mods.find((m) => m.key === modKey) : undefined
  const second = base ? mods.find((m) => m.key === withMod && m.key !== base.key) : undefined
  const editsInPlace = base?.source === 'fork' && !newCopy && !second
  const defaultName = base && second ? `${base.name} + ${second.name}`.slice(0, 80) : base ? (base.source === 'fork' ? `${base.name} (copy)` : `${base.name} (edited)`) : 'New mod'

  async function start() {
    if (starting || !gameId || !agent || !prompt.trim() || (from === 'copy' && !base)) return
    setStarting(true)
    try {
      const p = await himo.studioCreate(gameId, name.trim() || defaultName, agent, from === 'copy' ? modKey : undefined, newCopy, second?.key)
      try {
        await himo.studioSend(p.id, prompt, tags.map((t) => t.key), await uploadPictures(p.id, pictures))
        forget(pictures)
      } catch (e) {
        // The mod is made: its page keeps the message to send again, rather than making a second copy here.
        unsent = { id: p.id, text: prompt, tags, pictures }
        toast('error', errorText(e))
      }
      await client.invalidateQueries({ queryKey: ['studio-projects'] })
      navigate(`/studio/${p.id}`)
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setStarting(false)
    }
  }

  const ideas = second
    ? ['Combine them so everything from both works', 'Tell me where these two mods clash']
    : from === 'copy'
    ? ['Change its colours to red and black', 'Translate its text into Spanish', 'Make it work alongside another mod: @', 'Explain what each of its files does']
    : ['Make enemies deal half damage', 'Replace a texture with a picture I describe', 'Combine two mods into one: @', 'Add a new item to a shop']

  return (
    <div className="mx-auto max-w-[920px] px-8 pt-14 pb-12">
      <StudioHeader back={hasProjects} />

      {agents.isLoading ? (
        <div className="flex justify-center py-16"><Spinner /></div>
      ) : installed.length === 0 ? (
        <NoAgent agents={agents.data ?? []} onCheck={() => void agents.refetch()} checking={agents.isFetching} />
      ) : (
        <Card className="p-6">
          <div className="flex flex-col gap-6">
            <Step n={1} title="Game">
              <GameSelect games={sorted} value={gameId} onChange={(id) => { setGameId(id); setModKey(''); setTags([]); setNewCopy(false); setWithMod('') }} />
            </Step>

            <Step n={2} title="Start from">
              <div className="flex flex-col gap-3">
                <Segmented value={from} onChange={setFrom} options={[{ value: 'copy', label: <span className="flex items-center gap-1.5"><GitFork className="size-3.5" />An installed mod</span> }, { value: 'new', label: <span className="flex items-center gap-1.5"><Wand2 className="size-3.5" />A new mod</span> }]} />
                {from === 'copy' && (
                  mods.length === 0
                    ? <p className="text-sm text-muted">This game has no mods installed yet. Install one to start from it, or start a new mod.</p>
                    : (
                      <>
                        <select value={modKey} onChange={(e) => { setModKey(e.target.value); setNewCopy(false) }} className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm">
                          {mods.map((m) => <option key={m.key} value={m.key}>{m.name}{m.version ? ` ${m.version}` : ''}{m.source === 'fork' ? ' · your own' : ''}</option>)}
                        </select>
                        {mods.length > 1 && (
                          <select aria-label="Combine it with a second mod" value={second?.key ?? ''} onChange={(e) => setWithMod(e.target.value)} className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm">
                            <option value="">On its own</option>
                            {mods.filter((m) => m.key !== modKey).map((m) => <option key={m.key} value={m.key}>Combined with {m.name}</option>)}
                          </select>
                        )}
                        {base?.source === 'fork' && !second && (
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Choice on={!newCopy} onClick={() => setNewCopy(false)} title="Keep editing it" detail="It’s already your own copy, so changes go straight into it." />
                            <Choice on={newCopy} onClick={() => setNewCopy(true)} title="Make a new mod from it" detail="A copy of it to change; this one stays as it is (turned off while the new one is on)." />
                          </div>
                        )}
                        {second && <p className="text-xs text-muted">Studio makes one new mod with the files of both, turned on in place of the two. Where both have the same file, this starts with {base!.name}’s, and the agent can work {second.name}’s in.</p>}
                        {base?.source !== 'fork' && !second && <p className="text-xs text-muted">Studio edits a copy, turned on in place of the original. The original stays installed (switch back any time), and updates from the mod’s site never overwrite your changes.</p>}
                      </>
                    )
                )}
                {!editsInPlace && <Input placeholder={defaultName} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
              </div>
            </Step>

            <Step n={3} title="What should it do?">
              <Composer
                value={prompt}
                onChange={setPrompt}
                tags={tags}
                onTags={setTags}
                pictures={pictures}
                onPictures={setPictures}
                mods={mods.filter((m) => m.key !== modKey || from === 'new')}
                placeholder={from === 'copy' ? 'Make the sword red instead of blue… (type @ to point at another mod)' : 'Describe the mod… (type @ to point at a mod to learn from)'}
                onSubmit={() => void start()}
                rows={4}
                extra={installed.length > 1 && <MenuPill value={agent || installed[0]!.id} onChange={setAgent} options={installed.map((a) => ({ value: a.id, label: a.name, icon: <Bot className="size-3.5" /> }))} />}
                action={<Button size="sm" variant="primary" icon={<Sparkles className="size-3.5" />} busy={starting} disabled={!gameId || !prompt.trim() || (from === 'copy' && !modKey)} onClick={() => void start()}>Start</Button>}
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ideas.map((idea) => (
                  <button key={idea} onClick={() => setPrompt(idea.endsWith('@') ? idea.slice(0, -1) : idea)} className="rounded-full border border-line px-2.5 py-1 text-xs text-muted hover:border-accent/50 hover:text-text">{idea.replace(/: @$/, '…')}</button>
                ))}
              </div>
              {installed.length === 1 && <p className="mt-3 text-xs text-faint">Using {installed[0]!.name}.</p>}
            </Step>
            {game.data?.engine.unreal && <UnrealTools />}
          </div>
        </Card>
      )}
    </div>
  )
}

/** Unreal games keep their files in .pak (and UE5's .utoc) archives; the agent needs these to open them. */
function UnrealTools() {
  const tools = useStudioTools()
  const list = (tools.data ?? []).filter((t) => t.id !== 'assetstudio' && t.id !== 'wolvenkit')
  if (!list.length || list.every((t) => t.installed)) return null
  return (
    <div className="rounded-lg border border-line bg-surface-2/50 p-3">
      <div className="mb-1 text-sm font-medium">This is an Unreal Engine game</div>
      <p className="mb-2 text-xs text-muted">Its files are packed in .pak (and, on Unreal 5, .utoc) archives. To open and repack them, the agent uses these free tools. Himo doesn’t include them; install them here (or later, when the agent asks).</p>
      {list.map((t) => <ToolRow key={t.id} tool={t} />)}
    </div>
  )
}

function Choice({ on, onClick, title, detail }: { on: boolean; onClick: () => void; title: string; detail: string }) {
  return (
    <button onClick={onClick} className={cx('rounded-lg border px-3 py-2.5 text-left', on ? 'border-accent/60 bg-accent-soft/40' : 'border-line hover:border-accent/30')}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className={cx('flex size-3.5 items-center justify-center rounded-full border', on ? 'border-accent' : 'border-faint')}>{on && <span className="size-1.5 rounded-full bg-accent" />}</span>
        {title}
      </div>
      <div className="mt-1 pl-5.5 text-xs text-muted">{detail}</div>
    </button>
  )
}

/** Closes a popup on a click elsewhere or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close() }
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open, close])
  return ref
}

/** A game picker that shows each game's artwork. */
function GameSelect({ games, value, onChange }: { games: Game[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)
  const list = useRef<HTMLDivElement>(null)
  const current = games.find((g) => g.id === value)
  useEffect(() => { if (open) list.current?.querySelector('[data-on]')?.scrollIntoView({ block: 'nearest' }) }, [open])
  const row = (g: Game) => (
    <>
      <GameArt game={g} kind="header" label={false} className="h-7 w-[60px] shrink-0 rounded" />
      <span className="min-w-0 flex-1 truncate text-left">{g.name}</span>
      {g.mods > 0 && <span className="shrink-0 text-xs text-faint">{g.mods} mod{g.mods === 1 ? '' : 's'}</span>}
    </>
  )
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} className="flex h-11 w-full items-center gap-3 rounded-lg border border-line bg-surface px-2 text-sm hover:border-accent/40">
        {current ? row(current) : <span className="flex-1 text-left text-muted">Pick a game</span>}
        <ChevronDown className="size-4 shrink-0 text-faint" />
      </button>
      {open && (
        <div ref={list} role="listbox" className="absolute top-full left-0 z-30 mt-1 max-h-80 w-full overflow-y-auto rounded-xl border border-line bg-surface py-1 shadow-xl">
          {games.map((g) => (
            <button key={g.id} role="option" aria-selected={g.id === value} data-on={g.id === value ? '' : undefined} onClick={() => { onChange(g.id); setOpen(false) }} className={cx('flex w-full items-center gap-3 px-2 py-1.5 text-sm', g.id === value ? 'bg-accent-soft/50' : 'hover:bg-surface-2')}>
              {row(g)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** A small pill in the composer that opens a menu upwards. */
function MenuPill<T extends string>({ value, onChange, options, disabled, title }: {
  value: T; onChange: (v: T) => void; disabled?: boolean; title?: string
  options: Array<{ value: T; label: string; icon?: React.ReactNode; detail?: string }>
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useDismiss(open, close)
  const current = options.find((o) => o.value === value) ?? options[0]!
  return (
    <div ref={ref} className="relative">
      <button disabled={disabled} title={title} onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-text disabled:pointer-events-none disabled:opacity-60">
        {current.icon}{current.label}{options.length > 1 && <ChevronDown className="size-3" />}
      </button>
      {open && options.length > 1 && (
        <div className="absolute bottom-full left-0 z-30 mb-1 w-72 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
          {options.map((o) => (
            <button key={o.value} onClick={() => { onChange(o.value); setOpen(false) }} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-surface-2">
              <span className="mt-0.5 text-muted">{o.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{o.label}</span>
                {o.detail && <span className="block text-xs text-muted">{o.detail}</span>}
              </span>
              {o.value === value && <Check className="mt-0.5 size-4 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[28px_1fr] gap-3">
      <span className="flex size-7 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">{n}</span>
      <div className="min-w-0">
        <div className="mb-2 pt-0.5 text-sm font-semibold">{title}</div>
        {children}
      </div>
    </div>
  )
}

export function NoAgent({ agents, onCheck, checking, what = 'AI Studio' }: { agents: StudioAgent[]; onCheck: () => void; checking: boolean; what?: string }) {
  return (
    <Card>
      <Empty icon={<Sparkles className="size-10" />} title="Install Claude Code or Codex" action={<Button busy={checking} onClick={onCheck}>Check Again</Button>}>
        <span className="block max-w-md">{what} uses a coding agent installed on this computer, signed in with your own account. Himo doesn’t send anything anywhere itself.</span>
        <span className="mt-3 flex justify-center gap-3">
          {agents.map((a) => <button key={a.id} className="text-accent hover:underline" onClick={() => void himo.openUrl(AGENT_SITES[a.id])}>Get {a.name}</button>)}
        </span>
      </Empty>
    </Card>
  )
}

/**
 * Where the user writes: a text box where "@" points at an installed mod (shown as a chip), so
 * the agent gets to read it ("do it the way this mod does").
 */
function Composer({ value, onChange, tags, onTags, pictures, onPictures, mods, placeholder, onSubmit, rows = 2, disabled, extra, action }: {
  value: string; onChange: (v: string) => void; tags: InstalledMod[]; onTags: (t: InstalledMod[]) => void
  pictures: Picture[]; onPictures: React.Dispatch<React.SetStateAction<Picture[]>>
  mods: InstalledMod[]; placeholder: string; onSubmit: () => void; rows?: number; disabled?: boolean
  /** More controls beside "Point at a mod", and the send button, along the box's bottom edge. */
  extra?: React.ReactNode; action?: React.ReactNode
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  const [query, setQuery] = useState<string | null>(null)
  const [pick, setPick] = useState(0)
  const options = query === null ? [] : mods.filter((m) => !tags.some((t) => t.key === m.key) && m.name.toLowerCase().includes(query.toLowerCase())).slice(0, 8)

  const picker = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)

  async function addPictures(files: File[]) {
    let room = MAX_PICTURES - pictures.length
    for (const f of files) {
      if (room-- <= 0) { toast('error', `A message can have up to ${MAX_PICTURES} pictures.`); return }
      try {
        const p = await toPicture(f)
        onPictures((now) => [...now, p])
      } catch (e) { toast('error', errorText(e)) }
    }
  }

  function onInput(text: string) {
    onChange(text)
    const caret = box.current?.selectionStart ?? text.length
    const m = /(?:^|\s)@([^@\n]{0,40})$/.exec(text.slice(0, caret))
    setQuery(m ? m[1]! : null)
    setPick(0)
  }

  function choose(mod: InstalledMod) {
    const caret = box.current?.selectionStart ?? value.length
    const before = value.slice(0, caret).replace(/@[^@\n]{0,40}$/, '')
    onChange(before + value.slice(caret))
    onTags([...tags, mod])
    setQuery(null)
    box.current?.focus()
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (options.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % options.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + options.length) % options.length); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(options[pick]!); return }
      if (e.key === 'Escape') { e.preventDefault(); setQuery(null); return }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSubmit() }
  }

  return (
    <div
      className="relative"
      onDragOver={(e) => { if (!disabled && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled) void addPictures([...e.dataTransfer.files]) }}
    >
      <div className={cx('rounded-xl border bg-surface focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/15', over ? 'border-accent ring-2 ring-accent/30' : 'border-line')}>
        {pictures.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-2.5">
            {pictures.map((p) => (
              <span key={p.id} title={p.name} className="checker relative size-16 rounded-lg border border-line">
                <img src={p.url} alt={p.name} className="size-full rounded-lg object-cover" />
                <button aria-label={`Remove ${p.name}`} className="absolute -top-1.5 -right-1.5 rounded-full border border-line bg-surface p-0.5 text-muted hover:text-text" onClick={() => { forget([p]); onPictures((now) => now.filter((x) => x.id !== p.id)) }}><X className="size-3" /></button>
              </span>
            ))}
          </div>
        )}
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {tags.map((t) => (
              <span key={t.key} className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
                <AtSign className="size-3" />{t.name}
                <button aria-label={`Remove ${t.name}`} onClick={() => onTags(tags.filter((x) => x.key !== t.key))}><X className="size-3" /></button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={box}
          value={value}
          rows={rows}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => onInput(e.target.value)}
          onKeyDown={onKey}
          onPaste={(e) => {
            // A picture on its own; text copied from a document can bring a picture of itself too.
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
            if (!files.length || e.clipboardData.getData('text/plain')) return
            e.preventDefault()
            void addPictures(files)
          }}
          onBlur={() => setTimeout(() => setQuery(null), 150)}
          className="block w-full resize-none bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <button title="Type @ to point at a mod" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-text disabled:opacity-60" onClick={() => { onInput(`${value}${value && !/\s$/.test(value) ? ' ' : ''}@`); box.current?.focus() }} disabled={disabled || mods.length === 0}>
            <AtSign className="size-3.5" />Mod
          </button>
          <button title="Add a picture (or paste or drop one)" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-text disabled:opacity-60" onClick={() => picker.current?.click()} disabled={disabled}>
            <ImagePlus className="size-3.5" />Picture
          </button>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => { void addPictures([...(e.target.files ?? [])]); e.target.value = '' }} />
          {extra}
          <span className="ml-auto" />
          {action}
        </div>
      </div>
      {options.length > 0 && (
        <div className="absolute bottom-full left-0 z-30 mb-1 w-80 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
          {options.map((m, i) => (
            <button key={m.key} onMouseDown={(e) => { e.preventDefault(); choose(m) }} className={cx('flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm', i === pick ? 'bg-surface-2' : 'hover:bg-surface-2')}>
              <AtSign className="size-3.5 text-faint" /><span className="truncate">{m.name}</span>
              {!m.enabled && <span className="ml-auto text-[11px] text-faint">off</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** How many of a long chat's entries show at first (all of them would make each new word slow). */
const SHOWN = 200

/** A project: the chat with the agent, and what it changed. */
export function StudioProjectPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const project = useQuery({ queryKey: ['studio', id], queryFn: () => himo.studioProject(id!), enabled: !!id })
  const p = project.data
  const game = useGame(p?.gameId)
  const [text, setText] = useState('')
  const [tags, setTags] = useState<InstalledMod[]>([])
  const [pictures, setPictures] = useState<Picture[]>([])
  useEffect(() => {
    if (!unsent || unsent.id !== id) return
    setText(unsent.text)
    setTags(unsent.tags)
    setPictures(unsent.pictures)
    unsent = null
  }, [id])
  const [shown, setShown] = useState(SHOWN)
  const [file, setFile] = useState<OpenFile | null>(null)
  const [exporting, setExporting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const count = p?.items.length ?? 0
  const lastText = p?.items.at(-1)?.kind === 'assistant' ? (p.items.at(-1) as { text: string }).text.length : 0
  // Follows what's new, unless the user scrolled up to read.
  const follow = useRef(true)
  useEffect(() => { if (follow.current) end.current?.scrollIntoView({ block: 'end' }) }, [count, lastText])

  if (project.isLoading) return <div className="flex justify-center py-24"><Spinner /></div>
  if (!p) return <div className="p-10"><Empty title="That project is gone">It may have been deleted. <Link className="text-accent" to="/studio">Back to AI Studio</Link></Empty></div>
  const mod = game.data?.mods.find((m) => m.key === p.modKey)
  const set = (next: StudioProject) => client.setQueryData(['studio', p.id], next)

  async function send() {
    if ((!text.trim() && !pictures.length) || p!.running) return
    const [message, t, pics] = [text, tags, pictures]
    setText('')
    setTags([])
    setPictures([])
    follow.current = true
    try {
      await himo.studioSend(p!.id, message, t.map((x) => x.key), await uploadPictures(p!.id, pics))
      forget(pics)
    } catch (e) { setText(message); setTags(t); setPictures(pics); toast('error', errorText(e)) }
  }
  // The last turn ended with an error: its message can be sent again as it was.
  const lastItem = p.items.at(-1)
  const lastMessage = !p.running && mod && lastItem?.kind === 'note' && lastItem.tone === 'error' ? p.items.findLast((i) => i.kind === 'user') : undefined
  const sendAgain = lastMessage?.kind === 'user'
    ? () => void act(() => himo.studioSend(p.id, lastMessage.text, lastMessage.tags.map((x) => x.key), lastMessage.images?.map((i) => i.file)))
    : undefined
  async function act(work: () => Promise<unknown>, done?: string) {
    try { await work(); if (done) toast('success', done) } catch (e) { toast('error', errorText(e)) }
  }

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start gap-3 border-b border-line px-8 pt-12 pb-4">
          <IconButton label="AI Studio" onClick={() => navigate('/studio')}><ArrowLeft className="size-4" /></IconButton>
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-faint">{game.data?.game.name ?? 'Game'} · {p.agent === 'claude' ? 'Claude Code' : 'Codex'}</div>
            <h1 className="truncate text-xl font-bold tracking-tight">{p.name}</h1>
            {!mod && game.data && <div className="mt-1 text-xs text-danger">This project’s mod was uninstalled, so there’s nothing to work on. Delete this project, or start a new one.</div>}
            {mod && !mod.enabled && <div className="mt-1 text-xs text-muted">The mod is turned off, so the game doesn’t have it. Turn it on in the game’s mod list.</div>}
          </div>
          <Button icon={<Play className="size-4" />} disabled={!mod || p.running} onClick={() => void act(async () => set(await himo.studioApply(p.id)), 'The game has the mod as it is now.')}>Try in Game</Button>
          <IconButton label="The mod’s folder" disabled={!mod} onClick={() => void act(() => himo.openFolder(p.gameId, 'mod', p.modKey))}><FolderOpen className="size-4" /></IconButton>
          <IconButton label="Export as .zip, with a readme (to share or upload)" disabled={!mod || exporting || p.running} onClick={() => { setExporting(true); void act(async () => { const out = await himo.studioExport(p.id); if (out) toast('success', 'Saved the mod as a .zip, with a readme of its changes and credits.') }).finally(() => setExporting(false)) }}>{exporting ? <Loader2 className="size-4 animate-spin" /> : <Package className="size-4" />}</IconButton>
          <IconButton label="Delete project" onClick={() => setDeleting(true)}><Trash2 className="size-4" /></IconButton>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6" onScroll={(e) => { const b = e.currentTarget; follow.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80 }}>
          <div className="mx-auto flex max-w-[760px] flex-col gap-3">
            {count > shown && <button className="self-center rounded-full border border-line px-3 py-1 text-xs text-muted hover:border-accent/50 hover:text-text" onClick={() => { follow.current = false; setShown((n) => n + SHOWN) }}>Show earlier messages</button>}
            {p.items.slice(-shown).map((i) => (
              <ChatItem
                key={i.id}
                item={i}
                project={p}
                onAnswer={(allow) => void act(() => (i.kind === 'suggestion' ? himo.studioSuggestion(p.id, i.id, allow).then(set) : himo.studioAnswer(p.id, i.id, allow)))}
                onOpen={setFile}
                onUndo={() => void act(async () => set(await himo.studioUndo(p.id, i.id)), 'Undone.')}
                onApply={() => void act(async () => set(await himo.studioApply(p.id)), 'In the game now.')}
                onSendAgain={i === lastItem ? sendAgain : undefined}
              />
            ))}
            {p.running && !p.items.some((i) => i.kind === 'approval' && i.status === 'waiting') && <div className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" />Working…</div>}
            <div ref={end} />
          </div>
        </div>

        <div className="border-t border-line px-8 py-4">
          <div className="mx-auto max-w-[760px]">
            <Composer
              value={text}
              onChange={setText}
              tags={tags}
              onTags={setTags}
              pictures={pictures}
              onPictures={setPictures}
              mods={(game.data?.mods ?? []).filter((m) => m.key !== p.modKey)}
              placeholder={p.running ? 'The agent is working…' : 'Ask for a change… (type @ to point at another mod)'}
              onSubmit={() => void send()}
              disabled={!mod}
              extra={<PermissionPill project={p} onChange={(next) => void act(async () => set(await himo.studioSetPermission(p.id, next)))} />}
              action={p.running
                ? <button title="Stop" aria-label="Stop" onClick={() => void act(() => himo.studioStop(p.id))} className="flex size-8 items-center justify-center rounded-lg bg-surface-3 text-text hover:bg-line"><Square className="size-3.5 fill-current" /></button>
                : <button title="Send (Enter) · Shift+Enter for a new line" aria-label="Send" disabled={(!text.trim() && !pictures.length) || !mod} onClick={() => void send()} className="flex size-8 items-center justify-center rounded-lg bg-accent text-white hover:bg-accent/90 disabled:opacity-40"><ArrowUp className="size-4" /></button>}
            />
          </div>
        </div>
      </div>

      <SidePanel project={p} onOpen={setFile} />
      <FileDialog project={p} open={file} onClose={() => setFile(null)} />
      <Dialog open={deleting} onClose={() => setDeleting(false)} title={`Delete “${p.name}”?`} footer={<><Button onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger" onClick={() => void act(async () => { await himo.studioDelete(p.id); await client.invalidateQueries({ queryKey: ['studio-projects'] }); navigate('/studio') })}>Delete Project</Button></>}>
        <p className="text-sm text-muted">The chat, its pictures and its history (Undo) go. The mod stays installed; uninstall it from the game’s mod list if you don’t want it.</p>
      </Dialog>
    </div>
  )
}

/** What the agent may do without asking. Codex never asks: it can only change the mod's folder. */
function PermissionPill({ project: p, onChange }: { project: StudioProject; onChange: (next: StudioPermission) => void }) {
  const settings = useSettings()
  if (p.agent === 'codex') {
    return <MenuPill value="edits" onChange={() => {}} title="Codex can change only the mod’s folder, without asking. Undo takes changes back." options={[{ value: 'edits', label: 'Edits without asking', icon: <ShieldCheck className="size-3.5" /> }]} />
  }
  const value: StudioPermission = p.permission ?? (settings.data?.studioAsk === false ? 'edits' : 'ask')
  const later = p.running ? ' From your next message.' : ''
  return (
    <MenuPill
      value={value}
      onChange={onChange}
      options={[
        { value: 'ask', label: 'Ask before changes', icon: <ShieldQuestion className="size-3.5" />, detail: `Asks here before it edits a file or runs anything.${later}` },
        { value: 'edits', label: 'Edit without asking', icon: <ShieldCheck className="size-3.5" />, detail: `Edits the mod’s files freely (Undo takes them back); still asks before anything else.${later}` },
      ]}
    />
  )
}

function ChatItem({ item: i, project, onAnswer, onOpen, onUndo, onApply, onSendAgain }: { item: StudioItem; project: StudioProject; onAnswer: (allow: boolean) => void; onOpen: (f: OpenFile) => void; onUndo: () => void; onApply: () => void; onSendAgain?: () => void }) {
  const agent = project.agent === 'claude' ? 'Claude Code' : 'Codex'
  switch (i.kind) {
    case 'user':
      return (
        <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5 text-sm">
          {i.tags.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1">{i.tags.map((t) => <span key={t.key} className="inline-flex items-center gap-0.5 rounded bg-surface/70 px-1.5 py-0.5 text-[11px] font-medium text-accent"><AtSign className="size-3" />{t.name}</span>)}</div>}
          {!!i.images?.length && (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {i.images.map((m) => <button key={m.file} title={m.name} onClick={() => onOpen({ path: m.file, after: 'image' })}><img src={studioUrl(project.id, 'image', m.file)} alt={m.name} className="max-h-40 max-w-full rounded-lg object-contain" /></button>)}
            </div>
          )}
          {i.text && <div className="whitespace-pre-wrap">{i.text}</div>}
        </div>
      )
    case 'assistant':
      return <AssistantText text={i.text} />
    case 'tool':
      return (
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
          {i.status === 'running' ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : i.status === 'failed' ? <CircleX className="size-3.5 shrink-0 text-danger" /> : <Check className="size-3.5 shrink-0 text-ok" />}
          <span className="shrink-0 font-medium text-text/80">{i.name}</span>
          {i.detail && <code className="truncate font-mono text-[11px] text-faint">{i.detail}</code>}
        </div>
      )
    case 'approval':
      return (
        <div className={cx('rounded-xl border p-3', i.status === 'waiting' ? 'border-accent/50 bg-accent-soft/40' : 'border-line')}>
          <div className="flex items-center gap-2 text-sm font-medium">
            <ShieldQuestion className="size-4 text-accent" />{agent} wants to: {i.tool}
            {i.status === 'allowed' && <Badge tone="ok"><Check className="size-3" />Allowed</Badge>}
            {i.status === 'denied' && <Badge>Not allowed</Badge>}
          </div>
          <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-surface-2 p-2.5 font-mono text-[11px] whitespace-pre-wrap">{i.detail}</pre>
          {i.status === 'waiting' && (
            <div className="mt-2.5 flex justify-end gap-2">
              <Button size="sm" onClick={() => onAnswer(false)}>Don’t Allow</Button>
              <Button size="sm" variant="primary" onClick={() => onAnswer(true)}>Allow</Button>
            </div>
          )}
        </div>
      )
    case 'changes':
      return (
        <div className={cx('rounded-xl border border-line px-3 py-2.5', i.undone && 'opacity-60')}>
          <div className="flex items-center gap-2 text-sm">
            <FileText className="size-4 text-faint" />
            <span className="font-medium">{i.undone ? 'Undone: ' : ''}{i.undoneBefore ? 'Undo put back' : 'Changed'} {i.files.length} file{i.files.length === 1 ? '' : 's'}</span>
            {!i.undone && <button className="ml-auto inline-flex items-center gap-1 text-xs text-muted hover:text-text" onClick={onUndo} disabled={project.running}><Undo2 className="size-3.5" />{i.undoneBefore ? 'Undo This Undo' : 'Undo'}</button>}
          </div>
          {i.summary && <p className="mt-1 text-xs text-muted">{i.summary}</p>}
          <Thumbnails project={project} files={i.files.filter((f) => f.change !== 'removed').map((f) => f.path)} rev={i.after} onOpen={(path) => onOpen({ path, before: i.before, after: i.after, change: i.files.find((f) => f.path === path)?.change })} />
          <div className="mt-1.5 flex flex-col gap-0.5">
            {i.files.slice(0, 8).map((f) => <FileRow key={f.path} file={f} onClick={() => onOpen({ path: f.path, before: i.before, after: i.after, change: f.change })} />)}
            {i.files.length > 8 && <span className="text-xs text-faint">and {i.files.length - 8} more (see Changes)</span>}
          </div>
          {i.held && !i.undone && (
            <div className="mt-2 flex items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5 text-xs">
              <span className="min-w-0 flex-1 text-muted">Not in the game yet. Look it over first.</span>
              <Button size="sm" variant="primary" disabled={project.running} onClick={onApply}>Put in Game</Button>
            </div>
          )}
        </div>
      )
    case 'suggestion':
      return <SuggestionCard item={i} onAnswer={onAnswer} />
    case 'setup':
      return <SetupCard tool={i.tool} why={i.why} />
    case 'preview':
      return (
        <div className="rounded-xl border border-line p-2">
          <FileView url={studioUrl(project.id, i.root === 'work' ? 'work' : 'now', i.path)} path={i.path} className="h-72" />
          <div className="mt-2 flex items-center gap-2 px-1 text-xs">
            <span className="min-w-0 flex-1 truncate"><span className="font-mono text-muted">{i.path}</span>{i.caption && <span className="text-text"> · {i.caption}</span>}</span>
            {i.root !== 'work' && <button className="inline-flex items-center gap-1 text-muted hover:text-text" onClick={() => onOpen({ path: i.path, after: 'now' })}><Eye className="size-3.5" />Bigger</button>}
          </div>
        </div>
      )
    case 'note':
      return <div className={cx('flex items-start justify-center gap-1.5 text-center text-xs', i.tone === 'error' ? 'text-danger' : 'text-faint')}>{i.tone === 'error' && <CircleAlert className="mt-px size-3.5 shrink-0" />}<span className="whitespace-pre-wrap">{i.text}{onSendAgain && <button className="ml-2 font-medium text-accent hover:underline" onClick={onSendAgain}>Send Again</button>}</span></div>
  }
}

export function AssistantText({ text }: { text: string }) {
  // Sanitised in chatHtml (DOMPurify), and loading nothing from the web by itself.
  const html = useMemo(() => chatHtml(text), [text])
  return <div className="prose-mod max-w-none text-sm" dangerouslySetInnerHTML={{ __html: html }} />
}

function FileRow({ file, onClick }: { file: { path: string; change: 'added' | 'changed' | 'removed' }; onClick: () => void }) {
  const tone = file.change === 'added' ? 'text-ok' : file.change === 'removed' ? 'text-danger' : 'text-accent'
  return (
    <button onClick={onClick} className="flex min-w-0 items-center gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-surface-2">
      <span className={cx('w-3 shrink-0 font-mono font-bold', tone)}>{file.change === 'added' ? '+' : file.change === 'removed' ? '−' : '~'}</span>
      <span className="truncate font-mono">{file.path}</span>
    </button>
  )
}

/** Pictures among a change's files, small; click for the viewer. */
function Thumbnails({ project, files, rev, onOpen }: { project: StudioProject; files: string[]; rev: string; onOpen: (path: string) => void }) {
  const shown = files.filter((f) => previewKind(f)).slice(0, 6)
  if (!shown.length) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {shown.map((f) => {
        const kind = previewKind(f)
        return (
          <button key={f} title={f} onClick={() => onOpen(f)} className="checker flex size-16 items-center justify-center overflow-hidden rounded-lg border border-line hover:border-accent/50">
            {kind === 'image'
              ? <img src={studioUrl(project.id, rev, f)} alt="" className="max-h-full max-w-full object-contain" />
              : <span className="rounded bg-bg/80 px-1.5 py-0.5 text-[10px] font-semibold text-muted uppercase">{kind === 'model' ? '3D' : f.split('.').pop()}</span>}
          </button>
        )
      })}
    </div>
  )
}

export const SITES: Record<string, string> = { nexus: 'Nexus Mods', gamebanana: 'GameBanana', thunderstore: 'Thunderstore', shiori: 'Shiori' }

function SuggestionCard({ item: i, onAnswer }: { item: Extract<StudioItem, { kind: 'suggestion' }>; onAnswer: (accept: boolean) => void }) {
  const m = i.mod
  const site = m.source ? SITES[m.source] : m.url && /github\.com/i.test(m.url) ? 'GitHub' : undefined
  return (
    <div className={cx('flex gap-3 rounded-xl border p-3', i.status === 'open' ? 'border-accent/40 bg-accent-soft/30' : 'border-line', i.status === 'dismissed' && 'opacity-60')}>
      {m.thumbnail
        ? <img src={m.thumbnail} alt="" className="size-14 shrink-0 rounded-lg object-cover" />
        : <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-faint"><Package className="size-6" /></span>}
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium text-faint">{i.requirement ? 'Suggested requirement' : 'Suggested mod'}{site ? ` · ${site}` : ''}</div>
        <div className="flex items-center gap-1.5 font-medium">
          <span className="truncate">{m.name}</span>
          {m.url && <button aria-label="Open its page" className="text-faint hover:text-text" onClick={() => void himo.openUrl(m.url!)}><ExternalLink className="size-3.5" /></button>}
        </div>
        <p className="mt-0.5 text-sm text-muted">{i.why}</p>
        <div className="mt-2 flex items-center gap-2">
          {(i.status === 'open' || i.status === 'failed') && (
            <>
              <Button size="sm" variant="primary" icon={m.installedKey ? <Check className="size-3.5" /> : <Download className="size-3.5" />} onClick={() => onAnswer(true)}>{m.installedKey ? 'Add as Requirement' : i.status === 'failed' ? 'Try Again' : 'Install'}</Button>
              {i.status === 'open' && <Button size="sm" onClick={() => onAnswer(false)}>Not Now</Button>}
              {i.status === 'failed' && <span className="text-xs text-danger">The install didn’t finish (see Downloads).</span>}
            </>
          )}
          {i.status === 'installing' && <Badge tone="accent"><Loader2 className="size-3 animate-spin" />Installing</Badge>}
          {i.status === 'done' && <Badge tone="ok"><Check className="size-3" />{m.installedKey ? 'Added' : 'Installed'}{i.requirement ? ' · listed as a requirement' : ''}</Badge>}
          {i.status === 'dismissed' && <span className="text-xs text-faint">Not now</span>}
        </div>
      </div>
    </div>
  )
}

function SetupCard({ tool, why }: { tool: StudioToolId; why: string }) {
  const tools = useStudioTools()
  const t = tools.data?.find((x) => x.id === tool)
  if (!t) return null
  return (
    <div className={cx('rounded-xl border p-3', t.installed ? 'border-line' : 'border-accent/40 bg-accent-soft/30')}>
      <div className="mb-2 text-sm font-medium">{t.installed ? `${t.name} is installed. Ask the agent to carry on.` : `The agent needs ${t.name}. ${why}`}</div>
      <ToolRow tool={t} compact />
      {!t.installed && t.canInstall && <p className="mt-2 text-[11px] text-faint">Downloaded from its own GitHub release (a version Himo has checked), into Himo’s folder. Himo doesn’t ship it.</p>}
    </div>
  )
}

/** Beside the chat: what changed (newest first), and all the mod's files. */
function SidePanel({ project, onOpen }: { project: StudioProject; onOpen: (f: OpenFile) => void }) {
  const [tab, setTab] = useState<'changes' | 'files'>('changes')
  const changes = project.items.filter((i): i is Extract<StudioItem, { kind: 'changes' }> => i.kind === 'changes').reverse()
  return (
    <aside className="hidden w-72 shrink-0 flex-col border-l border-line bg-surface-2/40 xl:flex">
      <div className="px-3 pt-11 pb-3"><Segmented value={tab} onChange={setTab} options={[{ value: 'changes', label: 'Changes' }, { value: 'files', label: 'Files' }]} /></div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {tab === 'files' ? <FileList project={project} onOpen={(path) => onOpen({ path, after: 'now' })} />
          : changes.length === 0
            ? <p className="px-1 text-xs text-muted">Nothing yet. Each time the agent changes the mod, it’s listed here, to look at or undo.</p>
            : changes.map((c) => (
              <div key={c.id} className={cx('mb-3', c.undone && 'opacity-50')}>
                <div className="mb-1 px-1 text-[11px] text-faint">{ago(c.at)}{c.undoneBefore ? ' · Undo' : ''}{c.undone ? ' · undone' : ''}</div>
                {c.files.slice(0, 200).map((f) => <FileRow key={f.path} file={f} onClick={() => onOpen({ path: f.path, before: c.before, after: c.after, change: f.change })} />)}
                {c.files.length > 200 && <span className="px-1 text-xs text-faint">and {c.files.length - 200} more</span>}
              </div>
            ))}
      </div>
    </aside>
  )
}

function FileList({ project, onOpen }: { project: StudioProject; onOpen: (path: string) => void }) {
  const [filter, setFilter] = useState('')
  const changesCount = project.items.filter((i) => i.kind === 'changes').length
  const files = useQuery({ queryKey: ['studio-files', project.id, changesCount, project.running], queryFn: () => himo.studioFiles(project.id) })
  const shown = (files.data ?? []).filter((f) => f.path.toLowerCase().includes(filter.toLowerCase()))
  if (files.isLoading) return <div className="flex justify-center py-6"><Spinner /></div>
  if (!files.data?.length) return <p className="px-1 text-xs text-muted">The mod has no files yet.</p>
  return (
    <>
      <Input icon={<Search className="size-3.5" />} placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-2 h-8 text-xs" />
      {shown.slice(0, 500).map((f) => (
        <button key={f.path} onClick={() => onOpen(f.path)} className="flex w-full min-w-0 items-center gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-surface-2">
          {previewKind(f.path) ? <Eye className="size-3 shrink-0 text-accent" /> : f.path.match(/\.(pak|utoc|ucas|zip|7z)$/i) ? <FileArchive className="size-3 shrink-0 text-faint" /> : <FileText className="size-3 shrink-0 text-faint" />}
          <span className="min-w-0 flex-1 truncate font-mono">{f.path}</span>
          <span className="shrink-0 text-[10px] text-faint">{size(f.size)}</span>
        </button>
      ))}
      {shown.length > 500 && <p className="px-1 pt-1 text-[11px] text-faint">and {shown.length - 500} more; filter to find them.</p>}
    </>
  )
}

const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`)
