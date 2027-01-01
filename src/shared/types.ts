// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/** Where a mod came from. `local` is a file the user picked; `link` a download link they pasted;
 *  `fork` is a copy they edit. */
export type SourceId = 'nexus' | 'gamebanana' | 'thunderstore' | 'shiori' | 'local' | 'link' | 'fork'
export type RemoteSource = Exclude<SourceId, 'local' | 'link' | 'fork'>
/** Sites a Steam game is linked to by picking the site's own game. */
export type LinkableSite = 'nexus' | 'gamebanana' | 'thunderstore'

export const SOURCE_NAMES: Record<SourceId, string> = {
  nexus: 'Nexus Mods',
  gamebanana: 'GameBanana',
  thunderstore: 'Thunderstore',
  shiori: 'Shiori',
  local: 'Local file',
  link: 'Link',
  fork: 'Fork',
}

/** Which site lists a game's mods: a Nexus domain, a GameBanana game id, a Thunderstore community. */
export interface GameLinks {
  nexus?: string
  gamebanana?: number
  thunderstore?: string
  /** The game has patches in the Shiori list. */
  shiori?: boolean
}

/** How a game takes mods: where an archive's files go when they don't say. */
export interface GameProfile {
  /** Folder under the game's root that mods go into by default ("Data", "Mods"). */
  modRoot?: string
  /** BepInEx games (most Thunderstore games): plugins go to BepInEx/plugins/<package>/. */
  loader?: 'bepinex'
  /** Something the user should know (a mod loader to install first, files kept elsewhere). */
  note?: string
}

export interface Game {
  /** "<appid>" (Steam), "<appid>@<bottle>", "epic:<app>", "gog:<id>", or "custom:<key>". */
  id: string
  /** The launcher it's from; custom is a folder the user added. */
  store: 'steam' | 'epic' | 'gog' | 'custom'
  /** Its Steam app id (the same game on Steam, for other launchers; 0 if Steam doesn't have it). */
  appId: number
  /** A link that starts the game in its launcher. */
  launch?: string
  /** Changes when the user picks their own artwork, so the page shows it at once (0: none). */
  artVersion: number
  name: string
  installPath: string
  library: string
  buildId: string
  /** Proton (Linux) or a Wine bottle (macOS): the Windows build runs. */
  windowsBuild: boolean
  /** The CrossOver or Whisky bottle the game is in, on macOS. */
  bottle?: string
  links: GameLinks
  profile: GameProfile
  mods: number
  enabled: number
  /** Shiori patches Steam has installed as DLC: not among `mods`, which are Himo's own. */
  steamPatches?: number
}

/** A game as a mod site lists it, offered when linking a Steam game to that site. */
export interface SiteGame {
  /** Nexus domain, GameBanana game id, Thunderstore community. */
  id: string
  name: string
  /** How many mods the site has for it, when it says. */
  mods?: number
  url: string
  /** How closely its name matches the Steam game's (1 is the same name). */
  score: number
}

export interface ModSummary {
  source: RemoteSource
  id: string
  name: string
  author: string
  summary: string
  thumbnail?: string
  downloads?: number
  likes?: number
  updated?: string
  version?: string
  url: string
  adult?: boolean
  /** It's DLC on Steam, which Steam installs, not Himo. */
  dlc?: SteamDlc
}

/** A Steam DLC, and what the game's Steam files say of it: `unseen` is not installed, or one with no
 *  files of its own, which Steam doesn't note there. No state for a game that isn't from Steam. */
export interface SteamDlc {
  appId: number
  state?: 'installed' | 'off' | 'unseen'
}

export interface ModFile {
  id: string
  name: string
  version?: string
  size?: number
  /** "Main", "Optional", "Update"…; the main files are offered first. */
  category?: string
  description?: string
  uploaded?: string
  /** Ids of the files this one is a newer version of, as the site says: installing it replaces those. */
  older?: string[]
  /** What's new in it, when its author wrote that down. */
  changes?: string[]
}

/** A mod loader Himo can install from its project's own releases. */
export type Loader = 'bepinex5' | 'bepinex6' | 'melonloader' | 'ue4ss' | 'reloaded'

export const LOADER_NAMES: Record<Loader, string> = {
  bepinex5: 'BepInEx 5',
  bepinex6: 'BepInEx 6 (IL2CPP)',
  melonloader: 'MelonLoader',
  ue4ss: 'UE4SS',
  reloaded: 'Reloaded-II',
}

/** Something a mod needs: another mod, a mod loader, or something from another site. */
export interface Requirement {
  name: string
  /** Where Himo installs it from, when it can (the same game, on a site Himo knows). */
  source?: RemoteSource
  modId?: string
  /** A mod loader Himo installs itself. */
  loader?: Loader
  /** A page to open when Himo can't install it. */
  url?: string
  optional?: boolean
  notes?: string
  /** For the game being looked at: whether it's there (and on). */
  /** missing: Himo can install it; manual: Himo can't, and no installed mod goes by its name. */
  status?: 'installed' | 'disabled' | 'missing' | 'manual'
}

/** What a game's folder says about how it's modded. */
export interface GameEngine {
  unity: boolean
  /** A Unity IL2CPP build (GameAssembly.dll), which needs BepInEx 6 rather than 5. */
  il2cpp: boolean
  bepinex: boolean
  melonloader: boolean
  /** An Unreal Engine game's project folder (its .pak mods go in <it>/Content/Paks/~mods). */
  unreal?: string
  /** UE4SS (Unreal's script loader) is in the game's Binaries folder. */
  ue4ss?: boolean
  /** Reloaded-II is on this computer and can run (it's one program for all games). */
  reloaded?: boolean
  /** A Ren'Py game (visual novels): its files are in game/, often packed in .rpa archives. */
  renpy?: boolean
}

