/**
 * 文件工作台 · 渲染基元 — the dependency-free text renderers the panel
 * composes: a regex tokenizer for lightweight syntax highlighting and an
 * escape-first markdown renderer (everything is HTML-escaped before any
 * markup of ours is applied; links restricted to http(s); images never
 * fetched).
 *
 * @module @ypuddin-neko/ypuddin-dsh-tools/client/workbench-hl
 */

/** Above this many characters the editor skips highlighting (plain textarea). */
export const HIGHLIGHT_MAX_CHARS = 200_000

/** HTML-escape (everything the renderer or highlighter emits passes through this first). */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>
  )[ch] ?? ch)
}

/** One tokenizer rule: sticky regex, token class ('' = plain, 'i' = identifier → keyword lookup), optional line-start anchor. */
interface TkRule { re: RegExp; cls: string; bol?: boolean }

interface LangDef { rules: TkRule[]; keywords?: Set<string> }

const R = (source: string, cls: string, bol?: boolean): TkRule => ({ re: new RegExp(source, 'y'), cls, ...(bol === true ? { bol: true } : {}) })
const kw = (words: string): Set<string> => new Set(words.split(' '))

const NUM = R(String.raw`(?:0[xXbBoO][\w]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)`, 'n')
const IDENT = R(String.raw`[A-Za-z_$][\w$]*`, 'i')
const WS = R(String.raw`\s+`, '')
const DQ = R(String.raw`"(?:\\.|[^"\\\n])*"?`, 's')
const SQ = R(String.raw`'(?:\\.|[^'\\\n])*'?`, 's')

/** Everything that cannot begin a comment/string/word: consumed as one plain run. */
const PUNCT = R(String.raw`[^\sA-Za-z_$0-9"'\u0060/#<-]+|[-/<#]`, '')

const CLIKE_RULES = (lineComment: string): TkRule[] => [
  R(String.raw`/\*[\s\S]*?(?:\*/|$)`, 'c'),
  ...(lineComment.length > 0 ? [R(lineComment + String.raw`[^\n]*`, 'c')] : []),
  R('\u0060(?:\\\\[\\s\\S]|[^\u0060\\\\])*\u0060?', 's'),
  DQ, SQ, NUM, IDENT, WS, PUNCT,
]

