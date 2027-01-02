import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, KeyRound } from 'lucide-react'
import type { NexusStatus, Settings, UpdateState } from '@shared/types'
import { errorText, himo, useHimoEvent, useSettings } from '../lib/api'
import { Button, Card, Input, Segmented, Spinner, Switch } from '../components/ui'
import { toast } from '../App'
import { ToolRow, useStudioTools } from '../components/studio/Tools'
import { SiteSwitches } from '../components/Sources'
import { AgentAccessRows } from '../components/Agents'

export function SettingsPage() {
  const { data: settings } = useSettings()
  const client = useQueryClient()
  if (!settings) return <div className="flex justify-center py-24"><Spinner /></div>

  async function set(patch: Partial<Settings>) {
    client.setQueryData(['settings'], await himo.setSettings(patch))
    // What each site lists depends on the 18+ setting.
    if ('showAdult' in patch) { void client.invalidateQueries({ queryKey: ['browse'] }); void client.invalidateQueries({ queryKey: ['games'] }); void client.invalidateQueries({ queryKey: ['sgdb-art'] }) }
    // Turning a site on or off changes what each game shows.
    if ('sources' in patch) { void client.invalidateQueries({ queryKey: ['browse'] }); void client.invalidateQueries({ queryKey: ['games'] }) }
  }

  return (
    <div className="mx-auto max-w-2xl px-8 pt-14 pb-12">
      <h1 className="mb-6 text-2xl font-bold tracking-tight">Settings</h1>
      <div className="flex flex-col gap-6">
        <KeyringWarning />
        <Section title="Appearance">
          <Row label="Theme">
            <Segmented value={settings.theme} onChange={(theme) => void set({ theme })} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </Row>
        </Section>

        <Section title="Content">
          <Row label="Show 18+ content" detail="Mods the sites mark as adult, and Shiori’s 18+ patches.">
            <Switch label="Show 18+ content" checked={settings.showAdult} onChange={(showAdult) => void set({ showAdult })} />
          </Row>
        </Section>

        <section>
          <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-faint uppercase">Mod sites</h2>
          <Card><SiteSwitches sources={settings.sources} handleNxm={settings.handleNxm} onChange={(p) => void set(p)} /></Card>
          <p className="mt-1.5 px-1 text-[11px] text-faint">Himo only talks to the sites that are on: finding your games there, showing their mods, checking for updates. Mods already installed from a site you turn off stay installed.</p>
        </section>

        {settings.sources.nexus !== false && <NexusSection />}

        <ArtworkSection />

        <Section title="Mods">
          <Row label="Deploy automatically" detail="Apply changes to the game right away.">
            <Switch label="Deploy automatically" checked={settings.autoDeploy} onChange={(autoDeploy) => void set({ autoDeploy })} />
          </Row>
        </Section>

        <Section title="AI Studio">
          <Row label="Ask before each change" detail="New chats start with Claude Code asking in Himo’s chat before it edits a file or runs a command. Off: it edits the mod’s files without asking (it still asks before anything else). Each chat can change this under its message box. Changes made without asking (and all of Codex’s, which doesn’t ask) stay out of the game until you press Put in Game, and Undo takes them back.">
            <Switch label="Ask before each change" checked={settings.studioAsk !== false} onChange={(studioAsk) => void set({ studioAsk })} />
          </Row>
          <StudioToolsRow />
        </Section>

        <Section title="Other AI agents"><AgentAccessRows /></Section>

        <UpdatesSection />
      </div>
    </div>
  )
}

/** Linux without a keyring: keys and the sign-in can't be saved, so say so before it bites. */
export function KeyringWarning() {
  const ok = useQuery({ queryKey: ['keyring'], queryFn: () => himo.keyringAvailable() })
  if (ok.data !== false) return null
  return (
    <div className="rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">
      No keyring found, so Himo can’t save API keys or keep you signed in. Set up KWallet or GNOME Keyring, then restart Himo.
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 px-1 text-[11px] font-semibold tracking-wider text-faint uppercase">{title}</h2>
      <Card className="divide-y divide-line">{children}</Card>
    </section>
  )
}

function Row({ label, detail, children }: { label: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{label}</div>
        {detail && <div className="mt-0.5 text-xs text-muted">{detail}</div>}
      </div>
      {children}
    </div>
  )
}

