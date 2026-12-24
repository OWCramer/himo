// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import type { InstalledMod, RemoteSource, StudioAgentId, StudioFile, StudioImage, StudioItem, StudioPermission, StudioProject, StudioSuggestedMod, StudioSummary, StudioToolId } from '@shared/types'
import { addRequirement, detail, editEnds, editStarts, folderOf, games, localGame, modEdited, studioMod, toGame } from '../games'
import { SOURCES, trackedInstall, trackedLink } from '../jobs'
import { resolveModLink } from '../links'
import { friendlyError } from '../errors'
import { engineOf } from '../loaders'
import { paths, readJson, settings, windowsProgram, writeJson } from '../store'
import { agents, chatTooLong, explainFailure, findAgent, NAMES, notInstalled, sessionGone, startAgent } from './agents'
import { ATTACHED, giveImages, imagePath, MAX_IMAGES, saveImage } from './images'
import { openRun, type McpContent, type McpTool } from './mcp'
import { plainText, untrusted } from '../webText'
import { compareFolders, creditsOf, readme, zipMod } from './share'
import { changesBetween, History, looksLikeText, walk, type Snapshot } from './snapshots'
import { DEV_TOOLS, MissingTool, runDevTool } from './devtools'
import { extractRpa, readRpa } from '../rpa'

/**
 * AI Studio: making and changing mods by talking to a coding agent (the user's Claude Code or
 * Codex). A project is one mod (a fork of an installed mod, or a new one) and a chat about it.
 * The agent runs in the mod's own folder; Himo's MCP server lets it read the game and the other
 * mods; each turn is snapshotted so its changes can be looked at and undone.
 */
let emit: (project: StudioProject) => void = () => {}
export function onStudio(fn: (project: StudioProject) => void): void { emit = fn }

const dir = (): string => join(paths.data, 'studio')
const projectFile = (id: string): string => {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new Error('That project doesn’t exist.')
  return join(dir(), 'projects', `${id}.json`)
}
const cwdOf = (p: StudioProject): string => folderOf(p.gameId).modDir(p.modKey)
/** Where the agent unpacks things to work on (a .pak's contents): outside the mod, so it doesn't go into the game. */
export const workDirOf = (id: string): string => { projectFile(id); return join(dir(), 'work', id) }
const historyOf = (p: StudioProject): History => new History(join(dir(), 'history', p.id), folderOf(p.gameId).modDir(p.modKey))

/** Pictures the user sent: outside the mod too. */
const imagesOf = (id: string): string => { projectFile(id); return join(dir(), 'images', id) }

/** A turn: the agent at work, and questions waiting for the user. */
interface Turn {
  project: StudioProject
  approvals: Map<string, (allow: boolean) => void>
  child?: ChildProcess
  stopped?: boolean
  /** The agent asks before each change (as it was set when the turn started). */
  asks: boolean
  /** What the agent said went wrong. */
  error?: string
  /** What its change does, for the readme. */
  summary?: string
  done?: Promise<void>
}
const live = new Map<string, Turn>()
/** Projects whose last turn Himo closed in the middle of: its changes are being looked for. */
const recovering = new Map<string, Promise<void>>()
/** Projects deleted while something was still going on in them: never saved again. */
const gone = new Set<string>()
/** Suggested mods being installed, by their card. */
const installing = new Set<string>()
/** Projects whose mod the user put back (Undo) since the agent last saw it. */
const undone = new Set<string>()

/** The project: the one being worked on (it's what gets saved), or as it was saved. */
function load(id: string): StudioProject {
  const file = projectFile(id)
  const now = live.get(id)?.project
  if (now && !gone.has(id)) return now
  const p = gone.has(id) ? null : readJson<StudioProject | null>(file, null)
  if (!p) throw new Error('That project doesn’t exist.')
  const stuck = (i: StudioItem): boolean => i.kind === 'suggestion' && i.status === 'installing' && !installing.has(i.id)
  if (p.items.some(stuck)) p.items = p.items.map((i) => (stuck(i) ? { ...i, status: 'failed' } as StudioItem : i))
  if (p.turnStart && !recovering.has(id)) recover(id, p.turnStart)
  // Himo closed while the agent worked: nothing is running now.
  if (p.running) {
    p.running = false
    p.items = p.items.map((i) => (i.kind === 'approval' && i.status === 'waiting' ? { ...i, status: 'denied' as const } : i.kind === 'tool' && i.status === 'running' ? { ...i, status: 'failed' as const } : i))
    p.items.push(item('note', { text: `Himo closed while ${NAMES[p.agent]} was working, so it stopped there. Send a message to carry on.` }))
    save(p)
  }
  return p
}

/** What an interrupted turn had changed: recorded like any turn's, to look at, undo or put in the game. */
function recover(id: string, from: string): void {
  recovering.set(id, (async () => {
    await null // after load() has saved the project
    const h = historyOf(load(id))
    const before = h.load(from)
    const there = before && existsSync(h.modDir)
    const after = there ? await h.take(`${from.replace(/-a$/, '')}-b`, before) : null
    const p = load(id)
    p.turnStart = undefined
    if (before && after) addChanges(p, before, after, true)
    publish(p)
  })().catch(() => { /* its game isn't found yet, or a file is in use: tried again next time */ }).finally(() => recovering.delete(id)))
}

function addChanges(p: StudioProject, before: Snapshot, after: Snapshot, held: boolean, summary?: string): boolean {
  const files = changesBetween(before, after)
  if (files.length) p.items.push(item('changes', { before: before.id, after: after.id, files, ...(held ? { held: true } : {}), ...(summary ? { summary } : {}) }))
  return files.length > 0
}

const saveTimers = new Map<string, NodeJS.Timeout>()
const savedAt = new Map<string, number>()
const unsaved = new Set<string>()
/** Writes a project down. Failing to (a full drive) mustn't stop the agent's turn halfway. */
function save(p: StudioProject): void {
  savedAt.set(p.id, Date.now())
  try {
    writeJson(projectFile(p.id), p)
    unsaved.delete(p.id)
  } catch (e) {
    if (unsaved.has(p.id)) return
    unsaved.add(p.id)
    p.items.push(item('note', { text: `Himo couldn’t save this chat: ${friendlyError(e)} Until it can, what’s new here is lost when Himo closes.`, tone: 'error' }))
  }
}

/** Saves and shows a project. While text streams in it's shown at most every 100 ms (less often
 *  in a very long chat, which is sent whole each time) and written every 2 s. */
function publish(p: StudioProject, soon = false): void {
  if (gone.has(p.id)) return
  p.updatedAt = new Date().toISOString()
  if (!soon) {
    clearTimeout(saveTimers.get(p.id))
    saveTimers.delete(p.id)
    save(p)
    emit(p)
    return
  }
  if (saveTimers.has(p.id)) return
  saveTimers.set(p.id, setTimeout(() => {
    saveTimers.delete(p.id)
    if (gone.has(p.id)) return
    if (Date.now() - (savedAt.get(p.id) ?? 0) > 2000) save(p)
    emit(p)
  }, p.items.length > 1000 ? 400 : 100))
}

/** The project's mod, while it's installed. */
function modOf(p: StudioProject): InstalledMod {
  const mod = folderOf(p.gameId).load().mods.find((m) => m.key === p.modKey)
  if (!mod) throw new Error('This project’s mod was uninstalled, so there’s nothing to work on. Delete this project, or start a new one.')
  return mod
}

const item = <T extends StudioItem['kind']>(kind: T, fields: Omit<Extract<StudioItem, { kind: T }>, 'kind' | 'id' | 'at'>): Extract<StudioItem, { kind: T }> =>
  ({ kind, id: randomUUID().slice(0, 12), at: new Date().toISOString(), ...fields }) as Extract<StudioItem, { kind: T }>

export async function studioAgents() { return agents(true) }