/** Where a link inside Himo leads, when it's a mod Himo can show itself. */
export interface ModTarget {
  gameId: string
  source: RemoteSource
  modId: string
}

export interface ModDetail extends ModSummary {
  /** Shown sanitised: GameBanana writes HTML, Nexus BBCode, Thunderstore Markdown. */
  description: string
  descriptionFormat: 'html' | 'bbcode' | 'markdown'
  images: string[]
  files: ModFile[]
  /** What it needs, from the site's own list (and, for Unity games, the loader its page names). */
  requirements: Requirement[]
  /** What changed in each version, newest first, when the site has it. */
  changelog?: Array<{ version?: string; date?: string; changes: string[] }>
  /** A program installing it runs (a patch's own installer): "Setup.exe, from drive.google.com".
   *  The user says yes to it first. */
  runs?: string
}

export interface InstalledMod {
  /** Folder name under the game's staging folder. */
  key: string
  source: SourceId
  /** The mod's id at its source (a Nexus mod id, a Thunderstore Namespace-Name…). */
  sourceId: string
  fileId?: string
  /** One of several files of the same mod, installed as its own entry: the file's name without
   *  its version, so an update finds the same file again. */
  part?: string
  /** The file's name without its version, when the user chose one that isn't the page's main file:
   *  updates stay with that one. */
  file?: string
  name: string
  /** The mod's name on its page, and its file's, as the site has them (`name` may be either). */
  modName?: string
  fileName?: string
  version?: string
  author?: string
  url?: string
  enabled: boolean
  /** Higher wins a conflict. */
  priority: number
  installedAt: string
  files: number
  /** The key of the mod this was forked from. */
  forkedFrom?: string
  /** The mods AI Studio made this one from, kept for its export's readme (they may be uninstalled later). */
  credits?: StudioCredit[]
  /** Its files the user turned off: kept in its folder, not put into the game (paths). */
  off?: string[]
  /** The user said to use every variant the mod comes with (no "Pick one"). */
  allVariants?: boolean
  /** Its page says to use only one of its files ("select one to install"); checked once. */
  pickOne?: boolean
  pickOneChecked?: boolean
  /** Installed as a dependency of another Thunderstore package. */
  dependency?: boolean
  /** What its site said it needs, when it was installed. */
  requires?: Requirement[]
  /** The mod loader this is, when Himo installed one. */
  loader?: Loader
  /** What was chosen in the mod's own installer (FOMOD), by name: kept for updates and other PCs. */
  choices?: InstallerChoices
}

/** Choices made in a mod's installer, by the names it shows. */
export type InstallerChoices = Array<{ step: string; group: string; options: string[] }>

export interface InstallerOption {
  id: string
  name: string
  description?: string
  image: boolean
  /** unsure: the author says it might not work here. */
  state: 'required' | 'recommended' | 'optional' | 'unsure' | 'unusable'
  on: boolean
}
export interface InstallerGroup {
  id: string
  name: string
  pick: 'one' | 'at_most_one' | 'at_least_one' | 'all' | 'any'
  /** There's something to choose in it. */
  open: boolean
  options: InstallerOption[]
}
export interface InstallerStep { id: string; name: string; groups: InstallerGroup[] }

/** A mod's installer waiting for choices, as it looks with the ones made so far. */
export interface ModInstaller {
  jobId: string
  gameId: string
  mod: string
  steps: InstallerStep[]
  /** Why it can't install yet. */
  problems: string[]
}

export interface Conflict {
  path: string
  winner: string
  losers: string[]
}

export interface DeployState {
  /** The enabled mods' files are in the game folder as they are now. */
  inSync: boolean
  deployedFiles: number
  method: 'hardlink' | 'copy' | 'mixed' | 'none'
  conflicts: Conflict[]
  /** Files Steam (or something else) replaced since the last deploy. */
  replaced: number
}

/** A setup of a game's mods: which installed mods are on, and their order. The mods themselves
 *  are shared by every profile; one in no profile's list is off in it. */
export interface Profile {
  id: string
  name: string
  mods: Array<{ key: string; enabled: boolean; priority: number }>
}

export interface Profiles {
  active: string
  list: Profile[]
}

export interface GameDetail {
  game: Game
  mods: InstalledMod[]
  /** The game's profiles (one, "Default", until the user makes another), with how many mods each has on. */
  profiles: { active: string; list: Array<{ id: string; name: string; enabled: number }> }
  deploy: DeployState
  engine: GameEngine
  /** Requirements that aren't met, by mod key (missing or turned off). */
  unmet: Record<string, Requirement[]>
  /** The folder under the game's each mod's files go in ('' is the game's own folder), by key. */
  locations: Record<string, string>
  /** Mods in a folder the game won't load them from, and where they should go, by key
   *  (an Unreal game's .pak mods outside Content/Paks, or .dll ones not beside its real .exe). */
  misplaced: Record<string, string>
  /** Files of an Unreal game's mods that are on, where neither the game nor a loader reads them, and where that kind belongs, by key. */
  notLoaded: Record<string, Array<{ files: string[]; belongs: string }>>
  /** For a game with Reloaded-II mods on: whether it starts with the game, or the game has to be started from it. */
  reloaded?: { withGame: boolean }
  /** Why a mod that's on isn't in use, by key. */
  blocked: Record<string, string>
  /** Newer versions found for its mods, by key. */
  updates: Record<string, ModUpdate>
  /** Mods that come with look-alike versions of the same thing side by side (white and black
   *  outfits), more than one of them on: the user probably wants to pick one. By key. */
  variants: Record<string, VariantGroup[]>
  /** A Bethesda game's plugins, load order and setup (Fallout 4, Skyrim, Starfield…). */
  bethesda?: BethesdaInfo
  /** Mods whose own installer never ran (from before Himo could): every option's files are in the
   *  game's folder as they came, by key. */
  notSetUp: Record<string, boolean>
  /** Patches with files still inside an installer that was put in the game as it came (from before
   *  Himo could open them): its name, by key. repairPatch takes them out. */
  unopened: Record<string, string>
}

