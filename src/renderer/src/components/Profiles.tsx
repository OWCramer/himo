import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Copy, Pencil, Plus, Trash2, UserRound } from 'lucide-react'
import type { GameDetail } from '@shared/types'
import { errorText, himo } from '../lib/api'
import { plural } from '../lib/format'
import { Button, cx, Dialog, Input } from './ui'
import { toast } from '../App'

/**
 * The game's profiles: several setups of its mods (which are on, in what order), switched in one
 * click. Switching takes the current profile's mods out of the game and puts the other's in.
 */
export function ProfileBar({ detail }: { detail: GameDetail }) {
  const { game, profiles } = detail
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [making, setMaking] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const active = profiles.list.find((p) => p.id === profiles.active) ?? profiles.list[0]!

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc) }
  }, [open])

  async function run(work: () => Promise<GameDetail>, success?: string): Promise<boolean> {
    setBusy(true)
    setOpen(false)
    try {
      client.setQueryData(['game', game.id], await work())
      if (success) toast('success', success)
      return true
    } catch (e) {
      toast('error', errorText(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-3">
      <div ref={menu} className="relative">
        <Button icon={<UserRound className="size-4" />} busy={busy} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
          <span className="text-muted">Profile:</span> {active.name} <ChevronDown className="size-3.5 text-faint" />
        </Button>
        {open && (
          <div role="menu" className="absolute top-full left-0 z-30 mt-1 w-72 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
            {profiles.list.map((p) => (
              <button
                key={p.id}
                role="menuitemradio"
                aria-checked={p.id === profiles.active}
                onClick={() => (p.id === profiles.active ? setOpen(false) : void run(() => himo.switchProfile(game.id, p.id), `Switched to ${p.name}.`))}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-2"
              >
                <Check className={cx('size-4 shrink-0 text-accent', p.id !== profiles.active && 'invisible')} />
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                <span className="shrink-0 text-xs text-faint">{plural(p.enabled, 'mod')} on</span>
              </button>
            ))}
            <div className="my-1 border-t border-line" />
            <MenuItem icon={<Plus className="size-4" />} onClick={() => { setOpen(false); setMaking(true) }}>New Profile…</MenuItem>
            <MenuItem icon={<Pencil className="size-4" />} onClick={() => { setOpen(false); setRenaming(true) }}>Rename “{active.name}”…</MenuItem>
            {profiles.list.length > 1 && <MenuItem icon={<Trash2 className="size-4" />} danger onClick={() => { setOpen(false); setDeleting(true) }}>Delete “{active.name}”…</MenuItem>}
          </div>
        )}
      </div>
      {profiles.list.length > 1 && <span className="text-xs text-muted">{plural(profiles.list.length, 'profile')} · switching swaps the mods in the game</span>}

      <NewProfile open={making} current={active.name} onClose={() => setMaking(false)} onCreate={(name, copy) => run(() => himo.createProfile(game.id, name, copy), `Made ${name}.`)} />
      <NameDialog open={renaming} title="Rename Profile" initial={active.name} action="Rename" onClose={() => setRenaming(false)} onSave={(name) => run(() => himo.renameProfile(game.id, active.id, name))} />
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete “${active.name}”?`}
        footer={<><Button onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger" onClick={async () => { if (await run(() => himo.deleteProfile(game.id, active.id), `Deleted ${active.name}.`)) setDeleting(false) }}>Delete Profile</Button></>}
      >
        <p className="text-sm text-muted">Only the profile goes: its mods stay installed, for the other profiles. Himo switches to “{profiles.list.find((p) => p.id !== active.id)?.name}”.</p>
      </Dialog>
    </div>
  )
}

function MenuItem({ icon, children, onClick, danger }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button role="menuitem" onClick={onClick} className={cx('flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-2', danger ? 'text-danger' : 'text-text')}>
      <span className="shrink-0 text-faint">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  )
}

function NewProfile({ open, current, onClose, onCreate }: { open: boolean; current: string; onClose: () => void; onCreate: (name: string, copy: boolean) => Promise<boolean> }) {
  const [name, setName] = useState('')
  const [copy, setCopy] = useState(true)
  useEffect(() => { if (open) { setName(''); setCopy(true) } }, [open])
  const create = async () => { if (name.trim() && (await onCreate(name, copy))) onClose() }
  return (
    <Dialog open={open} onClose={onClose} title="New Profile" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={() => void create()}>Make and Switch</Button></>}>
      <div className="flex flex-col gap-4">
        <Input autoFocus placeholder="Vanilla+, Full overhaul…" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void create() }} />
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-start gap-2.5">
            <input type="radio" name="start" className="mt-1 accent-[var(--accent)]" checked={copy} onChange={() => setCopy(true)} />
            <span><span className="flex items-center gap-1.5 font-medium"><Copy className="size-3.5" />A copy of “{current}”</span><span className="text-xs text-muted">The same mods on, in the same order.</span></span>
          </label>
          <label className="flex items-start gap-2.5">
            <input type="radio" name="start" className="mt-1 accent-[var(--accent)]" checked={!copy} onChange={() => setCopy(false)} />
            <span><span className="font-medium">Every mod off</span><span className="block text-xs text-muted">The game as it came; turn on what you want.</span></span>
          </label>
        </div>
      </div>
    </Dialog>
  )
}

function NameDialog({ open, title, initial, action, onClose, onSave }: { open: boolean; title: string; initial: string; action: string; onClose: () => void; onSave: (name: string) => Promise<boolean> }) {
  const [name, setName] = useState(initial)
  useEffect(() => { if (open) setName(initial) }, [open, initial])
  const save = async () => { if (name.trim() && (await onSave(name))) onClose() }
  return (
    <Dialog open={open} onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={() => void save()}>{action}</Button></>}>
      <Input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save() }} />
    </Dialog>
  )
}
