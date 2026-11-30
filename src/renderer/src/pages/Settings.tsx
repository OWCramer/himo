import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ExternalLink, KeyRound } from 'lucide-react'
import type { NexusStatus, ServiceKey, Settings, UpdateState } from '@shared/types'
import { errorText, himo, useHimoEvent, useSettings } from '../lib/api'
import { Button, Card, Input, Segmented, Spinner, Switch } from '../components/ui'
import { toast } from '../App'

export function SettingsPage() {
  const { data: settings } = useSettings()
  const client = useQueryClient()
  if (!settings) return <div className="flex justify-center py-24"><Spinner /></div>

  async function set(patch: Partial<Settings>) {
    client.setQueryData(['settings'], await himo.setSettings(patch))
    // What each site lists depends on the 18+ setting.
    if ('showAdult' in patch) void client.invalidateQueries({ queryKey: ['browse'] })
  }

  return (
    <div className="mx-auto max-w-2xl px-8 pt-14 pb-12">
      <h1 className="mb-6 text-2xl font-bold tracking-tight">Settings</h1>
      <div className="flex flex-col gap-6">
        <Section title="Appearance">
          <Row label="Theme">
            <Segmented value={settings.theme} onChange={(theme) => void set({ theme })} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </Row>
        </Section>

        <Section title="Content">
          <Row label="Show 18+ content" detail="Adult mods and patches from every site: whatever Nexus Mods, GameBanana, Thunderstore, ModWorkshop, mod.io and the Steam Workshop mark as adult, and the Shiori list’s 18+ restorations. They’re labelled 18+ when shown.">
            <Switch label="Show 18+ content" checked={settings.showAdult} onChange={(showAdult) => void set({ showAdult })} />
          </Row>
        </Section>

        <NexusSection />

        <KeysSection />

        <ArtworkSection />

        <Section title="Mods">
          <Row label="Deploy automatically" detail="Put changes into the game as soon as a mod is installed, turned on or off, or moved.">
            <Switch label="Deploy automatically" checked={settings.autoDeploy} onChange={(autoDeploy) => void set({ autoDeploy })} />
          </Row>
          <Row label="Open Nexus Mods downloads" detail="Himo handles the site’s “Mod Manager Download” buttons (nxm:// links). Turn off to leave them to Vortex or Mod Organizer.">
            <Switch label="Open Nexus Mods downloads" checked={settings.handleNxm} onChange={(handleNxm) => void set({ handleNxm })} />
          </Row>
        </Section>

        <UpdatesSection />
      </div>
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
  const status = useQuery({ queryKey: ['nexus'], queryFn: () => himo.nexusStatus() })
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
          Browsing Nexus Mods needs nothing. Downloading needs Himo connected to your Nexus account; the key stays on this PC, encrypted by the system keychain, and only goes to Nexus Mods. Premium accounts download straight away; free accounts click <b>Slow download</b> on the page Himo opens.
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
            {busy === 'sso' && <div className="text-xs text-muted">Approve Himo on the Nexus Mods page that opened; this finishes by itself.</div>}
            {s?.sso && !showKey ? (
              <button className="w-fit text-xs text-faint hover:text-text" onClick={() => setShowKey(true)}>Use a personal API key instead (for testing)</button>
            ) : (
              <>
                {!s?.sso && <div className="text-xs text-warn">Personal API keys are for testing Himo. Once Nexus Mods registers Himo, you’ll sign in with your Nexus account here instead.</div>}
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

function KeyRow({ service, label, detail, getUrl }: { service: ServiceKey; label: string; detail: ReactNode; getUrl: string }) {
  const has = useQuery({ queryKey: ['service-key', service], queryFn: () => himo.hasServiceKey(service) })
  const client = useQueryClient()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(value: string | null) {
    setBusy(true)
    try {
      client.setQueryData(['service-key', service], await himo.setServiceKey(service, value))
      setKey('')
      void client.invalidateQueries({ queryKey: ['browse'] })
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <div>
        <div className="text-sm font-medium">{label}</div>
        <div className="mt-0.5 text-xs text-muted">{detail}</div>
      </div>
      {has.data ? (
        <div className="flex items-center gap-3">
          <CheckCircle2 className="size-5 text-ok" />
          <div className="flex-1 text-sm">Connected</div>
          <Button variant="ghost" busy={busy} onClick={() => void save(null)}>Remove Key</Button>
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <Input icon={<KeyRound className="size-4" />} type="password" placeholder="Paste your key" value={key} onChange={(e) => setKey(e.target.value)} className="flex-1" />
            <Button busy={busy} disabled={!key.trim()} onClick={() => void save(key)}>Save</Button>
          </div>
          <button className="inline-flex w-fit items-center gap-1 text-xs text-accent hover:underline" onClick={() => void himo.openUrl(getUrl)}>Get a key <ExternalLink className="size-3" /></button>
        </>
      )}
    </div>
  )
}

function KeysSection() {
  return (
    <Section title="Steam Workshop and mod.io">
      <KeyRow service="steam" label="Steam Web API key" getUrl="https://steamcommunity.com/dev/apikey"
        detail="To browse and search each game’s Steam Workshop. Subscribing still happens in Steam, which downloads Workshop items itself." />
      <KeyRow service="modio" label="mod.io API key" getUrl="https://mod.io/me/access"
        detail="Your free read-only key, from mod.io → Account → API Access. It’s used to browse and download mods for games on mod.io." />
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
      if (value) toast('success', 'SteamGridDB connected. Games without artwork get another look as they appear.')
    } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Section title="Artwork">
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="text-sm text-muted">
          Himo shows your own Steam artwork first, then Steam’s. For games Steam has none for, it can use <b>SteamGridDB</b>’s community artwork with your free API key.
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
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [checking, setChecking] = useState(false)
  useHimoEvent('update', setUpdate)
  const text = !update || update.status === 'idle' ? 'Himo checks for updates when it starts.'
    : update.status === 'checking' ? 'Checking…'
    : update.status === 'none' ? 'Himo is up to date.'
    : update.status === 'downloading' ? `Downloading ${update.version ?? 'the update'}${update.progress ? ` (${Math.round(update.progress * 100)}%)` : ''}…`
    : update.status === 'ready' ? `${update.version} is ready; it installs when Himo restarts.`
    : update.status === 'available' ? `${update.version} is available.${update.manual ? ' This copy can’t update itself; download it from the release page.' : ''}`
    : `Couldn’t check: ${update.error}`
  return (
    <Section title="Updates">
      <Row label={`Himo ${version.data ?? ''}`} detail={text}>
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
