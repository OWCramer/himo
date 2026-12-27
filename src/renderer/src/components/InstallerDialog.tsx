import { useCallback, useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { InstallerGroup, InstallerOption, ModInstaller } from '@shared/types'
import { errorText, himo, useJobs } from '../lib/api'
import { toast } from '../App'
import { Badge, Button, cx, Dialog, Spinner } from './ui'

const HOW: Record<InstallerGroup['pick'], string> = { one: 'Choose one', at_most_one: 'Choose one, or none', at_least_one: 'Choose at least one', all: 'All of these are installed', any: 'Choose any' }

let openIt: (jobId: string) => void = () => {}
/** Shows a waiting mod's options (from Downloads). */
export function openInstaller(jobId: string): void { openIt(jobId) }

/** A mod that asks what to install (FOMOD): comes up by itself for what the user installs, one at a time. */
export function Installers() {
  const { data: jobs } = useJobs()
  const [put, setPut] = useState<string[]>([])
  const [asked, setAsked] = useState<string | null>(null)
  useEffect(() => { openIt = (id) => { setPut((p) => p.filter((x) => x !== id)); setAsked(id) } }, [])
  const waiting = (jobs ?? []).filter((j) => j.status === 'choosing').reverse()
  const job = waiting.find((j) => j.id === asked) ?? waiting.find((j) => !j.byAgent && !put.includes(j.id))
  if (!job) return null
  return <Installer key={job.id} jobId={job.id} onLater={() => { setAsked(null); setPut((p) => [...p, job.id]); toast('info', 'It’s waiting in Downloads.') }} />
}

/** The choices as they stand: what a click changes is worked out from these. */
const chosen = (m: ModInstaller): Record<string, string[]> => Object.fromEntries(m.steps.flatMap((s) => s.groups.map((g) => [g.id, g.options.filter((o) => o.on).map((o) => o.id)])))

function Installer({ jobId, onLater }: { jobId: string; onLater: () => void }) {
  const [given, setGiven] = useState<Record<string, string[]>>()
  const [at, setAt] = useState(0)
  const [looking, setLooking] = useState<string>()
  const [busy, setBusy] = useState(false)
  // Later steps and what's suggested depend on what's chosen: asked again after each click.
  const { data: m, isPlaceholderData } = useQuery({ queryKey: ['installer', jobId, given ?? null], queryFn: () => himo.modInstaller(jobId, given), placeholderData: keepPreviousData, gcTime: 0 })
  const toggle = useCallback((g: InstallerGroup, o: InstallerOption) => {
    if (!m || !g.open || o.state === 'required' || o.state === 'unusable') return
    const now = chosen(m)
    const single = g.pick === 'one' || g.pick === 'at_most_one'
    const was = now[g.id] ?? []
    now[g.id] = single ? (o.on && g.pick === 'at_most_one' ? [] : [o.id]) : o.on ? was.filter((x) => x !== o.id) : [...was, o.id]
    // Kept as well: what was chosen in steps these choices hide, for if they come back.
    setGiven((old) => ({ ...old, ...now }))
  }, [m])

  if (!m) return <Dialog open onClose={onLater} title="Choose what to install"><div className="flex justify-center py-10"><Spinner /></div></Dialog>
  const step = m.steps[Math.min(at, m.steps.length - 1)]
  const here = Math.min(at, m.steps.length - 1)
  const last = here >= m.steps.length - 1
  const options = step?.groups.flatMap((g) => g.options) ?? []
  const shown = options.find((o) => o.id === looking) ?? options.find((o) => o.on && (o.image || o.description)) ?? options.find((o) => o.image || o.description)

  async function install() {
    setBusy(true)
    try { await himo.answerInstaller(jobId, chosen(m!)) } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Dialog
      open huge onClose={onLater} title={`Set up ${m.mod}`}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => void himo.cancelJob(jobId)}>Don’t Install</Button>
          {m.steps.length > 1 && <span className="self-center text-xs text-muted">Step {here + 1} of {m.steps.length}</span>}
          {here > 0 && <Button onClick={() => { setAt(here - 1); setLooking(undefined) }}>Back</Button>}
          {last
            ? <Button variant="primary" busy={busy} disabled={isPlaceholderData || m.problems.length > 0} title={m.problems[0]} onClick={() => void install()}>Install</Button>
            : <Button variant="primary" disabled={isPlaceholderData} onClick={() => { setAt(here + 1); setLooking(undefined) }}>Next</Button>}
        </>
      }
    >
      <div className="grid h-full grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-6">
        <div className="min-h-0 overflow-y-auto pr-2">
          {step?.name && <h3 className="mb-3 text-base font-semibold">{step.name}</h3>}
          {step?.groups.map((g) => (
            <fieldset key={g.id} className="mb-5">
              <legend className="mb-1.5 text-sm font-medium">{g.name} <span className="ml-1 text-xs font-normal text-faint">{HOW[g.pick]}</span></legend>
              <div className="flex flex-col gap-1">
                {g.options.map((o) => {
                  const fixed = !g.open || o.state === 'required' || o.state === 'unusable'
                  return (
                    <label
                      key={o.id}
                      onMouseEnter={() => setLooking(o.id)} onFocus={() => setLooking(o.id)}
                      className={cx('flex items-center gap-3 rounded-lg border px-3 py-2 text-sm transition-colors', o.on ? 'border-accent/60 bg-accent-soft/40' : 'border-line', fixed ? 'opacity-70' : 'hover:border-accent/40')}
                    >
                      <input
                        type={(g.pick === 'one' || g.pick === 'at_most_one') ? 'radio' : 'checkbox'} name={g.id} className="shrink-0 accent-[var(--accent)]"
                        checked={o.on} disabled={fixed} onChange={() => toggle(g, o)} onClick={() => { if (o.on && g.pick === 'at_most_one') toggle(g, o) }}
                      />
                      <span className="min-w-0 flex-1 break-words">{o.name}</span>
                      {o.state === 'recommended' && <Badge tone="ok">Suggested</Badge>}
                      {o.state === 'required' && <Badge>Needed</Badge>}
                      {o.state === 'unsure' && <Badge tone="warn">Might not work</Badge>}
                      {o.state === 'unusable' && <Badge>Doesn’t apply here</Badge>}
                    </label>
                  )
                })}
              </div>
            </fieldset>
          ))}
          {last && m.problems.length > 0 && <ul className="text-sm text-warn">{m.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        </div>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-xl bg-surface-2/60 p-4">
          {shown ? <>
            <div className="text-sm font-semibold">{shown.name}</div>
            {shown.image && <Picture jobId={jobId} option={shown.id} />}
            {shown.description && <p className="selectable text-sm break-words whitespace-pre-wrap text-muted">{shown.description}</p>}
          </> : <p className="m-auto text-sm text-faint">Point at an option to see more about it.</p>}
        </div>
      </div>
    </Dialog>
  )
}

function Picture({ jobId, option }: { jobId: string; option: string }) {
  const { data, isLoading } = useQuery({ queryKey: ['installer-image', jobId, option], queryFn: () => himo.installerImage(jobId, option), gcTime: 60_000, staleTime: Infinity })
  if (isLoading) return <div className="flex h-60 items-center justify-center"><Spinner /></div>
  return data ? <img src={data} alt="" className="max-h-[46vh] w-full shrink-0 rounded-lg object-contain" /> : null
}
