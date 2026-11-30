import type { HimoApi, HimoEvents } from '../shared/types'

declare global {
  interface Window {
    himo: HimoApi & {
      on<K extends keyof HimoEvents>(event: K, listener: (payload: HimoEvents[K]) => void): () => void
      platform: string
    }
  }
}

export {}
