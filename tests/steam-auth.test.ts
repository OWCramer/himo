import { readFileSync } from 'node:fs'
import { transformWithOxc } from 'vite'
import { expect, it } from 'vitest'

const STEAM = 'https://steamcommunity.com/openid'
const ME = '76561190000000001'
const OTHER = '76561190000000002'

/** The edge function with Steam and Supabase stood in for; `signedInto` is whose account it opened. */
async function load(signed: URLSearchParams): Promise<{ callback: (query: string) => Promise<string>; signedInto: () => string }> {
  const source = readFileSync('supabase/functions/steam-auth/index.ts', 'utf8').replace(/^import .*$/m, '')
  const { code } = await transformWithOxc(source, 'steam-auth.ts')
  let handler: (r: Request) => Promise<Response> = async () => new Response()
  let opened = ''
  const env: Record<string, string> = { SUPABASE_URL: 'https://p.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }
  const Deno = { env: { get: (k: string) => env[k] }, serve: (h: typeof handler) => { handler = h } }
  const admin = {
    from: () => ({ insert: async () => ({}), delete: () => ({ lt: async () => ({}) }) }),
    auth: { admin: {
      createUser: async () => ({ error: { message: 'already registered' } }),
      generateLink: async ({ email }: { email: string }) => { opened = email.split('@')[0]!; return { data: { properties: { hashed_token: 'TOKEN' }, user: { id: 'u', app_metadata: { steam_id: opened } } } } },
      updateUserById: async () => ({}),
    } },
  }
  // Steam says yes to exactly what it signed.
  const fetch = async (url: string, init?: { body: URLSearchParams }): Promise<Response> => {
    if (!url.endsWith('/openid/login')) return new Response('')
    const same = [...signed].every(([k, v]) => k === 'openid.mode' || (init!.body.getAll(k).length === 1 && init!.body.get(k) === v))
    return new Response(`is_valid:${same}`)
  }
  new Function('Deno', 'createClient', 'fetch', code)(Deno, () => admin, fetch)
  return {
    callback: async (query) => (await handler(new Request(`https://p.supabase.co/functions/v1/steam-auth/callback?${query}`))).headers.get('Location')!,
    signedInto: () => opened,
  }
}

const answer = (): URLSearchParams => new URLSearchParams({
  'openid.ns': 'http://specs.openid.net/auth/2.0',
  'openid.mode': 'id_res',
  'openid.op_endpoint': `${STEAM}/login`,
  'openid.claimed_id': `${STEAM}/id/${ME}`,
  'openid.identity': `${STEAM}/id/${ME}`,
  'openid.return_to': 'https://p.supabase.co/functions/v1/steam-auth/callback',
  'openid.response_nonce': `${new Date().toISOString().slice(0, 19)}Zabc`,
  'openid.assoc_handle': '1',
  'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
  'openid.sig': 'SIG',
})

it('signs in whoever Steam says it is', async () => {
  const signed = answer()
  const f = await load(signed)
  expect(await f.callback(String(signed))).toContain('token_hash=TOKEN')
  expect(f.signedInto()).toBe(ME)
})

it('refuses an answer with someone else’s Steam ID added before or after the real one', async () => {
  const signed = answer()
  const added = `openid.claimed_id=${encodeURIComponent(`${STEAM}/id/${OTHER}`)}`
  for (const query of [`${added}&${signed}`, `${signed}&${added}`]) {
    const f = await load(signed)
    const to = await f.callback(query)
    expect(to).toContain('error_description=')
    expect(to).not.toContain('token_hash')
    expect(f.signedInto()).toBe('')
  }
})
