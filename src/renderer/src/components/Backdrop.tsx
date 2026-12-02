import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * Something drawn behind the scrolling page (a game's banner) that scrolls with it. The page
 * itself can't reach the window's right edge: the scrollbar keeps a strip there that nothing in
 * the page draws into. This layer sits behind the whole scrolling area, strip included.
 */
export function Backdrop({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  useEffect(() => setHost(document.getElementById('backdrop')), [])
  useEffect(() => {
    const scroller = document.getElementById('scroller')
    if (!scroller || !host) return
    const follow = (): void => { if (layer.current) layer.current.style.transform = `translateY(${-scroller.scrollTop}px)` }
    follow()
    scroller.addEventListener('scroll', follow, { passive: true })
    return () => scroller.removeEventListener('scroll', follow)
  }, [host])
  if (!host) return null
  return createPortal(<div ref={layer} className="absolute inset-x-0 top-0 will-change-transform">{children}</div>, host)
}
