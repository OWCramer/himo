// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Himo's MCP server (Model Context Protocol, over HTTP), for the agents AI Studio starts: it
 * gives them what they can't see from the mod's folder (the game, the other mods the user tagged,
 * mod pages) and brings Claude Code's "may I edit this?" questions to Himo's chat.
 *
 * Only for those agents: it listens on 127.0.0.1 only, each run gets its own random token (sent
 * as a bearer token, compared in constant time, forgotten when the run ends), requests naming
 * another host are refused (DNS rebinding), and every tool only reads, apart from answering
 * questions the user is shown.
 */
export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run(args: Record<string, unknown>): Promise<McpContent[] | string>
}

interface Run { tools: McpTool[] }

const runs = new Map<string, Run>()
let server: Server | null = null
let port = 0

export async function startMcp(): Promise<number> {
  if (server) return port
  server = createServer((req, res) => void handle(req, res))
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject)
    server!.listen(0, '127.0.0.1', () => resolve())
  })
  port = (server.address() as AddressInfo).port
  return port
}

export function stopMcp(): void {
  server?.close()
  server = null
  runs.clear()
}

/** Lets one agent run use the server; returns its URL and token, and a function that ends it. */
export async function openRun(tools: McpTool[]): Promise<{ url: string; token: string; close: () => void }> {
  const p = await startMcp()
  const token = randomBytes(32).toString('hex')
  runs.set(token, { tools })
  return { url: `http://127.0.0.1:${p}/mcp`, token, close: () => runs.delete(token) }
}

function runFor(req: IncomingMessage): Run | null {
  const auth = req.headers.authorization ?? ''
  const given = Buffer.from(auth.replace(/^Bearer\s+/i, ''))
  for (const [token, run] of runs) {
    const want = Buffer.from(token)
    if (given.length === want.length && timingSafeEqual(given, want)) return run
  }
  return null
}

const MAX_BODY = 1 << 20

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body?: unknown): void => {
    res.writeHead(status, body === undefined ? {} : { 'Content-Type': 'application/json' })
    res.end(body === undefined ? undefined : JSON.stringify(body))
  }
  // Only this computer, only this address (a web page can't reach it by another name).
  const host = req.headers.host ?? ''
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403)
  if (req.headers.origin) return send(403)
  if ((req.url ?? '').split('?')[0] !== '/mcp') return send(404)
  const run = runFor(req)
  if (!run) return send(401)
  if (req.method === 'DELETE') return send(200)
  if (req.method !== 'POST') return send(405)

  let raw = ''
  try {
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return send(413)
    }
  } catch { return send(400) }
  let message: unknown
  try { message = JSON.parse(raw) } catch { return send(400, rpcError(null, -32700, 'Parse error')) }

  const answer = async (m: unknown): Promise<unknown> => {
    const { id, method, params } = (m ?? {}) as { id?: string | number; method?: string; params?: Record<string, unknown> }
    if (id === undefined) return undefined // a notification
    try {
      return { jsonrpc: '2.0', id, result: await call(run, method ?? '', params ?? {}) }
    } catch (e) {
      return rpcError(id, (e as { code?: number }).code ?? -32603, (e as Error).message)
    }
  }
  if (Array.isArray(message)) {
    const out = (await Promise.all(message.map(answer))).filter((x) => x !== undefined)
    return out.length ? send(200, out) : send(202)
  }
  const out = await answer(message)
  return out === undefined ? send(202) : send(200, out)
}

function rpcError(id: string | number | null, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

async function call(run: Run, method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'himo', version: '1' },
        instructions: 'Himo, the mod manager: the game and its installed mods, read-only.',
      }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: run.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
    case 'tools/call': {
      const tool = run.tools.find((t) => t.name === params.name)
      if (!tool) throw Object.assign(new Error(`No tool ${String(params.name)}`), { code: -32602 })
      try {
        const out = await tool.run((params.arguments ?? {}) as Record<string, unknown>)
        return { content: typeof out === 'string' ? [{ type: 'text', text: out }] : out }
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
      }
    }
    default:
      throw Object.assign(new Error(`Unknown method ${method}`), { code: -32601 })
  }
}
