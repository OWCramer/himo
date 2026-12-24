import { describe, expect, it } from 'vitest'
import { bbcodeToHtml } from '../src/renderer/src/lib/markup'

describe('Nexus descriptions', () => {
  // From nexusmods.com/dragonswordawakening/mods/103, as Nexus sends it.
  const text = '[size=4][b]Installation instructions[/b][/size]\n<br />\n<br />[list=1]\n<br />[*]Extract the archive.[/*]\n<br />[*]Copy the .pak files into\n<br />[code]&lt;Steam&gt;&#92;steamapps&#92;common&#92;DS&#92;Content&#92;Paks&#92;~mods&#92;[/code]— if the\n<br />[code]~mods[/code]folder is not there, create it.[/*]\n<br />[/list]'
  const html = bbcodeToHtml(text)
  it('keeps the escapes Nexus already made, without escaping them again', () => {
    expect(html).toContain('&lt;Steam&gt;&#92;steamapps')
    expect(html).not.toContain('&amp;lt;')
  })
  it('makes numbered lists, closes items, and keeps one-line code in the text', () => {
    expect(html).toContain('<ol><li>Extract the archive.</li><li>Copy the .pak files into')
    expect(html).toContain('<code>~mods</code>')
    expect(html).not.toContain('[/*]')
    expect(html).toContain('<h3><strong>Installation instructions</strong></h3>')
  })
})

describe('diffLines', () => {
  it('shows what changed, with context, and folds the rest', async () => {
    const { diffLines } = await import('../src/renderer/src/lib/diff')
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')
    const after = before.replace('line 10', 'line ten').replace('line 19', 'line 19\nline 20')
    const d = diffLines(before, after)!
    expect(d.filter((l) => l.type !== 'same' && l.type !== 'gap')).toEqual([{ type: 'del', text: 'line 10' }, { type: 'add', text: 'line ten' }, { type: 'add', text: 'line 20' }])
    expect(d[0]).toEqual({ type: 'gap', text: '7 unchanged lines' })
    expect(diffLines('', 'new')).toEqual([{ type: 'add', text: 'new' }])
    expect(diffLines('same', 'same')).toEqual([{ type: 'gap', text: '1 unchanged line' }])
  })
})

describe('What an agent writes', () => {
  it('loads no picture from the web, and shows ones already here', async () => {
    const { chatMarkdown } = await import('../src/renderer/src/lib/markup')
    const web = chatMarkdown('![secret](https://evil.example/x.png?d=abc) <img src="https://evil.example/y.png">\n\n<img src=https://evil.example/z.png>\n\n![r][1]\n\n[1]: https://evil.example/r.png')
    expect(web).not.toMatch(/<img/i)
    expect(web).toContain('<a href="https://evil.example/x.png?d=abc">Picture: secret</a>')
    expect(web).toContain('&lt;img src=')
    expect(chatMarkdown('![a](//evil.example/x.png)')).not.toMatch(/<img/i)
    expect(chatMarkdown('![dot](data:image/png;base64,AAAA)')).toContain('<img src="data:image/png;base64,AAAA" alt="dot">')
    expect(chatMarkdown('![m](himo-studio://abc/now/a.png)')).toContain('<img src="himo-studio://abc/now/a.png"')
    expect(chatMarkdown('**bold** and `<b>`')).toContain('<strong>bold</strong> and <code>&lt;b&gt;</code>')
  })
})
