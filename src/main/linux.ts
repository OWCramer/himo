// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * On Linux, browsers hand himo:// (Steam sign-in) and nxm:// (Nexus downloads) links to an app
 * through a .desktop file. The .deb installs one; an AppImage doesn't, so it writes its own (to
 * ~/.local/share/applications) and registers it for both, every launch, in case it moved.
 */
export function registerAppImage(appImage: string, nxm: boolean): void {
  const home = homedir()
  const apps = join(process.env.XDG_DATA_HOME || join(home, '.local/share'), 'applications')
  const icons = join(process.env.XDG_DATA_HOME || join(home, '.local/share'), 'icons')
  const file = join(apps, 'himo.desktop')
  const icon = join(icons, 'himo.png')
  const schemes = ['x-scheme-handler/himo', ...(nxm ? ['x-scheme-handler/nxm'] : [])]
  const desktop = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Himo',
    'Comment=One mod manager for your games',
    // Quoted for paths with spaces; %u is the link being opened.
    `Exec="${appImage.replace(/(["\\`$])/g, '\\$1')}" %u`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=Game;Utility;',
    `MimeType=${schemes.join(';')};`,
    'StartupWMClass=Himo',
    '',
  ].join('\n')
  try {
    mkdirSync(apps, { recursive: true })
    mkdirSync(icons, { recursive: true })
    const bundled = process.resourcesPath ? join(process.resourcesPath, 'app.asar', 'resources', 'icon-glyph.png') : ''
    if (bundled && existsSync(bundled)) copyFileSync(bundled, icon)
    const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
    if (current !== desktop) writeFileSync(file, desktop)
    for (const scheme of schemes) execFile('xdg-mime', ['default', 'himo.desktop', scheme], () => {})
    execFile('update-desktop-database', [apps], () => {})
  } catch {
    // A read-only home, or no xdg-utils: links just won't open Himo.
  }
}
