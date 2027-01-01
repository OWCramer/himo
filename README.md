# Himo 紐

One mod manager for your Steam games, on Windows, macOS and Linux. Himo browses and installs mods from **Nexus Mods**, **GameBanana**, **Thunderstore** and the **[Shiori patch list](https://github.com/OWCramer/shiori-patches)**, keeps them beside each game, and links them into its folder, so turning a mod off or removing it puts the game’s own files back.

*Himo* (紐) is the ribbon sewn into a book to keep your place: the sibling of a *shiori* (栞), the bookmark. Himo is where Shiori Patches is headed.

## What it does

- **Finds your games.** Every Steam library on the computer (on macOS, also CrossOver and Whisky bottles; on Linux and SteamOS, Flatpak Steam and Proton games), Epic Games, GOG and Heroic. **Add a game** takes any other folder. Games from other launchers borrow the Steam version’s artwork, catalog rules and account sync when Steam sells the same game.
- **Matches them to mod sites.** A curated list for well-known games ([`data/games.json`](data/games.json)), then by name, ignoring punctuation, ™ and edition or version words (“NieR:Automata™” is Nexus’s “NieR: Automata”). A game no site has under the same name gets a picker with each site’s closest games; **Link sites** searches each site, or takes a pasted link.
- **Shows each game’s artwork:** a picture you choose (**Change artwork**), your own Steam artwork, then Steam’s (from the PC, then Steam’s store), then [SteamGridDB](https://www.steamgriddb.com) with your free API key, by name for games Steam doesn’t sell.
- **Browses and installs.** Search, sort, descriptions, screenshots and file choice for each site, in one place.
  - **Nexus Mods:** browsing needs no account. Downloading needs Himo connected to your Nexus account: until Nexus Mods registers Himo, that's a personal API key in Settings, which [their policy](docs/nexus.md) allows while Himo is being tested. Premium accounts download straight away; free accounts click *Slow download* on the page Himo opens, and the `nxm://` link brings the download back. The site’s *Mod Manager Download* buttons work too.
  - **GameBanana:** no key needed, and each file is checked against GameBanana’s MD5.
  - **Thunderstore:** installs each package’s dependencies first (BepInEx included), laid out the way r2modman does.
  - **A link:** paste a link to a file, Google Drive, MEGA, Dropbox or WeTransfer, or a GitHub project (its latest Windows release). The link is kept, so restoring on another PC downloads it again.
  - **Shiori:** your VN patches, with plain links, Google Drive, MEGA, Dropbox and WeTransfer; SHA-256 checked. Patches inside an installer (NSIS) are unpacked without running it; another kind of installer only runs if it’s the download itself, its checksum matches and you say yes, on Windows. Patches that are Steam DLC show whether Steam has them installed (in the Installed tab too), and link to their store page.
- **Checks what mods need.** A mod's page lists its requirements from its site (Nexus Mods, GameBanana, Thunderstore), each marked installed, off or missing; missing ones install with it in a click. For Unity games, whose mods often list nothing, Himo reads the files: a BepInEx plugin needs BepInEx (5, or 6 for IL2CPP builds) and a `Mods/*.dll` MelonLoader, and the installed list says when one is missing, with a button that installs it from the loader's own releases.
- **Opens mod links inside Himo.** A link in a description, or a requirement, to a mod on a site Himo knows, for a game installed here, opens in Himo (with Back); anything else opens in the browser.
- **Runs Reloaded-II mods.** Mods with a `ModConfig.json` (Granblue Fantasy: Relink, Persona and others) go into Reloaded-II’s own Mods folder, on and in order as they are in Himo. Himo sets Reloaded-II up in a click (with Microsoft’s .NET Desktop Runtime, if it’s missing), gets the libraries mods need, and leaves mods you put there yourself alone. Windows only.
- **Knows where mods go, and lets you move them.** Archives that mirror the game’s folders go in at the root; Bethesda’s go in `Data`, Stardew’s in `Mods`, BepInEx plugins in folders of their own, and Unreal Engine games’ `.pak` files in `<Project>/Content/Paks/~mods` (blueprint mods in `LogicMods`, UE4SS script mods in UE4SS’s own `Mods` folder). Files left where the game won’t load them are pointed out. Each mod shows the folder it’s in; **Move** puts it in another folder of the game’s (one that suits the game, or any you pick), and can make that the folder for the game’s new mods.
- **Asks what to install.** Mods with an installer of their own (FOMOD, common for Fallout 4 and Skyrim) show their options, with the author’s pictures and suggestions. Updates keep what you chose, and you can choose again any time. Himo reads the installer’s list and runs nothing from it.
- **Checks a Bethesda game’s setup.** It sees which version of Fallout 4 or Skyrim SE you have and says which `.dll` mods won’t load in it, whether the script extender and Address Library match (and installs the right ones), which archives an older Fallout 4 can’t read, and how near you are to the plugin limit. Sort orders plugins by the [LOOT](https://loot.github.io) project’s rules, and their notes show beside each. Play starts the game with the script extender when it’s there.
- **Stages, then deploys with hardlinks.** Each mod is a plain folder beside the game (the same drive, which hardlinks need). Deploying links the enabled mods’ files into the game; game files they replace are moved to a backup first. Drives that can’t hardlink (FAT, exFAT) get copies.
- **Settles conflicts by order.** Drag mods up and down; the higher one wins a file both have. Each mod shows what it overrides.
- **Notices Steam.** If an update or Verify Files replaces a mod’s file, the game’s page says so and Deploy puts it back. Purge returns the game to Steam’s files.
- **Forks.** Make an editable copy of any mod, turned on in place of the original.
- **Mod It for Me.** Answer a few questions on a game’s page, and your own Claude Code or Codex finds mods that fit your taste and your PC, reads their pages, and shows you a list. It installs the ones you tick, and one click takes them all out again.
- **AI Studio.** Change a mod, combine two, or make a new one by describing it, with your own Claude Code or Codex. Add pictures to show what you mean, look over and undo each change, and export the result with a readme that credits the original ([more](ROADMAP.md)).
- **Works with your own AI agents.** Turn on *Let AI agents use Himo* in Settings, and Claude Code, Codex, Cursor and others on the same PC can find, install, update and remove mods for your games through Himo, asking you first or on their own ([how](docs/agents.md)).
- **Accounts.** Sign in with Steam to keep each game’s setup (which mods, from where, on or off, in what order) and your settings. On another PC, *Restore* installs the same mods. Mod files and API keys never leave the PC.
- **Updates itself** from GitHub: the Windows installer and the Linux AppImage in place. The macOS build isn’t signed yet, so it opens the release page instead. Settings → Updates picks the channel: **Release** follows GitHub releases; **Dev** gets a build of every change pushed to `main` (a pre-release numbered after the last release, so the next release still replaces it).

## Installing

From the [latest release](https://github.com/OWCramer/himo/releases/latest):

| | |
|---|---|
| Windows | `Himo-Setup-<version>-x64.exe` (or `-arm64`). Per user, no admin prompt. Not code-signed yet: SmartScreen may ask (**More info → Run anyway**). |
| macOS | `Himo-<version>-mac.dmg` (Apple silicon and Intel). Not notarized yet: the first time, right-click Himo → **Open**. |
| Linux | `Himo-<version>-x86_64.AppImage` (or `arm64`): `chmod +x` it and run it. It updates itself. Or the `.deb`. |

The AppImage registers itself for `himo://` (Steam sign-in) and `nxm://` links each time it starts, so it works on SteamOS’s Desktop Mode too. Saving keys and staying signed in need a keyring (KWallet or GNOME Keyring); Himo says so when there isn’t one.

## Building

Node 24 or newer.

```bash
npm install
npm run dev          # the app with hot reload
npm test             # unit tests (HIMO_LIVE=1 npm test also calls the real mod sites)
npm run typecheck
npm run dist         # installers for this OS into dist/
```

`node scripts/fake-steam.mjs <folder>` makes a fake Steam library. Run Himo with `HIMO_STEAM_ROOT=<folder>` to use it, and `HIMO_SCREENSHOTS=<dir>` to screenshot each page and quit: CI does this on all three systems on every push.

Accounts need a Supabase project; see [docs/accounts.md](docs/accounts.md). Without one, Himo builds and works without accounts. Nexus Mods sign-in needs the slug Nexus issues on registration; see [docs/nexus.md](docs/nexus.md), which also covers how Himo follows Nexus’s API policy.

## How it’s put together

```
src/main/        Electron main process: everything that touches disk or network
  steam/         Steam libraries and app manifests (KeyValues), bottles, Proton
  sources/       Nexus Mods (v3 REST, v2 GraphQL, v1 for downloads), GameBanana (apiv11), Thunderstore, Shiori
  download/      Resumable downloads; Google Drive, MEGA (decrypted, MAC-checked), WeTransfer
  mods/          layout.ts (where an archive's files go), staging.ts, deploy.ts (hardlinks)
  account.ts     Supabase sign-in and sync     updates.ts   electron-updater
src/preload/     The typed bridge (HimoApi in src/shared/types.ts)
src/renderer/    React + Tailwind UI
supabase/        Database (row-level security) and the Steam sign-in edge function
```

Each game’s Himo folder is on the game’s drive, outside Steam’s folders: `<drive>:\Himo\<appid>\` on Windows, `<library>/Himo/<appid>/` on Linux and macOS (Himo’s data folder for Steam’s own library). It holds `state.json`, `mods/<key>/`, `backup/` and `downloads/`. Himo 0.1 kept it in `steamapps/himo/<appid>/` and moves it from there once.

## Licence

MPL-2.0, like Shiori.
