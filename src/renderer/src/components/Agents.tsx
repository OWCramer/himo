import { useCallback, useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Copy, ExternalLink, KeyRound } from 'lucide-react'
import type { AgentAccess, AgentRequest } from '@shared/types'
import { errorText, himo, useHimoEvent } from '../lib/api'
import { toast } from '../App'
import { Button, Dialog, Segmented, Switch } from './ui'

const VERBS = { install: 'install a mod', link: 'install a mod from outside the mod sites', update: 'update mods', remove: 'remove a mod' }

/** Something one of the user's own agents asked for: nothing happens until they say yes. */
export function AgentRequests() {
  const client = useQueryClient()
  const [list, setList] = useState<AgentRequest[]>([])
  useHimoEvent('agent-requests', useCallback((l: AgentRequest[]) => setList(l), []))
  useEffect(() => { void himo.agentRequests().then(setList).catch(() => {}) }, [])
  const ask = list[0]
  // Yes to all only covers what's named here: installs and updates, not removals or files from elsewhere.
  const alike = (r: AgentRequest): boolean => r.kind === 'install' || r.kind === 'update'
  const rest = ask && alike(ask) ? list.slice(1).filter(alike) : []
  // The next one comes up where this one was, and more can join the list: a click meant for
  // what was there before mustn't say yes to something new.
  const shown = [ask, ...rest].map((r) => r?.id).join()
  const [ready, setReady] = useState<string>()
  useEffect(() => {
    if (!shown) return
    const t = setTimeout(() => setReady(shown), 700)
    return () => clearTimeout(t)
  }, [shown])
  const answer = (allow: boolean, which: AgentRequest[]): void => {
    const ids = which.map((r) => r.id)
    setList((l) => l.filter((r) => !ids.includes(r.id)))
    for (const id of ids) void himo.answerAgent(id, allow).catch((e) => toast('error', errorText(e)))
  }
  const goAuto = async (): Promise<void> => {
    if (!ask) return
    try {
      client.setQueryData(['agent-access'], await himo.setAgentAccess({ ask: false }))
      answer(true, [ask, ...rest])
      toast('success', 'Auto mode is on. Settings → Other AI agents turns it off.')
    } catch (e) { toast('error', errorText(e)) }
  }
  const wait = ready !== shown
  return (
    <Dialog
      open={!!ask} onClose={() => ask && answer(false, [ask])} title={`${ask?.client ?? 'An AI agent'} wants to ${ask ? VERBS[ask.kind] : ''}`}
      footer={ask && (
        <>
          <Button onClick={() => answer(false, [ask])}>Don’t Allow</Button>
          {rest.length > 0 && <Button disabled={wait} onClick={() => answer(true, [ask, ...rest])}>Allow All {rest.length + 1}</Button>}
          <Button variant="primary" disabled={wait} onClick={() => answer(true, [ask])}>{ask.kind === 'remove' ? 'Remove' : ask.kind === 'update' ? 'Update' : 'Install'}</Button>
        </>
      )}
    >
      {ask && (
        <div className="text-sm">
          <p className="break-words"><b>{ask.name}</b>{ask.file ? ` (${ask.file})` : ''} {ask.kind === 'remove' ? 'from' : 'for'} <b>{ask.gameName}</b><span className="text-muted">{ask.author ? ` · by ${ask.author}` : ''}{ask.site ? ` · ${ask.site}` : ''}</span></p>
          {ask.replaces && <p className="mt-1 text-muted">Replaces the one you have ({ask.replaces}).</p>}
          {ask.kind === 'link' && <p className="mt-2 text-warn">This file isn’t from a mod site, so nobody has checked it. <span className="break-all text-muted">{ask.url}</span></p>}
          {ask.forGood && <p className="mt-2 text-warn">Himo can’t download this one again: removing it deletes your only copy here.</p>}
          {ask.requirements.length > 0 && (
            <div className="mt-3">
              {ask.kind === 'install' && <p className="text-muted">Also installs what it needs:</p>}
              <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5">{ask.requirements.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </div>
          )}
          {rest.length > 0 && (
            <div className="mt-3">
              <p className="text-muted">Asked for as well:</p>
              <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5">{rest.map((r) => <li key={r.id}>{r.kind === 'update' ? `Update ${r.requirements.join(', ')}` : r.name}<span className="text-muted">{r.gameName !== ask.gameName ? ` · ${r.gameName}` : ''}{r.site ? ` · ${r.site}` : ''}{r.kind === 'install' && r.requirements.length ? ` · with ${r.requirements.join(', ')}` : ''}</span></li>)}</ul>
            </div>
          )}
          {ask.kind === 'install' && /^https:\/\//i.test(ask.url) && <button className="mt-3 inline-flex items-center gap-1 text-xs text-accent hover:underline" onClick={() => void himo.openUrl(ask.url)}>See its page <ExternalLink className="size-3" /></button>}
          <p className="mt-3 text-xs text-muted">Only allow it if you asked an agent for it.{alike(ask) && <> Tired of these? <button className="font-medium text-accent hover:underline disabled:opacity-50" disabled={wait} onClick={() => void goAuto()}>{rest.length ? 'Allow all and stop asking' : 'Allow and stop asking'}</button></>}</p>
        </div>
      )}
    </Dialog>
  )
}

/** Settings: letting the user's own agents use Himo, and what connects each. */
export function AgentAccessRows() {
  const client = useQueryClient()
  const { data: a } = useQuery({ queryKey: ['agent-access'], queryFn: () => himo.agentAccess() })
  const [busy, setBusy] = useState(false)
  const [which, setWhich] = useState('claude')
  const [renewing, setRenewing] = useState(false)
  async function act(work: () => Promise<AgentAccess>, done?: string) {
    setBusy(true)
    try { client.setQueryData(['agent-access'], await work()); if (done) toast('success', done) } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  const setup = a?.setups.find((s) => s.id === which)
  return (
    <>
      <div className="flex items-center gap-4 px-4 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Let AI agents use Himo</div>
          <div className="mt-0.5 text-xs text-muted">Agents on this PC, like Claude Code and Codex, can see your games and mods, search the mod sites, and install, update, turn off and remove mods for you. Himo opens when one needs it.</div>
        </div>
        <Switch label="Let AI agents use Himo" checked={!!a?.on} disabled={busy || !a} onChange={(on) => void act(() => himo.setAgentAccess({ on }))} />
      </div>
      {a?.on && a.error && <div className="flex gap-2 px-4 py-3 text-xs text-warn"><AlertTriangle className="size-3.5 shrink-0" />{a.error}</div>}
      {a?.on && (
        <div className="flex items-center gap-4 px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">When an agent changes mods</div>
            <div className="mt-0.5 text-xs text-muted">{a.ask
              ? 'Ask: Himo shows you each install, update and removal first.'
              : 'Auto: Himo goes ahead without asking. The agent is told to check with you before it installs a file from outside the mod sites, or removes a mod that can’t be downloaded again. A mod page written to trick an agent could still get something installed.'}</div>
          </div>
          <Segmented value={a.ask ? 'ask' : 'auto'} onChange={(v) => { if (!busy) void act(() => himo.setAgentAccess({ ask: v === 'ask' })) }} options={[{ value: 'ask', label: 'Ask' }, { value: 'auto', label: 'Auto' }]} />
        </div>
      )}
      {a?.on && a.running && setup && (
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="text-sm font-medium">Connect an agent</div>
            <Segmented value={which} onChange={setWhich} options={a.setups.map((s) => ({ value: s.id, label: s.label }))} />
          </div>
          <p className="mt-2 text-xs text-muted">{setup.how}</p>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-surface-2 p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap break-all">{setup.text}</pre>
          <div className="mt-2 flex items-center gap-2">
            <Button size="sm" variant="primary" icon={<Copy className="size-3.5" />} onClick={() => void himo.copyAgentSetup(which).then(() => toast('success', 'Copied, with your key in it.')).catch((e) => toast('error', errorText(e)))}>Copy</Button>
            <Button size="sm" variant="ghost" icon={<KeyRound className="size-3.5" />} busy={busy} onClick={() => setRenewing(true)}>New Key</Button>
          </div>
          <p className="mt-2 text-[11px] text-faint">The key in it lets an agent in: don’t share it.</p>
        </div>
      )}
      <Dialog open={renewing} onClose={() => setRenewing(false)} title="Make a new key?" footer={<><Button onClick={() => setRenewing(false)}>Cancel</Button><Button variant="primary" onClick={() => { setRenewing(false); void act(() => himo.newAgentKey(), 'New key made. Set up your agents again.') }}>Make New Key</Button></>}>
        <p className="text-sm">Agents you’ve connected stop working until you set them up again with the new one.</p>
      </Dialog>
    </>
  )
}