function NexusSection() {
  // Himo checks the key with Nexus every few hours, not on every visit; the page shows the last answer.
  const status = useQuery({ queryKey: ['nexus'], queryFn: () => himo.nexusStatus(), staleTime: Infinity, gcTime: Infinity })
  const client = useQueryClient()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'key' | 'sso' | null>(null)
  const [showKey, setShowKey] = useState(false)
  async function act(which: 'key' | 'sso', work: () => Promise<NexusStatus>) {
    setBusy(which)
    try {
      const s = await work()
      client.setQueryData(['nexus'], s)
      setKey('')
      if (s.error) toast('error', s.error)
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(null) }
  }
  const s = status.data
  return (
    <Section title="Nexus Mods">
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="text-sm text-muted">
          Needed to download from Nexus. Free accounts confirm each download on the Nexus page.
        </div>
        {s?.hasKey && !s.error ? (
          <div className="flex items-center gap-3">
            <CheckCircle2 className="size-5 text-ok" />
            <div className="flex-1 text-sm"><b>{s.name}</b> · {s.premium ? 'Premium' : 'Free account'}</div>
            <Button variant="ghost" busy={busy === 'key'} onClick={() => void act('key', () => himo.setNexusKey(null))}>Disconnect</Button>
          </div>
        ) : (
          <>
            {s?.sso && (
              <Button variant="primary" className="w-fit" busy={busy === 'sso'} onClick={() => void act('sso', () => himo.nexusSignIn())}>Log in with Nexus Mods</Button>
            )}
            {busy === 'sso' && <div className="text-xs text-muted">Approve Himo on the Nexus page that opened.</div>}
            {s?.sso && !showKey ? (
              <button className="w-fit text-xs text-faint hover:text-text" onClick={() => setShowKey(true)}>Use an API key instead</button>
            ) : (
              <>
                {!s?.sso && <div className="text-xs text-warn">API keys are for testing until Himo is registered with Nexus.</div>}
                <div className="flex gap-2">
                  <Input icon={<KeyRound className="size-4" />} type="password" placeholder="Paste your personal API key" value={key} onChange={(e) => setKey(e.target.value)} className="flex-1" />
                  <Button variant={s?.sso ? 'secondary' : 'primary'} busy={busy === 'key'} disabled={!key.trim()} onClick={() => void act('key', () => himo.setNexusKey(key))}>Save</Button>
                </div>
                <button className="inline-flex w-fit items-center gap-1 text-xs text-accent hover:underline" onClick={() => void himo.openUrl('https://www.nexusmods.com/users/myaccount?tab=api')}>
                  Your personal API key <ExternalLink className="size-3" />
                </button>
              </>
            )}
          </>
        )}
      </div>
    </Section>
  )
}

function ArtworkSection() {
  const has = useQuery({ queryKey: ['steamgriddb'], queryFn: () => himo.hasSteamGridDbKey() })
  const client = useQueryClient()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(value: string | null) {
    setBusy(true)
    try {
      client.setQueryData(['steamgriddb'], await himo.setSteamGridDbKey(value))
      setKey('')
      if (value) toast('success', 'SteamGridDB connected.')
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Section title="Artwork">
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="text-sm text-muted">
          Fills in artwork Steam doesn’t have, using a free <b>SteamGridDB</b> key.
        </div>
        {has.data ? (
          <div className="flex items-center gap-3">
            <CheckCircle2 className="size-5 text-ok" />
            <div className="flex-1 text-sm">SteamGridDB connected</div>
            <Button variant="ghost" busy={busy} onClick={() => void save(null)}>Disconnect</Button>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <Input icon={<KeyRound className="size-4" />} type="password" placeholder="Paste your SteamGridDB API key" value={key} onChange={(e) => setKey(e.target.value)} className="flex-1" />
              <Button busy={busy} disabled={!key.trim()} onClick={() => void save(key)}>Save</Button>
            </div>
            <button className="inline-flex w-fit items-center gap-1 text-xs text-accent hover:underline" onClick={() => void himo.openUrl('https://www.steamgriddb.com/profile/preferences/api')}>
              Get a SteamGridDB API key <ExternalLink className="size-3" />
            </button>
          </>
        )}
      </div>
    </Section>
  )
}

function UpdatesSection() {
  const version = useQuery({ queryKey: ['version'], queryFn: () => himo.version() })
  const { data: settings } = useSettings()
  const client = useQueryClient()
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [checking, setChecking] = useState(false)
  useHimoEvent('update', setUpdate)
  const text = !update || update.status === 'idle' ? 'Checks when Himo starts.'
    : update.status === 'checking' ? 'Checking…'
    : update.status === 'none' ? 'Up to date.'
    : update.status === 'downloading' ? `Downloading ${update.version ?? 'the update'}${update.progress ? ` (${Math.round(update.progress * 100)}%)` : ''}…`
    : update.status === 'ready' ? `${update.version} installs when Himo restarts.`
    : update.status === 'available' ? `${update.version} is available.`
    : `${update.error}`
  return (
    <Section title="Updates">
      <Row label="Channel" detail={settings?.updateChannel === 'dev'
        ? 'New builds as changes land. Least tested.'
        : 'Published releases.'}>
        <Segmented value={settings?.updateChannel ?? 'release'} onChange={async (updateChannel) => {
          client.setQueryData(['settings'], await himo.setSettings({ updateChannel }))
          setUpdate(null)
        }} options={[{ value: 'release', label: 'Release' }, { value: 'dev', label: 'Dev' }]} />
      </Row>
      <Row label={`Himo ${version.data ?? ''}${version.data?.includes('-beta') ? ' (dev build)' : ''}`} detail={text}>
        {update?.status === 'ready' ? (
          <Button variant="primary" onClick={() => void himo.installUpdate()}>Restart Now</Button>
        ) : update?.status === 'available' && update.manual ? (
          <Button variant="primary" onClick={() => void himo.openUrl(update.url ?? 'https://github.com/OWCramer/himo/releases/latest')}>Download</Button>
        ) : (
          <Button busy={checking} onClick={async () => { setChecking(true); try { setUpdate(await himo.checkForUpdates()) } finally { setChecking(false) } }}>Check Now</Button>
        )}
      </Row>
    </Section>
  )
}

/** Tools AI Studio's agent can use that Himo doesn't ship (installed from their own releases). */
function StudioToolsRow() {
  const tools = useStudioTools()
  if (!tools.data?.length) return null
  return (
    <div className="flex flex-col gap-1 px-4 py-3.5">
      <div className="text-sm font-medium">Tools for game files</div>
      <div className="mb-1 text-xs text-muted">For looking inside mods (Unreal’s .pak and .utoc files, Unity’s asset bundles) and for the agent to open and make them. Installed from each tool’s own GitHub release, at a version Himo has checked.</div>
      {tools.data.map((t) => <ToolRow key={t.id} tool={t} />)}
    </div>
  )
}