/** A plugin one of the game's mods brings (.esp, .esm, .esl). */
export interface BethesdaPlugin {
  name: string
  /** The mod it comes from (key), and its name. */
  mod: string
  modName: string
  /** Listed as on in plugins.txt (the game loads it). */
  on: boolean
  /** Plugins it needs loaded before it. */
  masters: string[]
  /** Those that aren't there, are off, or load after it. */
  missing: string[]
  /** A master (ESM, or flagged so): the game loads these before the rest. */
  master: boolean
  /** A light plugin (ESL): it doesn't count toward the 254-plugin limit. */
  light: boolean
  /** What LOOT's masterlist says about it here. */
  notes: PluginNote[]
}

export interface PluginNote { level: 'say' | 'warn' | 'error'; text: string }

/** Something in a Bethesda game that will stop mods from working, or the game from starting. */
export interface SetupProblem {
  kind: 'extender-version' | 'extender-missing' | 'address-library' | 'dll' | 'archive' | 'loose-files' | 'limit' | 'masters'
  level: 'error' | 'warn'
  title: string
  text: string
  /** What Himo can do about it. */
  fix?: 'extender' | 'address-library' | 'loose-files' | 'sort'
  /** The mods it's about, by key. */
  mods?: string[]
}

export interface BethesdaInfo {
  game: string
  /** The mods' plugins, in load order. */
  plugins: BethesdaPlugin[]
  /** Where plugins.txt is (null: Himo can't tell, e.g. in a Wine bottle). */
  pluginsFile: string | null
  /** plugins.txt marks plugins on with * (newer games); older ones list only those on. */
  stars: boolean
  /** Fallout 4 and Starfield: loose files only override the game's archives with two .ini lines. */
  looseFiles?: { needed: boolean; ready: boolean; ini: string | null }
  /** The game's script extender (F4SE, SKSE64…): whether a mod needs it and whether it's here. */
  extender?: {
    name: string; needed: boolean; installed: boolean; url: string; loader: string
    /** It's the one for this version of the game, as far as Himo can tell. */
    works: boolean
    /** The program Steam starts, to swap for the loader on Linux. */
    launcher?: string
  }
  /** The game's version, from its .exe. */
  version?: string
  /** How many plugins the game loads, and how many it can. */
  counts?: { full: number; fullMax: number; light: number; lightMax: number }
  problems: SetupProblem[]
  /** LOOT's masterlist is at hand: Sort and the notes use it. */
  loot: boolean
}

/** Versions of the same thing in one mod: each option is a set of its files. */
export interface VariantGroup { folder: string; options: Array<{ label: string; files: string[] }> }

/** A newer version of an installed mod. */
export interface ModUpdate {
  version?: string
  /** The file it updates to, where a mod has several. */
  fileId?: string
}

/** A folder offered when moving a mod. */
export interface ModFolder {
  path: string
  label: string
}

export type JobStatus = 'queued' | 'waiting' | 'choosing' | 'downloading' | 'extracting' | 'installing' | 'done' | 'failed' | 'cancelled'

export interface Job {
  id: string
  gameId: string
  title: string
  status: JobStatus
  written: number
  total: number
  /** Bytes a second, while downloading. */
  speed?: number
  /** Once it's installed: its key, and what it took the place of. */
  modKey?: string
  replaced?: { key: string; name: string; fileId?: string; fileName?: string; version?: string }
  /** Everything it put in the game, the mods it needed included, and what each took the place of. */
  placed?: Array<{ key: string; replaced?: string }>
  /** What the user has to do for a waiting job (click "Slow download" on Nexus). */
  message?: string
  error?: string
  startedAt: string
  /** An agent asked for it, so it makes the choices in the mod's installer (the user still can, in Downloads). */
  byAgent?: boolean
}

export interface BrowseQuery {
  query?: string
  /** trending: the most downloaded of those published in the last `days` (Nexus Mods). */
  sort?: 'popular' | 'updated' | 'new' | 'trending'
  days?: number
  /** One of the site's categories, by name (Nexus Mods). */
  category?: string
  page?: number
  /** Browse's own 18+ switch: false hides adult mods here even when Settings allows them. */
  adult?: boolean
}

