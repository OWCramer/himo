import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import { getJson } from '../src/main/sources/http'

it('asks a site once more when its answer is empty, but never sends something twice', async () => {
  const asked: string[] = []
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    res.end(req.url === '/hiccup' && asked.length > 1 ? '{"ok":true}' : '')
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    expect(await getJson(`${at}/hiccup`)).toEqual({ ok: true })
    await expect(getJson(`${at}/empty`)).rejects.toThrow(/couldn’t read/)
    await expect(getJson(`${at}/send`, { method: 'POST', body: '{}' })).rejects.toThrow(/couldn’t read/)
    expect(asked).toEqual(['GET /hiccup', 'GET /hiccup', 'GET /empty', 'GET /empty', 'POST /send'])
  } finally { server.close() }
})
