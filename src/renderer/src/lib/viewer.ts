import { useSyncExternalStore } from 'react'
import type { ModSummary, ModTarget } from '@shared/types'
import { himo } from './api'

/** The mod page drawer: what it shows, and the mods it came through (Back returns to them). */
export interface Viewing extends ModTarget {
  /** What the list already knew, shown while the page loads. */
  summary?: ModSummary
}

let stack: Viewing[] = []
const listeners = new Set<() => void>()
const emit = (): void => listeners.forEach((l) => l())

export const viewer = {
  open(target: Viewing): void { stack = [target]; emit() },
  push(target: Viewing): void { stack = [...stack, target]; emit() },
  /** The mod before this one; from the first, closes the pane. */
  back(): void { stack = stack.slice(0, -1); emit() },
  isOpen: (): boolean => stack.length > 0,
  close(): void { stack = []; emit() },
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
