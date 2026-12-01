// login.himo.app: Steam sign-in under Himo's own domain, so Steam's page says "login.himo.app is
// not affiliated with Steam" instead of naming the Supabase project. It only passes
// /steam/start and /steam/callback to the steam-auth function, query and redirects unchanged.
const FUNCTION = 'https://vurvqedwqaqpeiudgckf.supabase.co/functions/v1/steam-auth'

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const step = /^\/steam\/(start|callback)$/.exec(url.pathname)?.[1]
    if (request.method !== 'GET' || !step) return new Response('Not found', { status: 404 })
    const answer = await fetch(`${FUNCTION}/${step}${url.search}`, { redirect: 'manual' })
    // Both steps answer with a redirect (to Steam, or back to himo://); pass on only that.
    const location = answer.headers.get('Location')
    if (answer.status >= 300 && answer.status < 400 && location) {
      return new Response(null, { status: answer.status, headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
    }
    return new Response('Sign-in is unavailable right now.', { status: 502 })
  },
}
