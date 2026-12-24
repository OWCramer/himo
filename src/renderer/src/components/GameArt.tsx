import { useEffect, useState } from 'react'
import type { Game } from '@shared/types'
import { cx } from './ui'

/** A game's artwork: the user's own picture, Steam's, or SteamGridDB's; the name if none has it. */
export function GameArt({ game, kind = 'capsule', className, label = true }: { game: Pick<Game, 'id' | 'name' | 'artVersion'>; kind?: 'capsule' | 'header' | 'hero'; className?: string; label?: boolean }) {
  const [failed, setFailed] = useState(false)
  // A new picture (or another game) is worth another try.
  useEffect(() => setFailed(false), [game.id, game.artVersion])
  if (failed) {
    return (
      <div className={cx('@container flex items-center justify-center overflow-hidden bg-gradient-to-br from-surface-3 to-surface-2 p-1.5 text-center font-semibold text-muted', className)}>
        {kind === 'hero' || !label ? null : <span className="max-w-full text-[clamp(9px,12cqw,14px)] leading-snug [overflow-wrap:anywhere]">{game.name}</span>}
      </div>
    )
  }
  return <img src={`himo-art://${kind}/${encodeURIComponent(game.id)}?v=${game.artVersion}`} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} className={cx('object-cover', className)} />
}
