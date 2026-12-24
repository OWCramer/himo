import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CloudUpload, History, LogOut, Trash2 } from 'lucide-react'
import type { SignInProvider } from '@shared/types'
import { errorText, himo, useAccount } from '../lib/api'
import { ago, plural } from '../lib/format'
import { Button, Card, cx, Dialog, Empty, Spinner } from '../components/ui'
import { toast } from '../App'
import { KeyringWarning } from './Settings'

export function AccountPage() {
  const { data: account } = useAccount()
  const client = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)

  if (!account) return <div className="flex justify-center py-24"><Spinner /></div>
  if (!account.configured) {
    return <Empty title="Accounts aren’t available in this build">See docs/accounts.md to set them up.</Empty>
  }

  async function signIn(provider: SignInProvider) {
    setBusy(provider)
    try { await himo.signIn(provider); toast('info', 'Finish signing in in your browser.') }
    catch (e) { toast('error', errorText(e)) }
    finally { setBusy(null) }
  }

  return (
    <div className="mx-auto max-w-2xl px-8 pt-14 pb-12">
      <h1 className="mb-2 text-2xl font-bold tracking-tight">Account</h1>
      <p className="mb-6 text-sm text-muted">Sync your mod lists and settings between PCs. Mod files and API keys stay on each PC.</p>

      <div className="mb-4"><KeyringWarning /></div>
      {account.error && <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">{account.error}</div>}

      {!account.user ? (
        <Card className="flex flex-col gap-2.5 p-5">
          <Button className="h-11" variant="primary" busy={busy === 'steam'} onClick={() => signIn('steam')} icon={<SteamIcon />}>Sign in with Steam</Button>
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
          <Restore lastSync={account.lastSync} />
          <div className="flex items-center justify-between gap-4 px-1 text-xs text-muted">
            <span>Synced: each game’s mod list and order, and your theme, 18+, auto-deploy, sites and game links. Never mod files, keys or folders on this PC.</span>
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(true)}>Delete Synced Data</Button>
          </div>
        </div>
      )}
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete your synced data?"
        footer={<><Button onClick={() => setDeleting(false)}>Cancel</Button><Button variant="danger" busy={busy === 'delete'} onClick={async () => {
          setBusy('delete')
          try { client.setQueryData(['account'], await himo.deleteSyncedData()); toast('success', 'Your synced data is deleted, and you’re signed out.'); setDeleting(false) }
          catch (e) { toast('error', errorText(e)) }
          finally { setBusy(null) }
        }}>Delete and Sign Out</Button></>}
      >
        <p className="text-sm text-muted">The mod lists and settings stored with your account go, for every PC. Mods installed on this PC stay as they are. Signing in again starts syncing again.</p>
      </Dialog>
    </div>
  )
}

function Restore({ lastSync }: { lastSync?: string }) {
  // Asked again after each sync, so it shows what the account has now.
  const plan = useQuery({ queryKey: ['restore-plan', lastSync], queryFn: () => himo.restorePlan() })
  const client = useQueryClient()
  const [picked, setPicked] = useState<number[] | null>(null)
  const [busy, setBusy] = useState(false)
  // Reading it takes in the account's settings too.
  useEffect(() => { if (plan.data) void client.invalidateQueries({ queryKey: ['settings'] }) }, [plan.data, client])
  async function keep(appId: number) {
    try {
      client.setQueryData(['account'], await himo.keepLocalSetup(appId))
      await plan.refetch()
    } catch (e) { toast('error', errorText(e)) }
  }
  const held = (plan.data ?? []).some((p) => p.held)
  const restorable = (plan.data ?? []).filter((p) => p.installed && p.toInstall.length > 0)
  const chosen = picked ?? restorable.map((p) => p.appId)

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2 font-semibold"><History className="size-4" /> Restore</div>
      {plan.isLoading ? <Spinner /> : plan.error ? <div className="text-sm text-danger">{errorText(plan.error)}</div> : (plan.data ?? []).length === 0 ? (
        <div className="text-sm text-muted">Nothing synced yet.</div>
      ) : (
        <>
          {held && <div className="mb-3 text-sm text-muted">Your account has mods this PC doesn’t. Until you restore them, or keep this PC’s list, changes to those games here aren’t synced.</div>}
          {restorable.length === 0 && <div className="mb-2 text-sm text-muted">Everything’s installed on this PC.</div>}
          <div className="flex flex-col gap-1">
            {(plan.data ?? []).map((p) => {
              const canRestore = p.installed && p.toInstall.length > 0
              return (
                <div key={p.appId} className={cx('flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm', canRestore && 'hover:bg-surface-2')}>
                <label className="flex min-w-0 flex-1 items-center gap-3">
                  {/* A checkbox only for games with mods to restore; the rest just show where they stand. */}
                  {canRestore
                    ? <input type="checkbox" className="accent-[var(--accent)]" checked={chosen.includes(p.appId)} onChange={(e) => setPicked(e.target.checked ? [...chosen, p.appId] : chosen.filter((x) => x !== p.appId))} />
                    : p.installed ? <Check className="size-3.5 text-ok" /> : <span className="w-3.5" />}
                  <span className={cx('flex-1 truncate', !p.installed && 'text-muted')}>{p.name}</span>
                  <span className="text-xs text-muted">
                    {!p.installed ? 'Not installed here' : p.toInstall.length === 0 ? 'Up to date' : `${plural(p.toInstall.length, 'mod')} to install`}
                    {p.skipped.length > 0 && ` · ${p.skipped.length} local or forked skipped`}
                  </span>
                </label>
                {p.held && <Button size="sm" variant="ghost" onClick={() => void keep(p.appId)}>Keep This PC’s</Button>}
                </div>
              )
            })}
          </div>
          {restorable.length > 0 && (
            <div className="mt-4 flex justify-end">
              <Button variant="primary" busy={busy} disabled={chosen.length === 0} onClick={async () => {
                setBusy(true)
                try {
                  const n = await himo.restore(chosen)
                  toast('info', `Restoring ${plural(n, 'mod')}.`)
                } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
              }}>Restore</Button>
            </div>
          )}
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
