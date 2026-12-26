// A stand-in for `claude -p --output-format stream-json`, for tests: it reads the prompt on
// stdin, uses Himo's MCP server from --mcp-config (list_mods, then `approve` to ask before
// writing), writes hello.txt in its folder if allowed, and streams events like Claude Code's.
// Started as `exec …` it stands in for `codex exec --json` instead. Words in square brackets in
// the message make it fail the ways the real ones do, and HIMO_FAKE_LOG is a file each run's
// arguments and prompt are added to.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
if (args[0] === 'exec') await codex()
const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.himo
const resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk
log(prompt)

function log(prompt) { if (process.env.HIMO_FAKE_LOG) appendFileSync(process.env.HIMO_FAKE_LOG, JSON.stringify({ args, prompt }) + '\n') }
function out(e) { process.stdout.write(JSON.stringify(e) + '\n') }

async function codex() {
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  log(prompt)
  const resume = args.indexOf('resume')
  // The real one refuses it there too.
  if (resume > 0 && args.indexOf('--add-dir') > resume) { process.stderr.write("error: unexpected argument '--add-dir' found\n"); process.exit(2) }
  out({ type: 'thread.started', thread_id: resume > 0 ? args[resume + 1] : 'fake-thread' })
  out({ type: 'error', message: 'Reconnecting... 1/5' })
  writeFileSync(join(process.cwd(), 'codex.txt'), resume > 0 ? 'second' : 'first')
  out({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'Done.' } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

// "Mod It for Me" (its own tools): puts the first mods a search finds on the list; once told what's
// ticked, installs those, and tries one that isn't, and one the player had, to see it refused.
async function modForMe() {
  const say = (text) => { out({ type: 'assistant', message: { content: [{ type: 'text', text }] } }); out({ type: 'result', subtype: 'success', is_error: false, session_id: 'fake-session', result: text }) }
  const parse = (t) => { try { return JSON.parse(t.slice(t.indexOf('{'))) } catch { return { error: t } } }
  let tool = 0
  const use = async (name, input) => { const id = `t${++tool}`; out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__himo__${name}`, input }] } }); const text = await call(name, input); out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }); return parse(text) }
  const ticked = [...prompt.matchAll(/^- site (\w+), id ([^,\s]+)(?:, file ([^,\s]+))?/gm)]
  const straight = !prompt.includes('propose_mods')
  if (ticked.length || straight) {
    const list = straight ? (await use('search_mods', {})).results.flatMap((r) => (r.mods ?? []).slice(0, 2).map((m) => ['', r.site, m.id])) : ticked
    const results = []
    for (const [, site, id, file] of list) results.push(await use('install_mod', { site, id, ...(file ? { file } : {}) }))
    const refused = await use('install_mod', { site: 'thunderstore', id: 'Not-Ticked' })
    const mine = (await use('list_installed_mods', {})).mods.find((m) => /Users/.test(m.name))
    const kept = mine ? await use('remove_mod', { mod: mine.key }) : {}
    say(`Installed ${results.filter((r) => r.status === 'installed').length}. ${refused.error ?? ''} ${kept.error ?? ''}`)
    process.exit(0)
  }
  if (prompt.includes('[wait]')) await new Promise((r) => setTimeout(r, 60_000))
  await use('list_installed_mods', {})
  const found = (await use('search_mods', { sort: 'popular' })).results.flatMap((r) => (r.mods ?? []).slice(0, 5).map((m) => ({ site: r.site, id: m.id, why: `Players like ${m.name}.`, group: 'Worth having' })))
  const shown = await use('propose_mods', { mods: found })
  say(shown.status === 'shown' ? 'These go well together. Tick the ones you’d like.' : JSON.stringify(shown))
  process.exit(0)
}

const said = prompt.split("(The user's new message:)").pop()
if (resumed === 'gone') { process.stderr.write('No conversation found with session ID: gone\n'); process.exit(1) }
if (said.includes('[signed out]')) {
  out({ type: 'system', subtype: 'init', session_id: 'never-saved' })
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } })
  out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' })
  process.exit(1)
}
if (said.includes('[crash]')) { writeFileSync(join(process.cwd(), 'half.txt'), 'half'); process.stderr.write('Something broke\n'); process.exit(3) }
if (said.includes('[wait]')) { writeFileSync(join(process.cwd(), 'half.txt'), 'half'); await new Promise((r) => setTimeout(r, 60_000)) }
let n = 0
async function call(name, args) {
  const r = await fetch(config.url, { method: 'POST', headers: { ...config.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) })
  const body = await r.json()
  return body.result.content[0].text
}

out({ type: 'system', subtype: 'init', session_id: resumed ?? 'fake-session' })
if (args.includes('--tools')) await modForMe()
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
if (said.includes('[describe]')) await call('describe_change', { summary: 'Makes the menu\nred.' })
const text = `${answer.behavior === 'allow' ? 'Wrote hello.txt' : 'Didn’t write anything'}. The game has ${mods.length} mods.${peek ? ` Tagged mod starts with ${peek.split('\t')[0]}.` : ''}${resumed ? ' (resumed)' : ''}`
out({ type: 'stream_event', event: { type: 'message_start' } })
for (const piece of text.match(/.{1,12}/g)) {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } })
  await new Promise((r) => setTimeout(r, 40))
}
out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
out({ type: 'result', subtype: 'success', is_error: false, session_id: resumed ?? 'fake-session', result: text })
