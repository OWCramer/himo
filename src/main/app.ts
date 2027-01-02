// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeTheme, net, protocol, safeStorage, session, shell } from 'electron'
import { API_METHODS, type AgentRequest, type HimoApi, type HimoEvents } from '@shared/types'
import * as account from './account'
import { customArtPath, findArt, findArtByName, imageType, saveSteamGridDbArt, steamGridDbChoices, steamGridDbKey, type ArtKind } from './art'
import * as gamesApi from './games'
import { answerInstaller, cancel, chooseAgain, cleanWork, handleNxm, installerImage, installFiles, installMod, installSetup, installWithRequirements, enableMappingsDump, jobs, mappingsDump, modInstaller, onJobs, retryMappingsDump, SOURCES, trackedLink, trackedLoader, updateMod } from './jobs'
import { checkUpdates } from './modUpdates'
import { modDetail, siteOn } from './modDetail'
import { resolveModLink } from './links'
import { nexusKey, nexusSignIn, nexusStatus, parseNxm, setNexusAppVersion } from './sources/nexus'
import { parseGameBananaLink } from './sources/gamebanana'
import { devEnv, paths, runtime, settings, sourceOn, updateSettings, useCipher } from './store'
import * as updates from './updates'
import { friendlyError } from './errors'
import { registerAppImage } from './linux'
import * as studio from './studio/studio'
import { stopMcp } from './studio/mcp'
import * as modForMe from './modForMe'
import { agentAccess, agentLauncher, agentRequests, agentSetup, answerAgent, initAgentAccess, newAgentKey, setAgentAccess, stopAgentAccess } from './agentAccess'
import { devTools, installDevTool } from './studio/devtools'
import { AES, detectEngine, ENGINES, exportFilePath, gameMappings, listArchive, modFilePath, modFiles, previewAsset, pruneExports } from './inspect'

// The smoke test keeps its settings and cache apart from the user's.
runtime.packaged = app.isPackaged
if (devEnv('HIMO_DATA')) app.setPath('userData', devEnv('HIMO_DATA')!)
paths.data = app.getPath('userData')
try { paths.documents = app.getPath('documents') } catch { /* none on this system */ }
mkdirSync(paths.data, { recursive: true })

function log(error: unknown): void {
  try { appendFileSync(paths.log, `${new Date().toISOString()}\n${error instanceof Error ? error.stack : String(error)}\n\n`) } catch { /* nowhere to write */ }
}
process.on('uncaughtException', log)
process.on('unhandledRejection', log)

// Out of Himo's own folder: everything Himo starts works in its working folder, and on Windows a
// program left running there (Codex's background helper, say) keeps the folder in use, so an
// update can't replace Himo's files.
try { process.chdir(app.getPath('home')) } catch { /* stays where it is */ }

// One Himo at a time: a second launch (an nxm:// or himo:// link) hands its link to the first.
const primary = app.requestSingleInstanceLock()
if (!primary) app.quit()