export interface BrowseResult {
  items: ModSummary[]
  hasMore: boolean
  /** Why this source can't list mods here (the game isn't linked, no key…). */
  unavailable?: string
  /** Something about the results: a sort this site doesn't have, 18+ mods left out. */
  note?: string
}

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  showAdult: boolean
  /** Deploy as soon as a mod is installed, enabled or reordered. */
  autoDeploy: boolean
  /** Himo opens Nexus Mods' "Mod Manager Download" links (nxm://), instead of Vortex or MO2.
   *  Only while Nexus Mods is on in `sources`. */
  handleNxm: boolean
  /** The mod sites the user uses (chosen when Himo first starts). One that's off isn't shown or
   *  contacted, and nothing installs from it. */
  sources: Record<RemoteSource, boolean>
  /** The first-start questions (which mod sites) are answered. Until then, no site is contacted. */
  onboarded: boolean
  /** Which builds Himo updates to: GitHub releases, or a build of every change to main. */
  updateChannel: 'release' | 'dev'
  /** AI Studio: new chats ask before each change (otherwise Claude Code edits the mod's files without asking). Each chat can change its own. */
  studioAsk: boolean
  /** The user's own AI agents may use Himo (agentAccess.ts); `ask`: installs, updates and removals wait for a yes (otherwise it's Auto). This PC only, never synced. */
  agents?: { on: boolean; ask: boolean }
  /** Looking inside Unreal mods (Inspect), by game id: its engine version for CUE4Parse (e.g.
   *  GAME_UE4_27) and a mappings file (.usmap), which games with unversioned assets need. */
  inspect?: Record<string, { engine?: string; mappings?: string; /** The game's AES key, for reading its encrypted files along with a mod. */ aes?: string }>
  /** Folders added as games (Add a game…). */
  customGames: Array<{ id: string; name: string; path: string }>
  /** Folders (under the game's) the user chose for a game's new mods, by game id. */
  modRoots: Record<string, string>
  /** Per-game links the user set (or Himo matched), by game id. */
  links: Record<string, GameLinks>
}

/** Himo's door for the user's own AI agents, as Settings shows it. */
export interface AgentAccess {
  on: boolean
  ask: boolean
  running: boolean
  error?: string
  /** What to give each agent to connect it, with the key hidden (copyAgentSetup copies the real one). */
  setups: Array<{ id: string; label: string; how: string; text: string }>
}

/** Something an agent asked for, waiting for the user's yes: a mod from a mod site, one from a link
 *  outside them, updates, or a mod's removal. */
export interface AgentRequest {
  id: string
  kind: 'install' | 'link' | 'update' | 'remove'
  /** What the agent calls itself, if it said. */
  client?: string
  gameId: string
  gameName: string
  site: string
  name: string
  author: string
  url: string
  /** The file it chose; none: the main one. */
  file?: string
  /** What installs along with it; the mods an update is for. */
  requirements: string[]
  /** The version installed now, which this replaces. */
  replaces?: string
  /** Removing: Himo can't download it again (the user's own file, or their copy of a mod). */
  forGood?: boolean
}

export interface NexusStatus {
  hasKey: boolean
  /** This build is registered with Nexus Mods, so users sign in instead of pasting a key. */
  sso: boolean
  name?: string
  premium?: boolean
  error?: string
}

export type SignInProvider = 'steam'

export interface AccountState {
  /** The build carries a Supabase project. */
  configured: boolean
  user?: { id: string; name: string; provider: string; avatar?: string }
  lastSync?: string
  syncing: boolean
  error?: string
}

/** A game's setup as an account stores it: enough to install the same mods on another PC. */
export interface SyncedSetup {
  appId: number
  name: string
  links: GameLinks
  mods: Array<Pick<InstalledMod, 'source' | 'sourceId' | 'fileId' | 'part' | 'file' | 'name' | 'modName' | 'fileName' | 'version' | 'enabled' | 'priority' | 'url' | 'dependency' | 'choices'>>
  /** The game's profiles, when it has more than one; mods by their place in `mods`. */
  profiles?: { active: string; list: Array<{ id: string; name: string; mods: Array<{ i: number; enabled: boolean; priority: number }> }> }
  updatedAt: string
}

export interface RestorePlan {
  appId: number
  name: string
  installed: boolean
  toInstall: SyncedSetup['mods']
  /** The account has mods for this game that this PC doesn't: this PC's list isn't uploaded over it
   *  until they're restored, or the user keeps this PC's. */
  held: boolean
  /** Local and forked mods can't come from another PC. */
  skipped: string[]
}

