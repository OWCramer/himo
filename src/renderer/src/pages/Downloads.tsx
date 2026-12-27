import { Link } from 'react-router'
import { CheckCircle2, CircleX, Download, Hourglass, X } from 'lucide-react'
import type { Job } from '@shared/types'
import { himo, useGames, useJobs } from '../lib/api'
import { bytes } from '../lib/format'
import { openInstaller } from '../components/InstallerDialog'
import { Button, Card, Empty, IconButton, Progress } from '../components/ui'

const STATUS: Record<Job['status'], string> = {
  queued: 'Starting',
  waiting: 'Waiting for you',
  choosing: 'Choose what to install',
  downloading: 'Downloading',
  extracting: 'Unpacking',
  installing: 'Installing',
  done: 'Installed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

export function DownloadsPage() {
  const { data: jobs } = useJobs()
  const { data: games } = useGames()
  return (
    <div className="mx-auto max-w-3xl px-8 pt-14 pb-12">
      <h1 className="mb-6 text-2xl font-bold tracking-tight">Downloads</h1>
      {!jobs?.length ? (
        <Card><Empty icon={<Download className="size-10" />} title="Nothing downloading">Installs show up here.</Empty></Card>
      ) : (
        <div className="flex flex-col gap-3">
          {jobs.map((job) => {
            const game = games?.find((g) => g.id === job.gameId)
            const finished = ['done', 'failed', 'cancelled'].includes(job.status)
            const fraction = job.total > 0 ? job.written / job.total : undefined
            return (
              <Card key={job.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5">
                    {job.status === 'done' ? <CheckCircle2 className="size-5 text-ok" /> : job.status === 'failed' ? <CircleX className="size-5 text-danger" /> : job.status === 'waiting' || job.status === 'choosing' ? <Hourglass className="size-5 text-warn" /> : <Download className="size-5 text-accent" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{job.title}</div>
                    <div className="text-xs text-muted">
                      {game && <Link to={`/game/${encodeURIComponent(game.id)}`} className="hover:text-accent">{game.name}</Link>}
                      {' · '}{job.status === 'choosing' && job.byAgent ? 'Your agent is choosing its options' : job.message ?? STATUS[job.status]}
                      {job.status === 'downloading' && job.total > 0 && ` · ${bytes(job.written)} of ${bytes(job.total)}${job.speed ? ` · ${bytes(job.speed)}/s` : ''}`}
                    </div>
                    {job.error && <div className="selectable mt-1.5 text-sm text-danger">{job.error}</div>}
                    {!finished && job.status !== 'waiting' && job.status !== 'choosing' && <Progress className="mt-2.5" value={job.status === 'downloading' || job.status === 'extracting' ? fraction : undefined} />}
                  </div>
                  {job.status === 'choosing' && <Button size="sm" variant={job.byAgent ? 'secondary' : 'primary'} onClick={() => openInstaller(job.id)}>{job.byAgent ? 'Choose Myself' : 'Choose Options'}</Button>}
                  <IconButton label={finished ? 'Dismiss' : 'Cancel'} onClick={() => void himo.cancelJob(job.id)}><X className="size-4" /></IconButton>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