const LANGS: Record<string, LangDef> = {
  js: {
    rules: CLIKE_RULES('//'),
    keywords: kw('const let var function return if else for while do switch case break continue new class extends super this typeof instanceof in of import export from default async await yield try catch finally throw delete void null undefined true false static get set interface type enum implements readonly namespace declare as satisfies keyof infer never unknown any string number boolean object symbol bigint public private protected abstract override'),
  },
  clike: {
    rules: CLIKE_RULES('//'),
    keywords: kw('if else for while do switch case break continue return new class struct enum union public private protected static const void int long short float double char bool unsigned signed auto template typename using namespace null nullptr true false this virtual override final try catch throw sizeof fn let mut impl trait pub use mod match loop ref move dyn async await crate self Self where type func var package import interface map chan go defer range select fallthrough val fun object companion data when is by lazy'),
  },
  py: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      R(String.raw`"""[\s\S]*?(?:"""|$)`, 's'),
      R(String.raw`'''[\s\S]*?(?:'''|$)`, 's'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('def return if elif else for while break continue pass import from as class try except finally raise with lambda yield global nonlocal del not and or in is None True False assert async await match case self'),
  },
  sh: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      DQ, SQ,
      R(String.raw`\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[#?@*$!-]`, 'n'),
      NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('if then elif else fi for while until do done case esac function in return exit break continue local export readonly declare echo printf cd test source alias set unset shift trap'),
  },
  json: {
    rules: [
      R(String.raw`"(?:\\.|[^"\\])*"(?=\s*:)`, 'k'),
      DQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('true false null'),
  },
  yaml: {
    rules: [
      R(String.raw`#[^\n]*`, 'c'),
      R(String.raw`[\w.$-]+(?=\s*:(?:\s|$))`, 'k'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
    keywords: kw('true false null yes no on off'),
  },
  css: {
    rules: [
      R(String.raw`/\*[\s\S]*?(?:\*/|$)`, 'c'),
      DQ, SQ,
      R(String.raw`@[\w-]+`, 'k'),
      R(String.raw`#[0-9a-fA-F]{3,8}\b`, 'n'),
      R(String.raw`[a-zA-Z-]+(?=\s*:)`, 'k'),
      NUM, IDENT, WS, PUNCT,
    ],
  },
  html: {
    rules: [
      R(String.raw`<!--[\s\S]*?(?:-->|$)`, 'c'),
      R(String.raw`</?[A-Za-z][\w-]*`, 't'),
      DQ, SQ, NUM, IDENT, WS, PUNCT,
    ],
  },
  md: {
    rules: [
      R(String.raw`#{1,6}[^\n]*`, 't', true),
      R('\u0060\u0060\u0060[^\n]*', 's', true),
      R('\u0060[^\u0060\n]*\u0060?', 's'),
      R(String.raw`[A-Za-z_]\w*`, ''),
      WS, PUNCT, NUM,
    ],
  },
}

/** Editor language from a file name's extension ('' = no highlighting). */
export function detectLang(name: string): string {
  const ext = name.toLowerCase().replace(/^.*\./, '.')
  const map: Record<string, string> = {
    '.js': 'js', '.jsx': 'js', '.ts': 'js', '.tsx': 'js', '.mjs': 'js', '.cjs': 'js', '.mts': 'js', '.cts': 'js',
    '.py': 'py', '.rs': 'clike', '.go': 'clike', '.c': 'clike', '.h': 'clike', '.cpp': 'clike', '.hpp': 'clike',
    '.java': 'clike', '.kt': 'clike', '.swift': 'clike', '.cs': 'clike',
    '.sh': 'sh', '.bash': 'sh', '.zsh': 'sh',
    '.json': 'json', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'yaml',
    '.css': 'css', '.scss': 'css', '.less': 'css',
    '.html': 'html', '.htm': 'html', '.xml': 'html', '.vue': 'html', '.svelte': 'html',
    '.md': 'md', '.markdown': 'md',
  }
  return map[ext] ?? ''
}

/**
 * Tokenize `src` under `lang` and return safe HTML with `tk-*` spans. Rules
 * run in declaration order at each position; identifiers consult the keyword
 * set; anything unmatched advances one character as plain text.
 */
export function highlight(src: string, lang: string): string {
  const def = LANGS[lang]
  if (def === undefined) return escapeHtml(src)
  const out: string[] = []
  let i = 0
  let plainFrom = -1
  const flushPlain = (end: number): void => {
    if (plainFrom >= 0) { out.push(escapeHtml(src.slice(plainFrom, end))); plainFrom = -1 }
  }
  scan: while (i < src.length) {
    const atBol = i === 0 || src.charCodeAt(i - 1) === 10
    for (const rule of def.rules) {
      if (rule.bol === true && !atBol) continue
      rule.re.lastIndex = i
      const m = rule.re.exec(src)
      if (m === null || m[0].length === 0) continue
      const cls = rule.cls === 'i' ? (def.keywords?.has(m[0]) === true ? 'k' : '') : rule.cls
      if (cls === '') {
        if (plainFrom < 0) plainFrom = i
      } else {
        flushPlain(i)
        out.push(`<span class="tk-${cls}">${escapeHtml(m[0])}</span>`)
      }
      i += m[0].length
      continue scan
    }
    if (plainFrom < 0) plainFrom = i
    i++
  }
  flushPlain(src.length)
  return out.join('')
}

/** Inline markdown on ALREADY-ESCAPED text: code spans, bold, italic, links (http(s) only), image placeholders. */
function inlineMd(escaped: string): string {
  const codes: string[] = []
  let s = escaped.replace(/\u0060([^\u0060]+)\u0060/g, (_m, code: string) => {
    codes.push(code)
    return `\u0000${String(codes.length - 1)}\u0000`
  })
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '<span class="yp-md-img">[图片 $1]</span>')
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  s = s.replace(/\u0000(\d+)\u0000/g, (_m, at: string) => `<code>${codes[Number(at)] ?? ''}</code>`)
  return s
}

/** A markdown table separator line (only pipes, dashes, colons, spaces). */
const MD_TABLE_SEP = /^\s*\|?[\s:|-]+\|?\s*$/

/** Split one table line into escaped cells. */
function mdCells(line: string): string[] {
  return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => inlineMd(escapeHtml(cell.trim())))
}

/**
 * Render markdown to safe HTML: the source is HTML-escaped first, then only
 * this renderer's own tags are introduced. Raw HTML in the document therefore
 * shows as text; links are limited to http(s); images are never fetched.
 */