/** Everything the window can ask of the main process. */
export interface HimoApi {
  listGames(refresh?: boolean): Promise<Game[]>
  getGame(gameId: string): Promise<GameDetail>
  setLinks(gameId: string, links: GameLinks): Promise<Game>
  /** The site's games whose names match `query` (the Steam name by default), best first. */
  findSiteGames(gameId: string, source: LinkableSite, query?: string): Promise<SiteGame[]>
  browse(gameId: string, source: RemoteSource, query: BrowseQuery): Promise<BrowseResult>
  modDetail(gameId: string, source: RemoteSource, modId: string): Promise<ModDetail>
  /** Installs a mod, after the requirements given (the ones the user kept ticked). */
  /** `separate`: one of several files of the mod picked at once, kept as its own entry. */
  install(gameId: string, source: RemoteSource, modId: string, fileId?: string, requirements?: Requirement[], separate?: boolean, runProgram?: boolean): Promise<string>
  installLoader(gameId: string, loader: Loader): Promise<string>
  /** Answers a confirm-install event. */
  confirmInstall(token: string, install: boolean): Promise<void>
  /** A mod site's link, as a mod Himo can open itself (null: open it in the browser). */
  resolveModLink(url: string, preferGameId?: string): Promise<ModTarget | null>
  installFromFile(gameId: string): Promise<string | null>
  /** A download link: a file, Google Drive, MEGA, Dropbox, WeTransfer, or a GitHub release. */
  installFromUrl(gameId: string, url: string): Promise<string>
  setEnabled(gameId: string, key: string, enabled: boolean): Promise<GameDetail>
  reorder(gameId: string, keys: string[]): Promise<GameDetail>
  uninstall(gameId: string, key: string): Promise<GameDetail>
  /** A Bethesda game's plugins: a new load order, one turned on or off, or sorted (masters first). */
  changePlugins(gameId: string, change: { order?: string[]; on?: { name: string; on: boolean }; sort?: boolean }): Promise<GameDetail>
  /** Adds the lines loose files need to the game's custom .ini (Fallout 4, Starfield). */
  allowLooseFiles(gameId: string): Promise<GameDetail>
  /** Starts the game through its script extender's loader (Windows). */
  playWithExtender(gameId: string): Promise<void>
  /** Installs the script extender or Address Library made for the game's version. */
  installSetup(gameId: string, what: 'extender' | 'address-library'): Promise<string>
  /** A mod's installer that's waiting (null: it isn't any more), with these choices made: option ids by group. */
  modInstaller(jobId: string, given?: Record<string, string[]>): Promise<ModInstaller | null>
  answerInstaller(jobId: string, given: Record<string, string[]>): Promise<void>
  /** An option's picture, as a data: URL. */
  installerImage(jobId: string, optionId: string): Promise<string | null>
  /** Runs an installed mod's own installer again, to choose differently. */
  chooseAgain(gameId: string, key: string): Promise<string>
  deploy(gameId: string): Promise<GameDetail>
  purge(gameId: string): Promise<GameDetail>
  openFolder(gameId: string, which: 'game' | 'staging' | 'mod', key?: string): Promise<void>
  openUrl(url: string): Promise<void>
  jobs(): Promise<Job[]>
  cancelJob(jobId: string): Promise<void>
  getSettings(): Promise<Settings>
  setSettings(patch: Partial<Omit<Settings, 'links'>>): Promise<Settings>
  nexusStatus(): Promise<NexusStatus>
  setNexusKey(key: string | null): Promise<NexusStatus>
  nexusSignIn(): Promise<NexusStatus>
  hasSteamGridDbKey(): Promise<boolean>
  setSteamGridDbKey(key: string | null): Promise<boolean>
  account(): Promise<AccountState>
  signIn(provider: SignInProvider): Promise<void>
  signOut(): Promise<AccountState>
  syncNow(): Promise<AccountState>
  /** Deletes what's synced for the account, then signs out. */
  deleteSyncedData(): Promise<AccountState>
  restorePlan(): Promise<RestorePlan[]>
  /** Uploads this PC's list for a game over the account's. */
  keepLocalSetup(appId: number): Promise<AccountState>
  restore(appIds: number[]): Promise<number>
  forkMod(gameId: string, key: string): Promise<GameDetail>
  /** Moves a mod's files to another folder under the game's (and, if asked, its new mods too). */
  repairPatch(gameId: string, key: string): Promise<GameDetail>
  moveMod(gameId: string, key: string, folder: string, remember: boolean): Promise<GameDetail>
  /** Looks for newer versions of installed mods (one game's, or every modded game's). */
  checkModUpdates(gameId?: string): Promise<number>
  updateMod(gameId: string, key: string): Promise<string>
  updateAll(gameId: string): Promise<number>
  modFolders(gameId: string): Promise<ModFolder[]>
  /** A folder inside the game's, picked in the system's dialog ('' for the game folder). */
  chooseGameFolder(gameId: string): Promise<string | null>
  /** A folder picked in the system's dialog (for Add a game…). */
  pickFolder(): Promise<string | null>
  /** The user's own picture for a game's capsule, header or hero (from a file they pick). */
  setCustomArt(gameId: string, kind: 'capsule' | 'header' | 'hero'): Promise<Game>
  clearCustomArt(gameId: string): Promise<Game>
  /** SteamGridDB's pictures of a kind for a game, to pick from (needs a SteamGridDB key). */
  steamGridDbArt(gameId: string, kind: 'capsule' | 'header' | 'hero'): Promise<Array<{ id: number; url: string; thumb: string; author?: string }>>
  /** Makes a picture from steamGridDbArt the game's own. */
  setCustomArtFromSteamGridDb(gameId: string, kind: 'capsule' | 'header' | 'hero', url: string): Promise<Game>
  /** The coding agents AI Studio can use, and whether each is installed. */
  studioAgents(): Promise<StudioAgent[]>
  studioProjects(): Promise<StudioSummary[]>
  studioProject(id: string): Promise<StudioProject>
  /** A new project: a copy of `fromMod` to change, or a new, empty mod. A mod that's already the
   *  user's own copy is edited as it is, unless `newCopy` (or `withMod`: a second mod to put into
   *  the copy, a mashup). */
  studioCreate(gameId: string, name: string, agent: StudioAgentId, fromMod?: string, newCopy?: boolean, withMod?: string): Promise<StudioProject>
  /** What the agent may do without asking, from the next message on. */
  studioSetPermission(projectId: string, permission: StudioPermission): Promise<StudioProject>
  /** Sends a message; `tags` are installed mods (by key) the agent should look at, `images` pictures
   *  added to the project (by StudioImage.file). */
  studioSend(projectId: string, text: string, tags: string[], images?: string[]): Promise<void>
  /** Keeps a picture (PNG, JPEG, WebP or GIF) with the project, outside the mod, to send with a message. */
  studioAddImage(projectId: string, name: string, bytes: Uint8Array): Promise<StudioImage>
  studioStop(projectId: string): Promise<void>
  /** Answers the agent's request to change something. */
  studioAnswer(projectId: string, approvalId: string, allow: boolean): Promise<void>
  /** Puts the mod back as it was before a change; that's a change too, which can be undone. */
  studioUndo(projectId: string, changesId: string): Promise<StudioProject>
  /** Puts a project's held changes into the game. */
  studioApply(projectId: string): Promise<StudioProject>
  /** A changed file's text before and after (null when it isn't text). */
  studioDiff(projectId: string, changesId: string, path: string): Promise<{ before: string | null; after: string | null }>
  /** Forgets the project's chat and history; the mod stays installed. */
  studioDelete(projectId: string): Promise<void>
  /** Installs (or just records) a mod the agent suggested, or dismisses it. */
  studioSuggestion(projectId: string, itemId: string, accept: boolean): Promise<StudioProject>
  /** The mod's files as they are now. */
  studioFiles(projectId: string): Promise<StudioFile[]>
  /** Saves the mod as a .zip (with a readme of its changes and credits), where the user picks; the path, or null if they cancelled. */
  studioExport(projectId: string): Promise<string | null>
  /** Programs the agent can use that Himo doesn't ship (Unreal's .pak tools). */
  studioTools(): Promise<StudioToolStatus[]>
  studioInstallTool(id: StudioToolId): Promise<StudioToolStatus[]>
  /** An installed mod's files, to look inside it (Inspect). */
  modFiles(gameId: string, key: string): Promise<StudioFile[]>
  /** The paths inside one of a mod's .pak or .utoc files. */
  listModArchive(gameId: string, key: string, path: string): Promise<ArchiveListing>
  /** Turns some of a mod's files off (kept, not put into the game), or back on; redeploys. */
  setModFilesOff(gameId: string, key: string, off: string[], allVariants?: boolean): Promise<GameDetail>
  /** Deletes files from a mod's folder (they come back if the mod is reinstalled or updated). */
  deleteModFiles(gameId: string, key: string, paths: string[]): Promise<GameDetail>
  /** One asset of a mod's .pak as a model or picture (CUE4Parse); kept, so a second look is quick. */
  /** `withGame`: read along with the game's own files (IoStore mods always are; a .pak mod's mesh
   *  for the game's textures it uses). */
  previewModAsset(gameId: string, key: string, archive: string, asset: string, withGame?: boolean): Promise<AssetPreview>
  /** The Unreal version and mappings file Inspect reads a game's mods with. */
  setInspectOptions(gameId: string, options: { engine?: string; mappings?: string; aes?: string }): Promise<Settings>
  /** Picks a .usmap mappings file. */
  pickMappings(): Promise<string | null>
  /** A mappings file found in the game's folder (UE4SS writes one there), used when none is picked. */
  foundMappings(gameId: string): Promise<string | null>
  /** The game's Unreal version as its executable says (GAME_UE4_25…), for CUE4Parse. */
  detectedEngine(gameId: string): Promise<string | null>
  /** How Himo's UE4SS mappings script is doing: not installed, waiting for the game to run, or tried. */
  mappingsDump(gameId: string): Promise<'none' | 'off' | 'waiting' | 'tried'>
  /** Adds Himo's mappings script to its UE4SS (the user asked for it). */
  enableMappingsDump(gameId: string): Promise<void>
  retryMappingsDump(gameId: string): Promise<void>
  /** Switches to another profile: its mods go into the game, the current one's come out. */
  switchProfile(gameId: string, profileId: string): Promise<GameDetail>
  /** A new profile, a copy of the current one or with every mod off, switched to. */
  createProfile(gameId: string, name: string, copyCurrent: boolean): Promise<GameDetail>
  renameProfile(gameId: string, profileId: string, name: string): Promise<GameDetail>
  /** Deletes a profile (never the last). Deleting the current one switches to another first. */
  deleteProfile(gameId: string, profileId: string): Promise<GameDetail>
  addCustomGame(name: string, path: string): Promise<Game>
  removeCustomGame(gameId: string): Promise<void>
  /** Whether keys and the sign-in can be stored safely (false: no keyring on Linux). */
  keyringAvailable(): Promise<boolean>
  agentAccess(): Promise<AgentAccess>
  setAgentAccess(patch: { on?: boolean; ask?: boolean }): Promise<AgentAccess>
  /** Copies what connects an agent, key included. */
  copyAgentSetup(id: string): Promise<void>
  /** Replaces the key: agents that have the old one have to be set up again. */
  newAgentKey(): Promise<AgentAccess>
  agentRequests(): Promise<AgentRequest[]>
  /** "Mod It for Me" for a game, as it stands (null when it hasn't been started). */
  modForMe(gameId: string): Promise<ModForMe | null>
  modForMeStart(gameId: string, answers: ModForMeAnswers, agent: StudioAgentId): Promise<ModForMe>
  /** Installs the ones the user ticked, by ModPick.id. */
  modForMeInstall(gameId: string, picks: string[]): Promise<ModForMe>
  modForMeSay(gameId: string, text: string): Promise<ModForMe>
  modForMeStop(gameId: string): Promise<void>
  /** Uninstalls what it added. */
  modForMeUndo(gameId: string): Promise<ModForMe>
  /** Forgets it, to start over; its mods stay. */
  modForMeClose(gameId: string): Promise<void>
  /** This computer as the agent is told of it: graphics card, screen, memory. */
  pcSummary(): Promise<string>
  answerAgent(id: string, allow: boolean): Promise<void>
  checkForUpdates(): Promise<UpdateState>
  installUpdate(): Promise<void>
  version(): Promise<string>
}

