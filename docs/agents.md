# Himo for your own AI agents

Himo has an MCP server that AI agents on the same computer can connect to: Claude Code, Codex, Cursor, and others that take MCP servers over HTTP.

## Connecting one

1. In Himo, turn on **Settings → Other AI agents → Let AI agents use Himo**.
2. Pick your agent, press **Copy**, and do what it says there.
3. Start the agent again.

The agent starts a small part of Himo itself (`Himo --agent-bridge`, without a window), so the tools are there even while Himo is closed; Himo opens when the agent first uses one. An agent connected with an older Himo's setup still works, but only while Himo is open: to change that, remove its `himo` server and copy the setup again. For agents that can't start a program, **HTTP** has the address instead. While Himo updates itself that part of it closes too, so start the agent again afterwards.

Then ask it something like “find an ultrawide fix for FF7 Remake and install it”.

## What an agent can do

| Tool | |
|---|---|
| `list_games` | The games on this computer, and which mod sites each is on |
| `list_installed_mods` | A game's mods: which file of each page, on or off, updates, what they're missing, clashes |
| `search_mods` | Searches Nexus Mods, GameBanana, Thunderstore and Shiori. On Nexus also by category, and what's trending |
| `get_mod` | A mod's page: description, files (which are installed, and what installing one would replace), changes, requirements, what's inside each file (on Nexus Mods), and a note on files from before the game's last main version |
| `install_mod` | Installs a mod, or several files of one, and the requirements that are missing; switched off, if asked |
| `install_from_link` | Installs from a download outside the mod sites (GitHub, Google Drive, a file's link) |
| `set_mod_enabled` | Turns a mod on or off |
| `update_mods` | Updates a game's mods |
| `choose_version` | For a mod that comes in versions to pick from (colours, sizes): which one is in the game |
| `choose_options` | For a mod whose own installer asks what to put in: answers it, or runs it again to choose differently |
| `check_game` | Bethesda's games: the game's version, script extender, plugin count and load order, LOOT's notes, and what would stop mods from working |
| `change_plugins` | Bethesda's games: sorts the load order by LOOT's rules, turns plugins on or off, moves one, allows loose files |
| `list_mod_files` | The files each mod puts in the game, where two mods clash, and a warning for files the game won’t load from where they are |
| `remove_mod` | Uninstalls a mod |
| `request_status` | How installs, updates and removals are going, with progress and speed; it can wait for them to finish |

A mod page often has several files. Each one installed is a mod of its own, with its own key, so it can be turned off, updated and removed by itself. Installing a file only replaces another when it's a newer version of it, or when the agent names the one to `replace`, and the answer says what was replaced.

For [Reloaded-II](https://github.com/Reloaded-Project/Reloaded-II) mods (Granblue Fantasy: Relink, Persona…), an install whose mod can't load yet is answered with `installed_but_wont_load` and what's missing, not `installed`.

Every answer is JSON. Ones with text from mod sites start with a `notice` field that says so.

Patches that come as a program of their own (an `.exe`) have to be installed by you, in Himo.

With a free Nexus Mods account you click *Slow download* on the page Himo opens, once for each file. Himo doesn't do that for you, and tells agents not to: Nexus's [terms](https://help.nexusmods.com/article/18-terms-of-service) ban bots and automated tools from its site. With Nexus Premium, downloads start by themselves.

## Ask or Auto

- **Ask** (how it starts): each install, update and removal comes up in Himo first. When an agent asks for several, one click allows them all.
- **Auto:** Himo goes ahead, and shows a short message for each. The agent is told to ask you, in its own chat, before it installs a file from outside the mod sites or removes a mod that can't be downloaded again (your own file, or your edited copy). Himo can't check that it really asked.

Turning a mod on or off, and changing plugins, never asks.

## Safety

- It's off until you turn it on, and listens on `127.0.0.1:47641` only, so other computers can't reach it. Web pages are refused.
- An agent needs the key that **Copy** puts in its setup. It's kept in the system's keychain. **New Key** shuts out every agent that has the old one.
- Mod pages are written by strangers, and one could try to trick an agent. With Ask, nothing changes until you say so. Auto gives that protection up.
- Links have to be `https://` and on the web: not to this computer or its network.
- The sites you turned off, and 18+ mods if you have them off, stay off for agents too.

The code is in `src/main/agentAccess.ts`; `src/main/bridge.ts` is the part agents start; `src/main/studio/mcp.ts` has the server.