protocol.registerSchemesAsPrivileged([
  { scheme: 'himo-art', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // AI Studio's previews: a mod's files (now, at a point in its history, or in its work folder).
  { scheme: 'himo-studio', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  // An installed mod's files, to look at (Inspect): himo-mod://m/<game>/<mod>/<path>.
  { scheme: 'himo-mod', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

let window: BrowserWindow | null = null
const pendingLinks: string[] = []
/** Downloads a web page asked for (Nexus's nxm://, GameBanana's 1-Click), waiting for the user's yes. */
const pendingInstalls = new Map<string, { gameId: string; source: 'nexus' | 'gamebanana'; modId: string; fileId: string; extra: Record<string, string> }>()

function askToInstall(p: { gameId: string; gameName: string; source: 'nexus' | 'gamebanana'; modId: string; fileId: string; extra?: Record<string, string> }): void {
  const token = randomUUID()
  pendingInstalls.set(token, { gameId: p.gameId, source: p.source, modId: p.modId, fileId: p.fileId, extra: p.extra ?? {} })
  setTimeout(() => pendingInstalls.delete(token), 10 * 60_000).unref()
  send('confirm-install', { token, source: p.source, gameId: p.gameId, gameName: p.gameName, modId: p.modId, fileId: p.fileId })
}

function send<K extends keyof HimoEvents>(event: K, payload: HimoEvents[K]): void {
  window?.webContents.send(`event:${event}`, payload)
}

/** Installs agents asked for, in the window; the taskbar (or the Dock) says there's one, as the user is likely in the agent's. */
let askedBefore = 0
function showAgentRequests(list: AgentRequest[]): void {
  send('agent-requests', list)
  if (list.length > askedBefore && window && !window.isFocused()) {
    if (process.platform === 'darwin') app.dock?.bounce()
    else window.flashFrame(true)
  }
  if (!list.length) window?.flashFrame(false)
  askedBefore = list.length
}

function openUrl(url: string): void {
  // Web pages, and steam:// to start a game. Nothing else leaves the app.
  // Web pages, and the links that start a game in its launcher. Nothing else leaves the app.
  if (/^(https?:\/\/|steam:\/\/rungameid\/\d+$|com\.epicgames\.launcher:\/\/apps\/[\w%.:-]+\?action=launch&silent=true$|goggalaxy:\/\/openGameView\/\d+$)/i.test(url)) void shell.openExternal(url)
}

function registerProtocols(): void {
  // The smoke test mustn't take these links from the user's own Himo.
  if (devEnv('HIMO_DATA')) return
  const register = (scheme: string): void => {
    if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])])
    else app.setAsDefaultProtocolClient(scheme)
  }
  register('himo')
  // Nexus sends its "Mod Manager Download" links to one app. Himo takes them only once the user
  // turned Nexus Mods on (when Himo first starts, or in Settings), and can hand them back.
  if (wantsNxm()) register('nxm')
}

function wantsNxm(): boolean {
  return sourceOn('nexus') && settings().handleNxm !== false
}

async function handleLink(url: string): Promise<void> {
  if (!window) { pendingLinks.push(url); return }
  if (window.isMinimized()) window.restore()
  window.focus()
  if (url.startsWith('nxm:')) {
    const link = parseNxm(url)
    if (!link) return send('toast', { kind: 'error', message: 'Couldn’t read that Nexus link.' })
    if (handleNxm(link)) { send('navigate', '/downloads'); return }
    // Not one Himo asked for: any page can send an nxm:// link, so the user says yes first.
    const game = gamesApi.games().find((g) => g.links.nexus === link.domain)
    if (!game) return send('toast', { kind: 'error', message: `No installed game matches Nexus’s “${link.domain}”.` })
    const extra: Record<string, string> = {}
    if (link.key) extra.key = link.key
    if (link.expires) extra.expires = link.expires
    askToInstall({ gameId: game.id, gameName: game.name, source: 'nexus', modId: link.modId, fileId: link.fileId, extra })
  } else if (url.startsWith('himo://auth/')) {
    await account.handleAuthCallback(url)
    send('navigate', '/account')
  } else if (url.startsWith('himo:')) {
    // GameBanana's 1-Click Install. Any page can open such a link, so the user says yes first.
    const link = parseGameBananaLink(url)
    if (!link) return send('toast', { kind: 'error', message: 'Himo can only install mods from GameBanana’s 1-Click links.' })
    const target = await resolveModLink(`https://gamebanana.com/mods/${link.modId}`, gamesApi.games())
    const game = target && gamesApi.games().find((g) => g.id === target.gameId)
    if (!game) return send('toast', { kind: 'error', message: 'That mod is for a game Himo hasn’t found on this PC (or that isn’t linked to GameBanana).' })
    askToInstall({ gameId: game.id, gameName: game.name, source: 'gamebanana', modId: link.modId, fileId: link.fileId })
  }
}

function linkFrom(argv: string[]): string | undefined {
  return argv.find((a) => /^(nxm:\/\/|himo:)/i.test(a))
}

app.on('second-instance', (_event, argv) => {
  const link = linkFrom(argv)
  if (link) void handleLink(link)
  else if (argv.includes('--from-agent')) return
  else if (window) { if (window.isMinimized()) window.restore(); window.focus() }
})
app.on('open-url', (event, url) => { event.preventDefault(); void handleLink(url) })

/** A game's artwork (see art.ts): himo-art://<capsule|header|hero>/<game id>. The user's own
 *  picture first; then Steam's (and SteamGridDB's) by its Steam app id; else SteamGridDB's by name. */
async function artHandler(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const kind = url.hostname as ArtKind
  const id = decodeURIComponent(url.pathname.slice(1))
  if (!['capsule', 'header', 'hero'].includes(kind)) return new Response(null, { status: 404 })
  let game
  try { game = gamesApi.localGame(id) } catch { return new Response(null, { status: 404 }) }
  const custom = customArtPath(id, kind)
  const roots = [...new Set(gamesApi.games().map((g) => gamesApi.localGame(g.id).steamRoot).filter((r): r is string => !!r))]
  const file = existsSync(custom) ? custom
    : game.appId > 0 ? await findArt(kind, game.appId, roots).catch(() => null)
    : await findArtByName(kind, game.name).catch(() => null)
  if (!file) return new Response(null, { status: 404 })
  return new Response(readFileSync(file), { headers: { 'Content-Type': imageType(file), 'Cache-Control': 'max-age=86400' } })
}

/** himo-studio://<project>/<now|work|snapshot>/<path>: a Studio mod's file, read only. */
async function studioFileHandler(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    const [rev, ...rest] = url.pathname.slice(1).split('/')
    const path = rest.map(decodeURIComponent).join('/')
    const file = rev ? studio.previewFile(url.hostname, decodeURIComponent(rev), path) : null
    if (!file) return new Response(null, { status: 404 })
    const res = await net.fetch(pathToFileURL(file).toString())
    // Only Himo's own window loads pages (links open in the browser), so any origin here is Himo's.
    return new Response(res.body, { status: res.status, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': previewType(path), 'Cache-Control': rev === 'now' || rev === 'work' ? 'no-store' : 'max-age=31536000' } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

/** himo-mod://m/<game>/<mod>/<path>: an installed mod's file, read only. */
async function modFileHandler(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    const [gameId, key, ...rest] = url.pathname.slice(1).split('/').map(decodeURIComponent)
    // himo-mod://x/<id>/<path>: what Inspect made from an asset.
    const path = url.hostname === 'x' ? [key, ...rest].join('/') : rest.join('/')
    const file = url.hostname === 'x' ? (gameId ? exportFilePath(gameId, path) : null) : gameId && key ? modFilePath(gameId, key, path) : null
    if (!file) return new Response(null, { status: 404 })
    const res = await net.fetch(pathToFileURL(file).toString())
    return new Response(res.body, { status: res.status, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': previewType(path), 'Cache-Control': 'no-store' } })
  } catch {
    return new Response(null, { status: 404 })
  }
}

function previewType(path: string): string {
  const ext = path.toLowerCase().split('.').pop() ?? ''
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', svg: 'text/plain', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', mp3: 'audio/mpeg', flac: 'audio/flac', gltf: 'model/gltf+json', glb: 'model/gltf-binary' } as Record<string, string>)[ext] ?? 'application/octet-stream'
}

async function exportStudioMod(projectId: string): Promise<string | null> {
  const p = studio.project(projectId)
  if (p.running) throw new Error('Wait for the agent to finish, or stop it.')
  if (!studio.files(projectId).length) throw new Error('The mod has no files yet, so there’s nothing to export.')
  const picked = await dialog.showSaveDialog(window!, { title: 'Export the mod', defaultPath: join(app.getPath('downloads'), `${p.name.replace(/[^\w .()-]+/g, '').trim() || 'mod'}.zip`), filters: [{ name: 'Zip', extensions: ['zip'] }] })
  if (picked.canceled || !picked.filePath) return null
  const out = picked.filePath.toLowerCase().endsWith('.zip') ? picked.filePath : `${picked.filePath}.zip`
  await studio.exportMod(projectId, out)
  shell.showItemInFolder(out)
  return out
}

/** Right-click: what a browser offers for text, links and pictures (Electron shows nothing by itself). */
function contextMenu(p: Electron.ContextMenuParams): void {
  const items: Electron.MenuItemConstructorOptions[] = []
  if (p.isEditable) {
    items.push(
      { role: 'undo', enabled: p.editFlags.canUndo }, { role: 'redo', enabled: p.editFlags.canRedo }, { type: 'separator' },
      { role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste },
      { type: 'separator' }, { role: 'selectAll' },
    )
  } else if (p.selectionText.trim()) {
    items.push({ role: 'copy' })
  }
  if (/^https?:\/\//i.test(p.linkURL)) {
    if (items.length) items.push({ type: 'separator' })
    items.push({ label: 'Open Link', click: () => openUrl(p.linkURL) }, { label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) })
  }
  if (p.mediaType === 'image' && p.srcURL) {
    if (items.length) items.push({ type: 'separator' })
    items.push({ label: 'Copy Image', click: () => window?.webContents.copyImageAt(p.x, p.y) })
    if (/^https?:\/\//i.test(p.srcURL)) items.push({ label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) })
  }
  if (!app.isPackaged) {
    if (items.length) items.push({ type: 'separator' })
    items.push({ label: 'Inspect Element', click: () => window?.webContents.inspectElement(p.x, p.y) })
  }
  if (items.length) Menu.buildFromTemplate(items).popup({ window: window ?? undefined })
}

/** The window buttons on Windows and Linux: no background of their own, symbols in the theme's ink. */
function titleBarOverlay(): Electron.TitleBarOverlayOptions {
  const dark = nativeTheme.shouldUseDarkColors
  return { color: '#00000000', symbolColor: dark ? '#f2eef5' : '#221d26', height: 40 }
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Himo',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121015' : '#f6f2ec',
    // No title bar: the page runs to the top of the window. macOS keeps its traffic lights;
    // Windows and Linux get their minimise/maximise/close buttons drawn over the page.
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? {} : { titleBarOverlay: titleBarOverlay() }),
    autoHideMenuBar: true,
    icon: join(__dirname, `../../resources/${process.platform === 'darwin' ? 'icon' : 'icon-glyph'}.png`),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  // Opened by an agent's call: behind what the user is doing.
  window.on('ready-to-show', () => { if (process.argv.includes('--from-agent')) window?.showInactive(); else window?.show() })
  // Links in mod descriptions open in the user's browser, never inside Himo.
  window.webContents.setWindowOpenHandler(({ url }) => { openUrl(url); return { action: 'deny' } })
  window.webContents.on('context-menu', (_event, params) => contextMenu(params))
  // Himo's page only: a link opens in the browser, and a file dropped on the window or anything
  // else that would load another page (which would get Himo's API) is stopped.
  window.webContents.on('will-navigate', (event, url) => {
    if (isHimoPage(url)) return
    event.preventDefault()
    if (/^https?:/i.test(url)) openUrl(url)
  })
  window.webContents.on('will-redirect', (event, url) => { if (!isHimoPage(url)) event.preventDefault() })
  const dev = devEnv('ELECTRON_RENDERER_URL')
  if (dev) void window.loadURL(dev)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
  window.webContents.once('did-finish-load', () => {
    for (const link of pendingLinks.splice(0)) void handleLink(link)
    // A step that throws ends the smoke test with an error rather than leaving it running.
    if (devEnv('HIMO_SCREENSHOTS')) screenshots(devEnv('HIMO_SCREENSHOTS')!).catch((e) => { log(e); app.exit(1) })
  })
  window.on('closed', () => { window = null })
  if (process.platform !== 'darwin') {
    const restyle = (): void => window?.setTitleBarOverlay(titleBarOverlay())
    nativeTheme.on('updated', restyle)
    window.on('closed', () => nativeTheme.off('updated', restyle))
  }
}

/** The smoke test: opens each page, saves a picture of it, and quits (with code 1 if the app logged an error). */
/** This computer in a line, for "Mod It for Me" to pick mods it can run: no names, only what's in it. */
async function pcSummary(): Promise<string> {
  const { screen } = await import('electron')
  const { cpus, totalmem } = await import('node:os')
  const info = await Promise.race([app.getGPUInfo('complete'), new Promise((r) => setTimeout(() => r(null), 5000))]).catch(() => null) as { auxAttributes?: { glRenderer?: string } } | null
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 (0x00002704) Direct3D11 vs_5_0 ps_5_0, D3D11)"
  const raw = info?.auxAttributes?.glRenderer ?? ''
  const gpu = (/^ANGLE \([^,]*, ([^,]*)/.exec(raw)?.[1] ?? raw).replace(/\s*\(0x[\da-f]+\).*| Direct3D.*|ANGLE Metal Renderer: /gi, '').trim()
  const d = screen.getPrimaryDisplay()
  const [w, h] = [Math.round(d.size.width * d.scaleFactor), Math.round(d.size.height * d.scaleFactor)]
  const shape = w / h > 3 ? ' super-ultrawide' : w / h > 2 ? ' ultrawide' : ''
  return [gpu, cpus()[0]?.model.replace(/\s+/g, ' ').trim(), `${Math.round(totalmem() / 2 ** 30)} GB of memory`, `${w}×${h}${shape} screen${d.displayFrequency ? ` at ${Math.round(d.displayFrequency)} Hz` : ''}`].filter(Boolean).join(', ')
}

async function screenshots(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  await wait(3000)
  // The first-start question, answered with what it offers.
  const { writeFileSync: write } = await import('node:fs')
  write(join(dir, 'onboarding.png'), (await capture()).toPNG())
  await window!.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Start Using Himo')?.click()`)
  await wait(1500)
  const list = gamesApi.games()
  const modded = list.find((g) => g.mods > 0) ?? list[0]
  const browse = list.find((g) => g.links.thunderstore) ?? list[0]
  const pages: Array<[string, string]> = [['library', '/']]
  if (modded) pages.push(['game', `/game/${encodeURIComponent(modded.id)}`])
  if (browse) pages.push(['browse', `/game/${encodeURIComponent(browse.id)}?tab=browse`])
  // A game no mod site is linked to, which offers the site picker.
  const unlinked = list.find((g) => !g.links.nexus && !g.links.gamebanana && !g.links.thunderstore)
  if (unlinked) pages.push(['unlinked', `/game/${encodeURIComponent(unlinked.id)}`])
  // A game with a mod whose requirement is missing (the fake MiSide's plugin without BepInEx).
  const needs = list.find((g) => Object.keys(gamesApi.detail(g.id).unmet).length > 0)
  if (needs) pages.push(['needs', `/game/${encodeURIComponent(needs.id)}`])
  // Look inside a mod: the fake Unreal game's .pak mod.
  if (list.some((g) => g.id === '3000001')) pages.push(['inspect', '/game/3000001'])
  // A Bethesda game's plugins and load order (the fake Skyrim's SkyUI).
  if (list.some((g) => g.id === '489830')) pages.push(['bethesda', '/game/489830'])
  // Fallout 4, with everything that can be wrong with one, and a mod that asks what to install.
  if (list.some((g) => g.id === '377160')) pages.push(['fallout', '/game/377160'])
  pages.push(['downloads', '/downloads'], ['settings', '/settings'])
  for (const [name, route] of pages) {
    await window!.webContents.executeJavaScript(`location.hash = ${JSON.stringify('#' + route)}`)
    await wait(name === 'browse' ? 6000 : 2500)
    const image = await capture()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(dir, `${name}.png`), image.toPNG())
    if (name === 'inspect') {
      // "Pick one" for the mod that comes in two versions.
      await window!.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Pick one')?.click()`)
      await wait(800)
      writeFileSync(join(dir, 'pick-one.png'), (await capture()).toPNG())
      await window!.webContents.executeJavaScript('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
      await wait(400)
      await window!.webContents.executeJavaScript('[...document.querySelectorAll(\'button[aria-label="Look inside"]\')].pop()?.click()')
      await wait(1500)
      // Open the Ren'Py archive and a picture in it.
      await window!.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent?.includes('extras.rpa'))?.click()`)
      await wait(800)
      await window!.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('bg room'))?.click()`)
      await wait(1200)
      writeFileSync(join(dir, 'inspect.png'), (await capture()).toPNG())
      await window!.webContents.executeJavaScript('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
    }
    if (name === 'fallout') {
      const js = (code: string) => window!.webContents.executeJavaScript(code)
      const press = (text: string) => js(`[...document.querySelectorAll('button')].filter((b) => b.textContent === ${JSON.stringify(text)}).pop()?.click()`)
      await js(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Sort')?.scrollIntoView({ block: 'center' })`)
      await wait(400)
      writeFileSync(join(dir, 'fallout-plugins.png'), (await capture()).toPNG())
      await press('Choose options')
      await wait(1500)
      writeFileSync(join(dir, 'installer.png'), (await capture()).toPNG())
      if (!(await js('!!document.querySelector("dialog[open] fieldset")'))) log(new Error('A mod’s installer didn’t come up.'))
      await js(`[...document.querySelectorAll('dialog[open] label')].find((l) => l.textContent.includes('4K'))?.click()`)
      await wait(600)
      await press('Next')
      await wait(600)
      writeFileSync(join(dir, 'installer-next.png'), (await capture()).toPNG())
      if (!(await js('document.querySelector("dialog[open]")?.textContent.includes("Detailed")'))) log(new Error('A choice didn’t bring up the installer’s next step.'))
      await js('document.querySelector(\'dialog[open] button[aria-label="Close"]\')?.click()')
      await wait(600)
      if (await js('!!document.querySelector("dialog[open]")')) log(new Error('The installer didn’t close.'))
    }
    if (name === 'settings') {
      // The user's own agents let in, and one asking to install something.
      const js = (code: string) => window!.webContents.executeJavaScript(code)
      await js(`document.querySelector('[aria-label="Let AI agents use Himo"]')?.click()`)
      await wait(1200)
      await js(`document.querySelector('[aria-label="Let AI agents use Himo"]')?.scrollIntoView({ block: 'center' })`)
      await wait(400)
      writeFileSync(join(dir, 'agents.png'), (await capture()).toPNG())
      send('agent-requests', [{ id: 'smoke', kind: 'install', client: 'Claude Code', gameId: '1966720', gameName: 'Lethal Company', site: 'Thunderstore', name: 'More Company', author: 'notnotnotswipez', url: 'https://thunderstore.io/c/lethal-company/p/notnotnotswipez/MoreCompany/', requirements: ['BepInExPack'] }, { id: 'smoke2', kind: 'install', client: 'Claude Code', gameId: '1966720', gameName: 'Lethal Company', site: 'Thunderstore', name: 'Ship Loot', author: 'tinyhoot', url: '', requirements: [] }])
      await wait(1200)
      writeFileSync(join(dir, 'agent-asks.png'), (await capture()).toPNG())
      await js(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent === 'Don’t Allow')?.click()`)
    }
    if (name === 'game') {
      // The profile menu, open.
      await window!.webContents.executeJavaScript('document.querySelector(\'button[aria-haspopup="menu"]\')?.click()')
      await wait(600)
      writeFileSync(join(dir, 'profiles.png'), (await capture()).toPNG())
      await window!.webContents.executeJavaScript('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
    }
    if (name === 'browse') {
      // Infinite scrolling: at the bottom, the next page should load by itself.
      const count = 'document.querySelectorAll("main button.group").length'
      const before = await window!.webContents.executeJavaScript(count)
      await window!.webContents.executeJavaScript('document.getElementById("scroller").scrollTo(0, 1e7)')
      await wait(5000)
      const after = await window!.webContents.executeJavaScript(count)
      writeFileSync(join(dir, 'browse-scrolled.txt'), `${before} mods, then ${after} after scrolling to the bottom\n`)
      if (!(after > before)) log(new Error(`Infinite scrolling didn't load more mods (${before} → ${after}).`))

      // A mod's page: its picture full size, then Back from the first page closes it.
      const js = (code: string) => window!.webContents.executeJavaScript(code)
      await js('document.querySelector("main button.group")?.click()')
      await wait(5000)
      writeFileSync(join(dir, 'mod.png'), (await capture()).toPNG())
      const picture = '[data-mod-pane] button[title="View full size"], [data-mod-pane] .prose-mod img'
      if (await js(`!!document.querySelector('${picture}')`)) {
        await js(`document.querySelector('${picture}').click()`)
        await wait(1500)
        writeFileSync(join(dir, 'lightbox.png'), (await capture()).toPNG())
        if (!(await js('!!document.querySelector("[data-lightbox]")'))) log(new Error('Clicking a picture didn’t show it full size.'))
        await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
        await wait(500)
        if (await js('!!document.querySelector("[data-lightbox]")')) log(new Error('Escape didn’t close the full-size picture.'))
        if (await js('document.querySelector("[data-mod-pane]").className.includes("translate-x-full")')) log(new Error('Escape on the full-size picture closed the mod page too.'))
      }
      await js('document.querySelector(\'[data-mod-pane] button[aria-label="Close"]\')?.click()')
      await wait(800)
      if (await js('!document.querySelector("[data-mod-pane]").className.includes("translate-x-full")')) log(new Error('Back on the first mod page didn’t close it.'))
      // The mouse's forward button opens it again.
      await js('window.dispatchEvent(new MouseEvent("mouseup", { button: 4 }))')
      await wait(800)
      if (await js('document.querySelector("[data-mod-pane]").className.includes("translate-x-full")')) log(new Error('Forward didn’t reopen the mod page.'))
      // …but not once the app is on another page.
      await js('window.dispatchEvent(new MouseEvent("mouseup", { button: 3 }))')
      await wait(500)
      await js('location.hash = "#/downloads"')
      await wait(800)
      await js('window.dispatchEvent(new MouseEvent("mouseup", { button: 4 }))')
      await wait(800)
      if (await js('!document.querySelector("[data-mod-pane]").className.includes("translate-x-full")')) log(new Error('Forward reopened a mod page from another page.'))
    }
  }
  // AI Studio, with the stand-in agent (development builds only: it's a script in the repository).
  const fake = resolve(app.getAppPath(), 'scripts', 'fake-agent.mjs')
  if (!app.isPackaged && existsSync(fake) && list.some((g) => g.id === '489830')) await studioSmoke(dir, fake, wait)
  // The whole screen too (not on macOS, which asks permission first): the window buttons drawn
  // over the page aren't part of the page's own picture.
  // The whole screen (the window's own edges), from a development build only.
  if (process.platform !== 'darwin' && modded && !runtime.packaged) {
    await window!.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/game/${encodeURIComponent(modded.id)}`)}`)
    await wait(2500)
    const { screen } = await import('electron')
    const size = screen.getPrimaryDisplay().size
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
    if (source) (await import('node:fs')).writeFileSync(join(dir, 'screen.png'), source.thumbnail.toPNG())
  }
  // What the updater found on this channel (packaged builds only check).
  ;(await import('node:fs')).writeFileSync(join(dir, 'update.json'), JSON.stringify(updates.updateState(), null, 2))
  app.exit(existsSync(paths.log) ? 1 : 0)
}

/** The smoke test's AI Studio pass: the start page, then a project on the fake Skyrim's SkyUI
 *  with the stand-in agent, through its question (allowed) to the change it made. */
/** A screenshot of the window. On Linux CI (no GPU, a virtual display) the compositor now and
 *  then fails one (UnknownVizError); a moment later it works. */
async function capture(): Promise<Electron.NativeImage> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await window!.webContents.capturePage()
    } catch (e) {
      if (attempt >= 5) throw e
      // Not the error log: anything there fails the smoke test.
      console.warn(`Screenshot failed (try ${attempt}): ${(e as Error).message}`)
      await new Promise((r) => setTimeout(r, 500 * attempt))
    }
  }
}