export function projects(): StudioSummary[] {
  let files: string[] = []
  try { files = readdirSync(join(dir(), 'projects')).filter((f) => f.endsWith('.json')) } catch { return [] }
  const known = new Map(games().map((g) => [g.id, g.name]))
  return files.flatMap((f) => {
    try {
      const p = load(f.replace(/\.json$/, ''))
      return [{ id: p.id, gameId: p.gameId, modKey: p.modKey, name: p.name, agent: p.agent, createdAt: p.createdAt, updatedAt: p.updatedAt, running: p.running, gameName: known.get(p.gameId) ?? 'A game that isn’t installed' }]
    } catch { return [] }
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function project(id: string): StudioProject { return load(id) }

export async function create(gameId: string, name: string, agent: StudioAgentId, fromMod?: string, newCopy = false, withMod?: string): Promise<StudioProject> {
  if (!findAgent(agent)) throw new Error(notInstalled(agent))
  const folder = folderOf(gameId)
  const second = withMod ? folder.load().mods.find((m) => m.key === withMod) : undefined
  // Files both mods have: the copy keeps the first's; the agent brings the second's in.
  const theirs = new Set(second && fromMod ? folder.files(fromMod).map((f) => f.toLowerCase()) : [])
  const overlaps = second ? folder.activeFiles(second).filter((f) => theirs.has(f.toLowerCase())) : []
  const modKey = await studioMod(gameId, name, fromMod, newCopy, withMod)
  const mod = folder.load().mods.find((m) => m.key === modKey)!
  const now = new Date().toISOString()
  const p: StudioProject = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    gameId, modKey, name: mod.name, agent, forkedFrom: fromMod, permission: settings().studioAsk !== false ? 'ask' : 'edits', createdAt: now, updatedAt: now, running: false,
    ...(second ? { mashup: { name: second.name, overlaps } } : {}),
    items: [item('note', { text: second ? `Made “${mod.name}” from two mods. Both originals stay installed, turned off while this one is on. ${overlaps.length ? `${overlaps.length} file${overlaps.length === 1 ? ' is' : 's are'} in both: the first mod’s ${overlaps.length === 1 ? 'is' : 'are'} in place, and the agent can bring in what “${second.name}” does there.` : 'They have no files in common.'}` : fromMod === modKey ? `Editing “${mod.name}”, your own copy of the mod.` : fromMod ? `Made “${mod.name}”, a copy of the mod to change. The original stays installed, turned off while this one is on, and site updates never touch the copy.` : `Made “${mod.name}”, a new mod. Its folder is the game’s folder: a file at Data/x goes to the game’s Data/x.` })],
  }
  if (second) {
    for (const f of overlaps) {
      const to = join(workDirOf(p.id), SECOND_MOD, ...f.split('/'))
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(join(folder.modDir(second.key), ...f.split('/')), to)
    }
  }
  writeJson(projectFile(p.id), p)
  publish(p)
  await historyOf(p).take('start')
  return p
}

export function setPermission(id: string, permission: StudioPermission): StudioProject {
  if (permission !== 'ask' && permission !== 'edits') throw new Error('Unknown permission.')
  const p = load(id)
  p.permission = permission
  publish(p)
  return p
}

export async function remove(id: string): Promise<void> {
  const file = projectFile(id)
  const ending = [live.get(id)?.done, recovering.get(id)]
  gone.add(id)
  stop(id)
  clearTimeout(saveTimers.get(id))
  saveTimers.delete(id)
  rmSync(file, { force: true })
  // The agent first lets go of its files (Windows won't delete ones in use).
  await Promise.race([Promise.all(ending), new Promise((r) => setTimeout(r, 15_000).unref())])
  // Not runs/<id>/set-aside: instructions files taken out of the mod are the user's.
  for (const d of [join(dir(), 'history', id), workDirOf(id), imagesOf(id), join(dir(), 'runs', id, 'mcp.json'), join(dir(), 'runs', id, 'instructions.md')]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* left behind: the project is gone all the same */ }
  }
}

/** Keeps a picture to send with a message. */
export function addImage(id: string, name: string, bytes: Uint8Array): StudioImage {
  load(id)
  const image = saveImage(imagesOf(id), name, bytes)
  imageNames.set(`${id}/${image.file}`, image.name)
  return image
}

/** The user's answer to a suggested mod: installs it (or, if it's installed, just records it) and
 *  notes it as one the project's mod needs. */
export async function suggestion(id: string, itemId: string, accept: boolean): Promise<StudioProject> {
  const p = load(id)
  const s = p.items.find((i) => i.id === itemId && i.kind === 'suggestion') as Extract<StudioItem, { kind: 'suggestion' }> | undefined
  if (!s) throw new Error('That suggestion is gone.')
  if (s.status !== 'open' && s.status !== 'failed') return p
  /** On the project as it is by then: a turn may have started or ended meanwhile. */
  const mark = (status: 'installing' | 'done' | 'dismissed' | 'failed'): StudioProject => {
    const now = load(id)
    const it = now.items.find((i) => i.id === itemId) as Extract<StudioItem, { kind: 'suggestion' }> | undefined
    if (it) it.status = status
    publish(now)
    return now
  }
  if (!accept) return mark('dismissed')
  const { mod } = s
  const record = async (): Promise<void> => {
    if (s.requirement) await addRequirement(p.gameId, p.modKey, { name: mod.name, source: mod.source, modId: mod.modId, url: mod.url })
  }
  if (mod.installedKey) {
    await record()
    return mark('done')
  }
  const job = mod.source && mod.modId ? trackedInstall(p.gameId, mod.source, mod.modId, undefined, {}, s.requirement) : mod.url ? trackedLink(p.gameId, mod.url) : null
  if (!job) { mark('failed'); throw new Error('Himo can’t install that one; open its page instead.') }
  installing.add(itemId)
  void job.done.catch(() => false).then(async (ok) => {
    if (ok) await record().catch(() => {})
    installing.delete(itemId)
    mark(ok ? 'done' : 'failed')
  }).catch(() => { /* the project was deleted meanwhile */ })
  return mark('installing')
}

/** The mod's files now. */
export function files(id: string): StudioFile[] {
  const p = load(id)
  const root = cwdOf(p)
  return walk(root).slice(0, 20_000).map((path) => ({ path, size: statSync(join(root, ...path.split('/'))).size }))
}

/** A file for the preview protocol: in the mod now, in a snapshot, or in the work folder. */
export function previewFile(id: string, rev: string, path: string): string | null {
  const p = load(id)
  if (rev === 'now') return existing(inside(cwdOf(p), path))
  if (rev === 'work') return existing(inside(workDirOf(id), path))
  if (rev === 'image') return imagePath(imagesOf(id), path)
  return historyOf(p).objectPath(rev, path)
}
const existing = (f: string): string | null => (existsSync(f) && statSync(f).isFile() ? f : null)

export function answer(id: string, approvalId: string, allow: boolean): void {
  live.get(id)?.approvals.get(approvalId)?.(allow)
}

export function stop(id: string): void {
  const l = live.get(id)
  if (!l) return
  l.stopped = true
  for (const resolveIt of l.approvals.values()) resolveIt(false)
  const pid = l.child?.pid
  if (pid && process.platform === 'win32') execFile(windowsProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
  else if (l.child) {
    const { child } = l
    child.kill('SIGTERM')
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 5000).unref()
  }
}

/** Himo is closing: the chats are written down as they are. */
export function stopAll(): void { for (const [id, l] of live) { stop(id); if (!gone.has(id)) save(l.project) } }

export async function undo(id: string, changesId: string): Promise<StudioProject> {
  await recovering.get(id)
  const idle = (): StudioProject => {
    const now = load(id)
    if (now.running) throw new Error('Wait for the agent to finish, or stop it.')
    modOf(now)
    return now
  }
  const h = historyOf(idle())
  // What's there now is kept first, with anything the user made or edited by hand since the
  // agent's turn: this Undo is a change like the others, and can be undone too.
  const last = idle().items.findLast((i): i is Extract<StudioItem, { kind: 'changes' }> => i.kind === 'changes')
  const was = await h.take(`u${Date.now().toString(36)}`, h.load(last?.after ?? 'start'))
  // Read again: the chat may have moved on meanwhile. From here it's all done in one go.
  const p = idle()
  const at = p.items.findIndex((i) => i.id === changesId && i.kind === 'changes')
  const target = p.items[at] as Extract<StudioItem, { kind: 'changes' }> | undefined
  if (!target) throw new Error('That change is gone.')
  const restored = h.restore(target.before)
  const undoneBefore = p.items.flatMap((i) => (i.kind === 'changes' && i.undone ? [i.id] : []))
  // Going back before this change undoes every later one too; going back before an Undo brings
  // back what that Undo took.
  let waiting = false
  p.items = p.items.map((i, n) => {
    if (i.kind !== 'changes') return i
    const gone = n >= at || (target.undoneBefore ? target.undoneBefore.includes(i.id) : !!i.undone)
    if (i.undone && !gone && i.held) waiting = true
    return { ...i, undone: gone || undefined }
  })
  p.items.push(item('changes', { before: was.id, after: target.before, files: changesBetween(was, restored), undoneBefore }))
  undone.add(p.id)
  publish(p)
  // Changes brought back that were waiting for the user to look still are.
  const problem = waiting ? null : await updateGame(p)
  const now = load(id)
  if (problem) { now.items.push(problem); publish(now) }
  return now
}

/** Tells the game about the changed mod; when that fails (the game is running and has the file
 *  open), what to say about it. */
async function updateGame(p: StudioProject): Promise<StudioItem | null> {
  try { await modEdited(p.gameId, p.modKey); return null } catch (e) {
    return item('note', { text: `The mod is changed, but Himo couldn’t put it into the game. ${friendlyError(e)} (Use Try in Game.)`, tone: 'error' })
  }
}

/** Puts the mod as it is now into the game, with the changes held back until the user looked. */
export async function apply(id: string): Promise<StudioProject> {
  await recovering.get(id)
  const p = load(id)
  if (p.running) throw new Error('Wait for the agent to finish, or stop it.')
  const mod = modOf(p)
  if (!mod.enabled) throw new Error(`“${mod.name}” is turned off, so the game wouldn’t get it. Turn it on in the game’s mod list, then try again.`)
  const held = new Set(p.items.filter((i) => i.kind === 'changes' && i.held).map((i) => i.id))
  await modEdited(p.gameId, p.modKey, true)
  const now = load(id)
  now.items = now.items.map((i) => (i.kind === 'changes' && held.has(i.id) ? { ...i, held: false } : i))
  publish(now)
  return now
}

/** Saves the mod as a zip with a readme: what changed, and whose mod it was made from. */
export async function exportMod(id: string, out: string): Promise<void> {
  await recovering.get(id)
  const p = load(id)
  if (p.running) throw new Error('Wait for the agent to finish, or stop it.')
  const mod = modOf(p)
  const { mods } = folderOf(p.gameId).load()
  // Compared with the original: where the project started, if that's when it was copied; else the
  // original itself, while it's installed in the same version.
  const parent = mods.find((m) => m.key === p.forkedFrom)
  const fromOriginal = p.forkedFrom !== p.modKey && parent?.source !== 'fork'
  let root: InstalledMod | undefined = mod
  while (root?.source === 'fork') { const { forkedFrom, key }: InstalledMod = root; root = mods.find((m) => m.key === forkedFrom && m.key !== key) }
  const credits = creditsOf(mods, mod)
  const original = !fromOriginal && credits.length === 1 && root && root.version === mod.version ? root : undefined
  const h = historyOf(p)
  const start = h.load('start')
  const files = original ? await compareFolders(folderOf(p.gameId).modDir(original.key), h.modDir) : start ? changesBetween(start, await h.take('export', start)) : []
  const text = readme({
    name: mod.name, game: toGame(p.gameId).name, agent: NAMES[p.agent], credits, files,
    partial: !fromOriginal && !original,
    summaries: p.items.flatMap((i) => (i.kind === 'changes' && !i.undone && i.summary ? [i.summary] : [])),
    requires: mod.requires ?? [],
  })
  await zipMod(h.modDir, text, out)
}

const INSTRUCTION_FILES = /^(claude(\.local)?|agents(\.override)?|gemini|copilot-instructions)\.md$|^\.cursorrules$/i

/** Moves instructions files out of the mod's folder and the work folder; returns their paths. */
function setAsideInstructions(p: StudioProject): string[] {
  const moved: string[] = []
  for (const root of [cwdOf(p), workDir(p)]) {
    if (!existsSync(root)) continue
    for (const rel of walk(root).filter((f) => INSTRUCTION_FILES.test(f.split('/').pop()!))) {
      const to = join(dir(), 'runs', p.id, 'set-aside', `${Date.now()}`, ...rel.split('/'))
      mkdirSync(dirname(to), { recursive: true })
      const from = join(root, ...rel.split('/'))
      // Himo's data folder may be on another drive than the game's, where a rename can't go.
      try { renameSync(from, to) } catch { copyFileSync(from, to); rmSync(from) }
      moved.push(rel)
    }
  }
  return moved
}

export function diff(id: string, changesId: string, path: string): { before: string | null; after: string | null } {
  const p = load(id)
  const c = p.items.find((i) => i.id === changesId && i.kind === 'changes') as Extract<StudioItem, { kind: 'changes' }> | undefined
  if (!c || !c.files.some((f) => f.path === path)) throw new Error('That file isn’t part of this change.')
  const h = historyOf(p)
  return { before: h.text(c.before, path), after: h.text(c.after, path) }
}

// A turn: the user's message, the agent's work, and what changed.

export async function send(id: string, text: string, tags: string[], images: string[] = []): Promise<void> {
  await recovering.get(id)
  const p = load(id)
  if (p.running || live.has(id)) throw new Error('The agent is still working on the last message.')
  if (!text.trim() && !images.length) throw new Error('Write a message first.')
  if (images.length > MAX_IMAGES) throw new Error(`A message can have up to ${MAX_IMAGES} pictures.`)
  const known = new Map(p.items.flatMap((i) => (i.kind === 'user' ? i.images ?? [] : [])).map((i) => [i.file, i.name]))
  const pictures = [...new Set(images)].map((file): StudioImage => {
    if (!imagePath(imagesOf(id), String(file))) throw new Error('One of the pictures is gone. Add it again.')
    return { file, name: imageNames.get(`${id}/${file}`) ?? known.get(file) ?? 'Picture' }
  })
  const state = folderOf(p.gameId).load()
  modOf(p)
  if (!existsSync(cwdOf(p))) throw new Error('The mod’s folder is gone from the disk. Undo one of the changes to bring its files back, or start a new project.')
  const program = findAgent(p.agent)
  if (!program) throw new Error(notInstalled(p.agent))
  const tagged = tags.map((k) => state.mods.find((m) => m.key === k)).filter((m): m is InstalledMod => !!m && m.key !== p.modKey)

  p.items.push(item('user', { text: text.trim(), tags: tagged.map((m) => ({ key: m.key, name: m.name })), ...(pictures.length ? { images: pictures } : {}) }))
  p.running = true
  const l: Turn = { project: p, approvals: new Map(), asks: p.agent === 'claude' && permissionOf(p) === 'ask' }
  live.set(id, l)
  publish(p)

  l.done = (async () => {
    const h = historyOf(p)
    const turn = `t${Date.now().toString(36)}`
    let mcp: Awaited<ReturnType<typeof openRun>> | null = null
    let before: Snapshot | null = null
    let finished = false
    try {
      // Instructions files a mod brought (CLAUDE.md, AGENTS.md…): the agent would follow them as
      // the user's own. Moved out of its reach before it starts.
      const aside = setAsideInstructions(p)
      if (aside.length) p.items.push(item('note', { text: `Set aside ${aside.join(', ')} from the mod: the agent would have taken ${aside.length === 1 ? 'it' : 'them'} as instructions. ${aside.length === 1 ? 'It’s' : 'They’re'} kept in Himo’s data folder (studio/runs/${p.id}/set-aside).` }))
      // The mod's files are its own while the agent works, not one with the game's.
      await editStarts(p.gameId, p.modKey)
      before = await h.take(`${turn}-a`, h.load('start'))
      p.turnStart = before.id
      publish(p)
      giveImages(imagesOf(id), workDir(p), pictures)
      mcp = await openRun(tools(p, l))
      await converse(p, l, program, () => messageFor(p, text, tagged, pictures), mcp)
      finished = !l.stopped
      if (finished) undone.delete(p.id)
    } catch (e) {
      p.items.push(item('note', { text: explainFailure(p.agent, e as Error), tone: 'error' }))
    }
    // Whatever way it ended: what it changed until then is shown and can be undone.
    try {
      if (before) {
        const after = await h.take(`${turn}-b`, before)
        await editEnds(p.gameId, p.modKey)
        p.turnStart = undefined
        // Each change the user allowed goes into the game; ones made without asking (Codex, or
        // "Edit without asking"), or in a turn cut short, wait for the user to look and put them in.
        const held = !l.asks || !finished
        const problem = addChanges(p, before, after, held, l.summary) && !held ? await updateGame(p) : null
        if (problem) p.items.push(problem)
      }
    } catch (e) {
      p.items.push(item('note', { text: `Himo couldn’t look through what changed. ${friendlyError(e)}`, tone: 'error' }))
    } finally {
      mcp?.close()
      await editEnds(p.gameId, p.modKey).catch(() => {})
      live.delete(id)
      p.running = false
      p.items = p.items.map((i) => (i.kind === 'approval' && i.status === 'waiting' ? { ...i, status: 'denied' as const } : i.kind === 'tool' && i.status === 'running' ? { ...i, status: finished ? 'done' as const : 'failed' as const } : i))
      if (l.stopped) p.items.push(item('note', { text: 'Stopped.' }))
      publish(p)
    }
  })()
}

/** Names of pictures added but not sent yet. */
const imageNames = new Map<string, string>()

/** Runs the agent on the message. When it no longer has the chat's earlier conversation, it
 *  starts a new one, told the chat's latest messages (messageFor). */
async function converse(p: StudioProject, l: Turn, program: string, prompt: () => string, mcp: { url: string; token: string }): Promise<void> {
  const run = (): Promise<void> => (p.agent === 'claude' ? runClaude : runCodex)(p, l, program, prompt(), mcp)
  const resumed = p.sessionId
  const soFar = p.items.length
  try { await run() } catch (e) {
    const raw = (e as Error).message
    if (chatTooLong(raw)) p.sessionId = undefined
    // Only when it did nothing yet: nothing is ever done twice.
    if (!resumed || !sessionGone(raw) || p.items.length > soFar) throw e
    p.sessionId = undefined
    p.items.push(item('note', { text: `${NAMES[p.agent]} no longer had this chat (it clears old ones), so it started again from the latest messages here.` }))
    publish(p)
    await run()
  }
}

/** The chat's latest messages, for an agent that doesn't have them. */
function earlier(p: StudioProject): string {
  const last = p.items.findLastIndex((i) => i.kind === 'user')
  const said = p.items.slice(0, last).flatMap((i) => (i.kind === 'user' ? [`User: ${i.text}`] : i.kind === 'assistant' ? [`You: ${i.text}`] : i.kind === 'changes' ? [`(${i.undone ? 'Undone since: c' : 'C'}hanged ${i.files.slice(0, 20).map((f) => f.path).join(', ')}${i.files.length > 20 ? '…' : ''})`] : []))
  if (!said.length) return ''
  const text = said.join('\n\n')
  return `(This chat began earlier, but you no longer have it. Its latest messages, for context; look at the mod's files for where things stand:)\n<earlier>\n${text.length > 20_000 ? `…${text.slice(-20_000)}` : text}\n</earlier>\n\n(The user's new message:)`
}

/** What the agent is told, around the user's words. */
function instructions(p: StudioProject): string {
  const g = toGame(p.gameId)
  const local = localGame(p.gameId)
  const engine = engineOf(local.installPath)
  const kind = engine.renpy ? 'a Ren\'Py visual novel' : engine.unreal ? `an Unreal Engine game (project folder ${engine.unreal})` : engine.unity ? `a Unity game${engine.il2cpp ? ' (IL2CPP)' : ''}${engine.bepinex ? ', with BepInEx' : ''}${engine.melonloader ? ', with MelonLoader' : ''}` : 'a game'
  return [
    `You are working inside Himo, a mod manager, on a mod for ${g.name}, ${kind}.`,
    `Your working directory is the mod's own folder. It mirrors the game's folder: when the mod is on, a file at <mod>/Data/x.esp is placed at <game>/Data/x.esp. Make every change inside this folder; never write anywhere else, including the game's folder.`,
    g.profile.modRoot ? `Mods for this game usually go under ${g.profile.modRoot}.` : '',
    `Himo's MCP tools (server "himo") read what you can't see from here: game_info, list_mods, list_files and read_file (for the game's own files and any installed mod), and mod_page (a mod's description and requirements).`,
    `To find other mods (one to learn from, a framework this mod could build on, or one it needs), use search_mods. When this mod needs another mod to work, or one would clearly help, call suggest_mod: the user gets an Install button, and Himo lists it as this mod's requirement. Don't tell them to download things by hand when suggest_mod can do it.`,
    `There's a work folder for unpacking things to work on, outside the mod so it doesn't go into the game: ${workDirOf(p.id)}. You can read and write there.`,
    engine.unreal ? `For Unreal: pak_list/pak_unpack/pak_pack handle .pak files (repak), iostore_list/iostore_unpack/iostore_pack handle UE5 IoStore .utoc/.ucas (retoc). Unpack the game's files into the work folder, change copies there, and pack the result into this mod (Content/Paks/~mods/<Name>_P.pak). If a tool isn't installed, Himo shows the user a button to install it: tell them, and stop until they have.` : '',
    engine.renpy ? `This is a Ren'Py game: its files are under game/, scripts (.rpy, compiled to .rpyc) and pictures often packed in .rpa archives. rpa_list and rpa_extract open them (into the work folder). Ren'Py mods are usually loose files in game/: new or replacement .rpy scripts and pictures, which Ren'Py loads alongside the archives.` : '',
    p.mashup ? `This mod was started by combining two mods: a copy of one, with the files of "${p.mashup.name}" added where they didn't clash.${p.mashup.overlaps.length ? ` These files are in both; the mod has the first one's, and those of "${p.mashup.name}" are in the work folder under ${SECOND_MOD}/: ${p.mashup.overlaps.slice(0, 100).join(', ')}${p.mashup.overlaps.length > 100 ? ` and ${p.mashup.overlaps.length - 100} more (list that folder)` : ''}. Merge each so both mods' features work; when both can't be had (two versions of one picture, say), ask the user which they want.` : ' They share no files, but may still change the same thing in different ways: check.'}` : '',
    `When you've changed the mod, call describe_change once with one plain line saying what the change does for a player: it goes in the readme when the user shares the mod.`,
    `To show the user a picture, model or sound you made or changed, call show_file: Himo shows it in the chat with a viewer.`,
    `The user installs and turns mods on in Himo; Himo puts your changes into the game. Explain what you changed in a few plain sentences when you finish. If a change needs a tool that isn't installed (a texture converter, an asset unpacker), say which and why instead of guessing.`,
  ].filter(Boolean).join('\n\n')
}

const SECOND_MOD = 'second-mod'

function messageFor(p: StudioProject, text: string, tagged: InstalledMod[], pictures: StudioImage[]): string {
  const parts: string[] = []
  if (p.agent === 'codex' && !p.sessionId) parts.push(`<himo>\n${instructions(p)}\n</himo>`)
  if (undone.has(p.id)) parts.push('(The user used Undo: the mod\'s files are back to how they were at an earlier point. Look at them again before relying on what you did.)')
  if (!p.sessionId) parts.push(earlier(p))
  parts.push(text.trim())
  if (pictures.length) {
    parts.push(`Pictures the user attached to this message. Look at each before you answer (open the file, or use Himo's read_file with mod "work"):\n${pictures.map((i) => `- ${i.name}: ${join(workDirOf(p.id), ATTACHED, i.file)} (read_file path ${ATTACHED}/${i.file})`).join('\n')}`)
  }
  if (tagged.length) {
    parts.push(`Mods the user pointed you to (read them with Himo's list_files and read_file tools, mod = the key):\n${tagged.map((m) => `- ${m.name} (key ${m.key}${m.url ? `, ${m.url}` : ''})`).join('\n')}`)
  }
  return parts.filter(Boolean).join('\n\n')
}

// Claude Code: `claude -p` with its JSON stream; its permission questions come to Himo's
// `approve` tool and so to the chat.

function workDir(p: StudioProject): string {
  const d = workDirOf(p.id)
  mkdirSync(d, { recursive: true })
  return d
}

function permissionOf(p: StudioProject): StudioPermission {
  return p.permission ?? (settings().studioAsk !== false ? 'ask' : 'edits')
}

function runClaude(p: StudioProject, l: Turn, program: string, prompt: string, mcp: { url: string; token: string }): Promise<void> {
  const runDir = join(dir(), 'runs', p.id)
  mkdirSync(runDir, { recursive: true })
  const config = join(runDir, 'mcp.json')
  writeFileSync(config, JSON.stringify({ mcpServers: { himo: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }), { mode: 0o600 })
  const system = join(runDir, 'instructions.md')
  writeFileSync(system, instructions(p))
  // Reading in the mod's folder needs no permission anyway; anywhere else goes through `approve`.
  const readOnly = ['TodoWrite', ...READ_TOOLS.map((t) => `mcp__himo__${t}`)]
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--mcp-config', config, '--strict-mcp-config',
    '--permission-prompt-tool', 'mcp__himo__approve',
    // Always a mode of Himo's choosing: the user's own default may approve anything by itself ("auto").
    '--permission-mode', l.asks ? 'manual' : 'acceptEdits',
    '--allowedTools', readOnly.join(','),
    '--append-system-prompt-file', system,
    // The project's settings only (a mod's folder has none: dot-folders aren't staged), not the
    // user's own: their allow-rules would let commands through without Himo asking.
    '--setting-sources', 'project',
    '--add-dir', workDir(p),
    ...(p.sessionId ? ['--resume', p.sessionId] : []),
  ]
  let current: Extract<StudioItem, { kind: 'assistant' }> | null = null
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return runProcess(p, l, program, args, prompt, (event) => {
    const e = event as { type?: string; subtype?: string; session_id?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; message?: { content?: Array<Record<string, unknown>> }; is_error?: boolean; result?: string; errors?: string[] }
    if (e.session_id && !p.sessionId) p.sessionId = e.session_id
    if (e.type === 'stream_event') {
      if (e.event?.type === 'message_start') current = null
      if (e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta' && e.event.delta.text) {
        if (!current) { current = item('assistant', { text: '' }); p.items.push(current) }
        current.text += e.event.delta.text
        publish(p, true)
      }
    } else if (e.type === 'assistant') {
      const content = e.message?.content ?? []
      const text = content.filter((c) => c.type === 'text').map((c) => String(c.text ?? '')).join('')
      if (text) {
        if (current) current.text = text
        else { current = item('assistant', { text }); p.items.push(current) }
      }
      for (const c of content.filter((x) => x.type === 'tool_use' && !HIDDEN_TOOLS.has(String(x.name)))) {
        const t = item('tool', { name: toolName(String(c.name)), detail: toolDetail(c.input, cwdOf(p)), status: 'running' })
        toolItems.set(String(c.id), t)
        p.items.push(t)
      }
      current = null
      publish(p, true)
    } else if (e.type === 'user') {
      for (const c of (e.message?.content ?? []).filter((x) => x.type === 'tool_result')) {
        const t = toolItems.get(String(c.tool_use_id))
        if (t) t.status = c.is_error ? 'failed' : 'done'
      }
      publish(p, true)
    } else if (e.type === 'result' && (e.is_error || e.subtype?.startsWith('error'))) {
      l.error = e.result || e.errors?.join('\n') || 'Claude Code stopped before it finished. Send a message to carry on.'
      // It says some errors in the chat as well; the note says it better.
      const last = p.items.at(-1)
      if (last?.kind === 'assistant' && last.text.trim() === l.error.trim()) p.items.pop()
    }
  })
}

// Codex: `codex exec --json`, sandboxed to the mod's folder (it doesn't ask before each edit;
// Undo is how changes are taken back).

function runCodex(p: StudioProject, l: Turn, program: string, prompt: string, mcp: { url: string; token: string }): Promise<void> {
  const config = ['--add-dir', workDir(p), '-c', `mcp_servers.himo.url=${mcp.url}`, '-c', 'mcp_servers.himo.bearer_token_env_var=HIMO_MCP_TOKEN', '-c', 'mcp_servers.himo.default_tools_approval_mode=approve', '-c', 'mcp_servers.himo.tool_timeout_sec=1800', '-c', 'sandbox_mode=workspace-write']
  // The options come before "resume", which doesn't take --add-dir itself.
  const args = ['exec', ...config, '--json', '--skip-git-repo-check', ...(p.sessionId ? ['resume', p.sessionId] : []), '-']
  const toolItems = new Map<string, Extract<StudioItem, { kind: 'tool' }>>()
  return runProcess(p, l, program, args, prompt, (event) => {
    const e = event as { type?: string; thread_id?: string; item?: { id?: string; type?: string; text?: string; command?: string; status?: string; exit_code?: number; changes?: Array<{ path?: string }>; tool?: string; server?: string }; error?: { message?: string }; message?: string }
    if (e.type === 'thread.started' && e.thread_id) p.sessionId = e.thread_id
    const it = e.item
    if (it && (e.type === 'item.started' || e.type === 'item.completed' || e.type === 'item.updated')) {
      if (it.type === 'agent_message' && e.type === 'item.completed' && it.text) p.items.push(item('assistant', { text: it.text }))
      else if (it.type === 'command_execution' || it.type === 'file_change' || it.type === 'mcp_tool_call') {
        const key = String(it.id)
        let t = toolItems.get(key)
        if (!t) {
          const name = it.type === 'command_execution' ? 'Run' : it.type === 'file_change' ? 'Edit' : toolName(`mcp__${it.server}__${it.tool}`)
          const detailText = it.type === 'command_execution' ? it.command : it.type === 'file_change' ? (it.changes ?? []).map((c) => shortPath(cwdOf(p), c.path)).join(', ') : undefined
          t = item('tool', { name, detail: detailText?.slice(0, 200), status: 'running' })
          toolItems.set(key, t)
          p.items.push(t)
        }
        if (e.type === 'item.completed') t.status = it.status === 'failed' || (it.exit_code !== undefined && it.exit_code !== 0) ? 'failed' : 'done'
      }
      publish(p, true)
    } else if (e.type === 'turn.failed' || e.type === 'error') {
      // Said only if the turn doesn't get past it: Codex also reports each try to reconnect.
      l.error = e.error?.message ?? e.message ?? 'Codex stopped with an error. Send your message again.'
    } else if (e.type === 'turn.completed') l.error = undefined
  }, { HIMO_MCP_TOKEN: mcp.token })
}

/** Runs the agent in the mod's folder, the prompt on stdin, a JSON event per line of output. */
function runProcess(p: StudioProject, l: Turn, program: string, args: string[], prompt: string, onEvent: (e: unknown) => void, env: Record<string, string> = {}): Promise<void> {
  return new Promise((done, fail) => {
    l.error = undefined
    if (l.stopped) return done() // Stop, before the agent had even started
    const cwd = folderOf(p.gameId).modDir(p.modKey)
    const child = startAgent(program, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    l.child = child
    let errors = ''
    let ended = false
    child.stderr?.on('data', (d) => { errors = (errors + d).slice(-4000) })
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (ended || !line.startsWith('{')) return
      try { onEvent(JSON.parse(line)) } catch { /* not an event */ }
    })
    child.on('error', (e) => fail(new Error(`Couldn’t start the agent: ${e.message}`)))
    const end = (code: number | null): void => {
      if (ended) return
      ended = true
      if (l.stopped) done()
      else if (l.error) fail(new Error(l.error))
      else if (code === 0) done()
      else fail(new Error(errors.trim().split('\n').slice(-3).join('\n') || `${NAMES[p.agent]} stopped without saying why (exit code ${code}). Send your message again; if it keeps happening, run it once in a terminal to see what it says.`))
    }
    child.on('close', end)
    // Something the agent started and left running can hold its output open for good.
    child.on('exit', (code) => setTimeout(() => end(code), 5000).unref())
    // It may end before reading the message (signed out, say): how it ended says why.
    child.stdin?.on('error', () => {})
    child.stdin?.end(prompt)
  })
}

