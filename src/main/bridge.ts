// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { existsSync, readFileSync } from 'node:fs'

/**
 * Himo's tools for an agent that starts them itself (MCP over stdin and stdout), so they're there whether or
 * not Himo is open: `Himo --agent-bridge`. It has no window, and does nothing itself: it says which tools there
 * are (from what Himo wrote down when it last ran), and passes each call on to Himo, which it starts when needed.
 * Himo still decides who gets in: the bridge brings the key from the agent's setup, as over HTTP.
 */
export interface BridgeFile { url: string; instructions: string; tools: unknown[] }
interface Message { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

export interface BridgeOptions {
  /** What Himo wrote down: its address and tools. */
  file: string
  key: string
  /** Opens Himo. */
  start(): void
  send(message: unknown): void
  /** How long Himo gets to open: under the minute after which agents give up on a call. */
  patience?: number
}

export function bridge({ file, key, start, send, patience = 40_000 }: BridgeOptions): (line: string) => Promise<void> {
  const known = (): BridgeFile | null => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as BridgeFile : null } catch { return null } }
  let hello: Record<string, unknown> = {}
  let session: string | undefined
  let opening: Promise<void> | undefined

  const post = (message: unknown): Promise<Response> => {
    const at = known()
    if (!at) throw new TypeError('not running')
    return fetch(at.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${key}`, ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify(message) })
  }
  // Tells Himo which agent this is; also how to see whether it's there.
  const greet = async (): Promise<boolean> => {
    try {
      const r = await post({ jsonrpc: '2.0', id: 'hello', method: 'initialize', params: hello })
      session = r.headers.get('mcp-session-id') ?? undefined
      await r.arrayBuffer()
      return true
    } catch { return false }
  }
  const there = async (): Promise<boolean> => {
    try { await (await post({ jsonrpc: '2.0', id: 'there', method: 'ping' })).arrayBuffer(); return true } catch { session = undefined; return false }
  }
  const open = (): Promise<void> => opening ??= (async () => {
    start()
    const until = Date.now() + patience
    while (Date.now() < until) { await new Promise((next) => setTimeout(next, 500)); if (await greet()) return }
    throw new Error('Himo didn’t answer. It may still be opening (try again in a moment), or agents may be turned off: the user can turn them on in Himo, in Settings → Other AI agents.')
  })().finally(() => { opening = undefined })

  const pass = async (m: Message): Promise<unknown> => {
    // Looked at before each call: one that broke off isn't asked again, as Himo may have done it already.
    if (!(session && await there()) && !(await greet())) await open()
    let r: Response
    try { r = await post(m) } catch { throw new Error('Himo was closed while it was doing that. See with list_installed_mods how far it got.') }
    if (r.status === 401) throw new Error('Himo has a new key for agents, so this one can’t get in. Ask the user to copy the setup from Himo again (Settings → Other AI agents).')
    const text = await r.text()
    // A slow answer comes as an event stream.
    const data = /event-stream/i.test(r.headers.get('content-type') ?? '') ? text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).at(-1) : text
    if (!r.ok && !data) throw new Error(`Himo couldn’t take that (${r.status}).`)
    return JSON.parse(data!) as unknown
  }

  const answer = async (m: Message): Promise<unknown> => {
    const ok = (result: unknown): unknown => ({ jsonrpc: '2.0', id: m.id, result })
    if (m.method === 'ping') return ok({})
    if (m.method === 'initialize') {
      hello = m.params ?? {}
      if (!known()) await open().catch(() => {})
      return ok({ protocolVersion: typeof hello.protocolVersion === 'string' ? hello.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'himo', version: '1' }, instructions: known()?.instructions ?? 'Himo, the user’s mod manager.' })
    }
    if (m.method === 'tools/list') {
      // Himo never ran with agents on yet: its first start writes them down.
      if (!known()) await open()
      const at = known()
      if (at) return ok({ tools: at.tools })
    }
    return pass(m)
  }

  return async (line) => {
    if (!line.trim()) return
    let m: Message
    try { m = JSON.parse(line) as Message } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return }
    if (m.id === undefined) return // a notification: Himo needs none of them
    try { send(await answer(m)) } catch (e) {
      const message = (e as Error).message
      // A tool's failure is told to the agent; the rest are the protocol's own.
      send(m.method === 'tools/call' ? { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: message }], isError: true } } : { jsonrpc: '2.0', id: m.id, error: { code: -32603, message } })
    }
  }
}