async function studioSmoke(dir: string, script: string, wait: (ms: number) => Promise<unknown>): Promise<void> {
  const { writeFileSync, chmodSync, mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const bin = mkdtempSync(join(tmpdir(), 'himo-agent-'))
  const launcher = join(bin, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  writeFileSync(launcher, process.platform === 'win32' ? `@node "${script}" %*\r\n` : `#!/bin/sh\nexec node "${script}" "$@"\n`)
  if (process.platform !== 'win32') chmodSync(launcher, 0o755)
  process.env.HIMO_AGENT_CLAUDE = launcher
  const js = (code: string) => window!.webContents.executeJavaScript(code)
  const shot = async (name: string) => writeFileSync(join(dir, `${name}.png`), (await capture()).toPNG())
  // "Mod It for Me": its questions, then the list (looked up on Thunderstore, so it needs the internet).
  const forMe = gamesApi.games().find((g) => g.links.thunderstore)
  if (forMe) {
    const id = JSON.stringify(forMe.id)
    send('agent-requests', []) // the made-up question from before
    await js(`location.hash = "#/game/${encodeURIComponent(forMe.id)}/for-me"`)
    await wait(2500)
    await shot('for-me')
    await js(`window.himo.modForMeStart(${id}, { want: ['graphics', 'content'], amount: 'few', firstTime: true, noCheats: true, adult: 'none', notes: '', plan: true }, 'claude')`)
    for (let i = 0; i < 100 && await js(`window.himo.modForMe(${id}).then((m) => m.status === 'working')`); i++) await wait(300)
    await wait(1500)
    await shot('for-me-list')
    if (!(await js(`window.himo.modForMe(${id}).then((m) => m.status === 'plan' && m.picks.length > 0)`))) log(new Error('Mod It for Me: the stand-in agent’s list didn’t show up.'))
    await js(`window.himo.modForMeClose(${id})`)
  }
  await js('location.hash = "#/studio"')
  await wait(2500)
  await shot('studio')
  const id: string = await js(`window.himo.studioCreate('489830', 'Red SkyUI', 'claude', 'a1b2c3d4').then((p) => window.himo.studioSend(p.id, 'Make the menus red', ['e5f6a7b8']).then(() => p.id))`)
  await js(`location.hash = "#/studio/${id}"`)
  const until = async (check: string) => { for (let n = 0; n < 60 && !(await js(check)); n++) await wait(250) }
  await until(`window.himo.studioProject('${id}').then((p) => p.items.some((i) => i.kind === 'approval' && i.status === 'waiting'))`)
  await wait(800)
  await shot('studio-ask')
  await js(`window.himo.studioProject('${id}').then((p) => window.himo.studioAnswer('${id}', p.items.find((i) => i.kind === 'approval').id, true))`)
  await until(`window.himo.studioProject('${id}').then((p) => !p.running)`)
  await wait(1200)
  await shot('studio-done')
  const ok = await js(`window.himo.studioProject('${id}').then((p) => p.items.some((i) => i.kind === 'changes') && p.items.some((i) => i.kind === 'assistant' && i.text.startsWith('Wrote')))`)
  if (!ok) log(new Error('AI Studio: the stand-in agent’s change didn’t show up.'))
  // Suggestions, a missing tool and previews (a picture, a 3D model).
  await js(`window.himo.studioSend('${id}', 'Suggest what it needs, and show a cube', ['e5f6a7b8'])`)
  await until(`window.himo.studioProject('${id}').then((p) => p.items.filter((i) => i.kind === 'approval').length === 2)`)
  await js(`window.himo.studioProject('${id}').then((p) => window.himo.studioAnswer('${id}', p.items.filter((i) => i.kind === 'approval')[1].id, false))`)
  await until(`window.himo.studioProject('${id}').then((p) => !p.running)`)
  await wait(2500)
  await js(`[...document.querySelectorAll('canvas')].pop()?.scrollIntoView({ block: 'center' })`)
  await wait(1000)
  await shot('studio-previews')
  await js(`[...document.querySelectorAll('div')].find((d) => d.textContent?.startsWith('Suggested requirement'))?.scrollIntoView({ block: 'start' })`)
  await wait(600)
  await shot('studio-suggest')
  await js('location.hash = "#/studio"')
  await wait(1200)
  await shot('studio-list')
  await js('location.hash = "#/studio?new"')
  await wait(1200)
  await js(`document.querySelector('[aria-haspopup="listbox"]')?.click()`)
  await wait(800)
  await shot('studio-new')
}

/** On Linux without a keyring, Electron falls back to a fixed password ("basic_text"): that
 *  isn't storage keys belong in, so it counts as no keychain. */
function keyringAvailable(): boolean {
  // Windows and macOS always have one; asking macOS can bring up a Keychain prompt, so don't.
  if (process.platform !== 'linux') return true
  return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend() !== 'basic_text'
}

const api: HimoApi = {
  listGames: async (refresh) => (refresh || gamesApi.games().length === 0 ? gamesApi.scan() : gamesApi.games()),
  getGame: async (id) => { void gamesApi.checkPickOne(id).catch(() => {}); void gamesApi.readyLoot(id).catch(() => {}); return gamesApi.detail(id) },
  setLinks: async (id, links) => gamesApi.setLinks(id, links),
  findSiteGames: async (id, source, query) => { siteOn(source); return SOURCES[source].findGames!(gamesApi.toGame(id).name, query) },
  browse: async (id, source, query) => { siteOn(source); return SOURCES[source].browse(gamesApi.toGame(id), query) },
  modDetail: (id, source, modId) => modDetail(id, source, modId),
  install: async (id, source, modId, fileId, requirements, separate, runProgram) => {
    const extra: Record<string, string> = { ...(separate ? { separate: '1' } : {}), ...(runProgram === true ? { runProgram: '1' } : {}) }
    return requirements?.length ? installWithRequirements(id, source, modId, fileId, requirements, extra) : installMod(id, source, modId, fileId, extra)
  },
  installLoader: async (id, loader) => trackedLoader(id, loader).id,
  confirmInstall: async (token, install) => {
    const pending = pendingInstalls.get(token)
    pendingInstalls.delete(token)
    if (!pending || !install) return
    installMod(pending.gameId, pending.source, pending.modId, pending.fileId, pending.extra)
    send('navigate', '/downloads')
  },
  resolveModLink: (url, prefer) => resolveModLink(url, gamesApi.games(), prefer),
  installFromFile: async (id) => {
    const result = await dialog.showOpenDialog(window!, {
      title: 'Install a mod from a file',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Mods', extensions: ['zip', '7z', 'rar', 'esp', 'esm', 'esl', 'pak', 'dll', 'rpa', 'xp3', 'arc', '*'] }],
    })
    return result.canceled || result.filePaths.length === 0 ? null : installFiles(id, result.filePaths)
  },
  setEnabled: (id, key, enabled) => gamesApi.setEnabled(id, key, enabled),
  reorder: (id, keys) => gamesApi.reorder(id, keys),
  uninstall: (id, key) => gamesApi.uninstall(id, key),
  changePlugins: (id, change) => gamesApi.changePlugins(id, {
    order: Array.isArray(change?.order) ? change.order.map(String).slice(0, 5000) : undefined,
    on: change?.on && typeof change.on.name === 'string' ? { name: change.on.name, on: change.on.on === true } : undefined,
    sort: change?.sort === true,
  }),
  allowLooseFiles: async (id) => gamesApi.allowLooseFiles(id),
  playWithExtender: async (id) => {
    if (process.platform !== 'win32') throw new Error('Start it from Steam with the loader set as the launch command (see the script extender’s readme).')
    const loader = gamesApi.extenderLoader(id)
    const { spawn } = await import('node:child_process')
    spawn(loader, [], { cwd: dirname(loader), detached: true, stdio: 'ignore', windowsHide: false }).unref()
  },
  installSetup: async (id, what) => installSetup(id, what === 'extender' ? 'extender' : 'address-library').id,
  modInstaller: async (jobId, given) => modInstaller(jobId, given),
  answerInstaller: async (jobId, given) => answerInstaller(jobId, given),
  installerImage: async (jobId, optionId) => installerImage(jobId, String(optionId)),
  chooseAgain: async (id, key) => chooseAgain(id, key).id,
  deploy: (id) => gamesApi.deployGame(id),
  purge: (id) => gamesApi.purgeGame(id),
  forkMod: (id, key) => gamesApi.forkMod(id, key),
  repairPatch: (id, key) => gamesApi.repairPatch(id, key),
  moveMod: (id, key, folder, remember) => gamesApi.moveMod(id, key, folder, remember),
  checkModUpdates: async (id) => {
    const n = await checkUpdates(id ? [id] : undefined)
    for (const g of id ? [id] : gamesApi.games().map((x) => x.id)) send('game-changed', g)
    return n
  },
  updateMod: async (id, key) => updateMod(id, key).id,
  updateAll: async (id) => {
    const keys = Object.keys(gamesApi.detail(id).updates)
    // One at a time, so a run of updates keeps each mod's place.
    void (async () => { for (const key of keys) await updateMod(id, key).done.catch(() => false) })()
    return keys.length
  },
  modFolders: async (id) => gamesApi.modFolders(id),
  setCustomArt: async (id, kind) => {
    gamesApi.localGame(id)
    const result = await dialog.showOpenDialog(window!, { title: 'Choose a picture', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (result.canceled || !result.filePaths[0]) return gamesApi.toGame(id)
    const target = customArtPath(id, kind)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(result.filePaths[0], target)
    send('game-changed', id)
    return gamesApi.toGame(id)
  },
  steamGridDbArt: async (id, kind) => {
    const g = gamesApi.localGame(id)
    return steamGridDbChoices(kind, g.appId, g.name)
  },
  setCustomArtFromSteamGridDb: async (id, kind, url) => {
    gamesApi.localGame(id)
    await saveSteamGridDbArt(id, kind, url)
    send('game-changed', id)
    return gamesApi.toGame(id)
  },
  studioAgents: () => studio.studioAgents(),
  studioProjects: async () => studio.projects(),
  studioProject: async (id) => studio.project(id),
  studioCreate: (gameId, name, agent, fromMod, newCopy, withMod) => studio.create(gameId, name, agent, fromMod, newCopy === true, withMod || undefined),
  studioSetPermission: async (id, permission) => studio.setPermission(id, permission),
  studioSuggestion: (id, itemId, accept) => studio.suggestion(id, itemId, accept),
  studioFiles: async (id) => studio.files(id),
  studioExport: (id) => exportStudioMod(id),
  studioTools: async () => devTools(),
  studioInstallTool: (id) => installDevTool(id),
  modFiles: async (gameId, key) => modFiles(gameId, key),
  listModArchive: (gameId, key, path) => listArchive(gameId, key, path),
  previewModAsset: (gameId, key, archive, asset, withGame) => previewAsset(gameId, key, archive, asset, withGame === true),
  setModFilesOff: (gameId, key, off, allVariants) => gamesApi.setFilesOff(gameId, key, Array.isArray(off) ? off.map(String) : [], typeof allVariants === 'boolean' ? allVariants : undefined),
  deleteModFiles: (gameId, key, paths) => gamesApi.deleteFiles(gameId, key, Array.isArray(paths) ? paths.map(String) : []),
  setInspectOptions: async (gameId, options) => {
    gamesApi.localGame(gameId)
    const engine = options.engine && ENGINES.test(options.engine) ? options.engine : undefined
    const mappings = options.mappings && /\.usmap$/i.test(options.mappings) && existsSync(options.mappings) ? options.mappings : undefined
    const aes = typeof options.aes === 'string' && AES.test(options.aes.trim()) ? options.aes.trim() : undefined
    return updateSettings({ inspect: { ...settings().inspect, [gameId]: { engine, mappings, aes } } })
  },
  foundMappings: async (gameId) => gameMappings(gameId) ?? null,
  detectedEngine: async (gameId) => detectEngine(gameId) ?? null,
  mappingsDump: (gameId) => mappingsDump(gameId),
  enableMappingsDump: (gameId) => enableMappingsDump(gameId),
  retryMappingsDump: async (gameId) => retryMappingsDump(gameId),
  pickMappings: async () => {
    const r = await dialog.showOpenDialog(window!, { title: 'Pick the game’s mappings file', properties: ['openFile'], filters: [{ name: 'Mappings', extensions: ['usmap'] }] })
    return r.canceled ? null : r.filePaths[0] ?? null
  },
  studioSend: (id, text, tags, images) => studio.send(id, text, tags, Array.isArray(images) ? images.map(String) : []),
  studioAddImage: async (id, name, bytes) => studio.addImage(id, String(name), bytes),
  studioStop: async (id) => studio.stop(id),
  studioAnswer: async (id, approvalId, allow) => studio.answer(id, approvalId, allow),
  studioUndo: (id, changesId) => studio.undo(id, changesId),
  studioApply: (id) => studio.apply(id),
  studioDiff: async (id, changesId, path) => studio.diff(id, changesId, path),
  studioDelete: async (id) => studio.remove(id),
  switchProfile: (id, profileId) => gamesApi.switchProfile(id, profileId),
  createProfile: (id, name, copyCurrent) => gamesApi.createProfile(id, name, copyCurrent),
  renameProfile: (id, profileId, name) => gamesApi.renameGameProfile(id, profileId, name),
  deleteProfile: (id, profileId) => gamesApi.deleteProfile(id, profileId),
  clearCustomArt: async (id) => {
    for (const kind of ['capsule', 'header', 'hero'] as const) rmSync(customArtPath(id, kind), { force: true })
    send('game-changed', id)
    return gamesApi.toGame(id)
  },
  pickFolder: async () => {
    const result = await dialog.showOpenDialog(window!, { title: 'Choose the game’s folder', properties: ['openDirectory'] })
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  },
  addCustomGame: (name, path) => gamesApi.addCustomGame(name, path),
  removeCustomGame: (id) => gamesApi.removeCustomGame(id),
  keyringAvailable: async () => keyringAvailable(),
  chooseGameFolder: async (id) => {
    const install = gamesApi.localGame(id).installPath
    const result = await dialog.showOpenDialog(window!, { title: 'Choose a folder in the game', defaultPath: install, properties: ['openDirectory', 'createDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    const rel = gamesApi.relativeToGame(id, result.filePaths[0])
    if (rel === null) throw new Error('Choose a folder inside the game’s folder.')
    return rel
  },
  openFolder: async (id, which, key) => {
    const folder = gamesApi.folderOf(id)
    const path = which === 'game' ? folder.install : which === 'mod' && key ? folder.modDir(key) : folder.root
    mkdirSync(path, { recursive: true })
    await shell.openPath(path)
  },
  openUrl: async (url) => openUrl(url),
  jobs: async () => jobs(),
  cancelJob: async (id) => cancel(id),
  getSettings: async () => settings(),
  setSettings: async (patch) => {
    const next = updateSettings(patch)
    if ('theme' in patch) nativeTheme.themeSource = next.theme
    if ('updateChannel' in patch) void updates.changeChannel()
    if ('handleNxm' in patch || 'sources' in patch || 'onboarded' in patch) {
      if (wantsNxm()) registerProtocols()
      else if (!devEnv('HIMO_DATA')) app.removeAsDefaultProtocolClient('nxm')
      if (process.platform === 'linux' && process.env.APPIMAGE) registerAppImage(process.env.APPIMAGE, wantsNxm())
    }
    // Just answered, or a site turned on: find the games' pages on the sites now on.
    if ('onboarded' in patch || 'sources' in patch) void gamesApi.matchMissing()
    account.scheduleSync()
    return next
  },
  nexusStatus: () => nexusStatus(),
  setNexusKey: async (key) => {
    nexusKey.set(key?.trim() || null)
    return nexusStatus()
  },
  nexusSignIn: () => nexusSignIn(openUrl),
  hasSteamGridDbKey: async () => !!steamGridDbKey.get(),
  setSteamGridDbKey: (key) => steamGridDbKey.set(key?.trim() || null),
  installFromUrl: async (id, url) => trackedLink(id, url).id,
  account: async () => account.accountState(),
  signIn: (provider) => account.signIn(provider),
  signOut: () => account.signOut(),
  syncNow: () => account.syncNow(),
  deleteSyncedData: () => account.deleteSyncedData(),
  restorePlan: () => account.restorePlan(),
  keepLocalSetup: (appId) => account.keepLocalSetup(appId),
  restore: (appIds) => account.restore(appIds),
  agentAccess: async () => agentAccess(),
  setAgentAccess: (patch) => setAgentAccess(patch ?? {}),
  copyAgentSetup: async (id) => clipboard.writeText(agentSetup(String(id))),
  newAgentKey: () => newAgentKey(),
  agentRequests: async () => agentRequests(),
  modForMe: async (gameId) => modForMe.modForMe(gameId),
  modForMeStart: (gameId, answers, agent) => modForMe.start(gameId, answers, agent),
  modForMeInstall: (gameId, picks) => modForMe.install(gameId, Array.isArray(picks) ? picks.map(String) : []),
  modForMeSay: (gameId, text) => modForMe.say(gameId, text),
  modForMeStop: async (gameId) => modForMe.stop(gameId),
  modForMeUndo: (gameId) => modForMe.undo(gameId),
  modForMeClose: async (gameId) => modForMe.close(gameId),
  pcSummary: () => pcSummary(),
  answerAgent: async (id, allow) => answerAgent(String(id), allow === true),
  version: async () => app.getVersion(),
  checkForUpdates: () => updates.check(),
  installUpdate: async () => updates.installNow(),
}

/** Himo's own page (any route within it), and nothing else: not another local file. */
function isHimoPage(url: string): boolean {
  const dev = devEnv('ELECTRON_RENDERER_URL')
  if (dev) return url.startsWith(dev)
  const own = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}${u.pathname}` === own
  } catch { return false }
}

/** Only Himo's own page may call in (not a page a link or a dropped file managed to load). */
function fromHimo(event: Electron.IpcMainInvokeEvent): boolean {
  return event.sender === window?.webContents && !!event.senderFrame && event.senderFrame === event.sender.mainFrame && isHimoPage(event.senderFrame.url)
}

for (const method of API_METHODS) {
  ipcMain.handle(method, async (event, ...args: unknown[]) => {
    if (!fromHimo(event)) throw new Error('Not allowed.')
    try {
      return await (api[method] as (...a: unknown[]) => Promise<unknown>)(...args)
    } catch (e) {
      log(e)
      // Only the message crosses to the window; Electron prefixes it otherwise.
      throw new Error(friendlyError(e))
    }
  })
}

void app.whenReady().then(async () => {
  // A second Himo only hands over its link (above); it starts nothing of its own.
  if (!primary) return
  // The smoke test on a Mac stays out of the Keychain: macOS asks before a second build of Himo may
  // use the first one's key, and nobody is there to answer. Its keys are made up, in its own folder.
  if (process.platform === 'darwin' && devEnv('HIMO_DATA') && devEnv('HIMO_SCREENSHOTS')) useCipher({ available: () => true, encrypt: (text) => Buffer.from(text).toString('base64'), decrypt: (data) => Buffer.from(data, 'base64').toString() })
  else useCipher({
    available: keyringAvailable,
    encrypt: (text) => safeStorage.encryptString(text).toString('base64'),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data, 'base64')),
  })
  setNexusAppVersion(app.getVersion())
  nativeTheme.themeSource = settings().theme
  protocol.handle('himo-art', artHandler)
  protocol.handle('himo-studio', studioFileHandler)
  protocol.handle('himo-mod', modFileHandler)
  setTimeout(() => pruneExports(), 60_000)
  // No page in Himo needs the camera, microphone, location, notifications or the like.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  registerProtocols()
  if (process.platform === 'linux' && process.env.APPIMAGE) registerAppImage(process.env.APPIMAGE, wantsNxm())
  onJobs((list) => send('jobs', list), openUrl)
  gamesApi.onGamesChanged((event, id) => {
    if (event === 'game-changed' && id) { send('game-changed', id); account.scheduleSync() }
    else send('games-changed', undefined)
  })
  studio.onStudio((p) => send('studio', p))
  modForMe.initModForMe((m) => send('mod-for-me', m), pcSummary)
  account.initAccount((s) => send('account', s), openUrl, () => { nativeTheme.themeSource = settings().theme })
  updates.initUpdates((s) => send('update', s))
  createWindow()
  const first = linkFrom(process.argv)
  if (first) pendingLinks.push(first)
  await gamesApi.scan().catch(log)
  // The smoke test takes any free address: the usual one is the user's own Himo's.
  agentLauncher.args = [...(process.defaultApp ? [app.getAppPath()] : []), '--agent-bridge']
  agentLauncher.command = process.env.APPIMAGE ?? process.execPath
  await initAgentAccess(showAgentRequests, devEnv('HIMO_DATA') ? 0 : undefined, (message) => send('toast', { kind: 'info', message })).catch(log)
  for (const g of gamesApi.games()) cleanWork(gamesApi.folderOf(g.id).root)
  // Unreal mods an older Himo put where the game doesn't look; again in a while for a game that's running.
  const layMods = async (ids: string[]): Promise<void> => {
    const later: string[] = []
    for (const id of ids) {
      try {
        const n = await gamesApi.settleReloaded(id)
        if (n === 'later') later.push(id)
        else if (n) send('toast', { kind: 'info', message: `Took ${n === 1 ? 'a Reloaded-II mod' : `${n} Reloaded-II mods`} out of ${gamesApi.toGame(id).name}’s folder, where ${n === 1 ? 'it does' : 'they do'} nothing.` })
      } catch (e) { log(e) }
      try {
        const n = await gamesApi.layAgain(id)
        if (n === 'later' && !later.includes(id)) later.push(id)
        else if (n && n !== 'later') send('toast', { kind: 'info', message: `Moved ${n === 1 ? 'a mod' : `${n} mods`} of ${gamesApi.toGame(id).name} to where the game loads ${n === 1 ? 'it' : 'them'}.` })
      } catch (e) { log(e) }
    }
    if (later.length) setTimeout(() => void layMods(later), 2 * 60_000).unref()
  }
  void layMods(gamesApi.games().map((g) => g.id))
  // Mod updates: at start, then every six hours.
  const lookForUpdates = (): void => {
    void checkUpdates().then(() => { for (const g of gamesApi.games()) if (g.mods > 0) send('game-changed', g.id) }).catch(log)
  }
  lookForUpdates()
  setInterval(lookForUpdates, 6 * 3_600_000).unref()
})

// Whatever loads in Himo: no webviews, and no new windows.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => { openUrl(url); return { action: 'deny' } })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
// Agents AI Studio started stop with Himo.
app.on('will-quit', () => { studio.stopAll(); modForMe.stopModForMe(); stopMcp(); stopAgentAccess() })
app.on('activate', () => { if (!window) createWindow() })