export const API_METHODS = [
  'listGames', 'getGame', 'setLinks', 'findSiteGames', 'browse', 'modDetail', 'install', 'installFromFile', 'setEnabled',
  'reorder', 'uninstall', 'deploy', 'purge', 'openFolder', 'openUrl', 'jobs', 'cancelJob', 'getSettings',
  'setSettings', 'nexusStatus', 'setNexusKey', 'nexusSignIn', 'hasSteamGridDbKey', 'setSteamGridDbKey', 'installFromUrl', 'installLoader', 'confirmInstall', 'resolveModLink', 'account', 'signIn', 'signOut', 'syncNow', 'deleteSyncedData', 'restorePlan', 'keepLocalSetup',
  'agentAccess', 'setAgentAccess', 'copyAgentSetup', 'newAgentKey', 'agentRequests', 'answerAgent', 'modForMe', 'modForMeStart', 'modForMeInstall', 'modForMeSay', 'modForMeStop', 'modForMeUndo', 'modForMeClose', 'pcSummary',
  'restore', 'changePlugins', 'allowLooseFiles', 'playWithExtender', 'installSetup', 'modInstaller', 'answerInstaller', 'installerImage', 'chooseAgain', 'version', 'forkMod', 'repairPatch', 'moveMod', 'setCustomArt', 'clearCustomArt', 'steamGridDbArt', 'setCustomArtFromSteamGridDb', 'switchProfile', 'createProfile', 'renameProfile', 'deleteProfile', 'studioAgents', 'studioProjects', 'studioProject', 'studioCreate', 'studioSend', 'studioAddImage', 'studioStop', 'studioAnswer', 'studioUndo', 'studioApply', 'studioDiff', 'studioDelete', 'studioSetPermission', 'studioSuggestion', 'studioFiles', 'studioExport', 'studioTools', 'studioInstallTool', 'modFiles', 'listModArchive', 'setModFilesOff', 'deleteModFiles', 'previewModAsset', 'setInspectOptions', 'pickMappings', 'foundMappings', 'detectedEngine', 'mappingsDump', 'enableMappingsDump', 'retryMappingsDump', 'pickFolder', 'addCustomGame', 'removeCustomGame', 'keyringAvailable', 'checkModUpdates', 'updateMod', 'updateAll', 'modFolders', 'chooseGameFolder', 'checkForUpdates', 'installUpdate',
] as const satisfies ReadonlyArray<keyof HimoApi>

