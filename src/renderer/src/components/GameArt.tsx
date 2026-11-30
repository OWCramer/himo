import { useState } from 'react'
import { cx } from './ui'

/** A game's Steam artwork, from Steam's own cache on the PC, else its CDN; the name if neither has it. */
export function GameArt({ appId, name, kind = 'capsule', className }: { appId: number; name: string; kind?: 'capsule' | 'header' | 'hero'; className?: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) {
    return (
      <div className={cx('flex items-center justify-center bg-gradient-to-br from-surface-3 to-surface-2 p-3 text-center text-sm font-semibold text-muted', className)}>
        {kind === 'hero' ? null : name}
      </div>
    )
  }
  return <img src={`himo-art://${kind}/${appId}`} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} className={cx('object-cover', className)} />
}
