import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { AlertTriangle, ArrowUpCircle, CheckCircle2, ExternalLink, FileUp, FolderInput, FolderOpen, GripVertical, Layers, Link2, ListChecks, Package, RefreshCw, ScanSearch, Sparkles, Trash2, Undo2, Upload } from 'lucide-react'
import { SOURCE_NAMES, type GameDetail, type InstalledMod, type Requirement } from '@shared/types'
import { followLink, viewer } from '../lib/viewer'
import { errorText, himo } from '../lib/api'
import { ago, plural } from '../lib/format'
import { Setup } from './Plugins'
import { Badge, Button, Card, cx, Dialog, Empty, IconButton, Input, Switch } from './ui'
import { toast } from '../App'
import { InspectMod } from './InspectMod'
import { PickVariant } from './PickVariant'
import { ProfileBar } from './Profiles'

/** The file's own name, where it says more than the mod's: a page can have several installed side by side. */
function fileOf(m: InstalledMod): string | undefined {
  const file = (m.fileName ?? (m.modName ? m.name : undefined))?.replace(/\.(zip|7z|rar)$/i, '')
  return file && file !== (m.modName ?? m.name) ? file : undefined
}
const titleOf = (m: InstalledMod): string => `${m.modName ?? m.name}${fileOf(m) ? ` (${fileOf(m)})` : ''}`

