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
