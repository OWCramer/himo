/** A line of a two-file comparison. */
export interface DiffLine { type: 'same' | 'add' | 'del' | 'gap'; text: string }

/**
 * The lines that differ between two texts (longest common subsequence), with three lines of
 * context around each change and the rest folded. Null when the files are too big to compare
 * here (more than about four million line pairs).
 */
export function diffLines(before: string, after: string): DiffLine[] | null {
  const a = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n')
  const b = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n')
  // Same start and end don't need the table.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const ma = a.slice(start, a.length - end)
  const mb = b.slice(start, b.length - end)
  if (ma.length * mb.length > 4_000_000) return null

  const n = ma.length
  const m = mb.length
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = ma[i] === mb[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const middle: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && ma[i] === mb[j]) { middle.push({ type: 'same', text: ma[i]! }); i++; j++ }
    else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) middle.push({ type: 'del', text: ma[i++]! })
    else middle.push({ type: 'add', text: mb[j++]! })
  }
  const all: DiffLine[] = [...a.slice(0, start).map((text) => ({ type: 'same' as const, text })), ...middle, ...a.slice(a.length - end).map((text) => ({ type: 'same' as const, text }))]

  // Fold long unchanged stretches.
  const near = new Set<number>()
  all.forEach((l, k) => { if (l.type !== 'same') for (let d = -3; d <= 3; d++) near.add(k + d) })
  const out: DiffLine[] = []
  let folded = 0
  all.forEach((l, k) => {
    if (l.type === 'same' && !near.has(k)) { folded++; return }
    if (folded) { out.push({ type: 'gap', text: `${folded} unchanged line${folded === 1 ? '' : 's'}` }); folded = 0 }
    out.push(l)
  })
  if (folded) out.push({ type: 'gap', text: `${folded} unchanged line${folded === 1 ? '' : 's'}` })
  return out
}
