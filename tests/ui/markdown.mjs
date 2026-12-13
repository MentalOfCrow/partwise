// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Tests for dashboard/lib/md.js, the safe markdown renderer for agent text in the dashboard.
// Plain node, no packages: node tests/ui/markdown.mjs. Exit code = number of failures.
// Sections: XSS (script, img onerror, javascript: and its case, entity and whitespace variants, quote
// injection in URLs and link text, markdown inside code), a structural check on every output (only
// allowlisted tags and attributes, every href http(s)), a seeded fuzz run, every formatting construct,
// cut(), and two source checks on md.js (the whole input is escaped before any rule; no em or en dashes).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(read('dashboard/lib/md.js'), ctx, { filename: 'md.js' });
const { render, inline, esc, cut } = ctx.HQ_MD;

let pass = 0, fail = 0;
function check(name, ok, info) {
  if (ok) { pass++; return; }
  fail++; console.log(`FAIL ${name}${info !== undefined ? '\n     ' + String(info).slice(0, 600) : ''}`);
}
const eq = (name, input, want, fn = render) => { const got = fn(input); check(name, got === want, `input ${JSON.stringify(input)}\n     want ${want}\n     got  ${got}`); };

// ---------- structural safety: what any output may contain ----------
const TAGS = new Set(['p', 'br', 'strong', 'em', 'code', 'pre', 'h4', 'h5', 'ul', 'ol', 'li', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'hr']);
const CLASSES = new Set(['md-pre', 'md-h', 'md-list', 'md-tbl']);
const UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
function problems(html) {
  const out = [];
  const rest = html.replace(/<(\/?)([a-zA-Z0-9]+)((?:\s[a-z]+="[^"<>]*")*)\s*(\/?)>/g, (m, close, tag, attrs) => {
    tag = tag.toLowerCase();
    if (!TAGS.has(tag)) out.push(`tag <${tag}>`);
    if (close && attrs) out.push(`attributes on a closing tag: ${m}`);
    const seen = {};
    attrs.replace(/\s([a-z]+)="([^"]*)"/g, (a, k, v) => { seen[k] = v; return ''; });
    for (const [k, v] of Object.entries(seen)) {
      if (k === 'class') { if (!CLASSES.has(v)) out.push(`class "${v}"`); }
      else if (tag === 'a' && k === 'href') {
        const raw = v.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => UNESC[e]);
        if (/&/.test(v.replace(/&amp;/g, ''))) out.push(`href with an entity other than &amp;: ${v}`);
        if (!/^https?:\/\//i.test(raw)) out.push(`href not http(s): ${v}`);
        if (/[\s"'<>`\\]/.test(raw)) out.push(`href with an unsafe character: ${v}`);
      }
      else if (tag === 'a' && k === 'target') { if (v !== '_blank') out.push(`target ${v}`); }
      else if (tag === 'a' && k === 'rel') { if (v !== 'noopener noreferrer') out.push(`rel ${v}`); }
      else if (tag === 'ol' && k === 'start') { if (!/^\d{1,9}$/.test(v)) out.push(`start ${v}`); }
      else out.push(`attribute ${k} on <${tag}>`);
    }
    if (tag === 'a' && !close && (!seen.href || seen.target !== '_blank' || seen.rel !== 'noopener noreferrer')) out.push(`link without href, target or rel: ${m}`);
    return '';
  });
  if (/[<>"']/.test(rest)) out.push(`raw markup character left in text: ${rest.match(/.{0,30}[<>"'].{0,30}/s)[0]}`);
  if (/&(?!(?:amp|lt|gt|quot|#39);)/.test(rest)) out.push('a bare & in text');
  return out;
}
const safe = (name, input, fn = render) => { const html = fn(input); const p = problems(html); check(`${name}: output is safe`, !p.length, p.join('; ') + '\n     html ' + html); return html; };
const noLink = (name, input) => { const html = safe(name, input); check(`${name}: no link`, !/<a\s/.test(html), html); return html; };

// ---------- XSS ----------
let h;
h = safe('script tag', '<script>alert(1)</script>');
check('script tag: shown as text', h === '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>', h);
h = safe('img onerror', '<img src=x onerror="alert(1)">');
check('img onerror: shown as text', !/<img/i.test(h) && h.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'), h);
safe('svg onload', '<svg/onload=alert(1)>');
safe('raw anchor', '<a href="javascript:alert(1)">x</a>');
safe('iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>">');
safe('style tag', '<style>body{display:none}</style>');
safe('html comment and cdata', '<!-- x --><![CDATA[ y ]]>');
for (const [name, url] of [
  ['javascript: link', 'javascript:alert(1)'],
  ['JaVaScRiPt: link', 'JaVaScRiPt:alert(1)'],
  ['JAVASCRIPT: link', 'JAVASCRIPT:alert(document.cookie)'],
  ['&#106;avascript: link', '&#106;avascript:alert(1)'],
  ['&#x6A;avascript: link', '&#x6A;avascript:alert(1)'],
  ['&#0000106 padded entity link', '&#0000106avascript:alert(1)'],
  ['named entity colon link', 'javascript&colon;alert(1)'],
  ['tab inside scheme', 'java\tscript:alert(1)'],
  ['leading space', ' javascript:alert(1)'],
  ['leading newline entity', '&#10;javascript:alert(1)'],
  ['percent encoded scheme', '%6Aavascript:alert(1)'],
  ['data: link', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
  ['vbscript: link', 'vbscript:msgbox(1)'],
  ['file: link', 'file:///C:/Windows/win.ini'],
  ['protocol relative link', '//evil.example/x'],
  ['backslash trick', 'https:\\\\evil.example'],
  ['https without slashes', 'https:evil.example'],
  ['relative link', '/api/tasks'],
]) {
  h = noLink(name, `[click me](${url})`);
  check(`${name}: text kept`, h.includes('click me'), h);
}
// javascript: hidden after a valid-looking prefix stays inert text
noLink('javascript: bare', 'go to javascript:alert(1) now');
noLink('JaVaScRiPt: bare', 'JaVaScRiPt:alert(1)');
// attribute injection through the URL
h = safe('double quote in markdown link URL', '[x](https://ok.example/"onmouseover="alert(1))');
check('double quote in markdown link URL: no onmouseover attribute', !/\sonmouseover=/i.test(h.replace(/&quot;onmouseover=&quot;/g, '')), h);
h = safe('single quote in markdown link URL', "[x](https://ok.example/'onmouseover='alert(1))");
h = safe('quote in bare URL', 'see https://ok.example/a"onclick="alert(1) ok');
check('quote in bare URL: link stops before the quote', h.includes('href="https://ok.example/a"') && h.includes('&quot;onclick=&quot;alert(1)'), h);
h = safe('angle bracket in bare URL', 'https://ok.example/<script>alert(1)</script>');
check('angle bracket in bare URL: link stops before <', h.includes('href="https://ok.example/"') && h.includes('&lt;script&gt;'), h);
h = safe('backtick in URL', '[x](https://ok.example/`onclick`)');
h = safe('space in URL', '[x](https://ok.example/a onclick=alert(1))');
check('space in URL: not a markdown link', !h.includes('>x</a>'), h);
h = safe('quotes in link text', '[" onmouseover="alert(1)](https://ok.example)');
check('quotes in link text: stay text inside the link', h.includes('>&quot; onmouseover=&quot;alert(1)</a>'), h);
h = safe('ampersand in URL', '[q](https://ok.example/?a=1&b=2&quot=3)');
check('ampersand in URL: escaped in href', h.includes('href="https://ok.example/?a=1&amp;b=2&amp;quot=3"'), h);
safe('entity-encoded quote in URL', '[x](https://ok.example/&#34;onclick=&#34;alert(1))');
safe('nested link syntax', '[[x](https://a.example)](javascript:alert(1))');
safe('image syntax', '![x](javascript:alert(1)) ![y](https://ok.example/i.png)');
safe('autolink brackets', '<javascript:alert(1)> <https://ok.example>');
// markdown inside code is not formatted, HTML inside code stays text
h = safe('markdown inside a fence', '```\n**bold** [x](https://ok.example) <b>hi</b> _it_\n```');
check('markdown inside a fence: untouched', h === '<pre class="md-pre"><code>**bold** [x](https://ok.example) &lt;b&gt;hi&lt;/b&gt; _it_</code></pre>', h);
h = safe('script inside a fence', '```html\n<script>alert(1)</script>\n```');
check('script inside a fence: text', h.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !/<script/i.test(h), h);
h = safe('markdown inside inline code', 'run `**x** [a](https://ok.example) <i>` now');
check('markdown inside inline code: untouched', h === '<p>run <code>**x** [a](https://ok.example) &lt;i&gt;</code> now</p>', h);
h = safe('NUL placeholder spoof', 'a \u00000\u0000 b `c` \u00001\u0000');
check('NUL placeholder spoof: NULs dropped, nothing injected', h === '<p>a 0 b <code>c</code> 1</p>', h);
safe('heading with HTML', '# <img src=x onerror=alert(1)>');
safe('table with HTML', '| <b>a</b> | b |\n|---|---|\n| <script>x</script> | [y](javascript:z) |');
safe('list with HTML', '- <img src=x onerror=alert(1)>\n- [x](JaVaScRiPt:1)');
safe('inline() with HTML', '<script>alert(1)</script>\n[x](javascript:1)', inline);
check('esc() escapes the five HTML special characters', esc(`<a href="x" onclick='y'>&amp;</a>`) === '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;', esc(`<a href="x" onclick='y'>&amp;</a>`));
check('non-string input', render(null) === '' && render(undefined) === '' && render(42) === '<p>42</p>' && render({ toString: () => '<x>' }) === '<p>&lt;x&gt;</p>');

// ---------- seeded fuzz: hostile fragments in random order must always give safe output ----------
const BITS = ['<', '>', '"', "'", '&', '&#106;', '&#x3a;', '`', '```', '\n', '\n\n', '**', '*', '_', '__', '[', ']', '(', ')', '|', '|---|', '#', '# ', '- ', '1. ', '  ', '\t', 'javascript:', 'JaVaScRiPt:', 'https://', 'http://a.example/', 'data:', 'onerror=', 'onclick="x"', '<script>', '<img src=x ', 'a', 'b c', '\u0000', '\u00001\u0000', '\\|', '~~~', '---', '  - ', '&amp;', '&quot;'];
let seed = 314159;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
let fuzzBad = 0, fuzzFirst = '';
for (let k = 0; k < 3000; k++) {
  let s = ''; const len = 1 + rnd(30);
  for (let j = 0; j < len; j++) s += BITS[rnd(BITS.length)];
  for (const fn of [render, inline]) {
    let html, p;
    try { html = fn(s); p = problems(html); } catch (e) { p = ['threw ' + e.message]; }
    if (p.length) { fuzzBad++; if (!fuzzFirst) fuzzFirst = JSON.stringify(s) + ' -> ' + p.join('; ') + ' -> ' + html; }
  }
}
check('fuzz: 6000 random hostile inputs render safely', !fuzzBad, `${fuzzBad} bad, first: ${fuzzFirst}`);

// ---------- formatting ----------
eq('plain text is escaped and wrapped', 'a < b & c', '<p>a &lt; b &amp; c</p>');
eq('line breaks', 'one\ntwo\r\nthree', '<p>one<br>two<br>three</p>');
eq('paragraphs', 'one\n\ntwo', '<p>one</p><p>two</p>');
eq('bold', 'a **bold** b', '<p>a <strong>bold</strong> b</p>');
eq('bold with underscores', 'a __bold__ b', '<p>a <strong>bold</strong> b</p>');
eq('italic star', 'a *it* b', '<p>a <em>it</em> b</p>');
eq('italic underscore', 'a _it_ b', '<p>a <em>it</em> b</p>');
eq('bold with italic inside', '**a *b* c**', '<p><strong>a <em>b</em> c</strong></p>');
eq('italic with bold inside', '*a **b** c*', '<p><em>a <strong>b</strong> c</em></p>');
eq('snake_case is not italic', 'call my_var_name and __init__ ok', '<p>call my_var_name and <strong>init</strong> ok</p>');
eq('multiplication is not italic', '2 * 3 * 4', '<p>2 * 3 * 4</p>');
eq('two stars alone stay', 'a ** b', '<p>a ** b</p>');
eq('inline code', 'run `npm test` now', '<p>run <code>npm test</code> now</p>');
eq('inline code escapes', 'x `<b>&` y', '<p>x <code>&lt;b&gt;&amp;</code> y</p>');
eq('fenced code block', 'before\n```js\nconst a = 1;\n  if (a) { b(); }\n```\nafter', '<p>before</p><pre class="md-pre"><code>const a = 1;\n  if (a) { b(); }</code></pre><p>after</p>');
eq('tilde fence', '~~~\nx\n~~~', '<pre class="md-pre"><code>x</code></pre>');
eq('unclosed fence runs to the end', '```\na\n\nb', '<pre class="md-pre"><code>a\n\nb</code></pre>');
eq('fence keeps blank lines', '```\na\n\nb\n```', '<pre class="md-pre"><code>a\n\nb</code></pre>');
eq('heading 1', '# Title', '<h4 class="md-h">Title</h4>');
eq('heading 2', '## Title', '<h4 class="md-h">Title</h4>');
eq('heading 3', '### Title', '<h5 class="md-h">Title</h5>');
eq('heading 6', '###### Title', '<h5 class="md-h">Title</h5>');
eq('heading closing hashes', '## Title ##', '<h4 class="md-h">Title</h4>');
eq('heading with inline', '### **Bold** `code`', '<h5 class="md-h"><strong>Bold</strong> <code>code</code></h5>');
eq('hash without space is text', '#tag and #7', '<p>#tag and #7</p>');
eq('seven hashes is text', '####### x', '<p>####### x</p>');
eq('dash list', '- a\n- b', '<ul class="md-list"><li>a</li><li>b</li></ul>');
eq('star list', '* a\n* **b**', '<ul class="md-list"><li>a</li><li><strong>b</strong></li></ul>');
eq('numbered list', '1. a\n2. b', '<ol class="md-list"><li>a</li><li>b</li></ol>');
eq('numbered list keeps its start', '3. c\n4. d', '<ol start="3" class="md-list"><li>c</li><li>d</li></ol>');
eq('nested list', '- a\n  - b\n  - c\n- d', '<ul class="md-list"><li>a<ul class="md-list"><li>b</li><li>c</li></ul></li><li>d</li></ul>');
eq('numbered with nested bullets', '1. a\n   - x\n2. b', '<ol class="md-list"><li>a<ul class="md-list"><li>x</li></ul></li><li>b</li></ol>');
eq('list item continuation line', '- a\n  more\n- b', '<ul class="md-list"><li>a<br>more</li><li>b</li></ul>');
eq('list then paragraph', '- a\n\nafter', '<ul class="md-list"><li>a</li></ul><p>after</p>');
eq('paragraph then list', 'Steps:\n- a\n- b', '<p>Steps:</p><ul class="md-list"><li>a</li><li>b</li></ul>');
eq('table', '| A | B |\n|---|:-:|\n| 1 | **2** |\n| x | `y` |', '<div class="md-tbl"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr><tr><td>x</td><td><code>y</code></td></tr></tbody></table></div>');
eq('table without outer pipes', 'A | B\n--- | ---\n1 | 2', '<div class="md-tbl"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></div>');
eq('table pads short rows and drops extra cells', '| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |', '<div class="md-tbl"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td></td></tr><tr><td>1</td><td>2</td></tr></tbody></table></div>');
eq('table pipe inside code and escaped pipe', '| A | B |\n|---|---|\n| `a|b` | c \\| d |', '<div class="md-tbl"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><code>a|b</code></td><td>c | d</td></tr></tbody></table></div>');
eq('pipes without a separator row stay text', 'a | b\nc | d', '<p>a | b<br>c | d</p>');
eq('table ends at a blank line', '| A |\n|---|\n| 1 |\n\nafter', '<div class="md-tbl"><table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></div><p>after</p>');
eq('markdown link', '[docs](https://example.com/a_b)', '<p><a href="https://example.com/a_b" target="_blank" rel="noopener noreferrer">docs</a></p>');
eq('markdown link http and mixed-case scheme', '[x](HTTP://Example.com)', '<p><a href="HTTP://Example.com" target="_blank" rel="noopener noreferrer">x</a></p>');
eq('markdown link with bold text', '[**x**](https://e.example)', '<p><a href="https://e.example" target="_blank" rel="noopener noreferrer"><strong>x</strong></a></p>');
eq('markdown link with parens in URL', '[w](https://en.wikipedia.org/wiki/A_(b))', '<p><a href="https://en.wikipedia.org/wiki/A_(b)" target="_blank" rel="noopener noreferrer">w</a></p>');
eq('bare URL', 'see https://example.com/x?y=1&z=2.', '<p>see <a href="https://example.com/x?y=1&amp;z=2" target="_blank" rel="noopener noreferrer">https://example.com/x?y=1&amp;z=2</a>.</p>');
eq('bare URL in parentheses', '(http://a.example/b)', '<p>(<a href="http://a.example/b" target="_blank" rel="noopener noreferrer">http://a.example/b</a>)</p>');
eq('bare URL keeps underscores', 'https://a.example/x_y_z', '<p><a href="https://a.example/x_y_z" target="_blank" rel="noopener noreferrer">https://a.example/x_y_z</a></p>');
eq('bare URL inside bold', '**https://a.example**', '<p><strong><a href="https://a.example" target="_blank" rel="noopener noreferrer">https://a.example</a></strong></p>');
eq('horizontal rule', 'a\n\n---\n\nb', '<p>a</p><hr><p>b</p>');
eq('Windows path stays as typed', (os.homedir() + '\\file_name.md'), ('<p>' + os.homedir() + '\\file_name.md</p>'));
eq('inline(): formatting and breaks, no blocks', '- **a**\n# b `c`', '- <strong>a</strong><br># b <code>c</code>', inline);
eq('renderMarkdown global', '**x**', '<p><strong>x</strong></p>', ctx.renderMarkdown);
eq('empty input', '', '');
// Phase 3 part 5: a run of stars is text, not empty bold; blank lines between items keep one list;
// deep nesting never leaks a parking token (a NUL or its number) into the page
eq('a run of stars stays text', 'rating ***** here', '<p>rating ***** here</p>');
eq('a line of stars alone is still a rule', '*****', '<hr>');
eq('bold inside a run of stars', '***x***', '<p><em><strong>x</strong></em></p>');
eq('stars around spaces stay text', '** not bold **', '<p>** not bold **</p>');
eq('loose list stays one list', '- a\n\n- b\n\n- c', '<ul class="md-list"><li>a</li><li>b</li><li>c</li></ul>');
eq('loose ordered list keeps its numbering', '1. a\n\n2. b\n\npara', '<ol class="md-list"><li>a</li><li>b</li></ol><p>para</p>');
eq('a paragraph after a blank line ends the list', '- a\n\nafter', '<ul class="md-list"><li>a</li></ul><p>after</p>');
let deep = 'x'; for (let k = 0; k < 40; k++) deep = '**' + deep + ' a**';
let dh = safe('40 levels of bold', deep);
check('40 levels of bold: no parking token left', !/\u0000/.test(dh) && !/>\d+</.test(dh), dh.slice(0, 200));
dh = safe('many parked pieces in one line', Array.from({ length: 60 }, (_, k) => '**b' + k + '** `c' + k + '` _e' + k + '_').join(' '));
check('many parked pieces in one line: all resolved', !/\u0000/.test(dh) && (dh.match(/<strong>/g) || []).length === 60 && (dh.match(/<code>/g) || []).length === 60 && (dh.match(/<em>/g) || []).length === 60, dh.slice(0, 200));
// a realistic agent report renders every block it uses
h = safe('agent report', '## Result\n\n**PASS**: 3 of 3.\n\n| Test | Result |\n|---|---|\n| smoke | 120/120 |\n\n1. Ran `node tests/smoke.mjs`\n2. See https://example.com\n\n```\nok\n```');
check('agent report: has heading, table, list, code, link', ['<h4', '<table>', '<ol', '<code>node tests/smoke.mjs</code>', '<a href="https://example.com"', '<pre class="md-pre">'].every((x) => h.includes(x)), h);

// ---------- cut(): long text split for "Show all" ----------
const long = 'a'.repeat(900) + '\n\n' + 'b'.repeat(900);
check('cut: at a blank line', cut(long, 1400) === 900, cut(long, 1400));
const fenced = 'x'.repeat(800) + '\n```\n' + 'c\n'.repeat(400) + '```\nend';
const at = cut(fenced, 1400);
check('cut: never inside a code fence', (fenced.slice(0, at).match(/^```/gm) || []).length % 2 === 0, at);
const opening = '```\n' + 'c\n'.repeat(900) + '```\ntail';
const at2 = cut(opening, 1400);
check('cut: a fence that opens the text stays whole', (opening.slice(0, at2).match(/^```/gm) || []).length % 2 === 0 && at2 > 1400, at2);
check('cut: short text not split', cut('short', 1400) === 5);

// ---------- md.js safety (the React dashboard renders agent text through md.js, dashboard/lib/md.js) ----------
const mdjs = read('dashboard/lib/md.js');
check('md.js escapes the whole input before any rule', /function prep\(text\) \{ return esc\(/.test(mdjs) && /var lines = prep\(text\)/.test(mdjs) && /prep\(text\)\.split/.test(mdjs));
for (const f of ['dashboard/lib/md.js', 'tests/ui/markdown.mjs']) check(`no em or en dashes in ${f}`, !/[\u2013\u2014]/.test(read(f)));

console.log(`markdown: ${pass} pass, ${fail} fail`);
process.exit(fail);
