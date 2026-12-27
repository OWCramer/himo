// Builds a made-up Steam library for the smoke test: a few games Himo knows, one with two
// staged mods. Usage: node scripts/fake-steam.mjs <folder>, then run Himo with
// HIMO_STEAM_ROOT=<folder> (and HIMO_SCREENSHOTS=<dir> to capture each page and quit).
import { copyFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { f4seData, fakeDll, fakeExe, fakePlugin } from './fake-pe.mjs'

const root = resolve(process.argv[2] ?? 'fake-steam')
const apps = join(root, 'steamapps')

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

write(join(apps, 'libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${root.replaceAll('\\', '\\\\')}"\n\t}\n}\n`)

const games = [
  [489830, 'The Elder Scrolls V: Skyrim Special Edition', 'Skyrim Special Edition', ['SkyrimSE.exe', 'Data/Skyrim.esm']],
  [413150, 'Stardew Valley', 'Stardew Valley', ['Stardew Valley.exe', 'Mods/.keep']],
  [1966720, 'Lethal Company', 'Lethal Company', ['Lethal Company.exe']],
  [367520, 'Hollow Knight', 'Hollow Knight', ['hollow_knight.exe']],
  [402180, 'Sakura Swim Club', 'Sakura Swim Club', ['Sakura Swim Club.exe', 'game/script.rpa']],
  // Fallout 4 as it is now, with mods made for it before its last update (see below).
  [377160, 'Fallout 4', 'Fallout 4', ['Fallout4Launcher.exe']],
  // Steam keeps PEAK's artwork in hashed folders; NieR's name has a colon and a ™.
  [3527290, 'PEAK', 'PEAK', ['PEAK.exe']],
  [524220, 'NieR:Automata™', 'NieRAutomata', ['NieRAutomata.exe']],
  // A Unity IL2CPP game, with a BepInEx plugin installed but no BepInEx (the installed list says so).
  [2527500, 'MiSide', 'MiSide', ['MiSide.exe', 'UnityPlayer.dll', 'GameAssembly.dll']],
  // An Unreal Engine game, with a .pak mod staged in its root (where Himo 0.1.4 put them).
  [3000001, 'DragonSword: Awakening', 'DragonSword Awakening', ['DS.exe', 'Engine/Binaries/ThirdParty/x.dll', 'DS/Content/Paks/DS-Windows.pak']],
]

for (const [appId, name, dir, files] of games) {
  write(join(apps, `appmanifest_${appId}.acf`), `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"name"\t\t"${name}"\n\t"StateFlags"\t\t"4"\n\t"installdir"\t\t"${dir}"\n\t"buildid"\t\t"1"\n}\n`)
  for (const f of files) write(join(apps, 'common', dir, f), 'vanilla')
}

// Two staged mods for Skyrim, both on; the second overrides one of the first's files.
const himo = join(apps, 'himo', '489830')
write(join(himo, 'mods', 'a1b2c3d4', 'Data', 'SkyUI_SE.esp'), 'skyui')
write(join(himo, 'mods', 'a1b2c3d4', 'Data', 'Interface', 'skyui.swf'), 'skyui')
write(join(himo, 'mods', 'e5f6a7b8', 'Data', 'Interface', 'skyui.swf'), 'patched')
const now = new Date().toISOString()
write(join(himo, 'state.json'), JSON.stringify({
  mods: [
    { key: 'a1b2c3d4', source: 'nexus', sourceId: '12604', fileId: '35407', name: 'SkyUI', version: '5.2SE', author: 'SkyUI Team', url: 'https://www.nexusmods.com/skyrimspecialedition/mods/12604', enabled: true, priority: 1, installedAt: now, files: 2 },
    { key: 'e5f6a7b8', source: 'local', sourceId: 'SkyUI Patch', name: 'SkyUI Patch', enabled: true, priority: 2, installedAt: now, files: 1 },
  ],
  deployment: null,
}, null, 2))

const miside = join(apps, 'himo', '2527500')
write(join(miside, 'mods', 'c9d0e1f2', 'BepInEx', 'plugins', 'MitaOutfits', 'MitaOutfits.dll'), 'plugin')
write(join(miside, 'state.json'), JSON.stringify({
  mods: [{ key: 'c9d0e1f2', source: 'gamebanana', sourceId: '500000', name: 'Mita Outfits', author: 'someone', enabled: true, priority: 1, installedAt: now, files: 1 }],
  deployment: null,
}, null, 2))

const ds = join(apps, 'himo', '3000001')
write(join(ds, 'mods', 'a0b1c2d3', 'JPVoice_Characters_P.pak'), 'voice')
write(join(ds, 'mods', 'a0b1c2d3', 'JPVoice_Characters_P.utoc'), 'voice')
// A Ren'Py archive (Look inside reads it without any tool).
mkdirSync(join(ds, 'mods', 'f0e1d2c3', 'game'), { recursive: true })
copyFileSync(new URL('../tests/fixtures/renpy8.rpa', import.meta.url), join(ds, 'mods', 'f0e1d2c3', 'game', 'extras.rpa'))
// A mod that comes in two versions side by side ("select one to install").
for (const v of ['White', 'Black']) for (const ext of ['pak', 'utoc', 'ucas']) write(join(ds, 'mods', 'b4c5d6e7', 'DS', 'Content', 'Paks', '~mods', `Remielle_${v}_P.${ext}`), v)
write(join(ds, 'state.json'), JSON.stringify({
  mods: [
    { key: 'a0b1c2d3', source: 'nexus', sourceId: '103', name: 'Japanese voice Dub', enabled: true, priority: 1, installedAt: now, files: 2 },
    { key: 'b4c5d6e7', source: 'nexus', sourceId: '6160', name: 'Remielle', enabled: true, priority: 2, installedAt: now, files: 6 },
    { key: 'f0e1d2c3', source: 'local', sourceId: 'extras', name: 'Extras Archive', enabled: false, priority: 0, installedAt: now, files: 1 },
  ],
  deployment: null,
}, null, 2))

// Fallout 4: a mod whose own installer never ran, .dll mods without a script extender (one too old
// for this version of the game, one that needs Address Library), and a patch before what it patches.
const fo4 = join(apps, 'common', 'Fallout 4')
write(join(fo4, 'Fallout4.exe'), fakeExe('1.11.240.0'))
write(join(fo4, 'Data', 'Fallout4.esm'), fakePlugin([], 1))
const fallout = join(apps, 'himo', '377160')
const armor = join(fallout, 'mods', 'd1e2f3a4', 'Data')
cpSync(new URL('../tests/fixtures/fomod', import.meta.url), armor, { recursive: true })
for (const f of ['Core/VaultArmor.esp', 'Extras/Patch.esp']) write(join(armor, f), fakePlugin(['Fallout4.esm']))
for (const f of ['Core/Meshes/armor.nif', 'Textures 2K/armor.dds', 'Textures 4K/armor.dds', 'Extras/glow.dds', 'Extras/normal.dds', 'Extras/light.txt']) write(join(armor, f), f)
const plugins = ['Data', 'F4SE', 'Plugins']
write(join(fallout, 'mods', 'b2c3d4e5', ...plugins, 'OldFixes.dll'), fakeDll(['F4SEPlugin_Query', 'F4SEPlugin_Load']))
write(join(fallout, 'mods', 'c3d4e5f6', ...plugins, 'HighFps.dll'), fakeDll(['F4SEPlugin_Load', 'F4SEPlugin_Version'], f4seData({ address: 4, structure: 4 })))
write(join(fallout, 'mods', 'a4b5c6d7', 'Data', 'Weapons.esp'), fakePlugin(['Fallout4.esm']))
write(join(fallout, 'mods', 'a4b5c6d7', 'Data', 'Textures', 'gun.dds'), 'gun')
write(join(fallout, 'mods', 'e5f6a7b9', 'Data', 'Weapons Patch.esp'), fakePlugin(['Fallout4.esm', 'Weapons.esp']))
write(join(fallout, 'state.json'), JSON.stringify({
  mods: [
    { key: 'd1e2f3a4', source: 'local', sourceId: 'Vault Armor', name: 'Vault Armor', enabled: true, priority: 5, installedAt: now, files: 9 },
    { key: 'a4b5c6d7', source: 'local', sourceId: 'Weapons', name: 'Weapons', enabled: true, priority: 4, installedAt: now, files: 2 },
    { key: 'e5f6a7b9', source: 'local', sourceId: 'Weapons Patch', name: 'Weapons Patch', enabled: true, priority: 3, installedAt: now, files: 1 },
    { key: 'b2c3d4e5', source: 'nexus', sourceId: '900001', name: 'Old Fixes', enabled: true, priority: 2, installedAt: now, files: 1 },
    { key: 'c3d4e5f6', source: 'nexus', sourceId: '900002', name: 'High FPS Physics', enabled: true, priority: 1, installedAt: now, files: 1 },
  ],
  deployment: null,
}, null, 2))

console.log(root)