const FRIENDLY: Record<string, string> = { Read: 'Read', Write: 'Write', Edit: 'Edit', MultiEdit: 'Edit', Bash: 'Run', Glob: 'Find files', Grep: 'Search', LS: 'List', WebFetch: 'Fetch', WebSearch: 'Search the web', TodoWrite: 'Plan', NotebookEdit: 'Edit' }
function toolName(name: string): string {
  const himo = /^mcp__himo__(\w+)$/.exec(name)
  if (himo) return { game_info: 'Look at the game', list_mods: 'List mods', list_files: 'List files', read_file: 'Read', mod_page: 'Read the mod page', search_mods: 'Search mods', suggest_mod: 'Suggest a mod', show_file: 'Show', describe_change: 'Describe the change', pak_list: 'List .pak', pak_unpack: 'Unpack .pak', pak_pack: 'Pack .pak', rpa_list: 'List .rpa', rpa_extract: 'Unpack .rpa', iostore_list: 'List IoStore', iostore_unpack: 'Unpack IoStore', iostore_pack: 'Pack IoStore' }[himo[1]!] ?? himo[1]!
  return FRIENDLY[name] ?? name.replace(/^mcp__\w+__/, '')
}
function toolDetail(input: unknown, modDir: string): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>
  const file = i.file_path ?? i.path
  const v = typeof file === 'string' ? shortPath(modDir, file) : (i.command ?? i.pattern ?? i.mod ?? i.url)
  return typeof v === 'string' ? v.slice(0, 200) : undefined
}

