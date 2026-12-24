# Roadmap

## AI Studio

**Shipped:** an *AI Studio* page: pick a game, start from a copy of a mod or a new one, and describe the change. It runs the user's own `claude` or `codex` in the mod's folder. `@` points the agent at other installed mods (read through Himo's MCP server, which only reads). Claude Code's requests to change files come to the chat as Allow/Don't Allow. Each change is snapshotted, with a diff and Undo, and *Try in Game* deploys it. The agent can search Nexus, GameBanana and Thunderstore, and suggest mods (requirements or helpers) that the user installs from a card in the chat. It can show pictures, textures (DDS incl. BC7, TGA), 3D models and sounds, which have viewers in the chat and in the Files panel, with before and after. For Unreal games it uses repak and retoc (installed on a click from their pinned releases) to unpack and repack .pak and .utoc files in a work folder. Export saves the mod as a zip, with a readme listing the changes and crediting the original mods and authors. Pictures can be pasted, dropped or picked into a message. A mod can start from two at once (a mashup), the agent working out where they overlap.

Next:
- **More format tools** on the same install-on-a-click footing: `texconv` (DDS) and ImageMagick for textures, and Spriggit or xEdit scripts for Bethesda plugins. (Done: CUE4Parse for Unreal meshes and textures, AssetStudioModCLI for Unity asset bundles on Windows, WolvenKit for Cyberpunk 2077's .archive files, and Himo's own readers for Ren'Py's .rpa, Unity's asset bundles, Bethesda's .ba2 and .bsa, and .nif meshes from Oblivion to Fallout 4.)
- **Uploading** an exported mod stays with the user, following each site's rules on derivatives.

## AI install helper

*Install with AI*, next to Install on a mod's page (a menu on the button), for mods that don't install cleanly by themselves. Like the AI Modder it runs on the user's own `claude` or `codex` CLI, never an API.

- **Installing.** The agent reads the mod's page and readme, looks inside the download, and works out where the files go: the folder layout, which optional files to pick, steps the author describes ("copy the contents of `Data` into…", "rename this"). It proposes a plan in Himo's panel; the user approves it before anything is placed. Files still go through Himo's staging, so the mod can be turned off, reordered and uninstalled like any other, and nothing is written to the game folder directly.
- **Requirements.** It reads requirements the site doesn't list in a structured way (prose like "needs X 1.2 or newer"), checks what's installed, and offers to install what's missing.
- **Recommendations.** Mods that go with this one: compatibility patches for mods already installed, popular companions, and fixes the author or comments point to. Suggestions only, each with why, installed with a click.
- **Problems.** If the game or mod reports errors after installing (a loader's log, a crash), the agent can read the log and suggest what's wrong.

## Before a public launch

- **Code signing.** Windows: Azure Trusted Signing is wired into the build (docs/signing.md) and turns on once its Azure account is set up. macOS: a Developer ID Application certificate and notarization (no extra cost on the Apple Developer Program), which also lets the Mac build update itself; certificates go in GitHub secrets, never in the repository.

- **Register Himo with Nexus Mods** and switch to its sign-in (SSO). Their API policy only tolerates personal API keys while an app is being tested; see [docs/nexus.md](docs/nexus.md). The SSO code is in place and turns on with the slug.

- **GameBanana 1-Click.** Himo already installs from GameBanana's 1-Click links (`himo:https://gamebanana.com/mmdl/<file>,Mod,<mod>`), asking first. GameBanana sets which mod manager each game's *1-Click Install* button opens: ask them (per game, or as a manager for any game) to use the scheme `himo`.

## Next

- **Bethesda load order, further:** sorting with LOOT’s masterlist (Himo sorts masters first and each plugin after what it needs), `loadorder.txt` and file times for the older games' order, and Morrowind. (Done: plugins.txt, missing masters, the loose-files .ini lines, script extender detection.)
- **Bethesda meshes, further:** Starfield's external `.mesh` files, Morrowind's meshes, and the normal maps of Skyrim's bodies (`_msn`, in the model's own directions). (Done: Oblivion, Fallout 3/New Vegas and Skyrim LE, and normal maps.)
- **Sharing profiles:** a link to a profile that someone else can open to install the same mods (a small public read through the account backend).
- **Mods outside the game folder:** Baldur’s Gate 3 (AppData `Mods` and `modsettings.lsx`), and games that read from Documents.
- **Mod loaders as dependencies:** offer SMAPI, Script Extender, Mod Engine 2 and BepInEx when a game’s mods need them.
- **Windows patch installers on Linux and macOS:** run Shiori’s `.exe` patches in the game’s Proton prefix or Wine bottle.
- **Retiring Shiori Patches for Windows:** import its `shiori-patches/<appid>/record.json` installs so existing users move over.

- **Himo's own Unity bundle reader, further:** what still goes to AssetStudioModCLI: sounds, Crunch and phone (ASTC, ETC) textures, compressed meshes, sprites cut from their picture, bundles without type trees, `SerializeReference` data, and Unity 6.5's newer files. (Done: UnityFS bundles from Unity 5.3 to 6.0, textures, meshes, whole models with their main textures, text and data.)
- **Deploys off the main thread**, so a big one doesn't freeze the window (the deploy journal already makes a killed deploy safe).
- **Codex in AI Studio** can read the whole disk in its `workspace-write` sandbox and never asks; its changes are held out of the game until Put in Game. A tighter sandbox when Codex offers one.
- **Himo's own Cyberpunk .archive lister**, so listing works without WolvenKit (which Smart App Control may block, being unsigned). Previews would still need WolvenKit: the archives are Oodle-compressed.
