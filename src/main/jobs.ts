// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, renameSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { basename, dirname, join, relative, sep } from 'node:path'
import { LOADER_NAMES, SOURCE_NAMES, type InstalledMod, type InstallerChoices, type Job, type Loader, type ModInstaller, type RemoteSource, type Requirement, type SourceId } from '@shared/types'
import { installerLeft } from './bethesda/setup'
import { fileVersion, madeFor } from './bethesda/versions'
import { LOADER_RELEASES, ue4ssFolder } from './loaders'
import { devEnv, readJson, sourceOn, writeJson } from './store'
import { friendlyError } from './errors'
import { removeTree } from './files'
import { extract, isArchive, isLaterPart } from './archive'
import { download, DownloadError, hashFile, resolveHost, safeFileName } from './download/downloader'
import { addMod, bethesdaHere, envFor, folderOf, localGame, modEdited, redeploy, serial, toGame } from './games'
import { deploy } from './mods/deploy'
import { decide, findInstaller, lay, optionImage, recall, type Env, type Given, type Installer } from './mods/fomod'
import { pakDocs, resolveCaseInsensitive, strayDocs } from './mods/layout'
import { addApp, BOOTSTRAPPER, LIBRARIES, librariesMissing, reloadedDirs, reloadedHome, reloadedIn, runtimeHere, runtimeNeeded, settingsFile, starter, startsWithGame } from './mods/reloaded'
import { byHand, InstallerError, openInstallers, patchLike } from './mods/patchInstaller'
import { ofPage, othersOf, replacedBy } from './mods/same'
import { newKey } from './mods/staging'
import { othersOff, versionsIn } from './mods/variants'
import { runInstaller, snapshot } from './installer'
import { gamebanana } from './sources/gamebanana'
import { nexus } from './sources/nexus'
import { shiori } from './sources/shiori'
import { thunderstore } from './sources/thunderstore'
import { resolveLink } from './sources/link'
import { NeedsBrowser, type Download, type ModSource, type ResolvedInstall } from './sources/types'

export const SOURCES: Record<RemoteSource, ModSource> = { nexus, gamebanana, thunderstore, shiori }

interface Running { job: Job; abort: AbortController; done?: Promise<boolean>; what?: string }

const running = new Map<string, Running>()
/** Jobs waiting for the user to click something in the browser, by what they're waiting for. */
const waiting = new Map<string, { id: string; resume: (extra: Record<string, string>) => void }>()

/** Mods whose own installer waits for choices, by job. */
interface Choosing { mod: string; gameId: string; plan: Installer; env: Env; given: Given; done: (given: Given) => void }
const choosing = new Map<string, Choosing>()

let publish: (jobs: Job[]) => void = () => {}
let openUrl: (url: string) => void = () => {}
export function onJobs(fn: (jobs: Job[]) => void, open: (url: string) => void): void { publish = fn; openUrl = open }