/** Claude Code's own bookkeeping, not worth a line in the chat. */
const HIDDEN_TOOLS = new Set(['ToolSearch'])

// Himo's tools for the agent.

// Tools that change nothing in the mod (suggest_mod only shows the user a card; unpacking goes to the work folder).
const READ_TOOLS = ['game_info', 'list_mods', 'list_files', 'read_file', 'mod_page', 'search_mods', 'suggest_mod', 'show_file', 'describe_change', 'pak_list', 'pak_unpack', 'iostore_list', 'iostore_unpack', 'rpa_list', 'rpa_extract']

function tools(p: StudioProject, l: Turn): McpTool[] {
  const gameDir = (): string => localGame(p.gameId).installPath
  const modArg = { type: 'string', description: 'A mod’s key (from list_mods) or name, or "work" for the work folder. Leave out for the game’s own files.' }
  const modByArg = (m: unknown): InstalledMod | null => {
    if (m === undefined || m === null || m === '') return null
    const mods = folderOf(p.gameId).load().mods
    const s = String(m).toLowerCase()
    const found = mods.find((x) => x.key.toLowerCase() === s) ?? mods.find((x) => x.name.toLowerCase() === s)
    if (!found) throw new Error(`No installed mod "${String(m)}". list_mods shows them.`)
    return found
  }
  const rootOf = (m: unknown): string => {
    if (String(m ?? '').toLowerCase() === 'work') return workDir(p)
    const mod = modByArg(m); return mod ? folderOf(p.gameId).modDir(mod.key) : gameDir()
  }
  const thisMod = (): string => folderOf(p.gameId).modDir(p.modKey)
  /** A tool that isn't installed: a card with its install button, once per turn. */
  const needs = (e: unknown, why: string): never => {
    if (e instanceof MissingTool) {
      if (!p.items.some((i) => i.kind === 'setup' && i.tool === e.tool && !p.items.slice(p.items.indexOf(i)).some((j) => j.kind === 'user'))) {
        p.items.push(item('setup', { tool: e.tool, why }))
        publish(p)
      }
    }
    throw e
  }
  const fileIn = (m: unknown, path: unknown): string => {
    const f = inside(rootOf(m), String(path ?? ''))
    if (!existsSync(f)) throw new Error('No such file or folder.')
    return f
  }
  const unpackTarget = (from: string): string => {
    const name = from.split(/[\\/]/).pop()!.replace(/\.(pak|utoc)$/i, '') || 'unpacked'
    // Never over an earlier one: the agent may have changed files there.
    for (let n = 1; ; n++) {
      const out = inside(workDir(p), n === 1 ? name : `${name}-${n}`)
      if (!existsSync(out)) return out
    }
  }
  /** What a tool said about packing: its end is what matters. */
  const said = (out: string): string => (out.length > 6000 ? `…${out.slice(-6000)}` : out)
  const contains = { type: 'string', description: 'Only lines containing this (whatever the case), e.g. a folder or a file name.' }
  /** A tool's listing, as much as an agent can take in, saying so when it was cut. */
  const lines = (out: string, filter: unknown): string => {
    const want = typeof filter === 'string' ? filter.toLowerCase() : ''
    const all = out.split(/\r?\n/).filter((x) => x.trim() && x.toLowerCase().includes(want))
    if (!all.length) return want ? 'Nothing in it matches that filter.' : '(empty)'
    let used = 0
    const shown = all.filter((x) => (used += x.length + 1) <= MAX_LISTING)
    return shown.join('\n') + (shown.length < all.length ? `\n\n[Cut: ${shown.length} of ${all.length} lines shown. Use filter to see the others.]` : '')
  }
  const listing = (root: string): string => {
    const list = walk(root)
    return `${list.length} files in work folder "${relative(workDir(p), root).split(sep).join('/')}" (read and edit them at ${root}):\n${list.slice(0, 300).join('\n')}${list.length > 300 ? `\n… and ${list.length - 300} more` : ''}`
  }
  const aes = (a: Record<string, unknown>): string[] => (typeof a.aes_key === 'string' && /^(0x)?[0-9a-f]{64}$|^[A-Za-z0-9+/=]{40,48}$/i.test(a.aes_key) ? ['--aes-key', a.aes_key] : [])
  const where = { type: 'string', description: 'Whose file: a mod’s key or name, "work" for the work folder, or leave out for the game’s own files.' }

  return [
    {
      name: 'game_info',
      description: 'The game: its name, folder, engine and where its mods go.',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const g = toGame(p.gameId)
        const local = localGame(p.gameId)
        return JSON.stringify({ name: g.name, store: g.store, folder: local.installPath, engine: engineOf(local.installPath), modFolder: g.profile.modRoot ?? '(the game’s own folder)', thisMod: folderOf(p.gameId).modDir(p.modKey) }, null, 2)
      },
    },
    {
      name: 'list_mods',
      description: 'The game’s installed mods: key, name, where it came from, whether it’s on, and its order (higher wins when two mods have the same file).',
      inputSchema: { type: 'object', properties: {} },
      async run() {
        const d = detail(p.gameId)
        return JSON.stringify(d.mods.map((m) => ({ key: m.key, name: m.name, source: m.source, url: m.url, on: m.enabled, files: m.files, folder: d.locations[m.key] || '(game folder)', thisProject: m.key === p.modKey || undefined })), null, 2)
      },
    },
    {
      name: 'list_files',
      description: 'Files in a folder of the game, of an installed mod, or of the work folder, with sizes. Recursive, up to 2000 entries.',
      inputSchema: { type: 'object', properties: { mod: modArg, folder: { type: 'string', description: 'A folder inside it, e.g. "Data/Textures". Default: the top.' } } },
      async run(a) {
        const root = rootOf(a.mod)
        const base = inside(root, String(a.folder ?? ''))
        if (!existsSync(base)) return 'That folder doesn’t exist.'
        const files = walk(base)
        const lines = files.slice(0, 2000).map((f) => `${f}\t${statSync(join(base, ...f.split('/'))).size}`)
        return (lines.join('\n') || '(empty)') + (files.length > 2000 ? `\n… and ${files.length - 2000} more` : '')
      },
    },
    {
      name: 'read_file',
      description: 'Reads a file of the game or of an installed mod. Text comes back as text (in pieces for big files), PNG/JPEG/WebP pictures as images, other files as their size and first bytes.',
      inputSchema: { type: 'object', properties: { mod: modArg, path: { type: 'string', description: 'Relative to the game’s or mod’s folder.' }, offset: { type: 'number', description: 'Byte to start at, for big text files.' } }, required: ['path'] },
      async run(a) {
        const file = inside(rootOf(a.mod), String(a.path ?? ''))
        if (!existsSync(file) || !statSync(file).isFile()) return 'No such file.'
        const size = statSync(file).size
        const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[extname(file).toLowerCase()]
        if (type && size <= 5 << 20) return [{ type: 'image', data: readFileSync(file).toString('base64'), mimeType: type }] as McpContent[]
        const offset = Math.max(0, Math.floor(Number(a.offset) || 0))
        const chunk = 200_000
        const head = readPart(file, 0, 8000)
        if (!looksLikeText(head)) return `Binary file, ${size} bytes. First bytes: ${head.subarray(0, 64).toString('hex')}`
        return readPart(file, offset, chunk).toString('utf8') + (offset + chunk < size ? `\n\n[… ${size - offset - chunk} more bytes; read again with offset ${offset + chunk}]` : '')
      },
    },
    {
      name: 'mod_page',
      description: 'An installed mod’s page on its site: description, files and requirements.',
      inputSchema: { type: 'object', properties: { mod: { type: 'string', description: 'A mod’s key or name.' } }, required: ['mod'] },
      async run(a) {
        const mod = modByArg(a.mod)
        if (!mod) throw new Error('Name a mod.')
        const origin = mod.source === 'fork' && mod.forkedFrom ? folderOf(p.gameId).load().mods.find((m) => m.key === mod.forkedFrom) ?? mod : mod
        if (!['nexus', 'gamebanana', 'thunderstore', 'shiori'].includes(origin.source)) return `${mod.name} wasn’t installed from a mod site, so it has no page.`
        const d = await SOURCES[origin.source as RemoteSource].detail(toGame(p.gameId), origin.sourceId)
        const text = plainText(d.description)
        return untrusted(JSON.stringify({ name: d.name, author: d.author, version: d.version, url: d.url, requirements: d.requirements.map((r) => ({ name: r.name, url: r.url, optional: r.optional })), files: d.files.slice(0, 20).map((f) => f.name), description: text }, null, 2))
      },
    },
    {
      name: 'search_mods',
      description: 'Searches this game’s mods on Nexus Mods, GameBanana and Thunderstore (where the game is on them): to find a mod to learn from, a library or framework this mod could use, or one it needs.',
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, e.g. "UE4SS" or "texture pack".' }, site: { type: 'string', enum: ['nexus', 'gamebanana', 'thunderstore'], description: 'Only this site.' } }, required: ['query'] },
      async run(a) {
        const game = toGame(p.gameId)
        const sites = (['nexus', 'gamebanana', 'thunderstore'] as const).filter((s) => !a.site || a.site === s)
        const found = await Promise.all(sites.map(async (site) => {
          try {
            const r = await SOURCES[site].browse(game, { query: String(a.query ?? '').slice(0, 100) })
            if (r.unavailable) return { site, note: r.unavailable, mods: [] }
            return { site, mods: r.items.slice(0, 10).map((m) => ({ id: m.id, name: m.name, author: m.author, summary: m.summary.slice(0, 200), downloads: m.downloads, updated: m.updated, url: m.url })) }
          } catch (e) { return { site, note: (e as Error).message, mods: [] } }
        }))
        const installed = folderOf(p.gameId).load().mods.map((m) => `${m.source}:${m.sourceId}`)
        return untrusted(JSON.stringify(found.map((f) => ({ ...f, mods: f.mods.map((m) => ({ ...m, installed: installed.includes(`${f.site}:${m.id}`) || undefined })) })), null, 2))
      },
    },
    {
      name: 'suggest_mod',
      description: 'Shows the user a mod with an Install button: one this mod needs (requirement: true, the default; once installed it’s listed as this mod’s requirement) or one that would help. Name it by site and id (from search_mods), by its page link, or by an installed mod’s key. Doesn’t wait for the user; carry on.',
      inputSchema: { type: 'object', properties: { site: { type: 'string', enum: ['nexus', 'gamebanana', 'thunderstore'] }, id: { type: 'string' }, url: { type: 'string' }, mod: { type: 'string', description: 'An installed mod’s key or name.' }, why: { type: 'string', description: 'One sentence for the user.' }, requirement: { type: 'boolean' } }, required: ['why'] },
      async run(a) {
        const game = toGame(p.gameId)
        let mod: StudioSuggestedMod
        const installedMod = a.mod ? modByArg(a.mod) : null
        if (installedMod) {
          if (installedMod.key === p.modKey) throw new Error('That’s this mod.')
          mod = { name: installedMod.name, source: installedMod.source as RemoteSource, modId: installedMod.sourceId, url: installedMod.url, installedKey: installedMod.key }
        } else {
          let source = a.site as RemoteSource | undefined
          let modId = a.id ? String(a.id) : undefined
          const url = typeof a.url === 'string' && /^https:\/\//i.test(a.url) ? a.url : undefined
          if (url && !(source && modId)) {
            const t = await resolveModLink(url, [game], game.id).catch(() => null)
            if (t) { source = t.source; modId = t.modId }
          }
          if (source && modId) {
            if (!['nexus', 'gamebanana', 'thunderstore'].includes(source)) throw new Error('Unknown site.')
            const d = await SOURCES[source].detail(game, modId)
            const there = folderOf(p.gameId).load().mods.find((m) => m.source === source && m.sourceId === modId)
            mod = { name: d.name, source, modId, url: d.url, summary: d.summary?.slice(0, 300), thumbnail: d.images?.[0], installedKey: there?.key }
          } else if (url && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/i.test(url)) {
            mod = { name: url.replace(/^https:\/\/github\.com\//i, '').split('/').slice(0, 2).join('/'), url }
          } else throw new Error('Name the mod by site and id, a mod page link (Nexus, GameBanana, Thunderstore or GitHub), or an installed mod.')
        }
        const s = item('suggestion', { mod, why: String(a.why ?? '').slice(0, 400), requirement: a.requirement !== false, status: 'open' })
        p.items.push(s)
        publish(p)
        return `Shown to the user${mod.installedKey ? ' (it’s installed already; accepting lists it as a requirement)' : ' with an Install button'}. They decide; don’t wait for it.`
      },
    },
    {
      name: 'show_file',
      description: 'Shows the user a file in the chat with a viewer: pictures (PNG, JPEG, WebP, GIF, BMP, TGA, DDS), 3D models (glTF/GLB, OBJ, FBX, STL, PLY) and sounds (WAV, OGG, MP3, FLAC). Use it to show what you made or changed.',
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Relative to this mod’s folder, or to the work folder with where: "work".' }, where: { type: 'string', enum: ['mod', 'work'] }, caption: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const work = a.where === 'work'
        const base = work ? workDir(p) : thisMod()
        const f = inside(base, String(a.path ?? ''))
        if (!existsSync(f) || !statSync(f).isFile()) return 'No such file.'
        const rel = relative(base, f).split(sep).join('/')
        p.items.push(item('preview', { path: rel, root: work ? 'work' : 'mod', caption: typeof a.caption === 'string' ? a.caption.slice(0, 300) : undefined }))
        publish(p)
        return 'Shown.'
      },
    },
    {
      name: 'describe_change',
      description: 'Notes, in one plain line for players, what this turn’s change to the mod does (“Makes the menu red”). It’s shown with the change and goes in the readme when the user shares the mod: no file paths, nothing about the user.',
      inputSchema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] },
      async run(a) {
        l.summary = String(a.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || undefined
        return 'Noted.'
      },
    },
    {
      name: 'pak_list',
      description: 'Lists the files in an Unreal Engine .pak (repak).',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' }, filter: contains, aes_key: { type: 'string', description: 'The game’s AES key, if its paks are encrypted.' } }, required: ['path'] },
      async run(a) {
        const f = fileIn(a.mod, a.path)
        return lines(await runDevTool('repak', [...aes(a), 'list', f], dirname(f)).catch((e) => needs(e, 'To look inside the game’s .pak files.')), a.filter)
      },
    },
    {
      name: 'pak_unpack',
      description: 'Unpacks an Unreal Engine .pak (the game’s, or a mod’s) into the work folder, where you can read and edit its files. Returns where. Cooked assets (.uasset/.uexp) are binary.',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' }, aes_key: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const f = fileIn(a.mod, a.path)
        const out = unpackTarget(f)
        await runDevTool('repak', [...aes(a), 'unpack', '--output', out, f], dirname(f)).catch((e) => needs(e, 'To unpack the .pak file.'))
        return listing(out)
      },
    },
    {
      name: 'pak_pack',
      description: 'Packs a folder (usually in the work folder) into a .pak inside this mod. Unreal loads mod paks from Content/Paks/~mods, and their names end in _P (e.g. Content/Paks/~mods/MyMod_P.pak). The pak version must match the game’s (pak_list or the game’s own paks tell); the mount point is usually ../../../.',
      inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'Relative to the work folder.' }, output: { type: 'string', description: 'Relative to this mod’s folder, ending in .pak.' }, version: { type: 'string', description: 'V8B (default), V9, V11…' }, mount_point: { type: 'string' } }, required: ['folder', 'output'] },
      async run(a) {
        const from = inside(workDir(p), String(a.folder ?? ''))
        if (!existsSync(from)) throw new Error('No such folder in the work folder.')
        const to = inside(thisMod(), String(a.output ?? ''))
        if (!/\.pak$/i.test(to)) throw new Error('The output must end in .pak.')
        mkdirSync(dirname(to), { recursive: true })
        const args = ['pack', ...(typeof a.version === 'string' && /^V\d+[A-Z]?$/.test(a.version) ? ['--version', a.version] : []), ...(typeof a.mount_point === 'string' && a.mount_point.length < 200 ? ['--mount-point', a.mount_point] : []), from, to]
        return said(await runDevTool('repak', args, workDir(p)).catch((e) => needs(e, 'To pack the mod’s .pak file.')))
      },
    },
    {
      name: 'iostore_list',
      description: 'Lists the files in an Unreal Engine 5 IoStore container (.utoc, with its .ucas) (retoc).',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' }, filter: contains, aes_key: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const f = fileIn(a.mod, a.path)
        return lines(await runDevTool('retoc', [...aes(a), 'list', '--path', f], dirname(f)).catch((e) => needs(e, 'To look inside the game’s .utoc files.')), a.filter)
      },
    },
    {
      name: 'iostore_unpack',
      description: 'Converts an IoStore container (a .utoc, or a Paks folder of them) to legacy assets in the work folder, to read and edit (retoc to-legacy). Use filter to take only some assets: whole games are big.',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' }, filter: { type: 'string', description: 'Only assets whose name contains this.' }, aes_key: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const f = fileIn(a.mod, a.path)
        const out = unpackTarget(f)
        const filter = typeof a.filter === 'string' && a.filter ? ['--filter', a.filter.slice(0, 200)] : []
        await runDevTool('retoc', [...aes(a), 'to-legacy', ...filter, f, out], dirname(f), 30 * 60_000).catch((e) => needs(e, 'To unpack the game’s .utoc files.'))
        return listing(out)
      },
    },
    {
      name: 'iostore_pack',
      description: 'Converts legacy assets (a work folder, or a .pak) to an IoStore container inside this mod (retoc to-zen): writes the .utoc, .ucas and a small .pak, which go together in Content/Paks/~mods with names ending in _P. version is the game’s engine, e.g. UE5_4.',
      inputSchema: { type: 'object', properties: { folder: { type: 'string', description: 'Relative to the work folder.' }, output: { type: 'string', description: 'Relative to this mod’s folder, ending in .utoc.' }, version: { type: 'string' } }, required: ['folder', 'output', 'version'] },
      async run(a) {
        const from = inside(workDir(p), String(a.folder ?? ''))
        if (!existsSync(from)) throw new Error('No such folder or file in the work folder.')
        const to = inside(thisMod(), String(a.output ?? ''))
        if (!/\.utoc$/i.test(to)) throw new Error('The output must end in .utoc.')
        if (typeof a.version !== 'string' || !/^UE\d_\d+$/.test(a.version)) throw new Error('version looks like UE5_4.')
        mkdirSync(dirname(to), { recursive: true })
        return said(await runDevTool('retoc', ['to-zen', '--version', a.version, from, to], workDir(p), 30 * 60_000).catch((e) => needs(e, 'To pack the mod’s .utoc files.')))
      },
    },
    {
      name: 'rpa_list',
      description: 'Lists the files in a Ren’Py archive (.rpa): the game’s (usually game/archive.rpa, game/scripts.rpa, game/images.rpa) or a mod’s.',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const list = readRpa(fileIn(a.mod, a.path))
        return `${list.length} files:\n${list.slice(0, 3000).map((e) => `${e.path}\t${e.length}`).join('\n')}${list.length > 3000 ? `\n… and ${list.length - 3000} more` : ''}`
      },
    },
    {
      name: 'rpa_extract',
      description: 'Unpacks a Ren’Py archive (.rpa) into the work folder, to read its scripts (.rpy) and look at its pictures. Use filter to take only some files (e.g. ".rpy" or "images/"). A mod for a Ren’Py game is usually loose files in game/ (new .rpy scripts, pictures): put those in this mod, not a new archive.',
      inputSchema: { type: 'object', properties: { mod: where, path: { type: 'string' }, filter: { type: 'string' } }, required: ['path'] },
      async run(a) {
        const f = fileIn(a.mod, a.path)
        const out = unpackTarget(f.replace(/\.rpa$/i, '.pak'))
        extractRpa(f, out, typeof a.filter === 'string' && a.filter ? a.filter.slice(0, 200) : undefined)
        return listing(out)
      },
    },
    {
      // Claude Code's --permission-prompt-tool: its questions before editing or running something.
      name: 'approve',
      description: 'Asks the user in Himo whether a tool may run. Only Claude Code calls this.',
      inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
      async run(a) {
        const input = (a.input ?? {}) as Record<string, unknown>
        // The user approves what they see: a command or file too long to show in full isn't asked about.
        if (JSON.stringify(input).length > MAX_APPROVAL) {
          p.items.push(item('note', { text: `Didn’t allow a ${toolName(String(a.tool_name))} too long to show in full here.`, tone: 'error' }))
          publish(p)
          return JSON.stringify({ behavior: 'deny', message: 'Too long for the user to read and approve. Make smaller changes, one at a time.' })
        }
        if (l.stopped) return JSON.stringify({ behavior: 'deny', message: 'The user stopped this.' })
        const ask = item('approval', { tool: toolName(String(a.tool_name)), detail: approvalDetail(String(a.tool_name), input, folderOf(p.gameId).modDir(p.modKey)), status: 'waiting' })
        p.items.push(ask)
        publish(p)
        const allow = await new Promise<boolean>((resolveIt) => l.approvals.set(ask.id, resolveIt))
        l.approvals.delete(ask.id)
        ask.status = allow ? 'allowed' : 'denied'
        publish(p)
        return JSON.stringify(allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user said no. Ask them what they’d like instead.' })
      },
    },
  ]
}

