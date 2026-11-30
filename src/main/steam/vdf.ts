// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/** A block of Steam's text KeyValues format (libraryfolders.vdf, appmanifest_*.acf). */
export interface Vdf {
  [key: string]: string | Vdf
}

/** Parses KeyValues text. Steam doesn't keep keys' case consistent, so keys are lowercased. */
export function parseVdf(text: string): Vdf {
  const root: Vdf = {}
  const stack: Vdf[] = [root]
  let key: string | null = null
  for (const [brace, token] of tokens(text)) {
    const top = stack[stack.length - 1]!
    if (brace && token === '{') {
      const block: Vdf = {}
      top[(key ?? '').toLowerCase()] = block
      stack.push(block)
      key = null
    } else if (brace) {
      if (stack.length > 1) stack.pop()
      key = null
    } else if (key === null) {
      key = token
    } else {
      top[key.toLowerCase()] = token
      key = null
    }
  }
  return root
}

export function block(v: Vdf | undefined, ...keys: string[]): Vdf | undefined {
  let node: string | Vdf | undefined = v
  for (const k of keys) node = typeof node === 'object' ? node[k.toLowerCase()] : undefined
  return typeof node === 'object' ? node : undefined
}

export function str(v: Vdf | undefined, ...keys: string[]): string | undefined {
  const parent = block(v, ...keys.slice(0, -1))
  const value = parent?.[keys[keys.length - 1]!.toLowerCase()]
  return typeof value === 'string' ? value : undefined
}

function* tokens(text: string): Generator<[boolean, string]> {
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (/\s/.test(c)) { i++; continue }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end + 1
      continue
    }
    if (c === '{' || c === '}') { yield [true, c]; i++; continue }
    if (c === '"') {
      i++
      let out = ''
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) {
          const n = text[i + 1]!
          out += n === 'n' ? '\n' : n === 't' ? '\t' : n === '\\' ? '\\' : n === '"' ? '"' : '\\' + n
          i += 2
        } else out += text[i++]
      }
      i++
      yield [false, out]
      continue
    }
    const start = i
    while (i < text.length && !/\s/.test(text[i]!) && !'{}"'.includes(text[i]!)) i++
    yield [false, text.slice(start, i)]
  }
}