export function jobs(): Job[] {
  return [...running.values()].map((r) => r.job).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

let lastPublish = 0
function update(job: Job, patch: Partial<Job>, force = true): void {
  Object.assign(job, patch)
  // Downloads report often; the window needs ten updates a second at most.
  const now = Date.now()
  if (!force && now - lastPublish < 100) return
  lastPublish = now
  publish(jobs())
}

/** Stops a job; a finished one is just taken off the list. Either way it goes from the list. */
export function cancel(id: string): void {
  const r = running.get(id)
  if (!r) return
  if (!['done', 'failed', 'cancelled'].includes(r.job.status)) {
    r.abort.abort()
    for (const [key, w] of waiting) if (w.id === id) waiting.delete(key)
  }
  running.delete(id)
  publish(jobs())
}

/** Finished jobs stay listed for a while so the user sees what happened. */
function finish(r: Running, patch: Partial<Job>): void {
  if (!running.has(r.job.id)) return // dismissed already
  update(r.job, { message: undefined, ...patch })
  setTimeout(() => { running.delete(r.job.id); publish(jobs()) }, patch.status === 'done' ? 8000 : 60_000)
}

/** Starts installing a mod from a source. Returns the job's id at once. */
export function installMod(gameId: string, source: RemoteSource, modId: string, fileId?: string, extra: Record<string, string> = {}, dependency = false): string {
  return trackedInstall(gameId, source, modId, fileId, extra, dependency).id
}

/** Like installMod, with a promise that settles when the job ends (true when it installed). */
export function trackedInstall(gameId: string, source: RemoteSource, modId: string, fileId?: string, extra: Record<string, string> = {}, dependency = false): { id: string; done: Promise<boolean> } {
  // The same file asked for again while it's installing (a double click): that install it is.
  // Another file of the same mod is an install of its own.
  const what = `${gameId}|${source}|${modId}|${fileId ?? ''}|${extra.replace ?? ''}|${extra.variant ?? ''}`
  const same = already(what)
  if (same) return same
  const r = start(gameId, `Installing ${modId}`, extra.agent === '1')
  r.what = what
  // Its name, once the site says (the job starts before Himo knows it).
  void SOURCES[source].detail(toGame(gameId), modId).then((d) => { if (d.name && r.job.title === `Installing ${modId}`) update(r.job, { title: d.name }) }).catch(() => {})
  const done = (async () => {
    try {
      await installInner(r, gameId, source, modId, fileId, extra, dependency)
      finish(r, { status: 'done' })
      return true
    } catch (e) {
      finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
      return false
    }
  })()
  r.done = done
  return { id: r.job.id, done }
}

/** The job already doing `what`, if one is. */
function already(what: string): { id: string; done: Promise<boolean> } | undefined {
  const r = [...running.values()].find((x) => x.what === what && x.done && !['done', 'failed', 'cancelled'].includes(x.job.status))
  return r && { id: r.job.id, done: r.done! }
}

function start(gameId: string, title: string, byAgent = false): Running {
  const job: Job = { id: randomUUID(), gameId, title, status: 'queued', written: 0, total: 0, startedAt: new Date().toISOString(), byAgent: byAgent || undefined }
  const r = { job, abort: new AbortController() }
  running.set(job.id, r)
  publish(jobs())
  return r
}

const needing = new Map<string, Promise<void>>()

async function installInner(r: Running, gameId: string, source: RemoteSource, modId: string, fileId: string | undefined, extra: Record<string, string>, dependency: boolean, seen = new Set<string>()): Promise<void> {
  // Packages that need each other (A needs B, B needs A): each installs once.
  seen.add(`${source}|${modId.toLowerCase()}`)
  const game = toGame(gameId)
  const adapter = SOURCES[source]
  if (!sourceOn(source)) throw new Error(`${SOURCE_NAMES[source]} is turned off. Turn it on in Settings → Mod sites to install from it.`)
  if (source === 'nexus' && !fileId) {
    const fits = await forThisVersion(gameId, modId)
    if (fits) { fileId = fits; extra = { ...extra, replace: extra.replace ?? ofPage(folderOf(gameId).load().mods, 'nexus', modId)[0]?.key ?? '' } }
  }
  let resolved: ResolvedInstall
  try {
    resolved = await adapter.resolve(game, modId, fileId, extra)
  } catch (e) {
    if (!(e instanceof NeedsBrowser)) throw e
    openUrl(e.url)
    if (!e.waitKey) throw new Error(e.message)
    update(r.job, { status: 'waiting', message: e.message })
    const more = await new Promise<Record<string, string>>((resume, fail) => {
      waiting.set(e.waitKey, { id: r.job.id, resume })
      r.abort.signal.addEventListener('abort', () => fail(new Error('Cancelled')))
    })
    update(r.job, { status: 'queued', message: undefined })
    resolved = await adapter.resolve(game, modId, fileId, { ...extra, ...more })
  }
  update(r.job, { title: resolved.name })

  // Thunderstore dependencies first, unless a version of each is already installed.
  const needs = async (): Promise<void> => {
    for (const dep of resolved.dependencies ?? []) {
      const have = ofPage(folderOf(gameId).load().mods, source, dep.modId).length > 0
      if (have || seen.has(`${source}|${dep.modId.toLowerCase()}`)) continue
      await installInner({ job: r.job, abort: r.abort }, gameId, source, dep.modId, undefined, extra.agent ? { agent: extra.agent } : {}, true, seen)
      update(r.job, { title: resolved.name })
    }
  }
  // One mod's dependencies at a time in each game: two mods that need the same one install it once.
  // (Ones a dependency needs are part of the same turn.)
  if (dependency) await needs()
  else if (resolved.dependencies?.length) {
    const next = (needing.get(gameId) ?? Promise.resolve()).catch(() => {}).then(() => { r.abort.signal.throwIfAborted(); return needs() })
    needing.set(gameId, next)
    await next
  }

  // What it takes the place of: the one being updated (or named by the user), the same file, or an
  // older version of it. Other files of the same mod stay.
  const mods = folderOf(gameId).load().mods
  const named = extra.replace ? mods.find((m) => m.key === extra.replace) : undefined
  if (extra.replace && !named) throw new Error('The mod this was to replace isn’t installed any more, so nothing was changed.')
  const existing = named ?? replacedBy(mods, { source, sourceId: resolved.sourceId, fileId: resolved.fileId }, resolved.older)
  await stageDownloads(r, gameId, source, resolved, existing?.key, dependency && !existing ? true : existing?.dependency, undefined, undefined, extra)
}

/** For a game's script extender and Address Library, the file made for the game's version (their main
 *  one is for the newest game). Undefined for any other mod, or when Himo can't tell the version. */
async function forThisVersion(gameId: string, modId: string): Promise<string | undefined> {
  const game = bethesdaHere(gameId)
  if (!game || (modId !== game.extenderMod && modId !== game.library?.mod)) return undefined
  const version = fileVersion(resolveCaseInsensitive(localGame(gameId).installPath, game.exe))
  if (!version) return undefined
  const files = (await nexus.detail(toGame(gameId), modId)).files
  const fits = madeFor(files, version)
  if (fits) return fits.id
  // An All in One has every version up to its own; an extender is for one only.
  if (modId === game.library?.mod) return undefined
  const says = files.some((f) => /\d+\.\d+\.\d+/.test(f.description ?? ''))
  if (says) throw new Error(`There’s no ${game.extender!.name} for version ${version.split('.').slice(0, 3).join('.')} of the game on its page yet. After a game update it can take some days.`)
  return undefined
}

/** Installs what a Bethesda game's setup lacks, in the version made for this game. */
export function installSetup(gameId: string, what: 'extender' | 'address-library', agent = false): { id: string; done: Promise<boolean> } {
  const game = bethesdaHere(gameId)
  const id = what === 'extender' ? game?.extenderMod : game?.library?.mod
  if (!id) throw new Error('Himo can’t install that for this game.')
  return trackedInstall(gameId, 'nexus', id, undefined, agent ? { agent: '1' } : {})
}

// Mods' own installers (FOMOD): see mods/fomod.ts.

/**
 * What a mod's installer puts in, chosen: as before when it's an update that asks nothing new, by
 * its author's defaults when there's nothing to choose, else by the user (or the agent that asked for it).
 */
async function choose(r: Running, gameId: string, name: string, plan: Installer, replacing: string | undefined, extra: Record<string, string>): Promise<ReturnType<typeof decide>> {
  const env = envFor(gameId, replacing)
  let saved = folderOf(gameId).load().mods.find((m) => m.key === replacing)?.choices
  if (extra.choices) { try { saved = JSON.parse(extra.choices) as InstallerChoices } catch { /* asked instead */ } }
  const before = saved ? recall(plan, env, saved) : undefined
  const now = decide(plan, env, before?.given ?? {})
  if (!now.asks || (before?.whole && extra.reconfigure !== '1')) return now
  const given = await new Promise<Given>((done, fail) => {
    choosing.set(r.job.id, { mod: name, gameId, plan, env, given: before?.given ?? {}, done })
    r.abort.signal.addEventListener('abort', () => fail(new Error('Cancelled')))
    update(r.job, { status: 'choosing', message: 'Choose what to install', written: 0, total: 0 })
  }).finally(() => choosing.delete(r.job.id))
  update(r.job, { status: 'installing', message: undefined })
  return decide(plan, env, given)
}

/** Only ids the installer could have: they come from the window, or an agent. */
const cleanGiven = (g: unknown): Given => Object.fromEntries(Object.entries((g ?? {}) as Record<string, unknown>).slice(0, 5000).flatMap(([k, v]) => (Array.isArray(v) ? [[k, v.map(String).slice(0, 2000)]] : [])))

export function modInstaller(jobId: string, given?: Given): ModInstaller | null {
  const c = choosing.get(jobId)
  if (!c) return null
  if (given) c.given = cleanGiven(given)
  const { steps, problems } = decide(c.plan, c.env, c.given)
  return { jobId, gameId: c.gameId, mod: c.mod, steps, problems }
}

export function answerInstaller(jobId: string, given: Given): void {
  const c = choosing.get(jobId)
  if (!c) throw new Error('That mod isn’t waiting for choices any more.')
  const clean = cleanGiven(given)
  const { problems } = decide(c.plan, c.env, clean)
  if (problems.length) throw new Error(problems[0])
  c.done(clean)
}

export function installerImage(jobId: string, optionId: string): string | null {
  const c = choosing.get(jobId)
  const path = c && optionImage(c.plan, optionId)
  const type = path && { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', bmp: 'bmp' }[path.split('.').pop()!.toLowerCase()]
  if (!path || !type || statSync(path).size > 30 * 1024 * 1024) return null
  return `data:image/${type};base64,${readFileSync(path).toString('base64')}`
}

/** Runs an installed mod's installer again: from its own folder when Himo put that in without running it, else from a new download. */
export function chooseAgain(gameId: string, key: string, agent = false): { id: string; done: Promise<boolean> } {
  const folder = folderOf(gameId)
  const mods = folder.load().mods
  const mod = mods.find((m) => m.key === key)
  if (!mod) throw new Error('That mod isn’t installed.')
  const extra = { replace: key, reconfigure: '1', ...(agent ? { agent: '1' } : {}) }
  const left = installerLeft(folder.files(key))
  if (left) {
    const what = `${gameId}|again|${key}`
    const same = already(what)
    if (same) return same
    const r = start(gameId, mod.name, agent)
    r.what = what
    const from = join(folder.modDir(key), ...left.split('/').slice(0, -2))
    const done = (async () => {
      try {
        const { source, sourceId, fileId, part, file, name, modName, fileName, version, author, url, requires } = mod
        await stageDownloads(r, gameId, source, { sourceId, fileId, part, file, name, modName, fileName, version, author, url, requirements: requires, downloads: [], hints: {} }, key, mod.dependency, undefined, undefined, extra, from)
        finish(r, { status: 'done' })
        return true
      } catch (e) {
        finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
        return false
      }
    })()
    r.done = done
    return { id: r.job.id, done }
  }
  if (!mod.choices) throw new Error('This mod had nothing to choose when it was installed.')
  if (mod.source === 'link') return trackedLink(gameId, mod.sourceId, extra)
  if (mod.source === 'local' || mod.source === 'fork') throw new Error('Himo doesn’t have this mod’s file any more. Install it from the file again to choose differently.')
  return trackedInstall(gameId, mod.source, mod.sourceId, mod.fileId, { ...extra, ...(mod.part ? { part: mod.part } : {}) })
}

/** Where a download is kept until it's whole, so trying again carries on from there: named after what
 *  it is (shortened: a link can be longer than a file name may be), and never one another job is writing. */
const writing = new Set<string>()
function partialFile(dir: string, what: string): string {
  const name = what.replace(/[^\w.-]/g, '_')
  const short = name.length > 100 ? `${name.slice(0, 60)}-${createHash('sha256').update(what).digest('hex').slice(0, 16)}` : name
  let file = join(dir, `${short}.part`)
  for (let i = 2; writing.has(file); i++) file = join(dir, `${short}-${i}.part`)
  writing.add(file)
  return file
}

/** Downloads `resolved`'s files, unpacks them and adds the mod. */
async function stageDownloads(r: Running, gameId: string, source: SourceId, resolved: ResolvedInstall, replacing: string | undefined, dependency: boolean | undefined, localFiles?: string[], loader?: Loader, extra: Record<string, string> = {}, from?: string): Promise<void> {
  const { variant } = extra
  const folder = folderOf(gameId)
  const game = toGame(gameId)
  const work = join(folder.root, `.work-${randomUUID().slice(0, 8)}`)
  const parts = join(work, 'parts')
  const unpacked = join(work, 'unpacked')
  mkdirSync(parts, { recursive: true })
  mkdirSync(unpacked, { recursive: true })
  const partials: string[] = []
  try {
    const got: string[] = []
    if (localFiles) {
      for (const f of localFiles) { const to = join(parts, basename(f)); copyFileSync(f, to); got.push(to) }
    } else {
      const totals = resolved.downloads.map((d) => d.size ?? 0)
      for (const [n, d] of resolved.downloads.entries()) {
        const before = totals.slice(0, n).reduce((a, b) => a + b, 0)
        const all = totals.reduce((a, b) => a + b, 0)
        const partial = partialFile(folder.downloadsDir, `${source}-${resolved.sourceId}-${resolved.fileId ?? 'x'}-${n}`)
        partials.push(partial)
        const speed = speedometer()
        const result = await fetchWithMirrors(d, partial, (w, t) => update(r.job, { status: 'downloading', written: before + w, total: all || t, speed: speed(w) }, false), r.abort.signal)
        update(r.job, { status: 'downloading', message: 'Checking the download', speed: undefined })
        if (d.sha256 && (await hashFile(result.file, 'sha256')) !== d.sha256.toLowerCase()) { unlinkSync(result.file); throw new Error(`${result.name} didn't match its checksum, so it wasn't installed.`) }
        if (d.md5 && (await hashFile(result.file, 'md5')) !== d.md5.toLowerCase()) { unlinkSync(result.file); throw new Error(`${result.name} didn't match its checksum, so it wasn't installed.`) }
        const named = join(parts, safeFileName(d.name) ?? result.name)
        renameSync(result.file, named)
        got.push(named)
        if (!resolved.name) resolved = { ...resolved, name: basename(named).replace(/\.(zip|7z|rar)(\.\d+)?$/i, '') }
      }
    }

    update(r.job, { status: 'extracting', message: undefined, written: 0, total: 1 })
    const key = newKey()
    let files: number
    let choices: InstallerChoices | undefined

    let run: string | undefined
    let asInGame: string | undefined
    for (const path of got.filter((p) => !isLaterPart(basename(p)))) {
      if (isArchive(basename(path))) await extract(path, unpacked, (f) => update(r.job, { written: f, total: 1 }, false), r.abort.signal)
      else renameSync(path, join(unpacked, basename(path))) // A loose .esp, .pak, .dll or .rpa.
    }
    if (from) cpSync(from, unpacked, { recursive: true })
    update(r.job, { status: 'installing' })
    if (patchLike(source, game)) {
      try {
        asInGame = await openInstallers(unpacked, filesUnder(unpacked), folder.install, work, !!(resolved.installer || resolved.patcher), r.abort.signal)
      } catch (e) {
        if (!(e instanceof InstallerError)) throw e
        // Only a download that is the installer, and only when the user said yes to it in the patch's
        // page: not from a restore, an update of everything, or a link.
        const exe = resolved.installer && process.platform === 'win32' ? got.map((p) => join(unpacked, basename(p))).find((p) => /\.exe$/i.test(p) && existsSync(p)) : undefined
        if (exe && extra.runProgram !== '1') throw new Error(`${resolved.name} has to run its own installer. Install it from its page in Himo, where you can see what it runs and say yes.`)
        if (!exe) throw new Error(byHand(e, folder.install, resolved.url))
        run = exe
      }
    }
    if (run) files = await runWindowsInstaller(r, gameId, [run], key, replacing)
    else {
      const { modRoot } = game.profile
      // The Shiori list's own word on where a patch goes comes first.
      const exact = !!asInGame && !resolved.hints.into && !resolved.hints.strip
      const hints = { ...resolved.hints, exact, source, modName: resolved.modName ?? resolved.name }
      const old = replacing ?? replacedBy(folder.load().mods, { source, sourceId: resolved.sourceId, fileId: resolved.fileId }, resolved.older)?.key
      const plan = loader || source === 'thunderstore' || source === 'shiori' ? null : findInstaller(unpacked, modRoot?.toLowerCase() === 'data')
      if (plan) {
        const out = await choose(r, gameId, resolved.modName ?? resolved.name, plan, replacing, extra)
        if (out.problems.length && !out.asks) throw new Error(out.problems[0])
        r.abort.signal.throwIfAborted()
        if (out.choices.length) choices = out.choices
        // Without a mod folder (Data), the chosen files find their place as any mod's do.
        if (modRoot) files = folder.stageWith((target) => lay(plan, out.files, target, modRoot), key).files
        else {
          const chosen = join(work, 'chosen')
          lay(plan, out.files, chosen, '')
          files = folder.stage(chosen, game.profile, hints, key, old).files
        }
      } else files = folder.stage(exact ? asInGame! : unpacked, game.profile, hints, key, old).files
    }
    // A readme beside .pak files stays in the mod's own folder: the game has no use for it. With one
    // of the mod's versions chosen, the others stay out as well.
    // Nor of the readme and licences beside any other mod's files.
    let off = pakDocs(folder.files(key))
    if (!off.length && !loader && !run) off = strayDocs(folder.files(key))
    if (variant) {
      try { off = [...new Set([...off, ...othersOff(folder.files(key), variant, versionsIn(folder.files(key)))])] } catch (e) { folder.removeMod(key); throw e }
    }

    const mod: InstalledMod = {
      key,
      source,
      sourceId: resolved.sourceId,
      fileId: resolved.fileId,
      part: resolved.part,
      file: resolved.file,
      name: resolved.name,
      modName: resolved.modName,
      fileName: resolved.fileName,
      version: resolved.version,
      author: resolved.author,
      url: resolved.url,
      enabled: extra.off !== '1',
      priority: 0,
      installedAt: new Date().toISOString(),
      files,
      dependency: dependency || undefined,
      requires: resolved.requirements?.length ? resolved.requirements.map(({ status: _s, ...r }) => r) : undefined,
      loader,
      off: off.length ? off : undefined,
      choices,
    }
    update(r.job, { status: 'installing', message: 'Deploying' })
    await addMod(gameId, mod, replacing, resolved.older, (old) => {
      r.job.modKey = key
      r.job.placed = [...(r.job.placed ?? []), { key, replaced: old?.key }]
      r.job.replaced = old && { key: old.key, name: old.modName ?? old.name, fileId: old.fileId, fileName: old.fileName, version: old.version }
    })
    if (mod.enabled && !(resolved.sourceId in OF_RELOADED) && reloadedDirs(folder.files(key)).length) await addLibraries(r, gameId)
  } finally {
    for (const p of partials) writing.delete(p)
    // What's left of it goes at the next start, if it can't now: the mod is in (or its own error matters more).
    try { removeTree(work) } catch (e) { console.warn('Work folder:', (e as Error).message) }
  }
}

const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/'))

/** The releases of Reloaded-II's libraries, by what they're installed as. */
const OF_RELOADED: Record<string, string> = Object.fromEntries(Object.entries(LIBRARIES).map(([id, l]) => [`https://github.com/${l.repo}/releases/tag/${l.tag}`, id]))

/** Installs the libraries a game's Reloaded-II mods need and don't have, as part of a job. What can't be is
 *  said on the mod that needs it, so it never fails the install. */
async function addLibraries(r: Running, gameId: string): Promise<void> {
  const next = (needing.get(gameId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const { title, modKey, replaced } = r.job
    const tried = new Set<string>()
    try {
      // A library can need another.
      for (let id: string | undefined; (id = librariesMissing(folderOf(gameId), folderOf(gameId).load()).find((x) => !tried.has(x)));) {
        tried.add(id)
        const l = LIBRARIES[id]!
        r.abort.signal.throwIfAborted()
        update(r.job, { title: l.name })
        const url = `https://github.com/${l.repo}`
        await stageDownloads(r, gameId, 'link', { sourceId: `${url}/releases/tag/${l.tag}`, name: l.name, version: l.version, author: l.repo.split('/')[0], url, downloads: [{ host: 'direct', url: `${url}/releases/download/${l.tag}/${l.asset}`, name: l.asset, sha256: l.sha256 }], hints: {} }, undefined, true)
      }
    } catch (e) { console.warn('Reloaded-II libraries:', (e as Error).message) } finally {
      Object.assign(r.job, { modKey, replaced })
      update(r.job, { title })
    }
  })
  needing.set(gameId, next)
  await next
}

const run = (file: string, args: string[]): Promise<number> => new Promise((done, fail) => {
  execFile(file, args, { windowsHide: true }, (e) => { if (e && typeof e.code !== 'number') fail(e); else done(e ? (e.code as unknown as number) : 0) })
})

/** Microsoft's .NET Desktop Runtime, from Microsoft: its installer asks for an administrator's yes itself. */
async function installRuntime(r: Running, major: number, work: string): Promise<void> {
  update(r.job, { status: 'downloading', message: undefined, title: `.NET ${major} Desktop Runtime` })
  const res = await fetch(`https://builds.dotnet.microsoft.com/dotnet/release-metadata/${major}.0/releases.json`, { signal: AbortSignal.any([r.abort.signal, AbortSignal.timeout(60_000)]) })
  if (!res.ok) throw new Error(`Microsoft’s list of .NET versions couldn’t be fetched (${res.status}). Try again later.`)
  const { releases } = (await res.json()) as { releases: Array<{ windowsdesktop?: { files?: Array<{ name: string; url: string; hash: string }> } }> }
  const file = releases.flatMap((x) => x.windowsdesktop?.files ?? []).find((f) => f.name === 'windowsdesktop-runtime-win-x64.exe')
  if (!file || !/^https:\/\/([\w-]+\.)*(microsoft\.com|visualstudio\.com)\//i.test(file.url)) throw new Error(`Microsoft has no .NET ${major} Desktop Runtime to download.`)
  const got = await download('direct', file.url, join(work, 'dotnet.part'), (w, t) => update(r.job, { status: 'downloading', written: w, total: t }, false), r.abort.signal)
  if ((await hashFile(got.file, 'sha512')) !== file.hash.toLowerCase()) throw new Error('The .NET Desktop Runtime didn’t match its checksum, so it wasn’t installed.')
  const exe = join(work, 'windowsdesktop-runtime-win-x64.exe')
  renameSync(got.file, exe)
  update(r.job, { status: 'installing', message: 'Windows asks whether .NET may be installed: say yes there' })
  const code = await run(exe, ['/install', '/passive', '/norestart'])
  if (!runtimeHere(major)) throw new Error([1602, 1223].includes(code) ? `Reloaded-II needs Microsoft’s .NET ${major} Desktop Runtime, and its installation was cancelled.` : `Microsoft’s .NET ${major} Desktop Runtime didn’t install (${code}). Install it from dotnet.microsoft.com, then try again.`)
}

/** Installs Reloaded-II, if it isn't here, and has it start with the game. */
export function trackedReloaded(gameId: string): { id: string; done: Promise<boolean> } {
  const what = `reloaded|${gameId}`
  const same = already(what)
  if (same) return same
  const r = start(gameId, 'Installing Reloaded-II')
  r.what = what
  const done = (async () => {
    const folder = folderOf(gameId)
    const work = join(folder.root, `.work-${randomUUID().slice(0, 8)}`)
    try {
      const file = settingsFile()
      if (!file || (process.platform !== 'win32' && !devEnv('HIMO_STEAM_ROOT'))) throw new Error('Himo can only set up Reloaded-II on Windows. Its own site says how to use it elsewhere: reloaded-project.github.io/Reloaded-II')
      mkdirSync(work, { recursive: true })
      let home = reloadedHome()
      // The runtime first: with a no to it, nothing is left half done.
      const needs = home ? runtimeNeeded(home) : { major: 9, here: runtimeHere(9) }
      if (!needs.here) await installRuntime(r, needs.major, work)
      update(r.job, { title: LOADER_NAMES.reloaded, message: undefined })
      if (!home) {
        await placeReloaded(r, join(dirname(folder.root), 'Reloaded-II'), file, work)
        home = reloadedHome()
        if (!home) throw new Error('Reloaded-II didn’t install as it should. Try again.')
      }
      update(r.job, { status: 'installing', message: undefined })
      const mods = folder.load().mods
      const app = addApp(home, folder.install, toGame(gameId).name, mods.flatMap((m) => reloadedIn(folder.modDir(m.key), folder.files(m.key))).flatMap((m) => m.apps))
      const at = app && !startsWithGame(app.exe) ? starter(app.exe) : null
      if (app && at) {
        const unpacked = join(work, 'starter')
        const beside = join(unpacked, dirname(app.exe).slice(folder.install.length).replace(/^[\\/]+/, ''))
        mkdirSync(join(beside, at.asiDir), { recursive: true })
        copyFileSync(join(home.dir, 'Loader', at.bits === 64 ? 'X64' : 'X86', 'Bootstrapper', 'Reloaded.Mod.Loader.Bootstrapper.dll'), join(beside, at.asiDir, BOOTSTRAPPER))
        if (at.loader) {
          const asi = join(work, 'asi')
          mkdirSync(asi)
          await extract(join(home.dir, 'Loader', 'Asi', 'UltimateAsiLoader.7z'), asi, () => {}, r.abort.signal)
          copyFileSync(join(asi, `ASILoader${at.bits}.dll`), join(beside, at.loader))
        }
        const key = newKey()
        const { files } = folder.stageWith((target) => { cpSync(unpacked, target, { recursive: true }); return at.loader ? 2 : 1 }, key)
        const rel = LOADER_RELEASES.reloaded
        await addMod(gameId, { key, source: 'link', sourceId: `${rel.url}/releases/tag/${rel.tag}`, name: 'Reloaded-II (starts with the game)', version: rel.tag, author: 'Reloaded-Project', url: rel.url, enabled: true, priority: 0, installedAt: new Date().toISOString(), files, loader: 'reloaded' }, mods.find((m) => m.loader === 'reloaded')?.key)
        // Started by the game, its own launcher mustn't start it a second time.
        writeJson(app.file, { ...readJson(app.file, app.config), DontInject: true })
      }
      await addLibraries(r, gameId)
      await redeploy(gameId)
      finish(r, { status: 'done' })
      return true
    } catch (e) {
      finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
      return false
    } finally { try { removeTree(work) } catch { /* the next start */ } }
  })()
  r.done = done
  return { id: r.job.id, done }
}

/** Reloaded-II's own files, in a folder of its own, with the settings its launcher would write. */
async function placeReloaded(r: Running, dir: string, settings: string, work: string): Promise<void> {
  if (!existsSync(join(dir, 'Reloaded-II.exe'))) {
    if (existsSync(dir) && readdirSync(dir).length) throw new Error(`There’s a folder at ${dir} that isn’t Reloaded-II’s. Move it, then try again.`)
    const rel = LOADER_RELEASES.reloaded
    const got = await download('direct', `${rel.url}/releases/download/${rel.tag}/${rel.asset}`, join(work, 'reloaded.part'), (w, t) => update(r.job, { status: 'downloading', written: w, total: t }, false), r.abort.signal)
    if ((await hashFile(got.file)) !== rel.sha256) throw new Error('Reloaded-II didn’t match its checksum, so it wasn’t installed.')
    const zip = join(work, rel.asset)
    renameSync(got.file, zip)
    update(r.job, { status: 'extracting', written: 0, total: 1 })
    const unpacked = join(work, 'reloaded')
    mkdirSync(unpacked)
    await extract(zip, unpacked, (f) => update(r.job, { written: f, total: 1 }, false), r.abort.signal)
    if (existsSync(dir)) rmdirSync(dir)
    renameSync(unpacked, dir)
  }
  const at = (...p: string[]): string => join(dir, ...p)
  for (const d of [at('Apps'), at('Mods'), at('Plugins'), at('User', 'Mods'), at('User', 'Misc')]) mkdirSync(d, { recursive: true })
  const loader = (bits: string): { l: string; b: string } => ({ l: at('Loader', bits, 'Reloaded.Mod.Loader.dll'), b: at('Loader', bits, 'Bootstrapper', 'Reloaded.Mod.Loader.Bootstrapper.dll') })
  writeJson(settings, {
    ...readJson(settings, {}),
    LoaderPath32: loader('X86').l, LoaderPath64: loader('X64').l, LauncherPath: at('Reloaded-II.exe'), Bootstrapper32Path: loader('X86').b, Bootstrapper64Path: loader('X64').b,
    ApplicationConfigDirectory: at('Apps'), ModConfigDirectory: at('Mods'), ModUserConfigDirectory: at('User', 'Mods'), MiscConfigDirectory: at('User', 'Misc'), PluginConfigDirectory: at('Plugins'),
    EnabledPlugins: [], LanguageFile: 'en-GB.xaml', ThemeFile: 'Default.xaml', FirstLaunch: false, ShowConsole: false,
  })
}

/** Bytes a second over the last few seconds of a download, given how much of it there is so far. */
function speedometer(): (written: number) => number | undefined {
  const seen: Array<{ at: number; written: number }> = []
  return (written) => {
    const at = Date.now()
    if (!seen.length || at - seen.at(-1)!.at >= 250) seen.push({ at, written })
    while (seen.length > 2 && at - seen[0]!.at > 5000) seen.shift()
    const first = seen[0]!
    return at - first.at >= 500 ? Math.max(0, Math.round(((written - first.written) / (at - first.at)) * 1000)) : undefined
  }
}

async function fetchWithMirrors(d: Download, partial: string, progress: (w: number, t: number) => void, signal: AbortSignal) {
  let last: Error = new DownloadError("This file can't be downloaded here.")
  for (const s of [{ host: d.host, url: d.url }, ...(d.mirrors ?? [])]) {
    const host = resolveHost(s.host, s.url)
    if (host === 'page') continue
    try {
      return await download(host, s.url, partial, progress, signal, d.headers)
    } catch (e) {
      if (signal.aborted) throw e
      last = e as Error
      if (existsSync(partial)) unlinkSync(partial) // A mirror is a different file; don't resume into it.
    }
  }
  throw last
}

/**
 * Shiori's Windows patch installers write into the game themselves. Himo snapshots the folder,
 * runs the installer, and moves every file it added into the new mod's folder, so the patch is
 * managed (and removed) like any other. Files it changed in place can only be put back by
 * Steam's Verify Integrity.
 *
 * Installing one again (an update): the copy Himo has is taken out of the game first. Its files
 * would otherwise be there already, so none would look added, and the installer would write into
 * Himo's own copies through the hardlinks. If it fails, that copy goes back in.
 */
async function runWindowsInstaller(r: Running, gameId: string, got: string[], key: string, replacing?: string): Promise<number> {
  const folder = folderOf(gameId)
  const exe = got.find((p) => p.toLowerCase().endsWith('.exe'))
  if (!exe) throw new Error('The installer is missing from the download.')
  update(r.job, { status: 'installing', message: `Running ${basename(exe)}` })
  // In the game's queue: a deploy meanwhile would look like files the installer added.
  return serial(gameId, async () => {
    const state = folder.load()
    const old = state.mods.find((m) => m.key === replacing)
    const inGame = !!old?.enabled && !!state.deployment?.files.some((f) => f.mod === old.key)
    const turn = (enabled: boolean) => { const s = folder.load(); return { ...s, mods: s.mods.map((m) => (m.key === old!.key ? { ...m, enabled } : m)) } }
    if (inGame) deploy(folder, turn(false))
    try {
      const before = snapshot(folder.install)
      await runInstaller(exe, folder.install, r.abort.signal)
      const after = snapshot(folder.install)
      const added = [...after.keys()].filter((k) => !before.has(k))
      if (added.length === 0) throw new Error(`${basename(exe)} finished without adding files to the game.`)
      const target = folder.modDir(key)
      for (const rel of added) {
        const dest = join(target, ...rel.split('/'))
        mkdirSync(join(dest, '..'), { recursive: true })
        renameSync(join(folder.install, ...rel.split('/')), dest)
      }
      // The new copy takes the old one's place, on, when it's added.
      if (inGame) folder.save(turn(true))
      return added.length
    } catch (e) {
      if (inGame) deploy(folder, turn(true))
      throw e
    }
  })
}

/** Installs from a link the user pasted (a file, Drive, MEGA, Dropbox, WeTransfer, a GitHub
 *  release). The same link again updates that mod. */
export function trackedLink(gameId: string, url: string, extra: Record<string, string> = {}): { id: string; done: Promise<boolean> } {
  const what = `${gameId}|link|${url}`
  const same = already(what)
  if (same) return same
  const r = start(gameId, 'Installing from a link', extra.agent === '1')
  r.what = what
  const done = (async () => {
    try {
      const resolved = await resolveLink(url)
      if (resolved.name) update(r.job, { title: resolved.name })
      const existing = folderOf(gameId).load().mods.find((m) => m.source === 'link' && m.sourceId === resolved.sourceId)
      await stageDownloads(r, gameId, 'link', resolved, existing?.key, undefined, undefined, undefined, extra)
      finish(r, { status: 'done' })
      return true
    } catch (e) {
      finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
      return false
    }
  })()
  r.done = done
  return { id: r.job.id, done }
}

/** Installs a mod loader (BepInEx, MelonLoader) from its project's releases, as a mod Himo
 *  manages: turning it off or removing it takes it out of the game again. */
export function trackedLoader(gameId: string, loader: Loader): { id: string; done: Promise<boolean> } {
  if (loader === 'reloaded') return trackedReloaded(gameId)
  const what = `${gameId}|loader|${loader}`
  const same = already(what)
  if (same) return same
  const r = start(gameId, `Installing ${LOADER_NAMES[loader]}`)
  r.what = what
  const done = (async () => {
    try {
      const rel = LOADER_RELEASES[loader]
      let resolved: ResolvedInstall = {
        // The release itself, so update checks (which follow a repository's newest release) leave it be.
        sourceId: `${rel.url}/releases/tag/${rel.tag}`,
        name: LOADER_NAMES[loader],
        version: rel.tag.replace(/^v(?=\d)/, ''),
        author: rel.repo.split('/')[0],
        url: rel.url,
        downloads: [{ host: 'direct', url: `${rel.url}/releases/download/${rel.tag}/${rel.asset}`, name: rel.asset, sha256: rel.sha256 }],
        hints: { packageName: rel.repo.split('/')[1] },
      }
      if (loader === 'ue4ss') {
        // UE4SS goes beside the game's real .exe, not in the game's top folder.
        const into = ue4ssFolder(localGame(gameId).installPath)
        if (!into) throw new Error('UE4SS is for Unreal Engine games, and this doesn’t look like one.')
        resolved = { ...resolved, hints: { ...resolved.hints, prefix: into } }
      }
      const existing = folderOf(gameId).load().mods.find((m) => m.loader === loader)
      await stageDownloads(r, gameId, 'link', resolved, existing?.key, undefined, undefined, loader)
      finish(r, { status: 'done' })
      return true
    } catch (e) {
      finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
      return false
    }
  })()
  r.done = done
  return { id: r.job.id, done }
}

/** A small UE4SS Lua mod that writes the game's mappings file once, a little after the game
 *  starts: what Himo needs to read the game's Unreal assets, without the user pressing UE4SS's
 *  key (Ctrl+Numpad 6, which many laptops don't have). UE4SS names the file after the game's
 *  version (Pal-5.1.1-…usmap) and puts it in its own folder, where Himo's search finds it.
 *
 *  UE4SS's dumper can crash a game it doesn't fully support (v4.0.0 crashed Palworld most times),
 *  so the script tries once: it leaves tried.txt beside itself first, and does nothing while
 *  that's there. Himo shows what happened and can clear it to try again.
 *
 *  Only added when the user asks for it (Look inside's "Make It Automatically"), and never put
 *  back once they delete it. The marker sits beside the script, found from where UE4SS loaded it.
 *
 *  Written into a Lua file: escapes meant for Lua are doubled here (\\n, \\\\), or the file would
 *  get a real line break inside a Lua string. Kept in the UE4SS mod Himo installed, so it goes with it. */
export const MAPPINGS_SCRIPT = `-- Himo: writes this game's mappings file (.usmap) once, so Himo can show its mods' meshes and
-- textures. Tries once: delete tried.txt in this folder to try again, or the whole folder
-- to stop it.
local source = (debug and debug.getinfo and debug.getinfo(1, "S").source) or ""
local here = source:match("^@(.*)[\\\\/][Ss]cripts[\\\\/]main%.lua$") or "ue4ss/Mods/HimoMappings"
local marker = here .. "/tried.txt"
local function exists(path)
  local f = io.open(path, "rb")
  if f then f:close() return true end
  return false
end
if exists(marker) then return end
ExecuteWithDelay(15000, function()
  local f = io.open(marker, "w")
  if f then f:write("Himo asked UE4SS for the mappings file. Delete this file to try again.\\n") f:close() end
  ExecuteInGameThread(function()
    DumpUSMAP()
    print("[Himo] Wrote the mappings file\\n")
  end)
end)
`

/** Where the script lives in the staged UE4SS mod, and its marker in the game's folder. */
function mappingsPaths(gameId: string): { script: string; marker: string; mod: InstalledMod } | null {
  const folder = folderOf(gameId)
  const mod = folder.load().mods.find((m) => m.loader === 'ue4ss')
  const install = localGame(gameId).installPath
  const into = ue4ssFolder(install)
  if (!mod || !into) return null
  const rel = [...into.split('/'), 'ue4ss', 'Mods', 'HimoMappings']
  return { script: join(folder.modDir(mod.key), ...rel), marker: join(install, ...rel, 'tried.txt'), mod }
}

async function addMappingsScript(gameId: string): Promise<void> {
  const at = mappingsPaths(gameId)
  if (!at) return
  mkdirSync(join(at.script, 'Scripts'), { recursive: true })
  writeFileSync(join(at.script, 'Scripts', 'main.lua'), MAPPINGS_SCRIPT)
  writeFileSync(join(at.script, 'enabled.txt'), '')
  await modEdited(gameId, at.mod.key)
}

/**
 * How Himo's mappings script is doing in this game: 'none' (Himo's UE4SS isn't installed), 'off'
 * (the script isn't there: never asked for, or deleted), 'waiting' (it will try next time the game
 * runs) or 'tried' (it tried; with no .usmap to show for it, UE4SS's dumper most likely crashed the
 * game). An older copy of the script is brought up to date; a deleted one stays deleted.
 */
export async function mappingsDump(gameId: string): Promise<'none' | 'off' | 'waiting' | 'tried'> {
  const at = mappingsPaths(gameId)
  if (!at || !at.mod.enabled) return 'none'
  const main = join(at.script, 'Scripts', 'main.lua')
  if (!existsSync(main)) return 'off'
  if (readFileSync(main, 'utf8') !== MAPPINGS_SCRIPT) await addMappingsScript(gameId)
  return existsSync(at.marker) ? 'tried' : 'waiting'
}

/** The user asked Himo to make the mappings file: the script goes into its UE4SS. */
export async function enableMappingsDump(gameId: string): Promise<void> {
  if (!mappingsPaths(gameId)) throw new Error('Install UE4SS from Himo first.')
  await addMappingsScript(gameId)
}

/** What the script leaves in the game (its marker), taken away with UE4SS. */
export function clearMappingsMarker(gameId: string): void {
  const at = mappingsPaths(gameId)
  if (at) rmSync(at.marker, { force: true })
}

/** Lets the script try again the next time the game runs. */
export function retryMappingsDump(gameId: string): void {
  const at = mappingsPaths(gameId)
  if (at) rmSync(at.marker, { force: true })
}

/**
 * Installs a mod after the requirements the user kept: loaders and mods on sites Himo knows
 * first, one at a time (a GitHub link installs as a link), then the mod. Requirements that fail
 * don't stop it; the installed list shows what's still missing.
 */
export function installWithRequirements(gameId: string, source: RemoteSource, modId: string, fileId: string | undefined, requirements: Requirement[], extra: Record<string, string> = {}): string {
  if (!requirements.some(canInstall)) return installMod(gameId, source, modId, fileId, extra)
  void trackedWithRequirements(gameId, source, modId, fileId, requirements, extra)
  return 'queued'
}

/** Whether Himo can install a requirement itself. */
export const canInstall = (q: Requirement): boolean => !!(q.loader || (q.source && q.modId) || (q.url && /^https:\/\/github\.com\//i.test(q.url)))

/** The same, telling `onJob` of each job as it starts; true when the mod itself installed. */
export async function trackedWithRequirements(gameId: string, source: RemoteSource, modId: string, fileId: string | undefined, requirements: Requirement[], extra: Record<string, string> = {}, onJob: (job: Job) => void = () => {}): Promise<boolean> {
  const follow = (t: { id: string; done: Promise<boolean> }): Promise<boolean> => {
    const r = running.get(t.id)
    if (r) onJob(r.job)
    return t.done
  }
  const agent: Record<string, string> = { ...(extra.agent ? { agent: extra.agent } : {}), ...(extra.off ? { off: extra.off } : {}) }
  for (const q of requirements.filter(canInstall)) {
    if (q.loader) await follow(trackedLoader(gameId, q.loader))
    else if (q.source && q.modId) await follow(trackedInstall(gameId, q.source, q.modId, undefined, agent))
    else if (q.url) await follow(trackedLink(gameId, q.url, agent))
  }
  return follow(trackedInstall(gameId, source, modId, fileId, extra))
}

/** Updates an installed mod to its newest version, in place (order and on/off kept). */
export function updateMod(gameId: string, key: string, agent = false): { id: string; done: Promise<boolean> } {
  const mods = folderOf(gameId).load().mods
  const mod = mods.find((m) => m.key === key)
  if (!mod) throw new Error('That mod isn’t installed.')
  if (mod.loader) return trackedLoader(gameId, mod.loader)
  if (mod.source === 'link') return trackedLink(gameId, mod.sourceId, agent ? { agent: '1' } : {})
  if (mod.source === 'local' || mod.source === 'fork') throw new Error('Local files and forks have no updates.')
  const others = othersOf(mods, mod)
  return trackedInstall(gameId, mod.source, mod.sourceId, undefined, { replace: key, ...(agent ? { agent: '1' } : {}), ...(mod.part ? { part: mod.part } : {}), ...(mod.file ? { file: mod.file } : {}), ...(mod.fileId ? { from: mod.fileId } : {}), ...(others.length ? { others: others.join() } : {}) })
}

/** Installs files the user picked (an archive, or a mod's loose files). */
export function installFiles(gameId: string, files: string[]): string {
  const name = basename(files[0]!).replace(/\.(zip|7z|rar)(\.\d+)?$/i, '')
  const r = start(gameId, name)
  void (async () => {
    try {
      const size = files.reduce((s, f) => s + statSync(f).size, 0)
      update(r.job, { total: size })
      await stageDownloads(r, gameId, 'local', { sourceId: name, name, downloads: [], hints: {} }, undefined, undefined, files)
      finish(r, { status: 'done' })
    } catch (e) {
      finish(r, r.abort.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error: friendlyError(e) })
    }
  })()
  return r.job.id
}

/** An nxm:// link from Nexus's "Mod Manager Download" button: resumes the install waiting for it.
 *  (A link Himo didn't ask for is confirmed by the user first; see index.ts.) */
export function handleNxm(link: { domain: string; modId: string; fileId: string; key?: string; expires?: string }): string | null {
  const extra: Record<string, string> = {}
  if (link.key) extra.key = link.key
  if (link.expires) extra.expires = link.expires
  const waitKey = `nexus:${link.domain}:${link.modId}:${link.fileId}`
  const w = waiting.get(waitKey)
  if (w) { waiting.delete(waitKey); w.resume(extra); return w.id }
  return null
}

export function cleanWork(root: string): void {
  let names: string[]
  try { names = readdirSync(root) } catch { return } // no folder yet
  for (const n of names) if (n.startsWith('.work-')) { try { removeTree(join(root, n)) } catch { /* the next start */ } }
}
