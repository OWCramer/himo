// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { SourceError } from './http'
import { partKey } from './types'

interface Named { id: string; name: string; old?: boolean }

/**
 * Which of a mod's files to install, the page's main one first in `files`:
 *   extra.part, extra.file   the installed file's name without its version (see partKey)
 *   extra.from               the installed file's id, for one installed before Himo kept its name
 * An update follows the file the user has (a 2K version stays the 2K version) and never swaps it
 * for another: when it can't tell which one that is now, the user picks.
 */
export function pickFile<T extends Named>(files: T[], extra: Record<string, string>): T | undefined {
  const same = (key: string): T | undefined => files.find((f) => !f.old && partKey(f.name) === key)
  const gone = (): never => { throw new SourceError('The file you have isn’t on the mod’s page under that name any more. Open the page and pick the one you want.') }
  const key = extra.part || extra.file
  if (key) return same(key) ?? gone()
  const from = files.find((f) => f.id === extra.from)
  if (!from || from === files[0]) return files[0]
  const current = files.filter((f) => !f.old)
  return same(partKey(from.name)) ?? (current.length === 1 ? current[0] : gone())
}

/** What to remember of the chosen file: its name, unless it's the page's main one. */
export function chosenFile(files: Named[], file: Named): string | undefined {
  return file.id === files[0]?.id ? undefined : partKey(file.name) || undefined
}