export function ModList({ detail, onBrowse }: { detail: GameDetail; onBrowse: () => void }) {
  const { game, mods, deploy } = detail
  const client = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [order, setOrder] = useState<string[] | null>(null)
  const [removing, setRemoving] = useState<InstalledMod | null>(null)
  const [linking, setLinking] = useState(false)
  const [moving, setMoving] = useState<InstalledMod | null>(null)
  const [inspecting, setInspecting] = useState<InstalledMod | null>(null)
  const [picking, setPicking] = useState<InstalledMod | null>(null)
  const navigate = useNavigate()
  const studioProjects = useQuery({ queryKey: ['studio-projects'], queryFn: () => himo.studioProjects() })

  /** A mod being edited opens its project; any other starts one (on a copy, made by Studio). */
  function editInStudio(m: InstalledMod) {
    const open = studioProjects.data?.find((p) => p.gameId === game.id && p.modKey === m.key)
    navigate(open ? `/studio/${open.id}` : `/studio?game=${encodeURIComponent(game.id)}&mod=${m.key}`)
  }

  const shown = useMemo(() => (order ? order.map((k) => mods.find((m) => m.key === k)!).filter(Boolean) : mods), [order, mods])

  const conflicts = useMemo(() => {
    const wins = new Map<string, number>()
    const loses = new Map<string, number>()
    for (const c of deploy.conflicts) {
      wins.set(c.winner, (wins.get(c.winner) ?? 0) + 1)
      for (const l of c.losers) loses.set(l, (loses.get(l) ?? 0) + 1)
    }
    return { wins, loses }
  }, [deploy.conflicts])

  async function run(label: string, work: () => Promise<GameDetail>, success?: string) {
    setBusy(label)
    try {
      client.setQueryData(['game', game.id], await work())
      if (success) toast('success', success)
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setBusy(null)
    }
  }

  function drop(target: string) {
    if (!dragging || dragging === target) return
    const keys = shown.map((m) => m.key)
    // Into the target's place: above it going up, below it going down.
    const to = keys.indexOf(target)
    keys.splice(keys.indexOf(dragging), 1)
    keys.splice(to, 0, dragging)
    setOrder(keys)
  }

  async function finishDrag() {
    const keys = order
    setDragging(null)
    if (!keys || keys.join() === mods.map((m) => m.key).join()) { setOrder(null); return }
    await run('reorder', () => himo.reorder(game.id, keys))
    setOrder(null)
  }

  /** A loader installs at once; a mod opens in the drawer to install; anything else opens its page. */
  async function fixRequirement(r: Requirement) {
    try {
      if (r.loader) {
        await himo.installLoader(game.id, r.loader)
        toast('info', `Installing ${r.name}. See Downloads.`)
      } else if (r.source && r.modId) viewer.open({ gameId: game.id, source: r.source, modId: r.modId })
      else if (r.url) await followLink(r.url, game.id)
    } catch (e) { toast('error', errorText(e)) }
  }

  async function update(m: InstalledMod) {
    try {
      await himo.updateMod(game.id, m.key)
      toast('info', `Updating ${titleOf(m)}.`)
    } catch (e) { toast('error', errorText(e)) }
  }

  /** The mod's own installer again: from its folder, or a new download. */
  async function chooseOptions(m: InstalledMod) {
    try {
      await himo.chooseAgain(game.id, m.key)
      if (!detail.notSetUp[m.key]) toast('info', `Getting ${titleOf(m)} again to choose its options.`)
    } catch (e) { toast('error', errorText(e)) }
  }

  async function installFile() {
    try {
      const job = await himo.installFromFile(game.id)
      if (job) toast('info', 'Added to Downloads.')
    } catch (e) { toast('error', errorText(e)) }
  }

  if (mods.length === 0) {
    return (
      <Card>
        <Empty icon={<Package className="size-10" />} title="No mods yet" action={
          <div className="flex gap-2"><Button variant="primary" onClick={onBrowse}>Browse Mods</Button><Button icon={<FileUp className="size-4" />} onClick={installFile}>Install from File…</Button><Button icon={<Link2 className="size-4" />} onClick={() => setLinking(true)}>Install from Link…</Button></div>
        }>
          Install mods from Browse, a file, or a link.
        </Empty>
        <LinkInstall gameId={game.id} open={linking} onClose={() => setLinking(false)} />
      <UpdatesBar gameId={game.id} count={Object.keys(detail.updates).length} />
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ProfileBar detail={detail} />
      <DeployBar detail={detail} busy={busy} onDeploy={() => run('deploy', () => himo.deploy(game.id), 'Deployed.')} onPurge={() => run('purge', () => himo.purge(game.id), 'Mods removed from the game.')} onInstallFile={installFile} onInstallLink={() => setLinking(true)} />
      <LinkInstall gameId={game.id} open={linking} onClose={() => setLinking(false)} />
      <UpdatesBar gameId={game.id} count={Object.keys(detail.updates).length} />
      {detail.reloaded && !detail.reloaded.withGame && (
        <Card className="flex items-center gap-2 px-4 py-3 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-warn" />
          <span className="min-w-0 flex-1">These mods only load when you start the game from Reloaded-II.</span>
          <Button size="sm" onClick={() => void fixRequirement({ name: 'Reloaded-II', loader: 'reloaded' })}>Load Them from Steam Too</Button>
        </Card>
      )}
      {detail.bethesda && <Setup info={detail.bethesda} detail={detail} />}

      <Card className="overflow-hidden">
        <div className="grid grid-cols-[28px_44px_1fr_auto] items-center gap-3 border-b border-line px-3 py-2 text-[11px] font-semibold tracking-wider text-faint uppercase">
          <span /><span>On</span><span>Mod · higher wins</span><span className="pr-2">Actions</span>
        </div>
        {shown.map((m) => (
          <div
            key={m.key}
            draggable
            onDragStart={(e) => { setDragging(m.key); setOrder(mods.map((x) => x.key)); e.dataTransfer.effectAllowed = 'move' }}
            onDragOver={(e) => { e.preventDefault(); drop(m.key) }}
            onDragEnd={() => void finishDrag()}
            className={cx('group grid grid-cols-[28px_44px_1fr_auto] items-center gap-3 border-b border-line px-3 py-2.5 last:border-b-0 transition-colors', dragging === m.key ? 'bg-accent-soft' : 'hover:bg-surface-2/60', !m.enabled && 'opacity-60')}
          >
            <GripVertical className="size-4 cursor-grab text-faint" />
            <Switch checked={m.enabled} label={m.enabled ? 'Turn off' : 'Turn on'} disabled={!!busy} onChange={(v) => run(m.key, () => himo.setEnabled(game.id, m.key, v))} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{m.modName ?? m.name}</span>
                {fileOf(m) && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted" title={fileOf(m)}>{fileOf(m)}</span>}
                {m.version && <span className="text-xs text-faint">{m.version}</span>}
                <Badge tone={m.source === 'fork' ? 'accent' : 'neutral'}>{SOURCE_NAMES[m.source]}</Badge>
                {m.dependency && <Badge>Dependency</Badge>}
                {conflicts.wins.get(m.key) ? <Badge tone="ok"><Layers className="size-3" />Overrides {conflicts.wins.get(m.key)}</Badge> : null}
                {conflicts.loses.get(m.key) ? <Badge tone="warn"><Layers className="size-3" />{conflicts.loses.get(m.key)} overridden</Badge> : null}
                {detail.updates[m.key] && (
                  <button className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent hover:bg-accent hover:text-white" onClick={() => void update(m)}>
                    <ArrowUpCircle className="size-3" />Update{detail.updates[m.key]!.version ? ` to ${detail.updates[m.key]!.version}` : ''}
                  </button>
                )}
              </div>
              <div className="truncate text-xs text-muted">
                {[m.author, plural(m.files, 'file'), `in ${detail.locations[m.key] || 'the game’s folder'}`, `installed ${ago(m.installedAt)}`].filter(Boolean).join(' · ')}
              </div>
              {detail.misplaced[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">{/~mods$/i.test(detail.misplaced[m.key]!) ? '.pak mods belong' : 'The game only loads this mod’s .dll from'}{/~mods$/i.test(detail.misplaced[m.key]!) ? ' in ' : ' '}{detail.misplaced[m.key]}</span>
                  <button className="shrink-0 font-medium text-accent hover:underline" onClick={() => run(m.key, () => himo.moveMod(game.id, m.key, detail.misplaced[m.key]!, false), `Moved ${m.name}.`)}>Move there</button>
                </div>
              )}
              {!detail.misplaced[m.key] && detail.notLoaded[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn" title={detail.notLoaded[m.key]!.flatMap((l) => l.files).slice(0, 20).join('\n')}>
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">The game won’t load {plural(detail.notLoaded[m.key]!.reduce((n, l) => n + l.files.length, 0), 'file')} from where {detail.notLoaded[m.key]!.reduce((n, l) => n + l.files.length, 0) === 1 ? 'it is' : 'they are'}. Belongs in {detail.notLoaded[m.key]!.map((l) => l.belongs).join(', ')}</span>
                </div>
              )}
              {detail.blocked?.[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn" title={detail.blocked[m.key]}>
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">{detail.blocked[m.key]}</span>
                </div>
              )}
              {detail.unopened?.[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">Incomplete: some of its files are still inside {detail.unopened[m.key]}</span>
                  <button className="shrink-0 font-medium text-accent hover:underline" disabled={!!busy} onClick={() => run(m.key, () => himo.repairPatch(game.id, m.key), `Repaired ${titleOf(m)}.`)}>Repair</button>
                </div>
              )}
              {detail.notSetUp?.[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">This mod asks what to install, and hasn’t been set up</span>
                  <button className="shrink-0 font-medium text-accent hover:underline" onClick={() => void chooseOptions(m)}>Choose options</button>
                </div>
              )}
              {detail.variants?.[m.key] && !detail.notSetUp?.[m.key] && (
                <div className="mt-1 flex items-center gap-2 text-xs text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">Comes in {detail.variants[m.key]![0]!.options.length} versions ({detail.variants[m.key]![0]!.options.map((o) => o.label).join(', ')}), all on</span>
                  <button className="shrink-0 font-medium text-accent hover:underline" onClick={() => setPicking(m)}>Pick one</button>
                </div>
              )}
              {(detail.unmet[m.key] ?? []).map((r) => (
                <div key={r.loader ?? r.modId ?? r.url ?? r.name} className="mt-1 flex items-center gap-2 text-xs text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  <span className="truncate">Needs {r.name}{r.status === 'disabled' ? ', which is turned off' : ''}</span>
                  {r.status === 'missing' && (r.loader || (r.source && r.modId) || r.url) && (
                    <button className="shrink-0 font-medium text-accent hover:underline" onClick={() => void fixRequirement(r)}>
                      {r.loader ? 'Install' : r.source && r.modId ? 'Open' : 'Open page'}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
              {m.url && <IconButton label="Open its page" onClick={() => void himo.openUrl(m.url!)}><ExternalLink className="size-4" /></IconButton>}
              {m.choices && m.source !== 'local' && m.source !== 'fork' && <IconButton label="Change its options" onClick={() => void chooseOptions(m)}><ListChecks className="size-4" /></IconButton>}
              <IconButton label="Look inside" onClick={() => setInspecting(m)}><ScanSearch className="size-4" /></IconButton>
              <IconButton label="Open its folder" onClick={() => void himo.openFolder(game.id, 'mod', m.key)}><FolderOpen className="size-4" /></IconButton>
              <IconButton label="Move" onClick={() => setMoving(m)}><FolderInput className="size-4" /></IconButton>
              <IconButton label="Edit in AI Studio" onClick={() => editInStudio(m)}><Sparkles className="size-4" /></IconButton>
              <IconButton label="Uninstall" className="hover:text-danger" onClick={() => setRemoving(m)}><Trash2 className="size-4" /></IconButton>
            </div>
          </div>
        ))}
      </Card>

      {picking && detail.variants?.[picking.key] && <PickVariant gameId={game.id} mod={picking} groups={detail.variants[picking.key]!} onClose={() => setPicking(null)} onDone={(d) => client.setQueryData(['game', game.id], d)} />}
      {inspecting && <InspectMod gameId={game.id} mod={inspecting} onClose={() => setInspecting(null)} />}
      {moving && <MoveDialog gameId={game.id} mod={moving} current={detail.locations[moving.key] ?? ''} onClose={() => setMoving(null)} onMoved={(d) => client.setQueryData(['game', game.id], d)} />}

      <Dialog open={!!removing} onClose={() => setRemoving(null)} title={`Uninstall ${removing ? titleOf(removing) : ''}?`} footer={
        <>
          <Button onClick={() => setRemoving(null)}>Cancel</Button>
          <Button variant="primary" className="!bg-danger" busy={busy === 'remove'} onClick={async () => { const m = removing!; setRemoving(null); await run('remove', () => himo.uninstall(game.id, m.key), `Uninstalled ${titleOf(m)}.`) }}>Uninstall</Button>
        </>
      }>
        <p className="text-sm text-muted">Its files are removed and any game files it replaced are restored.{removing?.source === 'fork' ? ' Your edits to this fork will be lost.' : ''}</p>
      </Dialog>
    </div>
  )
}

function DeployBar({ detail, busy, onDeploy, onPurge, onInstallFile, onInstallLink }: { detail: GameDetail; busy: string | null; onDeploy: () => void; onPurge: () => void; onInstallFile: () => void; onInstallLink: () => void }) {
  const { deploy, game } = detail
  const state = deploy.replaced > 0
    ? { tone: 'warn' as const, icon: <AlertTriangle className="size-4" />, text: `Steam replaced ${plural(deploy.replaced, 'mod file')}. Deploy to restore them.` }
    : !deploy.inSync
      ? { tone: 'warn' as const, icon: <AlertTriangle className="size-4" />, text: deploy.deployedFiles > 0 ? 'Changed since the last deploy.' : 'Not deployed yet.' }
      : deploy.deployedFiles > 0
        ? { tone: 'ok' as const, icon: <CheckCircle2 className="size-4" />, text: `${plural(deploy.deployedFiles, 'file')} deployed${deploy.method === 'copy' ? ' (copied)' : ''}${deploy.conflicts.length ? ` · ${plural(deploy.conflicts.length, 'conflict')}` : ''}` }
        : { tone: 'neutral' as const, icon: <CheckCircle2 className="size-4" />, text: 'Nothing deployed.' }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className={cx('flex flex-1 items-center gap-2 text-sm', state.tone === 'warn' ? 'text-warn' : state.tone === 'ok' ? 'text-ok' : 'text-muted')}>
        {state.icon}<span>{state.text}</span>
      </div>
      <Button icon={<FileUp className="size-4" />} onClick={onInstallFile}>From File…</Button>
      <Button icon={<Link2 className="size-4" />} onClick={onInstallLink}>From Link…</Button>
      <Button icon={<FolderOpen className="size-4" />} onClick={() => void himo.openFolder(game.id, 'staging')}>Mods Folder</Button>
      <Button icon={<Undo2 className="size-4" />} busy={busy === 'purge'} disabled={deploy.deployedFiles === 0} onClick={onPurge}>Purge</Button>
      <Button variant={deploy.inSync ? 'secondary' : 'primary'} icon={<Upload className="size-4" />} busy={busy === 'deploy'} onClick={onDeploy}>Deploy</Button>
    </div>
  )
}

/** Installs a mod from a pasted link: a file, Google Drive, MEGA, Dropbox, WeTransfer, or GitHub. */
function LinkInstall({ gameId, open, onClose }: { gameId: string; open: boolean; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  async function install() {
    setBusy(true)
    try {
      await himo.installFromUrl(gameId, url.trim())
      toast('info', 'Added to Downloads.')
      setUrl('')
      onClose()
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onClose={onClose} title="Install from a link" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={!/^https?:\/\//i.test(url.trim())} onClick={install}>Install</Button></>}>
      <p className="mb-3 text-sm text-muted">A file, Drive, MEGA, Dropbox or WeTransfer link, or a GitHub repo.</p>
      <Input icon={<Link2 className="size-4" />} placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void install() }} autoFocus />
    </Dialog>
  )
}

/**
 * Where a mod's files go, changed: a folder that suits the game (Unreal's ~mods, the game's mods
 * folder, BepInEx plugins), where other mods are, or any folder inside the game's.
 */
function MoveDialog({ gameId, mod, current, onClose, onMoved }: { gameId: string; mod: InstalledMod; current: string; onClose: () => void; onMoved: (d: GameDetail) => void }) {
  const folders = useQuery({ queryKey: ['mod-folders', gameId], queryFn: () => himo.modFolders(gameId) })
  const [path, setPath] = useState(current)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const options = [...(folders.data ?? [])]
  if (!options.some((f) => f.path === path)) options.push({ path, label: 'Chosen' })
  async function choose() {
    try {
      const picked = await himo.chooseGameFolder(gameId)
      if (picked !== null) setPath(picked)
    } catch (e) { toast('error', errorText(e)) }
  }
  async function move() {
    setBusy(true)
    try {
      onMoved(await himo.moveMod(gameId, mod.key, path, remember))
      toast('success', `Moved ${mod.name} to ${path || 'the game’s folder'}.`)
      onClose()
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Move ${mod.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={path === current && !remember} onClick={move}>Move</Button></>}>
      <p className="mb-3 text-sm text-muted">Currently in <b className="text-text">{current || 'the game’s folder'}</b>.</p>
      <div className="flex flex-col gap-1">
        {options.map((f) => (
          <label key={f.path} className={cx('flex items-center gap-3 rounded-lg border px-3 py-2 text-sm', path === f.path ? 'border-accent bg-accent-soft/40' : 'border-line hover:bg-surface-2')}>
            <input type="radio" name="folder" className="accent-[var(--accent)]" checked={path === f.path} onChange={() => setPath(f.path)} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{f.path || 'The game’s folder'}</div>
              <div className="text-xs text-muted">{f.path === current ? 'Where it is now' : f.label}</div>
            </div>
          </label>
        ))}
      </div>
      <Button className="mt-3" icon={<FolderOpen className="size-4" />} onClick={choose}>Choose a folder…</Button>
      <label className="mt-4 flex items-center gap-2 text-sm">
        <input type="checkbox" className="accent-[var(--accent)]" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Use this folder for this game’s new mods
      </label>
    </Dialog>
  )
}

function UpdatesBar({ gameId, count }: { gameId: string; count: number }) {
  const [checking, setChecking] = useState(false)
  async function check() {
    setChecking(true)
    try {
      const n = await himo.checkModUpdates(gameId)
      if (n === 0) toast('success', 'All up to date.')
    } catch (e) { toast('error', errorText(e)) } finally { setChecking(false) }
  }
  async function all() {
    try {
      const n = await himo.updateAll(gameId)
      toast('info', `Updating ${plural(n, 'mod')}.`)
    } catch (e) { toast('error', errorText(e)) }
  }
  return (
    <div className="flex items-center gap-3 text-sm">
      {count > 0 ? (
        <>
          <span className="flex items-center gap-1.5 font-medium text-accent"><ArrowUpCircle className="size-4" />{plural(count, 'update')}</span>
          <Button size="sm" variant="primary" onClick={() => void all()}>Update All</Button>
        </>
      ) : null}
      <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} busy={checking} onClick={() => void check()} className="ml-auto">Check for Updates</Button>
    </div>
  )
}
