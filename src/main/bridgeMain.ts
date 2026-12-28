// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { spawn } from 'node:child_process'
import { mkdirSync, writeSync } from 'node:fs'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { app } from 'electron'
import { bridge } from './bridge'

// Himo as an agent's own MCP server (bridge.ts): no window, and nothing of the open Himo's touched.
const data = process.env.HIMO_DATA ?? app.getPath('userData')
const own = join(data, 'agent-bridge')
mkdirSync(own, { recursive: true })
app.setPath('userData', own)
app.disableHardwareAcceleration()
app.dock?.hide()
app.on('window-all-closed', () => {})

const { HIMO_AGENT_KEY: key = '', ...env } = process.env
const take = bridge({
  file: join(data, 'agent-tools.json'),
  key,
  send: (message) => { writeSync(1, `${JSON.stringify(message)}\n`) },
  start: () => {
    const args = [...(process.defaultApp && process.argv[1] ? [process.argv[1]] : []), '--from-agent']
    spawn(process.env.APPIMAGE ?? process.execPath, args, { detached: true, stdio: 'ignore', env }).on('error', () => {}).unref()
  },
})

// Electron leaves process.stdin empty on Windows, so it's read by its number.
const input = new Socket({ fd: 0, readable: true, writable: false })
let rest = ''
input.setEncoding('utf8')
input.on('data', (d: string) => {
  const lines = (rest + d).split('\n')
  rest = lines.pop()!
  for (const l of lines) void take(l)
})
// The agent is done.
const end = (): void => { app.exit(0) }
input.on('end', end)
input.on('close', end)
input.on('error', end)
