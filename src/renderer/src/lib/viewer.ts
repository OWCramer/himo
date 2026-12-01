import { useSyncExternalStore } from 'react'
import type { ModSummary, ModTarget } from '@shared/types'
import { himo } from './api'

/** The mod page drawer: what it shows, and the mods it came through (Back returns to them). */
export interface Viewing extends ModTarget {
  /** What the list already knew, shown while the page loads. */
  summary?: ModSummary
}

let stack: Viewing[] = []
/** Pages Back left, newest last: Forward returns to them (until another mod is opened). */
let ahead: Viewing[] = []
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

export const viewer = {
  open(target: Viewing): void { stack = [target]; ahead = []; emit() },
  push(target: Viewing): void { stack = [...stack, target]; ahead = []; emit() },
  /** The mod before this one; from the first, closes the pane (Forward opens it again). */
  back(): void {
    const left = stack[stack.length - 1]
    if (!left) return
    ahead = [...ahead, left]
    stack = stack.slice(0, -1)
    emit()
  },
  forward(): void {
    const next = ahead[ahead.length - 1]
    if (!next) return
    ahead = ahead.slice(0, -1)
    stack = [...stack, next]
    emit()
  },
  isOpen: (): boolean => stack.length > 0,
  close(): void { stack = []; ahead = []; emit() },
}

export function useViewer(): { current: Viewing | undefined; depth: number } {
  const s = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => stack)
  return { current: s[s.length - 1], depth: s.length }
}

/**
 * A link clicked inside Himo (a mod's description, a requirement): a mod on a site Himo knows,
 * for a game installed here, opens in the drawer; anything else opens in the browser.
 */
export async function followLink(url: string, fromGameId?: string): Promise<void> {
  const target = /^https?:\/\//i.test(url) ? await himo.resolveModLink(url, fromGameId).catch(() => null) : null
  if (target) viewer.push(target)
  else void himo.openUrl(url)
}
