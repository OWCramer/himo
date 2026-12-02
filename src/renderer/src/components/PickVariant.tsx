import { useState } from 'react'
import type { GameDetail, InstalledMod, VariantGroup } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { toast } from '../App'
import { Button, cx, Dialog } from './ui'

/**
 * A mod that comes in versions of the same thing (white and black): pick which goes into the
 * game. The others stay in the mod's folder, turned off, to switch to later.
 */
export function PickVariant({ gameId, mod, groups, onClose, onDone }: { gameId: string; mod: InstalledMod; groups: VariantGroup[]; onClose: () => void; onDone: (d: GameDetail) => void }) {
  const off = new Set(mod.off ?? [])
  // Start on the first option that's on.
  const [picked, setPicked] = useState<number[]>(groups.map((g) => Math.max(0, g.options.findIndex((o) => o.files.some((f) => !off.has(f))))))
  const [busy, setBusy] = useState(false)

  async function save(all: boolean) {
    setBusy(true)
    try {
      const next = new Set(mod.off ?? [])
      groups.forEach((g, gi) => g.options.forEach((o, oi) => o.files.forEach((f) => (all || oi === picked[gi] ? next.delete(f) : next.add(f)))))
      onDone(await himo.setModFilesOff(gameId, mod.key, [...next], all))
      toast('success', all ? `Using every version of ${mod.name}.` : `${mod.name}: using ${groups.map((g, gi) => g.options[picked[gi]!]!.label).join(', ')}.`)
      onClose()
    } catch (e) {
      toast('error', errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Which version of ${mod.name}?`}
      footer={<><Button busy={busy} onClick={() => void save(true)}>Use All of Them</Button><Button variant="primary" busy={busy} onClick={() => void save(false)}>Use This One</Button></>}
    >
      <p className="mb-4 text-sm text-muted">This mod has versions of the same thing side by side, and mods like this usually want just one. The others stay in the mod, turned off; change your mind any time with Look inside.</p>
      {groups.map((g, gi) => (
        <div key={g.folder + gi} className="mb-3 flex flex-col gap-2">
          {groups.length > 1 && <div className="text-xs font-medium text-faint">{g.folder || 'Top folder'}</div>}
          {g.options.map((o, oi) => (
            <button key={o.label} onClick={() => setPicked((p) => p.map((x, i) => (i === gi ? oi : x)))} className={cx('flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left', picked[gi] === oi ? 'border-accent/60 bg-accent-soft/40' : 'border-line hover:border-accent/30')}>
              <span className={cx('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border', picked[gi] === oi ? 'border-accent' : 'border-faint')}>{picked[gi] === oi && <span className="size-2 rounded-full bg-accent" />}</span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{o.label}</span>
                <span className="block truncate font-mono text-[11px] text-faint">{o.files.map((f) => f.split('/').pop()).join(', ')}</span>
              </span>
            </button>
          ))}
        </div>
      ))}
    </Dialog>
  )
}
