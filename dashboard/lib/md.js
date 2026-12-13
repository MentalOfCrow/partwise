// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Safe markdown for agent text in the dashboard. The React app loads it once (app-src/src/lib/legacy.ts);
// tests/ui/markdown.mjs loads it in a node vm. Exposes window.HQ_MD = { render, inline, esc, cut }.
// Rule: the whole input is escaped exactly like esc FIRST; every rule below runs on the escaped
// string and only adds fixed tags. The one attribute built from input is a link href, and only
// after the URL passed the http(s) check; it is escaped again before it goes into the quotes.
(function (root) {
'use strict';
var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
var UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
// exact inverse of esc, used only to check a URL as the browser will read it
function unesc(s) { return s.replace(/&(?:amp|lt|gt|quot|#39);/g, function (e) { return UNESC[e]; }); }

// http and https only, written out literally, from URL-safe characters (no quotes, spaces,
// angle brackets, backticks or backslashes). Anything else stays plain text.
var SAFE_URL = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]+$/i;
function safeUrl(escUrl) { var raw = unesc(escUrl); return SAFE_URL.test(raw) && raw.length <= 2048 ? raw : ''; }
function link(raw, inner) { return '<a href="' + esc(raw) + '" target="_blank" rel="noopener noreferrer">' + inner + '</a>'; }

// ---------- inline: code spans, links, bare URLs, bold, italic ----------
// Finished pieces are parked as \u0000n\u0000 tokens (NUL is stripped from the input) so later rules
// never look inside them.
function inline(e, store) {
  var park = function (html) { store.push(html); return '\u0000' + (store.length - 1) + '\u0000'; };
  e = e.replace(/`([^`\n]+)`/g, function (m, c) { return park('<code>' + c + '</code>'); });
  e = e.replace(/\[([^\[\]\n]+)\]\(\s*([^()\s]+(?:\([^()\s]*\)[^()\s]*)*)\s*\)/g, function (m, text, url) {
    var raw = safeUrl(url);
    return raw ? park(link(raw, emph(text, park))) : m;
  });
  e = e.replace(/\bhttps?:\/\/(?:[A-Za-z0-9\-._~:/?#[\]@!$()*+,;=%]|&amp;)+/gi, function (m) {
    var tail = '';
    for (;;) {
      var c = m.slice(-1);
      if (/[.,:!?*_\]]/.test(c) || (c === ';' && !/&amp;$/.test(m)) || (c === ')' && (m.split('(').length < m.split(')').length))) { tail = c + tail; m = m.slice(0, -1); }
      else break;
    }
    var raw = safeUrl(m);
    return (raw ? park(link(raw, m)) : m) + tail;
  });
  return emph(e, park);
}
function emph(e, park) {
  // bold needs a non-star at both inner ends: a run of stars ("*****") stays plain text, not empty <strong> tags
  e = e.replace(/\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*/g, function (m, t) { return park('<strong>' + emph(t, park) + '</strong>'); });
  e = e.replace(/(^|[^\w])__(?=\S)([^\n]*?\S)__(?!\w)/g, function (m, pre, t) { return pre + park('<strong>' + emph(t, park) + '</strong>'); });
  e = e.replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])?\*(?!\*)/g, function (m, pre) { return pre + park('<em>' + m.slice(pre.length + 1, -1) + '</em>'); });
  e = e.replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])?_(?!\w)/g, function (m, pre) { return pre + park('<em>' + m.slice(pre.length + 1, -1) + '</em>'); });
  return e;
}
// a parked piece only holds pieces parked before it, so resolving depth first always ends (the cap is a
// guard); a token that cannot resolve is dropped whole, so no stray number is ever shown
function unpark(s, store) {
  var depth = 0;
  var res = function (str) {
    return str.replace(/\u0000(\d+)\u0000/g, function (m, n) {
      var v = store[+n];
      if (v == null || depth > 200) return '';
      depth++; v = res(v); depth--;
      return v;
    });
  };
  return res(s).replace(/\u0000\d*\u0000?/g, '');
}
function prep(text) { return esc(String(text == null ? '' : text).replace(/\u0000/g, '').replace(/\r\n?/g, '\n')); }

// ---------- blocks ----------
var FENCE = /^ {0,3}(`{3,}|~{3,})/;
var HEAD = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
var ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})[.)])[ \t]+(.*)$/;
var HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
var TSEP = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
function cells(line) {
  // split on pipes outside `code`; \| is a literal pipe
  var s = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1'), out = [], cur = '', code = false;
  for (var k = 0; k < s.length; k++) {
    var c = s[k];
    if (c === '\\' && s[k + 1] === '|') { cur += '|'; k++; }
    else if (c === '`') { code = !code; cur += c; }
    else if (c === '|' && !code) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}
function isTable(lines, i) { return lines[i].indexOf('|') >= 0 && i + 1 < lines.length && lines[i + 1].indexOf('|') >= 0 && lines[i + 1].indexOf('-') >= 0 && TSEP.test(lines[i + 1]); }
function indentOf(ws) { return ws.replace(/\t/g, '    ').length; }

function render(text) {
  var lines = prep(text).split('\n'), out = [], store = [], i = 0, para = [];
  var il = function (s) { return inline(s, store); };
  var flush = function () { if (para.length) { out.push('<p>' + para.map(il).join('<br>') + '</p>'); para = []; } };
  while (i < lines.length) {
    var line = lines[i], m;
    if (!line.trim()) { flush(); i++; continue; }
    if ((m = FENCE.exec(line))) {
      flush();
      var mark = m[1], code = [];
      for (i++; i < lines.length && !(new RegExp('^ {0,3}' + mark[0] + '{' + mark.length + ',}[ \\t]*$').test(lines[i])); i++) code.push(lines[i]);
      i++;
      out.push('<pre class="md-pre"><code>' + code.join('\n') + '</code></pre>');
      continue;
    }
    if ((m = HEAD.exec(line))) { flush(); var tag = m[1].length <= 2 ? 'h4' : 'h5'; out.push('<' + tag + ' class="md-h">' + il(m[2]) + '</' + tag + '>'); i++; continue; }
    if (HR.test(line)) { flush(); out.push('<hr>'); i++; continue; }
    if (isTable(lines, i)) {
      flush();
      var head = cells(lines[i]), n = head.length, rows = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0; i++) rows.push(cells(lines[i]));
      var row = function (cs, t) { var h = ''; for (var k = 0; k < n; k++) h += '<' + t + '>' + il(cs[k] || '') + '</' + t + '>'; return '<tr>' + h + '</tr>'; };
      out.push('<div class="md-tbl"><table><thead>' + row(head, 'th') + '</thead><tbody>' + rows.map(function (r) { return row(r, 'td'); }).join('') + '</tbody></table></div>');
      continue;
    }
    if (ITEM.test(line)) { flush(); i = list(lines, i, out, il); continue; }
    para.push(line.trim());
    i++;
  }
  flush();
  return unpark(out.join(''), store);
}
// nested lists by indentation; a deeper indented plain line continues the item above
function list(lines, i, out, il) {
  var stack = [], m;
  var open = function (ind, ord, start) {
    var tag = ord ? 'ol' : 'ul';
    out.push(ord && start !== 1 ? '<ol start="' + start + '" class="md-list">' : '<' + tag + ' class="md-list">');
    stack.push({ ind: ind, tag: tag });
  };
  var close = function () { out.push('</li></' + stack.pop().tag + '>'); };
  for (; i < lines.length; i++) {
    // blank lines between items keep one list (a "loose" list); anything else after a blank line ends it
    if (!lines[i].trim()) {
      var j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && ITEM.test(lines[j])) { i = j - 1; continue; }
      break;
    }
    m = ITEM.exec(lines[i]);
    if (!m) {
      if (FENCE.test(lines[i]) || HEAD.test(lines[i]) || isTable(lines, i)) break;
      out.push('<br>' + il(lines[i].trim()));
      continue;
    }
    var ind = indentOf(m[1]), ord = !!m[3];
    while (stack.length && ind < stack[stack.length - 1].ind) close();
    var top = stack[stack.length - 1];
    if (!top || ind > top.ind + 1) open(ind, ord, ord ? parseInt(m[3], 10) : 1);
    else if ((top.tag === 'ol') !== ord) { close(); open(ind, ord, ord ? parseInt(m[3], 10) : 1); }
    else out.push('</li>');
    out.push('<li>' + il(m[4]));
  }
  while (stack.length) close();
  return i;
}

// inline only, for one or two line spots (clamped previews): line breaks become <br>
function inlineOnly(text) { var store = []; return unpark(prep(text).split('\n').map(function (l) { return inline(l, store); }).join('<br>'), store); }

// where to split long text into "shown" and "Show all" without cutting a code fence in two
function cut(s, max) {
  s = String(s || '');
  if (s.length <= max) return s.length;
  var at = s.lastIndexOf('\n\n', max);
  if (at < max / 2) at = s.lastIndexOf('\n', max);
  if (at < max / 2) at = max;
  var re = /^ {0,3}(?:```|~~~)/gm, n = 0, last = -1, m;
  while ((m = re.exec(s)) && m.index < at) { n++; last = m.index; }
  if (n % 2 === 0) return at;
  if (last > 0) return last - 1;
  // the text opens with a fence that runs past max: split after its closing line, or not at all
  re.lastIndex = at;
  m = re.exec(s);
  var end = m ? s.indexOf('\n', m.index) : -1;
  return end > 0 ? end : s.length;
}

var api = { render: render, inline: inlineOnly, esc: esc, cut: cut };
root.HQ_MD = api;
root.renderMarkdown = render;
})(typeof window !== 'undefined' ? window : globalThis);
