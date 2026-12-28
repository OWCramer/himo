// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

// Himo itself, or for an agent that starts Himo's tools on its own, only the way to them (bridge.ts).
if (process.argv.includes('--agent-bridge')) void import('./bridgeMain')
else void import('./app')

export {}
