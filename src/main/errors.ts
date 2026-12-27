// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/** A file-system error as something a person can act on; other errors keep their message. */
export function friendlyError(e: unknown): string {
  const err = e as NodeJS.ErrnoException
  const path = err.path ? ` (${err.path.split(/[\\/]/).slice(-2).join('/')})` : ''
  switch (err.code) {
    case 'EBUSY':
    case 'EPERM':
    case 'EACCES':
      // Files Himo was just unpacking: nothing to do with the game.
      if (/[\\/]\.work-|\.incoming([\\/]|$)/.test(err.path ?? '')) return `Another program was using a file Himo had just unpacked${path}. That’s often a virus scanner having a look: try again.`
      return `A file is in use or read-only${path}. If the game is running, close it, then try again.`
    case 'ENOSPC':
      return 'The drive is full.'
    case 'ENOENT':
      return `A file is missing${path}.`
    default:
      return err.message ?? String(e)
  }
}
