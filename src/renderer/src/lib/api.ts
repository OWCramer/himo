import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { HimoEvents } from '@shared/types'

export const himo = window.himo

export function useHimoEvent<K extends keyof HimoEvents>(event: K, listener: (payload: HimoEvents[K]) => void): void {
  useEffect(() => himo.on(event, listener), [event, listener])
}

export function useGames() {
  return useQuery({ queryKey: ['games'], queryFn: () => himo.listGames(), refetchOnWindowFocus: 'always' })
}

export function useGame(id: string | undefined) {
  return useQuery({ queryKey: ['game', id], queryFn: () => himo.getGame(id!), enabled: !!id })
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => himo.getSettings() })
}

export function useAccount() {
  return useQuery({ queryKey: ['account'], queryFn: () => himo.account() })
}

export function useJobs() {
  return useQuery({ queryKey: ['jobs'], queryFn: () => himo.jobs() })
}

/** Keeps the cached answers fresh as the main process reports changes. */
export function useLiveUpdates(): void {
  const client = useQueryClient()
  useEffect(() => {
    const offs = [
      himo.on('jobs', (jobs) => client.setQueryData(['jobs'], jobs)),
      himo.on('account', (account) => client.setQueryData(['account'], account)),
      himo.on('game-changed', (id) => {
        void client.invalidateQueries({ queryKey: ['game', id] })
        void client.invalidateQueries({ queryKey: ['mod-files', id] })
        void client.invalidateQueries({ queryKey: ['games'] })
      }),
      himo.on('mod-for-me', (m) => client.setQueryData(['mod-for-me', m.gameId], m)),
      himo.on('games-changed', () => void client.invalidateQueries({ queryKey: ['games'] })),
      himo.on('studio', (p) => {
        client.setQueryData(['studio', p.id], p)
        void client.invalidateQueries({ queryKey: ['studio-projects'] })
        void client.invalidateQueries({ queryKey: ['mod-files', p.gameId] })
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [client])
}

/** Errors from the main process arrive as "Error invoking remote method 'x': Error: message". */
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
