// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

import { isArchive } from '../archive'
import { resolveHost, safeFileName } from '../download/downloader'
import { getJson, SourceError } from './http'
import type { ResolvedInstall } from './types'

/**
 * A download link the user pasted: a file, Google Drive, MEGA, Dropbox or WeTransfer (the hosts
 * Shiori's patches use), or a GitHub repository or release, whose archive is picked from the
 * release's files. The link is kept with the mod, so restoring on another PC downloads it again
 * (a repository's link fetches its latest release then).
 */
interface Release { tag_name: string; name?: string; assets: Array<{ name: string; browser_download_url: string; size: number }> }

/** `prefer` picks a release file by name when a release has several builds (BepInEx's). */
export async function resolveLink(raw: string, prefer?: RegExp): Promise<ResolvedInstall> {
  const url = raw.trim()
  let parsed: URL
  try { parsed = new URL(url) } catch { throw new SourceError('That isn’t a link.') }
  if (!/^https?:$/.test(parsed.protocol)) throw new SourceError('Only web links (https://…) can be installed.')

  const gh = /^\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/releases(?:\/(latest|tag\/([^/]+)))?)?\/?$/.exec(parsed.pathname)
  if (parsed.hostname.toLowerCase() === 'github.com' && gh) {
    const [, owner, repo, , tag] = gh
    const release = await getJson<Release>(`https://api.github.com/repos/${owner}/${repo}/releases/${tag ? `tags/${encodeURIComponent(decodeURIComponent(tag))}` : 'latest'}`)
      .catch(() => { throw new SourceError(`${owner}/${repo} has no release to download.`) })
    // The archive for Windows (the build Steam games run, under Proton and Wine too), 64-bit
    // first; never source code or debug symbols.
    const fit = (name: string): number =>
      (prefer?.test(name) ? 100 : 0) + (isArchive(name) ? 10 : 0) + (/win/i.test(name) ? 4 : 0) - (/linux|mac|osx|darwin|android|ios/i.test(name) ? 8 : 0) +
      (/x64|x86_64|amd64|win64/i.test(name) ? 1 : 0) - (/x86(?!_64)|win32|32bit/i.test(name) ? 1 : 0)
    const assets = release.assets.filter((a) => !/source|src|symbols|\.pdb|\.sha256|\.sig$/i.test(a.name))
    const asset = [...assets].sort((a, b) => fit(b.name) - fit(a.name))[0]
    if (!asset) throw new SourceError(`${owner}/${repo}’s ${release.tag_name} release has no files.`)
    return {
      sourceId: tag ? url : `https://github.com/${owner}/${repo}`,
      name: repo!,
      version: release.tag_name.replace(/^v(?=\d)/, ''),
      author: owner,
      url: `https://github.com/${owner}/${repo}`,
      downloads: [{ host: 'direct', url: asset.browser_download_url, name: asset.name, size: asset.size }],
      hints: { packageName: repo },
    }
  }

  const host = resolveHost('page', url)
  if (host === 'page') throw new SourceError('That link opens a web page, not a file. Download it in your browser, then use Install from File.')
  // A plain file link is named by its file; Drive, MEGA and WeTransfer by what they download as.
  const name = host === 'direct' ? (safeFileName(decodeURIComponent(parsed.pathname.split('/').pop() ?? '')) ?? '') : ''
  return {
    sourceId: url,
    name: name.replace(/\.(zip|7z|rar)(\.\d+)?$/i, ''),
    url,
    downloads: [{ host, url }],
    hints: {},
  }
}
