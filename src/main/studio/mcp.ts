// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Himo's MCP server (Model Context Protocol, over HTTP). For the agents AI Studio starts, it
 * gives them what they can't see from the mod's folder (the game, the other mods the user tagged,
 * mod pages) and brings Claude Code's "may I edit this?" questions to Himo's chat. The user's own
 * agents, outside Himo, get another one with other tools (agentAccess.ts), when the user says so.
 *
 * Both listen on 127.0.0.1 only and want a random token (sent as a bearer token, compared in
 * constant time); requests naming another host (DNS rebinding) or from a web page are refused.
 * Each Studio run has a token of its own, forgotten when the run ends, and its tools only read,
 * apart from answering questions the user is shown.
 */
export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** `client`: what the agent calls itself, when it said (only its word for it). */
  run(args: Record<string, unknown>, client?: string): Promise<McpContent[] | string>
}

export interface McpRun { tools: McpTool[]; instructions?: string }
type Run = McpRun

const runs = new Map<string, Run>()
let server: Server | null = null
let port = 0

export async function startMcp(): Promise<number> {
  if (server) return port
  ;({ server, port } = await listenMcp(0, () => runs))
  return port
}

/** A server on this computer's own address (port 0: any free one), for whoever has one of `runs`' tokens. */
export async function listenMcp(at: number, tokens: () => Map<string, McpRun>): Promise<{ server: Server; port: number }> {
  const clients = new Map<string, string>()
  let mine = at
  const s = createServer((req, res) => void handle(req, res, mine, tokens(), clients).catch(() => res.destroy()))
  await new Promise<void>((resolve, reject) => {
    s.once('error', reject)
    s.listen(at, '127.0.0.1', () => resolve())
  })
  mine = (s.address() as AddressInfo).port
  return { server: s, port: mine }
}

export function stopMcp(): void {
  server?.close()
  server = null
  runs.clear()
}

/** Lets one agent run use the server; returns its URL and token, and a function that ends it. */
export async function openRun(tools: McpTool[], instructions?: string): Promise<{ url: string; token: string; close: () => void }> {
  const p = await startMcp()
  const token = randomBytes(32).toString('hex')
  runs.set(token, { tools, instructions })
  return { url: `http://127.0.0.1:${p}/mcp`, token, close: () => runs.delete(token) }
}

function runFor(req: IncomingMessage, runs: Map<string, Run>): Run | null {
  const auth = req.headers.authorization ?? ''
  const given = Buffer.from(auth.replace(/^Bearer\s+/i, ''))
  for (const [token, run] of runs) {
    const want = Buffer.from(token)
    if (given.length === want.length && timingSafeEqual(given, want)) return run
  }
  return null
}

const MAX_BODY = 1 << 20

/** How often a slow answer (the user is still thinking, a big archive is unpacking) says it's
 *  coming: agents give up on a request that stays silent for some minutes. */
export const timing = { keepAlive: 15_000 }

async function handle(req: IncomingMessage, res: ServerResponse, port: number, runs: Map<string, Run>, clients: Map<string, string>): Promise<void> {
  const send = (status: number, body?: unknown): void => {
    res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' })
    res.end(body === undefined ? undefined : JSON.stringify(body))
  }
  // Only this computer, only this address (a web page can't reach it by another name).
  const host = req.headers.host ?? ''
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403)
  if (req.headers.origin) return send(403)
  if ((req.url ?? '').split('?')[0] !== '/mcp') return send(404)
  const run = runFor(req, runs)
  if (!run) return send(401)
  if (req.method === 'DELETE') return send(200)
  if (req.method !== 'POST') return send(405)

  // Decoded once it's whole: a character split between two chunks would otherwise come out broken,
  // and an approved file's text goes back to the agent from here.
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      chunks.push(chunk)
      size += chunk.length
      if (size > MAX_BODY) return send(413)
    }
  } catch { return send(400) }
  let message: unknown
  try { message = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return send(400, rpcError(null, -32700, 'Parse error')) }

  const session = req.headers['mcp-session-id']
  const client = typeof session === 'string' ? clients.get(session) : undefined
  const answer = async (m: unknown): Promise<unknown> => {
    const { id, method, params } = (m ?? {}) as { id?: string | number; method?: string; params?: Record<string, unknown> }
    if (id === undefined) return undefined // a notification
    if (method === 'initialize') {
      // The session only remembers the agent's name: one Himo doesn't know (it was restarted) still works.
      const name = clientName(params?.clientInfo)
      const key = randomBytes(16).toString('hex')
      if (name) {
        if (clients.size >= 200) clients.delete(clients.keys().next().value!)
        clients.set(key, name)
        if (!res.headersSent) res.setHeader('Mcp-Session-Id', key)
      }
    }
    try {
      return { jsonrpc: '2.0', id, result: await call(run, method ?? '', params ?? {}, client) }
    } catch (e) {
      return rpcError(id, (e as { code?: number }).code ?? -32603, (e as Error).message)
    }
  }
  if (Array.isArray(message)) {
    const out = (await Promise.all(message.map(answer))).filter((x) => x !== undefined)
    return out.length ? send(200, out) : send(202)
  }
  // An answer that takes a while goes as an event stream (MCP's other way to answer), kept alive.
  const beat = /text\/event-stream/i.test(req.headers.accept ?? '') ? setInterval(() => {
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(': still working\n\n')
  }, timing.keepAlive) : undefined
  const out = await answer(message)
  clearInterval(beat)
  if (res.headersSent) { res.end(out === undefined ? undefined : `event: message\ndata: ${JSON.stringify(out)}\n\n`); return }
  return out === undefined ? send(202) : send(200, out)
}

function rpcError(id: string | number | null, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

/** What an agent calls itself, short and on one line. */
function clientName(info: unknown): string | undefined {
  const { title, name } = (info ?? {}) as { title?: unknown; name?: unknown }
  const said = [title, name].find((x): x is string => typeof x === 'string' && !!x.trim())
  return said?.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40) || undefined
}

async function call(run: Run, method: string, params: Record<string, unknown>, client?: string): Promise<unknown> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'himo', version: '1' },
        instructions: run.instructions ?? 'Himo, the mod manager: the game and its installed mods, read-only.',
      }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: run.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
    case 'tools/call': {
      const tool = run.tools.find((t) => t.name === params.name)
      if (!tool) throw Object.assign(new Error(`No tool ${String(params.name)}`), { code: -32602 })
      try {
        const out = await tool.run((params.arguments ?? {}) as Record<string, unknown>, client)
        return { content: typeof out === 'string' ? [{ type: 'text', text: out }] : out }
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
      }
    }
    default:
      throw Object.assign(new Error(`Unknown method ${method}`), { code: -32601 })
  }
}
