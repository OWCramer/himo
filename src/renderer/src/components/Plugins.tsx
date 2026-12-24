import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowDownUp, ExternalLink, GripVertical, Play } from 'lucide-react'
import type { BethesdaInfo, GameDetail } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { toast } from '../App'
import { Badge, Button, cx } from './ui'

/**
 * A Bethesda game's plugins (Fallout 4, Skyrim, Starfield…): which load and in what order, kept
 * in the game's plugins.txt; and what the game needs set up for its mods (loose files, the script
 * extender).
 */
export function Plugins({ detail }: { detail: GameDetail }) {
  const info = detail.bethesda!
  const client = useQueryClient()
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const gameId = detail.game.id
  const deployed = detail.deploy.deployedFiles > 0
  async function change(work: () => Promise<GameDetail>) {
    try { client.setQueryData(['game', gameId], await work()) } catch (e) { toast('error', errorText(e)) }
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
      <Setup info={info} gameId={gameId} onChange={change} />
      <div className="mb-2 flex items-center gap-3">
        <h2 className="text-sm font-semibold">Plugins</h2>
        <span className="text-xs text-muted">{info.plugins.length ? `${info.plugins.length} from your mods · load order, top first` : 'None of your mods have plugins.'}</span>
        {info.plugins.length > 1 && <Button size="sm" variant="ghost" className="ml-auto" icon={<ArrowDownUp className="size-3.5" />} onClick={() => void change(() => himo.changePlugins(gameId, { sort: true }))}>Sort</Button>}
      </div>
      {info.plugins.length > 0 && (
        <div className="rounded-xl border border-line">
          {info.plugins.map((p, i) => (
            <div
              key={p.name}
              draggable
              onDragStart={(e) => { setDragging(p.name); e.dataTransfer.effectAllowed = 'move' }}
              onDragEnd={() => { setDragging(null); setOver(null) }}
              onDragOver={(e) => { e.preventDefault(); setOver(p.name) }}
              onDrop={(e) => { e.preventDefault(); drop(p.name); setOver(null) }}
              className={cx('flex items-center gap-3 border-b border-line px-3 py-2 text-sm last:border-b-0', over === p.name && dragging !== p.name && 'bg-accent-soft/40', dragging === p.name && 'opacity-50')}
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
          ))}
        </div>
      )}
      {info.plugins.length > 0 && (
        <p className="mt-1.5 px-1 text-[11px] text-faint">
          {info.pluginsFile
            ? `${deployed ? 'Kept' : 'Written'} in the game’s plugins.txt ${deployed ? '' : 'when the mods are deployed '}(only your mods’ lines; the game’s and others’ stay as they are). Plugins lower down win where two change the same thing; Sort puts each after the plugins it needs.`
            : 'Himo can’t find this copy’s plugins.txt (a Wine bottle?): turn the plugins on in the game’s own launcher.'}
        </p>
      )}
    </section>
  )
}

function Setup({ info, gameId, onChange }: { info: BethesdaInfo; gameId: string; onChange: (work: () => Promise<GameDetail>) => Promise<void> }) {
  const loose = info.looseFiles
  const ext = info.extender
  const cards: React.ReactNode[] = []
  if (loose?.needed && !loose.ready) {
    cards.push(
      <div key="loose" className="flex items-center gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
        <AlertTriangle className="size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Some mods replace {info.game}’s files with loose ones</div>
          <div className="text-xs text-muted">{info.game} ignores those unless its {loose.ini?.split(/[\\/]/).pop() ?? 'custom .ini'} says otherwise: two lines under [Archive] (bInvalidateOlderFiles=1, sResourceDataDirsFinal=). Himo keeps a copy of the file first.</div>
        </div>
        <Button size="sm" variant="primary" disabled={!loose.ini} onClick={() => void onChange(() => himo.allowLooseFiles(gameId))}>Add Them</Button>
      </div>,
    )
  }
  if (ext?.needed && !ext.installed) {
    cards.push(
      <div key="ext" className="flex items-center gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
        <AlertTriangle className="size-4 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Some mods need {ext.name}, the script extender</div>
          <div className="text-xs text-muted">It isn’t in the game’s folder. Get it from its page and put its files beside the game’s .exe; then start the game with {ext.loader}.</div>
        </div>
        <Button size="sm" icon={<ExternalLink className="size-3.5" />} onClick={() => void himo.openUrl(ext.url)}>Get {ext.name}</Button>
      </div>,
    )
  }
  if (ext?.installed && himo.platform === 'win32') {
    cards.push(
      <div key="play" className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-sm">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{ext.name} is installed</div>
          <div className="text-xs text-muted">Mods that use it only work when the game is started through {ext.loader}.</div>
        </div>
        <Button size="sm" icon={<Play className="size-3.5" />} onClick={() => void himo.playWithExtender(gameId).catch((e) => toast('error', errorText(e)))}>Play with {ext.name}</Button>
      </div>,
    )
  }
  return cards.length ? <div className="mb-4 flex flex-col gap-2">{cards}</div> : null
}
