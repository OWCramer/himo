import { createServer, type Server } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { bridge } from '../src/main/bridge'
import { listenMcp } from '../src/main/studio/mcp'

let server: Server | undefined
afterEach(() => { server?.close(); server?.closeAllConnections(); server = undefined })
type Out = { id: unknown; result?: { tools?: unknown[]; content?: Array<{ text: string }>; isError?: boolean; instructions?: string }; error?: unknown }

async function freePort(): Promise<number> {
  const s = createServer().listen(0, '127.0.0.1')
  await new Promise((r) => s.once('listening', r))
  const { port } = s.address() as AddressInfo
  await new Promise((r) => s.close(r))
  return port
}

it('has the tools while Himo is closed, and opens it for the first call', async () => {
  const port = await freePort()
  const file = join(mkdtempSync(join(tmpdir(), 'himo-bridge-')), 'agent-tools.json')
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}/mcp`, instructions: 'Hi', tools: [{ name: 'who' }] }))
  let started = 0
  const out: Out[] = []
  const run = { tools: [{ name: 'who', description: '', inputSchema: {}, run: async (_a: unknown, client?: string) => `${client} é` }] }
  const make = (key: string) => bridge({ file, key, patience: 5000, send: (m) => out.push(m as Out), start: () => { started++; void listenMcp(port, () => new Map([['good', run]])).then((s) => { server = s.server }) } })
  const take = make('good')
  const ask = async (m: object, t = take): Promise<Out> => { await t(JSON.stringify({ jsonrpc: '2.0', id: 7, ...m })); return out.at(-1)! }

  expect((await ask({ method: 'initialize', params: { clientInfo: { name: 'Claude Code' } } })).result!.instructions).toBe('Hi')
  expect((await ask({ method: 'tools/list' })).result!.tools).toHaveLength(1)
  await take('{"jsonrpc":"2.0","method":"notifications/initialized"}')
  expect([started, out.length]).toEqual([0, 2])

  // Two at once open it once.
  const call = { method: 'tools/call', params: { name: 'who', arguments: {} } }
  await Promise.all([ask(call), ask(call)])
  expect(started).toBe(1)
  expect(out.slice(-2).map((o) => o.result!.content![0]!.text)).toEqual(['Claude Code é', 'Claude Code é'])

  // Closed and opened again meanwhile.
  await new Promise((r) => { server!.close(r); server!.closeAllConnections() })
  expect((await ask(call)).result!.content![0]!.text).toBe('Claude Code é')
  expect(started).toBe(2)
  expect((await ask(call, make('old'))).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/new key/) }] })
}, 20_000)