/** The app's own updates (electron-updater, from GitHub Releases). */
export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error'
  version?: string
  channel: 'release' | 'dev'
  progress?: number
  /** macOS without a Developer ID signature can't update itself: the release page opens instead. */
  manual?: boolean
  url?: string
  error?: string
  /** Himo restarted to install this version but is still the old one: the installer didn't run
   *  (Windows can block an unsigned installer). */
  installFailed?: string
}

// "Mod It for Me": the user's agent looks for mods to the user's taste, and installs the ones they tick.

export type ModForMeWant = 'graphics' | 'performance' | 'motion' | 'looks' | 'sound' | 'interface' | 'content' | 'gameplay'

export interface ModForMeAnswers {
  want: ModForMeWant[]
  amount: 'few' | 'good' | 'lots'
  /** Playing it for the first time: nothing that changes or spoils the story. */
  firstTime: boolean
  /** Nothing that makes it easier or gives things away. */
  noCheats: boolean
  adult: 'none' | 'some' | 'more'
  notes: string
  /** Shows what it found first; otherwise it installs as it goes. */
  plan: boolean
}

/** A mod it found, for the user to tick. */
export interface ModPick {
  id: string
  site: RemoteSource
  modId: string
  file?: string
  fileName?: string
  /** For a file that comes in versions: the one it would use. */
  version?: string
  name: string
  author: string
  why: string
  group: string
  url: string
  thumbnail?: string
  adult?: boolean
  size?: number
  /** What it needs that isn't installed; byHand: Himo can't install that one. */
  needs: Array<{ name: string; source?: RemoteSource; modId?: string; url?: string; byHand?: boolean }>
  on: boolean
}

export interface ModForMe {
  gameId: string
  agent: StudioAgentId
  sessionId?: string
  answers: ModForMeAnswers
  /** plan: its list waits for the user. */
  status: 'working' | 'plan' | 'done' | 'stopped' | 'failed'
  phase: 'look' | 'install'
  items: StudioItem[]
  picks: ModPick[]
  /** The list is up to date and hasn't been answered. */
  open: boolean
  /** What the user said yes to: site|mod id|file (no file: any of the mod's). */
  approved: string[]
  /** Keys of the mods it added, for taking them out again. */
  added: string[]
  updatedAt: string
}

// AI Studio

export type StudioAgentId = 'claude' | 'codex'

export interface StudioAgent {
  id: StudioAgentId
  name: string
  /** Where it was found; undefined when it isn't installed. */
  path?: string
  version?: string
}

