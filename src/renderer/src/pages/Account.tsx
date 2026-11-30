import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CloudUpload, History, LogOut } from 'lucide-react'
import type { SignInProvider } from '@shared/types'
import { errorText, himo, useAccount } from '../lib/api'
import { ago, plural } from '../lib/format'
import { Button, Card, Empty, Spinner } from '../components/ui'
import { toast } from '../App'

export function AccountPage() {
  const { data: account } = useAccount()
  const client = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)

  if (!account) return <div className="flex justify-center py-24"><Spinner /></div>
  if (!account.configured) {
    return <Empty title="Accounts aren’t set up in this build">Builds from source need a Supabase project; see docs/accounts.md.</Empty>
  }

  async function signIn(provider: SignInProvider) {
    setBusy(provider)
    try { await himo.signIn(provider); toast('info', 'Finish signing in in your browser; Himo picks it up from there.') }
    catch (e) { toast('error', errorText(e)) }
    finally { setBusy(null) }
  }

  return (
    <div className="mx-auto max-w-2xl px-8 pt-14 pb-12">
      <h1 className="mb-2 text-2xl font-bold tracking-tight">Account</h1>
      <p className="mb-6 text-sm text-muted">Sign in to keep each game’s mod setup (which mods, from where, on or off, in what order) and your settings with your account. On another PC, sign in and restore to install the same mods. Mod files and API keys stay on each PC.</p>

      {account.error && <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">{account.error}</div>}

      {!account.user ? (
        <Card className="flex flex-col gap-2.5 p-5">
          <Button className="h-11" variant="primary" busy={busy === 'steam'} onClick={() => signIn('steam')} icon={<SteamIcon />}>Sign in with Steam</Button>
          <Button className="h-11" busy={busy === 'github'} onClick={() => signIn('github')} icon={<GitHubIcon />}>Sign in with GitHub</Button>
          <Button className="h-11" busy={busy === 'google'} onClick={() => signIn('google')} icon={<GoogleIcon />}>Sign in with Google</Button>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <Card className="flex items-center gap-4 p-5">
            {account.user.avatar ? <img src={account.user.avatar} alt="" className="size-12 rounded-full" /> : <div className="flex size-12 items-center justify-center rounded-full bg-accent-soft text-lg font-bold text-accent">{account.user.name[0]}</div>}
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{account.user.name}</div>
              <div className="text-sm text-muted">Signed in with {account.user.provider[0]!.toUpperCase() + account.user.provider.slice(1)} · {account.lastSync ? `synced ${ago(account.lastSync)}` : 'not synced yet'}</div>
            </div>
            <Button icon={<CloudUpload className="size-4" />} busy={account.syncing} onClick={async () => client.setQueryData(['account'], await himo.syncNow())}>Sync Now</Button>
            <Button variant="ghost" icon={<LogOut className="size-4" />} onClick={async () => client.setQueryData(['account'], await himo.signOut())}>Sign Out</Button>
          </Card>
          <Restore />
        </div>
      )}
    </div>
  )
}

function Restore() {
  const plan = useQuery({ queryKey: ['restore-plan'], queryFn: () => himo.restorePlan() })
  const [picked, setPicked] = useState<number[] | null>(null)
  const [busy, setBusy] = useState(false)
  const restorable = (plan.data ?? []).filter((p) => p.installed && p.toInstall.length > 0)
  const chosen = picked ?? restorable.map((p) => p.appId)

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2 font-semibold"><History className="size-4" /> Restore from your account</div>
      {plan.isLoading ? <Spinner /> : plan.error ? <div className="text-sm text-danger">{errorText(plan.error)}</div> : (plan.data ?? []).length === 0 ? (
        <div className="text-sm text-muted">Nothing saved yet. Setups upload as you change them.</div>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            {(plan.data ?? []).map((p) => (
              <label key={p.appId} className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2">
                <input type="checkbox" className="accent-[var(--accent)]" disabled={!p.installed || p.toInstall.length === 0} checked={chosen.includes(p.appId)} onChange={(e) => setPicked(e.target.checked ? [...chosen, p.appId] : chosen.filter((x) => x !== p.appId))} />
                <span className="flex-1 truncate">{p.name}</span>
                <span className="text-xs text-muted">
                  {!p.installed ? 'Not installed in Steam here' : p.toInstall.length === 0 ? 'Up to date' : `${plural(p.toInstall.length, 'mod')} to install`}
                  {p.skipped.length > 0 && ` · ${p.skipped.length} local or forked (stay on the other PC)`}
                </span>
              </label>
            ))}
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="primary" busy={busy} disabled={chosen.length === 0} onClick={async () => {
              setBusy(true)
              try {
                const n = await himo.restore(chosen)
                toast('info', `Restoring ${plural(n, 'mod')} — see Downloads.`)
              } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
            }}>Restore</Button>
          </div>
        </>
      )}
    </Card>
  )
}

function SteamIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M12 2a10 10 0 0 0-9.96 9.2l5.35 2.21a2.83 2.83 0 0 1 1.6-.49l2.38-3.45v-.05a3.77 3.77 0 1 1 3.77 3.77h-.09l-3.4 2.42a2.84 2.84 0 0 1-5.62.56L2.3 14.6A10 10 0 1 0 12 2Zm-3.72 15.2-1.23-.5a2.13 2.13 0 1 0 1.17-2.93l1.27.53a1.57 1.57 0 1 1-1.2 2.9Zm9.29-7.82a2.51 2.51 0 1 0-2.51 2.51 2.51 2.51 0 0 0 2.51-2.51Zm-4.4 0a1.89 1.89 0 1 1 1.89 1.89 1.89 1.89 0 0 1-1.89-1.89Z" />
    </svg>
  )
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
      <path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2-1.9 3.2-4.7 3.2-8Z" />
      <path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1-3.7 1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23Z" />
      <path fill="#FBBC05" d="M5.8 14.1a6.6 6.6 0 0 1 0-4.2V7.1H2.1a11 11 0 0 0 0 9.8l3.7-2.8Z" />
      <path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4Z" />
    </svg>
  )
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M12 1.5a10.5 10.5 0 0 0-3.32 20.46c.53.1.72-.22.72-.5v-1.8c-2.92.64-3.54-1.4-3.54-1.4-.48-1.22-1.17-1.54-1.17-1.54-.95-.65.08-.64.08-.64 1.06.07 1.61 1.08 1.61 1.08.94 1.6 2.46 1.14 3.06.87.1-.68.37-1.14.66-1.4-2.33-.27-4.78-1.17-4.78-5.18 0-1.15.41-2.08 1.08-2.82-.1-.26-.47-1.33.1-2.78 0 0 .88-.28 2.89 1.08a10 10 0 0 1 5.26 0c2-1.36 2.88-1.08 2.88-1.08.58 1.45.21 2.52.1 2.78.68.74 1.09 1.67 1.09 2.82 0 4.02-2.46 4.9-4.8 5.16.38.33.72.97.72 1.96v2.9c0 .28.19.61.73.5A10.5 10.5 0 0 0 12 1.5Z" />
    </svg>
  )
}
