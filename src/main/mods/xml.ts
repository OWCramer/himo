// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.
// If a copy of the MPL was not distributed with this file, You can obtain one at
// https://mozilla.org/MPL/2.0/.

/** An element: names in lower case (mod authors' files vary), its text trimmed. */
export interface XmlNode { name: string; attrs: Record<string, string>; children: XmlNode[]; text: string }

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }
const plain = (s: string): string => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
})

/** A file's text: UTF-16 (with its mark, or plainly so), UTF-8, else Windows' code page. */
export function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString('utf16le')
  if (bytes[0] === 0x3c && bytes[1] === 0) return bytes.toString('utf16le')
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) }
}

/**
 * Reads the XML mod installers are written in. It doesn't fetch or expand anything a file declares
 * (DTDs, entities), and forgives what authors get wrong: a stray closing tag, a bare "&".
 */
export function parseXml(text: string): XmlNode {
  const root: XmlNode = { name: '', attrs: {}, children: [], text: '' }
  const open = [root]
  const token = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<!(?:[^<>[\]]|\[[\s\S]*?\])*>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>|([^<]+)|</g
  for (const m of text.matchAll(token)) {
    const top = open.at(-1)!
    if (m[1] !== undefined) top.text += m[1]
    else if (m[5] !== undefined) top.text += plain(m[5])
    else if (m[3]) {
      const name = m[3].replace(/^.*:/, '').toLowerCase()
      if (m[2]) {
        const at = open.findLastIndex((n) => n.name === name)
        if (at > 0) open.length = at
        continue
      }
      if (open.length > 200) throw new Error('The installer’s file is nested too deep.')
      const node: XmlNode = { name, attrs: {}, children: [], text: '' }
      for (const a of m[4]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]!.toLowerCase()] = plain(a[2] ?? a[3] ?? '')
      top.children.push(node)
      if (!/\/\s*$/.test(m[4]!)) open.push(node)
    }
  }
  const tidy = (n: XmlNode): void => { n.text = n.text.trim(); n.children.forEach(tidy) }
  tidy(root)
  return root
}

export const child = (n: XmlNode | undefined, name: string): XmlNode | undefined => n?.children.find((c) => c.name === name)
export const all = (n: XmlNode | undefined, name: string): XmlNode[] => n?.children.filter((c) => c.name === name) ?? []