/** One entry in a Studio chat. */
export type StudioItem =
  | { kind: 'user'; id: string; at: string; text: string; tags: Array<{ key: string; name: string }>; images?: StudioImage[] }
  | { kind: 'assistant'; id: string; at: string; text: string }
  | { kind: 'tool'; id: string; at: string; name: string; detail?: string; status: 'running' | 'done' | 'failed' }
  | { kind: 'approval'; id: string; at: string; tool: string; detail: string; status: 'waiting' | 'allowed' | 'denied' }
  | { kind: 'changes'; id: string; at: string; before: string; after: string; files: Array<{ path: string; change: 'added' | 'changed' | 'removed' }>; undone?: boolean; /** Made without asking, or in a turn that didn't finish: not in the game until the user puts it there. */ held?: boolean; /** What it does, in a line the agent wrote for the export's readme. */ summary?: string; /** This is an Undo; the changes (by id) that were undone already before it, to go back to when it's undone itself. */ undoneBefore?: string[] }
  | { kind: 'note'; id: string; at: string; text: string; tone?: 'error' }
  /** A mod the agent suggests the mod needs (or would help): the user installs it, or not. */
  | { kind: 'suggestion'; id: string; at: string; mod: StudioSuggestedMod; why: string; requirement: boolean; status: 'open' | 'installing' | 'done' | 'dismissed' | 'failed' }
  /** A program the agent needs that isn't installed, with a button to install it. */
  | { kind: 'setup'; id: string; at: string; tool: StudioToolId; why: string }
  /** A file the agent wants the user to look at (a picture, a model, a sound). */
  | { kind: 'preview'; id: string; at: string; path: string; root: 'mod' | 'work'; caption?: string }

/** A picture the user put in a message, kept in Himo's data folder (never in the mod). */
export interface StudioImage { file: string; name: string }

/** A mod a project's mod was made from, for the export's readme. */
export interface StudioCredit { name: string; author?: string; version?: string; url?: string }

export interface StudioSuggestedMod {
  name: string
  source?: RemoteSource
  modId?: string
  url?: string
  summary?: string
  thumbnail?: string
  /** It's installed already (by key): accepting only records it as a requirement. */
  installedKey?: string
}

export type StudioToolId = 'repak' | 'retoc' | 'cue4parse' | 'assetstudio' | 'wolvenkit'

export interface StudioToolStatus {
  id: StudioToolId
  name: string
  what: string
  site: string
  installed: boolean
  /** Himo's own copy (not one the user installed themselves). */
  own: boolean
  /** Himo has a build of it for this computer. */
  canInstall: boolean
  /** What to do when it hasn't. */
  otherwise: string
  /** What else installing it downloads. */
  note?: string
}

/** What a mod's .pak or .utoc holds; `missing` when the tool to read it isn't installed. */
export interface ArchiveListing { entries: string[]; missing?: StudioToolId; error?: string; /** Said in place of "It's empty" (an IoStore mod's stub .pak). */ note?: string }

/** A mod asset turned into something Himo can show: files under the himo-mod://x/<id>/ link. */
export interface AssetPreview {
  id?: string
  files: string[]
  missing?: StudioToolId
  error?: string
  /** Said under it (that it isn't quite the thing asked for). */
  note?: string
  /** For a mesh: the exported pictures (paths among `files`) to put on each of its materials, by
   *  the material's name in the model ('*' for any). */
  materials?: Record<string, { color?: string; normal?: string }>
  /** Read along with the game's own files. */
  withGame?: boolean
  /** The mod's own file can't be read along with the game's (only on its own). */
  modUnreadable?: boolean
}

/** A file of a Studio mod, for the Files list. */
export interface StudioFile {
  path: string
  size: number
  /** A Unity asset bundle (known by its contents): an archive Look inside opens. */
  unity?: boolean
  /** When it last changed, so what was shown of it before a change isn't shown after. */
  changed?: number
}

export interface StudioProject {
  id: string
  gameId: string
  /** The mod being made (a fork, or a new mod), by key. */
  modKey: string
  name: string
  agent: StudioAgentId
  /** The agent's own conversation id, to carry on from where it left off. */
  sessionId?: string
  forkedFrom?: string
  /** What Claude Code may do without asking (Codex never asks). Unset: the Settings default. */
  permission?: StudioPermission
  createdAt: string
  updatedAt: string
  running: boolean
  items: StudioItem[]
  /** Made from two mods: the second one's name, and the files both had. */
  mashup?: { name: string; overlaps: string[] }
  /** The snapshot from before the turn now running, to find its changes if Himo closes meanwhile. */
  turnStart?: string
}

/** `ask`: asks before every change. `edits`: edits the mod's files freely, asks for anything else. */
export type StudioPermission = 'ask' | 'edits'

export type StudioSummary = Pick<StudioProject, 'id' | 'gameId' | 'modKey' | 'name' | 'agent' | 'createdAt' | 'updatedAt' | 'running'> & { gameName: string }

/** What the main process pushes to the window. */
export interface HimoEvents {
  /** A Studio project changed (a message streaming in, an approval asked for…). */
  studio: StudioProject
  jobs: Job[]
  /** What agents asked for that waits for the user's answer. */
  'agent-requests': AgentRequest[]
  'mod-for-me': ModForMe
  'game-changed': string
  'games-changed': void
  account: AccountState
  toast: { kind: 'info' | 'error' | 'success'; message: string }
  update: UpdateState
  /** A Nexus download Himo didn't ask for (a site's Mod Manager Download button): asked about first. */
  'confirm-install': { token: string; source: 'nexus' | 'gamebanana'; gameId: string; gameName: string; modId: string; fileId: string }
  navigate: string
}