export function renderMarkdown(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*$/.test(line)) { i++; continue }
    const fence = /^\s*\u0060{3}[ \t]*([\w-]*)/.exec(line)
    if (fence !== null) {
      const lang = (fence[1] ?? '').toLowerCase()
      const buf: string[] = []
      i++
      while (i < lines.length && !/^\s*\u0060{3}/.test(lines[i])) { buf.push(lines[i]); i++ }
      i++
      // Mermaid fences become a dedicated block the panel upgrades to an
      // SVG on demand (source text stays visible until, and unless, that works).
      if (lang === 'mermaid') out.push(`<div class="yp-md-mermaid">${escapeHtml(buf.join('\n'))}</div>`)
      else out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      const level = heading[1].length
      out.push(`<h${String(level)}>${inlineMd(escapeHtml(heading[2]))}</h${String(level)}>`)
      i++
      continue
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue }
    if (/^>\s?/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++ }
      out.push(`<blockquote>${inlineMd(escapeHtml(buf.join(' ')))}</blockquote>`)
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && MD_TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const header = mdCells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].includes('|')) { rows.push(mdCells(lines[i])); i++ }
      out.push('<table><thead><tr>' + header.map(cell => `<th>${cell}</th>`).join('')
        + '</tr></thead><tbody>'
        + rows.map(row => '<tr>' + row.map(cell => `<td>${cell}</td>`).join('') + '</tr>').join('')
        + '</tbody></table>')
      continue
    }
    const bullet = /^\s*[-*+]\s+/.test(line)
    const ordered = /^\s*\d+\.\s+/.test(line)
    if (bullet || ordered) {
      const tag = bullet ? 'ul' : 'ol'
      const pattern = bullet ? /^\s*[-*+]\s+/ : /^\s*\d+\.\s+/
      const items: string[] = []
      while (i < lines.length && pattern.test(lines[i])) { items.push(lines[i].replace(pattern, '')); i++ }
      out.push(`<${tag}>` + items.map(item => `<li>${inlineMd(escapeHtml(item))}</li>`).join('') + `</${tag}>`)
      continue
    }
    const buf: string[] = []
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6})\s|^>\s?|^\s*[-*+]\s+|^\s*\d+\.\s+|^\s*\u0060{3}/.test(lines[i])) {
      buf.push(lines[i])
      i++
    }
    out.push(`<p>${inlineMd(escapeHtml(buf.join(' ')))}</p>`)
  }
  return out.join('\n')
}

/** File-type badge: 1–3 letter code + a family color usable on both themes. */
export function typeBadge(name: string, dir: boolean): { code: string; color: string } {
  if (dir) return { code: '', color: '' }
  const ext = name.toLowerCase().replace(/^.*\./, '')
  const table: Record<string, [string, string]> = {
    ts: ['TS', '#3178c6'], tsx: ['TS', '#3178c6'], mts: ['TS', '#3178c6'], cts: ['TS', '#3178c6'],
    js: ['JS', '#b0851f'], jsx: ['JS', '#b0851f'], mjs: ['JS', '#b0851f'], cjs: ['JS', '#b0851f'],
    json: ['{}', '#b0851f'], jsonc: ['{}', '#b0851f'],
    md: ['MD', '#519aba'], markdown: ['MD', '#519aba'],
    py: ['PY', '#3572a5'], rs: ['RS', '#b7410e'], go: ['GO', '#00add8'],
    c: ['C', '#555fbf'], h: ['H', '#555fbf'], cpp: ['C+', '#555fbf'], hpp: ['C+', '#555fbf'],
    java: ['JV', '#b07219'], kt: ['KT', '#a97bff'], swift: ['SW', '#f05138'], cs: ['C#', '#178600'],
    sh: ['SH', '#4eaa25'], bash: ['SH', '#4eaa25'], zsh: ['SH', '#4eaa25'],
    yml: ['YM', '#cb6015'], yaml: ['YM', '#cb6015'], toml: ['TM', '#cb6015'],
    css: ['CS', '#a074c4'], scss: ['CS', '#a074c4'], less: ['CS', '#a074c4'],
    html: ['<>', '#e44d26'], htm: ['<>', '#e44d26'], xml: ['<>', '#e44d26'], vue: ['VU', '#41b883'], svelte: ['SV', '#ff3e00'],
    png: ['IMG', '#9b59b6'], jpg: ['IMG', '#9b59b6'], jpeg: ['IMG', '#9b59b6'], gif: ['IMG', '#9b59b6'],
    webp: ['IMG', '#9b59b6'], svg: ['IMG', '#9b59b6'], bmp: ['IMG', '#9b59b6'], ico: ['IMG', '#9b59b6'], avif: ['IMG', '#9b59b6'],
    pdf: ['PDF', '#d54941'],
    mp4: ['AV', '#16a085'], webm: ['AV', '#16a085'], mov: ['AV', '#16a085'], mkv: ['AV', '#16a085'], m4v: ['AV', '#16a085'],
    mp3: ['AV', '#16a085'], wav: ['AV', '#16a085'], m4a: ['AV', '#16a085'], flac: ['AV', '#16a085'], ogg: ['AV', '#16a085'],
    lock: ['LK', '#6e7681'], log: ['LG', '#6e7681'], txt: ['TX', '#6e7681'],
  }
  const hit = table[ext]
  return hit !== undefined ? { code: hit[0], color: hit[1] } : { code: 'F', color: '#6e7681' }
}
