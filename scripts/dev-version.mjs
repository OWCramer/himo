// The version of a dev build (pushes to main): one patch after package.json's version, then
// -beta.<CI run number>. Newer than the last release, older than the next.
import { readFileSync } from 'node:fs'

const base = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version.split('-')[0]
const [major, minor, patch] = base.split('.').map(Number)
console.log(`${major}.${minor}.${patch + 1}-beta.${process.env.GITHUB_RUN_NUMBER ?? 0}`)
