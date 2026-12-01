# Roadmap

## AI Modder

Fork a mod and change it by describing the change: *“this sword is blue; make it red”*, *“merge these two outfit mods”*, *“translate this mod’s text to Spanish”*.

- **It runs on the user’s own coding agent, not an API.** Himo looks for an installed CLI (`claude` from Claude Code, `codex` from OpenAI’s Codex CLI) and runs it inside the fork’s folder, as T3 Code does. It uses the user’s existing sign-in and plan, with no API keys in Himo and nothing sent anywhere by Himo itself.
  - Claude Code: `claude -p "<task>" --output-format stream-json --verbose`, with the fork’s folder as the working directory. The JSON stream drives a chat panel in Himo, showing messages, tool calls and the files it touches.
  - Codex: `codex exec --json "<task>"`.
  - Permissions: the agent only gets the fork’s folder (`--add-dir` / working directory), and edits need the user’s approval in Himo’s panel, through the CLI’s permission prompt or plan mode.
- **Forks are already plain folders** (`steamapps/himo/<appid>/mods/<key>/`), copies rather than hardlinks, so editing one never touches the original. *Fork* in the mod list makes one now. The AI Modder adds a chat panel on a fork, a diff of what changed, *Deploy* to try it in the game, and *Undo* back to any earlier state (a git repo inside the fork).
- **Context Himo hands the agent.** The game, the original mod’s page and files, and the game’s profile (where mods go). Also tools for the formats mods use, found on the PC or offered to download:
  - textures: `texconv` (DDS), ImageMagick;
  - Unity: UnityPy for asset bundles;
  - Bethesda: Spriggit or xEdit scripts for plugins;
  - Ren’Py: `unrpa`.
- **Mashups.** Fork two mods into one; the agent resolves where they overlap.
- **Sharing.** A fork can be exported as a zip with its changes listed, giving credit to the original authors. Uploading to the sites is left to the user, following each site’s rules on derivatives.

## AI install helper

*Install with AI*, next to Install on a mod's page (a menu on the button), for mods that don't install cleanly by themselves. Like the AI Modder it runs on the user's own `claude` or `codex` CLI, never an API.

- **Installing.** The agent reads the mod's page and readme, looks inside the download, and works out where the files go: the folder layout, which optional files to pick, steps the author describes ("copy the contents of `Data` into…", "rename this"). It proposes a plan in Himo's panel; the user approves it before anything is placed. Files still go through Himo's staging, so the mod can be turned off, reordered and uninstalled like any other, and nothing is written to the game folder directly.
- **Requirements.** It reads requirements the site doesn't list in a structured way (prose like "needs X 1.2 or newer"), checks what's installed, and offers to install what's missing.
- **Recommendations.** Mods that go with this one: compatibility patches for mods already installed, popular companions, and fixes the author or comments point to. Suggestions only, each with why, installed with a click.
- **Problems.** If the game or mod reports errors after installing (a loader's log, a crash), the agent can read the log and suggest what's wrong.

## Before a public launch

- **Code signing.** macOS: a Developer ID Application certificate and notarization (no extra cost on the Apple Developer Program), which also lets the Mac build update itself. Windows: SignPath Foundation (free for open source) or Azure's signing service (about $10 a month). Certificates go in GitHub secrets, never in the repository.

- **Register Himo with Nexus Mods** and switch to its sign-in (SSO). Their API policy only tolerates personal API keys while an app is being tested; see [docs/nexus.md](docs/nexus.md). The SSO code is in place and turns on with the slug.

- **GameBanana 1-Click.** Himo already installs from GameBanana's 1-Click links (`himo:https://gamebanana.com/mmdl/<file>,Mod,<mod>`), asking first. GameBanana sets which mod manager each game's *1-Click Install* button opens: ask them (per game, or as a manager for any game) to use the scheme `himo`.

## Next

- **Bethesda load order:** manage `plugins.txt` and `loadorder.txt`, sort with LOOT’s masterlist, and show missing masters.
- **Sharing profiles:** a link to a profile that someone else can open to install the same mods (a small public read through the account backend).
- **Mods outside the game folder:** Baldur’s Gate 3 (AppData `Mods` and `modsettings.lsx`), and games that read from Documents.
- **Mod loaders as dependencies:** offer SMAPI, Script Extender, Mod Engine 2 and BepInEx when a game’s mods need them.
- **Windows patch installers on Linux and macOS:** run Shiori’s `.exe` patches in the game’s Proton prefix or Wine bottle.
- **Retiring Shiori Patches for Windows:** import its `shiori-patches/<appid>/record.json` installs so existing users move over.
