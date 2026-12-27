import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowDownUp, Copy, ExternalLink, GripVertical, Info, Play } from 'lucide-react'
import type { BethesdaInfo, GameDetail, SetupProblem } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { toast } from '../App'
import { Badge, Button, cx } from './ui'

/** Makes a change to a game and shows how it is after it. */
function useChange(gameId: string): (work: () => Promise<GameDetail>) => Promise<void> {
  const client = useQueryClient()
  return async (work) => { try { client.setQueryData(['game', gameId], await work()) } catch (e) { toast('error', errorText(e)) } }
}

/**
 * A Bethesda game's plugins (Fallout 4, Skyrim, Starfield…): which load and in what order, kept
 * in the game's plugins.txt.
 */
export function Plugins({ detail }: { detail: GameDetail }) {
  const info = detail.bethesda!
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const gameId = detail.game.id
  const change = useChange(gameId)
  const deployed = detail.deploy.deployedFiles > 0
  const [sorting, setSorting] = useState(false)
  async function sort() {
    setSorting(true)
    try { await change(() => himo.changePlugins(gameId, { sort: true })) } finally { setSorting(false) }
  }
  function drop(target: string) {
    if (!dragging || dragging === target) return
    const names = info.plugins.map((p) => p.name)
    const to = names.indexOf(target)
    names.splice(names.indexOf(dragging), 1)
    names.splice(to, 0, dragging)
    void change(() => himo.changePlugins(gameId, { order: names }))
  }

  return (
    <section className="mt-8">
      <Extender info={info} detail={detail} />
      <div className="mb-2 flex items-center gap-3">
        <h2 className="text-sm font-semibold">Plugins</h2>
        <span className="text-xs text-muted">{info.plugins.length ? `${info.plugins.length} from your mods · load order, top first` : 'None of your mods have plugins.'}{info.counts && ` · ${info.counts.full} of ${info.counts.fullMax} loaded${info.counts.light ? `, and ${info.counts.light} light` : ''}`}{info.version && ` · game version ${info.version}`}</span>
        {info.plugins.length > 1 && <Button size="sm" variant="ghost" className="ml-auto" icon={<ArrowDownUp className="size-3.5" />} busy={sorting} title={info.loot ? 'By LOOT’s rules for this game' : 'Masters first'} onClick={() => void sort()}>Sort</Button>}
      </div>
      {info.plugins.length > 0 && (
        <div className="rounded-xl border border-line">
          {info.plugins.map((p, i) => (
           <div key={p.name} className="border-b border-line last:border-b-0">
            <div
              draggable
              onDragStart={(e) => { setDragging(p.name); e.dataTransfer.effectAllowed = 'move' }}
              onDragEnd={() => { setDragging(null); setOver(null) }}
              onDragOver={(e) => { e.preventDefault(); setOver(p.name) }}
              onDrop={(e) => { e.preventDefault(); drop(p.name); setOver(null) }}
              className={cx('flex items-center gap-3 px-3 py-2 text-sm', over === p.name && dragging !== p.name && 'bg-accent-soft/40', dragging === p.name && 'opacity-50')}
            >
              <GripVertical className="size-4 shrink-0 cursor-grab text-faint" />
              <span className="w-6 shrink-0 text-right font-mono text-[11px] text-faint">{i + 1}</span>
              <input type="checkbox" checked={p.on} aria-label={`Load ${p.name}`} onChange={(e) => void change(() => himo.changePlugins(gameId, { on: { name: p.name, on: e.target.checked } }))} />
              <div className="min-w-0 flex-1">
                <div className={cx('truncate font-mono text-xs', !p.on && 'text-muted line-through')}>{p.name}</div>
                <div className="truncate text-[11px] text-faint">{p.modName}</div>
              </div>
              {p.light ? <Badge>ESL</Badge> : p.master ? <Badge>ESM</Badge> : null}
              {p.on && p.missing.length > 0 && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] text-warn" title={`Needs ${p.masters.join(', ')}`}>
                  <AlertTriangle className="size-3.5" />Needs {p.missing.slice(0, 2).join(', ')}{p.missing.length > 2 ? '…' : ''} {p.missing.every((m) => info.plugins.some((q) => q.name.toLowerCase() === m.toLowerCase())) ? 'first' : ''}
                </span>
              )}
            </div>
            {p.notes.map((n) => (
              <div key={n.text} className={cx('flex gap-2 pr-3 pb-1.5 pl-[84px] text-xs', n.level === 'say' ? 'text-muted' : n.level === 'warn' ? 'text-warn' : 'text-danger')}>
                {n.level === 'say' ? <Info className="mt-0.5 size-3 shrink-0" /> : <AlertTriangle className="mt-0.5 size-3 shrink-0" />}<span className="selectable">{n.text}</span>
              </div>
            ))}
           </div>
          ))}
        </div>
      )}
      {info.plugins.length > 0 && (
        <p className="mt-1.5 px-1 text-[11px] text-faint">
          {info.pluginsFile
            ? `${deployed ? 'Kept' : 'Written'} in the game’s plugins.txt ${deployed ? '' : 'when the mods are deployed '}(only your mods’ lines; the game’s and others’ stay as they are). Plugins lower down win where two change the same thing; Sort orders them by ${info.loot ? 'LOOT’s rules for the game' : 'what each needs'}.`
            : 'Himo can’t find this copy’s plugins.txt (a Wine bottle?): turn the plugins on in the game’s own launcher.'}
        </p>
      )}
    </section>
  )
}

