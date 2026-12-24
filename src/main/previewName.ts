// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/**
 * A file name for something Himo makes from a mod, after the name the mod gives it: never a path,
 * nor a name Windows won't have. Different from those in `taken` (which it joins), any case.
 */
export function previewName(name: string, ext: string, taken = new Set<string>()): string {
  let base = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').slice(0, 80).replace(/[. ]+$/, '').replace(/^\.+/, '') || 'unnamed'
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = `_${base}`
  let file = `${base}.${ext}`
  for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${base} (${n}).${ext}`
  taken.add(file.toLowerCase())
  return file
}
