// A stand-in for `claude -p --output-format stream-json`, for tests: it reads the prompt on
// stdin, uses Himo's MCP server from --mcp-config (list_mods, then `approve` to ask before
// writing), writes hello.txt in its folder if allowed, and streams events like Claude Code's.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.himo
const resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk

const out = (e) => process.stdout.write(JSON.stringify(e) + '\n')
let n = 0
async function call(name, args) {
  const r = await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) })
  const body = await r.json()
  return body.result.content[0].text
}

out({ type: 'system', subtype: 'init', session_id: resumed ?? 'fake-session' })
const mods = JSON.parse(await call('list_mods', {}))
const tagged = /key (\w+)/.exec(prompt)?.[1]
const peek = tagged ? (await call('list_files', { mod: tagged })).split('\n')[0] : ''
// "Suggest…": the tools that show the user something (a mod to install, a missing tool, a file).
if (/^suggest/i.test(prompt.trim()) && tagged) {
  await call('suggest_mod', { mod: tagged, why: 'It needs this to work.' })
  await call('pak_list', { mod: 'work', path: '.' }).catch(() => {})
  writeFileSync(join(process.cwd(), 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  await call('show_file', { path: 'pic.png', caption: 'A red dot' })
  if (/cube/i.test(prompt)) {
    const v = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]
    const f = [[1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 8, 4], [5, 1, 4, 8]]
    writeFileSync(join(process.cwd(), 'cube.obj'), [...v.map((x) => `v ${x.join(' ')}`), ...f.map((x) => `f ${x.join(' ')}`)].join('\n'))
    await call('show_file', { path: 'cube.obj', caption: 'A cube' })
  }
}
const answer = JSON.parse(await call('approve', { tool_name: 'Write', input: { file_path: join(process.cwd(), 'hello.txt'), content: prompt.slice(-40) } }))
if (answer.behavior === 'allow') writeFileSync(join(process.cwd(), 'hello.txt'), `${prompt.trim().split('\n')[0]}\n`)
const text = `${answer.behavior === 'allow' ? 'Wrote hello.txt' : 'Didn’t write anything'}. The game has ${mods.length} mods.${peek ? ` Tagged mod starts with ${peek.split('\t')[0]}.` : ''}${resumed ? ' (resumed)' : ''}`
out({ type: 'stream_event', event: { type: 'message_start' } })
for (const piece of text.match(/.{1,12}/g)) {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
  await new Promise((r) => setTimeout(r, 40))
}
out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
out({ type: 'result', subtype: 'success', is_error: false, session_id: resumed ?? 'fake-session', result: text })