const FIX: Record<NonNullable<SetupProblem['fix']>, (info: BethesdaInfo) => string> = {
  extender: (i) => `Install ${i.extender?.name ?? 'It'}`, 'address-library': () => 'Install It', 'loose-files': () => 'Add Them', sort: () => 'Sort',
}

/** What stands between the game and its mods, each with what Himo can do about it. */
export function Setup({ info, detail }: { info: BethesdaInfo; detail: GameDetail }) {
  const change = useChange(detail.game.id)
  const gameId = detail.game.id
  const ext = info.extender
  const [busy, setBusy] = useState<string | null>(null)
  async function fix(p: SetupProblem) {
    setBusy(p.kind)
    try {
      if (p.fix === 'loose-files') await change(() => himo.allowLooseFiles(gameId))
      else if (p.fix === 'sort') await change(() => himo.changePlugins(gameId, { sort: true }))
      else if (p.fix) { await himo.installSetup(gameId, p.fix); toast('info', 'Installing it. See Downloads.') }
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(null) }
  }
  if (!info.problems.length) return null
  return <div className="flex flex-col gap-2">{info.problems.map((p) => (
    <div key={p.kind + p.title} className={cx('flex items-center gap-3 rounded-xl border px-4 py-3 text-sm', p.level === 'error' ? 'border-danger/40 bg-danger/5' : 'border-warn/40 bg-warn-soft')}>
      <AlertTriangle className={cx('size-4 shrink-0', p.level === 'error' ? 'text-danger' : 'text-warn')} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{p.title}</div>
        <div className="selectable text-xs break-words text-muted">{p.text}</div>
      </div>
      {p.fix ? <Button size="sm" variant="primary" busy={busy === p.kind} onClick={() => void fix(p)}>{FIX[p.fix](info)}</Button>
        : ext && p.kind.startsWith('extender') ? <Button size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => void himo.openUrl(ext.url)}>Get {ext.name}</Button> : null}
    </div>
  ))}</div>
}

/** How to start the game with its script extender, once it's there. */
function Extender({ info, detail }: { info: BethesdaInfo; detail: GameDetail }) {
  const ext = info.extender
  if (!ext?.installed || !ext.works) return null
  const steam = himo.platform === 'linux' && detail.game.store === 'steam' && ext.launcher ? 'bash -c \'exec "${@/' + ext.launcher + '/' + ext.loader + '}"\' -- %command%' : null
  return (
    <div className="mb-4 flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{ext.name} is installed</div>
        {himo.platform === 'win32'
          ? <div className="text-xs text-muted">Play starts the game with it. Started from Steam, the mods that need it don’t work.</div>
          : steam
            ? <div className="text-xs text-muted">To start the game with it, set this in Steam, under the game’s Properties → Launch Options: <code className="selectable break-all text-text">{steam}</code></div>
            : <div className="text-xs text-muted">Mods that use it only work when the game is started through {ext.loader}.</div>}
      </div>
      {himo.platform === 'win32' && detail.game.launch && <Button size="sm" icon={<Play className="size-3.5" />} onClick={() => void himo.openUrl(detail.game.launch!)}>Play Without It</Button>}
      {steam && <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => void navigator.clipboard.writeText(steam).then(() => toast('success', 'Copied.'), (e) => toast('error', errorText(e)))}>Copy</Button>}
    </div>
  )
}
