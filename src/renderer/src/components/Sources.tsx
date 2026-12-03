import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { RemoteSource, Settings } from '@shared/types'
import { errorText, himo, useSettings } from '../lib/api'
import { toast } from '../App'
import { Button, Dialog, Switch } from './ui'

/** The mod sites Himo can use, in the order they're offered, and what each is for. */
export const SITES: Array<{ id: RemoteSource; name: string; what: string }> = [
  { id: 'nexus', name: 'Nexus Mods', what: 'The biggest site for PC game mods. Browsing works without an account; downloading needs a free one.' },
  { id: 'thunderstore', name: 'Thunderstore', what: 'Mods for Lethal Company, PEAK, Valheim and other Unity games, with what each one needs.' },
  { id: 'gamebanana', name: 'GameBanana', what: 'Skins, models, sounds and maps for many games.' },
  { id: 'shiori', name: 'Shiori Patches', what: 'Translation and restoration patches for visual novels and other games.' },
]

/** One switch per site; turning Nexus Mods on says (and lets the user choose) that its download
 *  buttons will open here. */
export function SiteSwitches({ sources, handleNxm, onChange }: { sources: Settings['sources']; handleNxm: boolean; onChange: (patch: Pick<Settings, 'sources' | 'handleNxm'>) => void }) {
  return (
    <div className="divide-y divide-line">
      {SITES.map((s) => (
        <div key={s.id} className="px-4 py-3">
          <div className="flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{s.name}</div>
              <div className="mt-0.5 text-xs text-muted">{s.what}</div>
            </div>
            <Switch label={s.name} checked={sources[s.id] !== false} onChange={(on) => onChange({ sources: { ...sources, [s.id]: on }, handleNxm })} />
          </div>
          {s.id === 'nexus' && sources.nexus !== false && (
            <label className="mt-2 flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs">
              <input type="checkbox" className="mt-0.5" checked={handleNxm} onChange={(e) => onChange({ sources, handleNxm: e.target.checked })} />
              <span>
                <span className="font-medium">Open Nexus Mods’ download buttons in Himo.</span>{' '}
                <span className="text-muted">The “Mod Manager Download” button on a Nexus page will install the mod here, instead of in Vortex or Mod Organizer. Turn it off to leave those links with the app that has them now.</span>
              </span>
            </label>
          )}
        </div>
      ))}
    </div>
  )
}

/** When Himo first starts: which mod sites to use. Until it's answered, Himo contacts none. */
export function Onboarding() {
  const settings = useSettings()
  const client = useQueryClient()
  const [choice, setChoice] = useState<Pick<Settings, 'sources' | 'handleNxm'> | null>(null)
  const [busy, setBusy] = useState(false)
  const s = settings.data
  if (!s || s.onboarded) return null
  const current = choice ?? { sources: s.sources, handleNxm: s.handleNxm }
  async function done() {
    setBusy(true)
    try {
      client.setQueryData(['settings'], await himo.setSettings({ ...current, onboarded: true }))
      void client.invalidateQueries({ queryKey: ['games'] })
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog
      open
      // Closed some other way (Escape, ×): the choices as they stand.
      onClose={() => { if (!busy) void done() }}
      title="Welcome to Himo"
      footer={<Button variant="primary" busy={busy} onClick={() => void done()}>Start Using Himo</Button>}
    >
      <p className="mb-1 text-sm">Which mod sites do you use?</p>
      <p className="mb-3 text-xs text-muted">Himo only talks to the sites you turn on here: it finds your games on them, shows their mods and checks for updates. You can change this any time in Settings.</p>
      <div className="rounded-lg border border-line">
        <SiteSwitches sources={current.sources} handleNxm={current.handleNxm} onChange={setChoice} />
      </div>
    </Dialog>
  )
}
