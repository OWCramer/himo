import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, Wrench } from 'lucide-react'
import type { StudioToolStatus } from '@shared/types'
import { errorText, himo } from '../../lib/api'
import { toast } from '../../App'
import { Badge, Button, cx } from '../ui'

export function useStudioTools() {
  return useQuery({ queryKey: ['studio-tools'], queryFn: () => himo.studioTools(), staleTime: 30_000 })
}

/** Installs a tool the agent needs (from its own GitHub release), or says how. */
export function ToolRow({ tool, compact }: { tool: StudioToolStatus; compact?: boolean }) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function install() {
    setBusy(true)
    try { client.setQueryData(['studio-tools'], await himo.studioInstallTool(tool.id)); toast('success', `${tool.name} is installed.`) } catch (e) { toast('error', errorText(e)) } finally { setBusy(false) }
  }
  return (
    <div className={cx('flex items-center gap-3', !compact && 'py-1')}>
      <Wrench className="size-4 shrink-0 text-faint" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{tool.name} <button className="text-xs font-normal text-accent hover:underline" onClick={() => void himo.openUrl(tool.site)}>(its page)</button></div>
        <div className="text-xs text-muted">{tool.what}{!tool.installed && !tool.canInstall ? ` ${tool.otherwise}` : ''}</div>
      </div>
      {tool.installed
        ? <Badge tone="ok"><Check className="size-3" />Installed</Badge>
        : tool.canInstall && <Button size="sm" busy={busy} icon={<Download className="size-3.5" />} onClick={() => void install()}>Install</Button>}
    </div>
  )
}
