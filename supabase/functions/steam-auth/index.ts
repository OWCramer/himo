// Steam sign-in for Himo. Steam only speaks OpenID 2.0, which Supabase Auth doesn't, so:
//
//   /steam-auth/start      sends the browser to Steam's sign-in page
//   /steam-auth/callback   checks Steam's answer with Steam itself, makes (or finds) the user
//                          for that Steam ID, and hands the app a one-time sign-in token on
//                          himo://auth/callback?token_hash=…, which it exchanges for a session.
//
// Needs the project's SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (set for every function). The
// user's Steam name and avatar come from their public profile; no Steam key is needed. Deploy with
// `supabase functions deploy steam-auth --no-verify-jwt` (browsers arrive without a JWT).
import { createClient } from 'npm:@supabase/supabase-js@2'

const STEAM = 'https://steamcommunity.com/openid/login'
const APP_CALLBACK = 'himo://auth/callback'

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const admin = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const base = `${supabaseUrl}/functions/v1/steam-auth`

Deno.serve(async (req) => {
  const url = new URL(req.url)
  if (url.pathname.endsWith('/start')) {
    const params = new URLSearchParams({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'checkid_setup',
      'openid.return_to': `${base}/callback`,
      'openid.realm': base,
      'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
      'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
    })
    return Response.redirect(`${STEAM}?${params}`, 302)
  }
  if (url.pathname.endsWith('/callback')) {
    try {
      return page(await signIn(url.searchParams))
    } catch (e) {
      return page(`${APP_CALLBACK}?error_description=${encodeURIComponent((e as Error).message)}`)
    }
  }
  return new Response('Not found', { status: 404 })
})

async function signIn(query: URLSearchParams): Promise<string> {
  // The answer must be for us, and Steam must confirm it signed it.
  if (query.get('openid.mode') !== 'id_res') throw new Error('Steam sign-in was cancelled.')
  if (query.get('openid.return_to') !== `${base}/callback`) throw new Error('Steam answered for another site.')
  if (query.get('openid.op_endpoint') !== STEAM) throw new Error('That answer didn’t come from Steam.')
  const claimed = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(query.get('openid.claimed_id') ?? '')
  if (!claimed) throw new Error('Steam didn’t say who signed in.')
  // Steam must have signed every field this relies on.
  const signed = (query.get('openid.signed') ?? '').split(',')
  for (const field of ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce', 'assoc_handle']) {
    if (!signed.includes(field)) throw new Error('Steam’s answer wasn’t fully signed.')
  }
  // A fresh answer only: the nonce starts with the time Steam made it.
  const nonce = query.get('openid.response_nonce') ?? ''
  const madeAt = Date.parse(nonce.slice(0, 20))
  if (!madeAt || Math.abs(Date.now() - madeAt) > 5 * 60_000) throw new Error('That Steam sign-in expired. Try again.')
  const check = new URLSearchParams()
  for (const [k, v] of query) if (k.startsWith('openid.')) check.set(k, v)
  check.set('openid.mode', 'check_authentication')
  const verdict = await (await fetch(STEAM, { method: 'POST', body: check, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).text()
  if (!/is_valid\s*:\s*true/.test(verdict)) throw new Error('Steam couldn’t confirm the sign-in.')
  // Each answer works once (the callback URL can't be replayed).
  const used = await admin.from('steam_nonces').insert({ nonce })
  if (used.error) throw new Error('That Steam sign-in was already used. Try again.')
  await admin.from('steam_nonces').delete().lt('used_at', new Date(Date.now() - 86_400_000).toISOString())

  const steamId = claimed[1]!
  const profile = await steamProfile(steamId)
  // Supabase users need an email; this address is never mailed (sign-in links are made here).
  const email = `${steamId}@steam.himo.invalid`
  const metadata = { provider: 'steam', steam_id: steamId, ...profile }
  // The Steam ID also goes in app_metadata, which only the server can write: an account is only
  // ever signed into for the Steam user it was made for, even if someone registered the address.
  const created = await admin.auth.admin.createUser({ email, email_confirm: true, user_metadata: metadata, app_metadata: { steam_id: steamId } })
  if (created.error && !/already/i.test(created.error.message)) throw created.error
  const link = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (link.error || !link.data.properties?.hashed_token) throw link.error ?? new Error('Couldn’t make a sign-in link.')
  if (link.data.user?.app_metadata?.steam_id !== steamId) throw new Error('That Steam account can’t sign in here.')
  // A returning user: keep their Steam name and picture current.
  if (created.error && profile.name && link.data.user) await admin.auth.admin.updateUserById(link.data.user.id, { user_metadata: metadata })
  return `${APP_CALLBACK}?token_hash=${encodeURIComponent(link.data.properties.hashed_token)}&type=magiclink`
}

/** The user's Steam name and avatar, from their public profile (no Web API key needed). */
async function steamProfile(steamId: string): Promise<{ name?: string; avatar_url?: string }> {
  try {
    const xml = await (await fetch(`https://steamcommunity.com/profiles/${steamId}/?xml=1`, { signal: AbortSignal.timeout(8000) })).text()
    const field = (tag: string): string | undefined => new RegExp(`<${tag}><!\\[CDATA\\[([^\\]]*)\\]\\]></${tag}>`).exec(xml)?.[1]?.trim() || undefined
    const avatar = field('avatarFull')
    return {
      name: field('steamID')?.slice(0, 64),
      // Only Steam's own image servers.
      avatar_url: avatar && /^https:\/\/avatars\.[a-z.]*steamstatic\.com\//.test(avatar) ? avatar : undefined,
    }
  } catch {
    return {}
  }
}

/** Browsers ask before opening an app from a redirect, so this page offers a button too. */
function page(target: string): Response {
  const safe = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Himo</title>
<style>body{font:16px system-ui,sans-serif;background:#141117;color:#f2eef5;display:grid;place-items:center;height:100vh;margin:0}
main{text-align:center}a{display:inline-block;margin-top:16px;padding:10px 18px;border-radius:10px;background:#e55a70;color:#fff;text-decoration:none;font-weight:600}</style>
<main><p>Returning to Himo…</p><a href="${safe}">Open Himo</a></main>
<script>location.href=${JSON.stringify(target)}</script>`
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}
