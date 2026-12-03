// Fetches the 7-Zip that ships with Himo, from 7-Zip's own GitHub releases, checked against the
// hashes here (a changed file is refused). Run before packaging: `node scripts/fetch-7zip.mjs`.
// It fills vendor/7zip/ for this computer's platform, both architectures; electron-builder
// copies the right one into the app's resources (electron-builder.yml, extraResources).

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const VERSION = '26.06'
const BASE = `https://github.com/ip7z/7zip/releases/download/${VERSION}`
const FILES = {
  linux: [
    { file: '7z2606-linux-x64.tar.xz', sha256: '2b539cf067b2ad48e1baa5093dbaa8818b73542d1222a0ffde9dc5f2922ea62e', take: '7zzs', to: 'linux/x64/7zz' },
    { file: '7z2606-linux-arm64.tar.xz', sha256: 'edcc408aacce77da5223728f2eceb5e9f6dc713b8a9df934ad21e2a7f7560627', take: '7zzs', to: 'linux/arm64/7zz' },
  ],
  darwin: [
    // One universal binary for both Macs.
    { file: '7z2606-mac.tar.xz', sha256: 'b6f17920b4240940461dac8ef4009891881ac44d2a5ead625ede2ec8472185dd', take: '7zz', to: 'mac/7zz' },
  ],
  win32: [
    // The standalone console 7-Zip (7za.exe) from the "extra" package, one per architecture.
    { file: '7z2606-extra.7z', sha256: '396c180f12d2247c24b0b1fcd482c6fc2a2700f61211ffede1061dd971f5e104', take: 'x64/7za.exe', to: 'win/x64/7za.exe' },
    { file: '7z2606-extra.7z', sha256: '396c180f12d2247c24b0b1fcd482c6fc2a2700f61211ffede1061dd971f5e104', take: 'arm64/7za.exe', to: 'win/arm64/7za.exe' },
  ],
}

const root = join(import.meta.dirname, '..', 'vendor', '7zip')
const work = mkdtempSync(join(tmpdir(), 'himo-7zip-'))
const fetched = new Map()

async function download(file, sha256) {
  if (fetched.has(file)) return fetched.get(file)
  const res = await fetch(`${BASE}/${file}`, { redirect: 'follow' })
  if (!res.ok) throw new Error(`Couldn't download ${file} (HTTP ${res.status}).`)
  const buf = Buffer.from(await res.arrayBuffer())
  const hash = createHash('sha256').update(buf).digest('hex')
  if (hash !== sha256) throw new Error(`${file} didn't match its pinned hash (got ${hash}).`)
  const path = join(work, file)
  writeFileSync(path, buf)
  fetched.set(file, path)
  return path
}

try {
  const list = FILES[process.platform]
  if (!list) throw new Error(`No 7-Zip for ${process.platform}.`)
  for (const f of list) {
    const archive = await download(f.file, f.sha256)
    const out = join(work, `x-${f.to.replace(/\//g, '-')}`)
    mkdirSync(out, { recursive: true })
    if (f.file.endsWith('.tar.xz')) execFileSync('tar', ['-xJf', archive, '-C', out, f.take])
    else {
      // The .7z itself is opened with the 7-Zip in node_modules (only here, at build time).
      const { path7za } = createRequire(import.meta.url)('7zip-bin')
      execFileSync(path7za, ['x', archive, `-o${out}`, f.take, '-y'], { stdio: 'ignore' })
    }
    const from = join(out, ...f.take.split('/'))
    if (!existsSync(from)) throw new Error(`${f.file} had no ${f.take} in it.`)
    const to = join(root, ...f.to.split('/'))
    mkdirSync(join(to, '..'), { recursive: true })
    copyFileSync(from, to)
    if (process.platform !== 'win32') chmodSync(to, 0o755)
    console.log(`7-Zip ${VERSION}: ${f.to} (${readFileSync(to).length} bytes)`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