/** A path as the user thinks of it: relative to the mod's folder when it's in it. */
function shortPath(modDir: string, f: unknown): string {
  const s = String(f ?? '')
  let real = modDir
  try { real = realpathSync(modDir) } catch { /* as given */ }
  for (const base of [modDir, real]) {
    const r = relative(base, s)
    if (r && !r.startsWith('..') && !resolve(r).startsWith('..') && !/^[a-z]:/i.test(r) && !r.startsWith(sep)) return r.split(sep).join('/')
  }
  return s
}

const MAX_APPROVAL = 40_000
const MAX_LISTING = 60_000

/** What the user is asked to allow, in full (never cut short: what's approved is all of it). */
function approvalDetail(tool: string, input: Record<string, unknown>, modDir: string): string {
  const rel = (f: unknown): string => shortPath(modDir, f)
  // Options that change what it does (replace_all, run_in_background…) are part of what's approved.
  const more = (...shown: string[]): string => {
    const rest = Object.entries(input).filter(([k, v]) => !shown.includes(k) && v !== undefined && v !== false)
    return rest.length ? `\n\n${rest.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}` : ''
  }
  if (tool === 'Bash') return `${String(input.command ?? '')}${more('command', 'description')}`
  if (tool === 'Write') return `${rel(input.file_path)}${more('file_path', 'content')}\n\n${String(input.content ?? '')}`
  if (tool === 'Edit') return `${rel(input.file_path)}${more('file_path', 'old_string', 'new_string')}\n\n- ${String(input.old_string ?? '')}\n+ ${String(input.new_string ?? '')}`
  return JSON.stringify(input, null, 2)
}

function readPart(file: string, offset: number, length: number): Buffer {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = readSync(fd, buf, 0, length, offset)
    return buf.subarray(0, n)
  } finally { closeSync(fd) }
}

/** A path inside a folder: never outside it, also through links. */
export function inside(root: string, rel: string): string {
  const target = resolve(root, rel.replace(/^[/\\]+/, ''))
  const realRoot = realpathSync(root)
  let real = target
  try { real = realpathSync(target) } catch { /* doesn't exist yet */ }
  const ok = (r: string, base: string): boolean => r === base || r.startsWith(base.endsWith(sep) ? base : base + sep)
  if (!ok(target, resolve(root)) || (existsSync(target) && !ok(real, realRoot))) throw new Error('That path is outside the folder.')
  return target
}
