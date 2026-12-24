import DOMPurify from 'dompurify'
import { Marked, marked } from 'marked'

/** Nexus Mods descriptions are BBCode (with some HTML line breaks mixed in). */
export function bbcodeToHtml(text: string): string {
  let html = text
    // Nexus sends its text with HTML's characters already escaped (&lt;, &#92;): escape only
    // the ampersands that don't start one.
    .replace(/&(?!(#\d+|#x[\da-f]+|[a-z]+\d*);)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
    .replace(/\r?\n/g, '')
  const rules: Array<[RegExp, string]> = [
    [/\[b\]([\s\S]*?)\[\/b\]/gi, '<strong>$1</strong>'],
    [/\[i\]([\s\S]*?)\[\/i\]/gi, '<em>$1</em>'],
    [/\[u\]([\s\S]*?)\[\/u\]/gi, '<u>$1</u>'],
    [/\[s\]([\s\S]*?)\[\/s\]/gi, '<s>$1</s>'],
    [/\[url=(?:&quot;)?([^\]]+?)(?:&quot;)?\]([\s\S]*?)\[\/url\]/gi, '<a href="$1">$2</a>'],
    [/\[url\]([\s\S]*?)\[\/url\]/gi, '<a href="$1">$1</a>'],
    [/\[img[^\]]*\]([\s\S]*?)\[\/img\]/gi, '<img src="$1" alt="">'],
    [/\[size=(\d)\]([\s\S]*?)\[\/size\]/gi, '<span data-size="$1">$2</span>'],
    [/\[color=[^\]]+\]([\s\S]*?)\[\/color\]/gi, '$1'],
    [/\[font=[^\]]+\]([\s\S]*?)\[\/font\]/gi, '$1'],
    [/\[center\]([\s\S]*?)\[\/center\]/gi, '<div align="center">$1</div>'],
    [/\[right\]([\s\S]*?)\[\/right\]/gi, '<div>$1</div>'],
    [/\[quote[^\]]*\]([\s\S]*?)\[\/quote\]/gi, '<blockquote>$1</blockquote>'],
    [/\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi, '<details><summary>Spoiler</summary>$1</details>'],
    // One line of code stays in the text; several make a block.
    [/\[code\]((?:(?!<br>)[\s\S])*?)\[\/code\]/gi, '<code>$1</code>'],
    [/\[code\]([\s\S]*?)\[\/code\]/gi, '<pre><code>$1</code></pre>'],
    [/\[heading\]([\s\S]*?)\[\/heading\]/gi, '<h2>$1</h2>'],
    [/\[line\]/gi, '<hr>'],
    [/\[youtube\]([\w-]+)\[\/youtube\]/gi, '<a href="https://www.youtube.com/watch?v=$1">YouTube video</a>'],
    [/\[\*\]/g, '<li>'],
    [/\[\/\*\]/g, '</li>'],
    [/\[list=1\]((?:(?!\[list)[\s\S])*?)\[\/list\]/gi, '<ol>$1</ol>'],
    [/\[list\]((?:(?!\[list)[\s\S])*?)\[\/list\]/gi, '<ul>$1</ul>'],
  ]
  // Nested tags need a few passes.
  for (let pass = 0; pass < 4; pass++) for (const [re, to] of rules) html = html.replace(re, to)
  return html
    .replace(/<span data-size="([4-7])">([\s\S]*?)<\/span>/g, '<h3>$2</h3>')
    // Nexus puts a line break after every line, lists included: drop the ones between items.
    .replace(/<br>\s*(?=<\/?(li|ul|ol)>)/g, '')
    .replace(/(<\/?(?:ul|ol)>|<\/li>)\s*<br>/g, '$1')
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const chat = new Marked({
  renderer: {
    // Raw HTML shows as the text it is: it could bring a picture in too.
    html: ({ text }) => escapeHtml(text),
    image: ({ href, text }) => {
      if (/^(data:image\/(?!svg)|himo-(studio|mod|art):)/i.test(href)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}">`
      const name = escapeHtml(text || 'a picture')
      return /^https?:/i.test(href) ? `<a href="${escapeHtml(href)}">Picture: ${name}</a>` : `Picture: ${name}`
    },
  },
})

/**
 * What an agent wrote, as HTML that loads nothing from the web by itself: a mod it read could
 * have talked it into a picture whose address carries what it saw on this computer. Pictures on
 * the web become links; ones in the text itself, or Himo's own, show.
 */
export function chatMarkdown(text: string): string { return chat.parse(text, { async: false }) as string }

export function chatHtml(text: string): string {
  return DOMPurify.sanitize(chatMarkdown(text), {
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'script', 'object', 'embed', 'video', 'audio', 'picture', 'source', 'svg', 'math'],
    FORBID_ATTR: ['style', 'class', 'id', 'width', 'height', 'srcset', 'background', 'poster'],
    ALLOWED_URI_REGEXP: /^(?:https?:|#|himo-(?:studio|mod|art):)/i,
  })
}

/** A mod description as safe HTML: no scripts, styles, frames or forms; links open outside. */
export function descriptionHtml(text: string, format: 'html' | 'bbcode' | 'markdown'): string {
  const raw = format === 'bbcode' ? bbcodeToHtml(text) : format === 'markdown' ? (marked.parse(text, { async: false }) as string) : text
  return DOMPurify.sanitize(raw, {
    FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'script', 'object', 'embed', 'video', 'audio'],
    FORBID_ATTR: ['style', 'class', 'id', 'width', 'height'],
    ALLOWED_URI_REGEXP: /^(?:https?:|#)/i,
  })
}
