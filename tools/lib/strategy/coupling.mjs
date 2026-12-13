// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Coupling score: how much of the work in the
// planner's draft parts would be touched by more than one builder part. Pure: no disk, no clock, no
// packages; the same parts always give the same result.
//
//   couplingScore(parts, { appendOnly }) -> { score, shared, reasons }
//   couplingScore.APPEND_ONLY, .isAppendOnly(rel, list), .appendOnlyNote(claim)   the append-only
//                                       list and its matchers, as properties of couplingScore (the module exports only
//                                       couplingScore); tools/lib/holds.mjs reads them there, so the list lives in one place
//
// parts: planner draft specs [{ n?, title, kind, estMinutes, files: [string], dependsOn: [n] }], n defaults
// to index + 1. Only builder parts count: kind code or write with at least one file claim.
//
// Every file claim of a builder part is one claimed unit. A unit is contested when another builder part
// touches the same thing; its weight is that of the strongest overlap it is in:
//   file           1.0  the same file (or a claimed folder and a file inside it)
//   design-system  0.8  one UI's design system: tokens or theme files, shared CSS, a screen kit
//                       (screens/_kit.js), fonts, or several screens of one UI (screens/, pages/, views/)
//   module         0.6  one folder under tools/lib/<x>/, or one package (packages/<x>, apps/<x>, or a
//                       folder whose package.json or index.html a part claims)
//   folder         0.1  the same parent folder (the repo root does not count)
// An append-only file (APPEND_ONLY below or opts.appendOnly, or a claim marked "(append-only ...)") weighs
// at most 0.1 at any level: parts only add rows to it and the lander union-merges it.
// score = sum of the claim weights / number of claims, 0 to 1, rounded to 2 decimals. Independent modules
// that only share flat folders such as tests/ stay near 0.1; parts that build screens on one design
// system land near or above 0.5.
// shared: every unit more than one builder part touches, [{ key, kind, parts }], strongest first.
// reasons: one plain line per shared unit, most important first; empty only when score is 0.

const WEIGHTS = { file: 1, 'design-system': 0.8, module: 0.6, folder: 0.1 };
const KIND_ORDER = ['file', 'design-system', 'module', 'folder'];
const BUILDER_KINDS = new Set(['code', 'write']);
const MAX_REASONS = 8;
const APPEND_ONLY_WEIGHT = 0.1;

// The defaults (holds.appendOnly in runtime/hq-config.json replaces them in tools/lib/holds.mjs): repo-relative
// paths, / separators, any case; * is any run inside one folder, ** any number of folders. comms/LIVE.md is not on
// the list: it is out of git, so no branch carries it
const APPEND_ONLY = Object.freeze(['docs/api/README.md', 'TODO.md', 'README.md', 'docs/api/events.md', 'runtime/**/*.jsonl', 'comms/**/*.jsonl']);
const slashed = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
const GLOBS = new Map();
function globRe(g) {
  const k = slashed(g);
  if (!GLOBS.has(k)) {
    const src = k.split(/(\*\*\/|\*\*|\*|\?)/).map((t) => (t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : t.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
    GLOBS.set(k, new RegExp(`^${src}$`));
  }
  return GLOBS.get(k);
}
// rel: a repo-relative path (either separator, any case); list: the append-only patterns.
function isAppendOnly(rel, list = APPEND_ONLY) {
  const p = slashed(rel);
  return !!p && (Array.isArray(list) ? list : APPEND_ONLY).some((g) => globRe(g).test(p));
}
// A claim its brief marks append-only, like 'docs\x.md (append-only rows)'.
const appendOnlyNote = (raw) => /\([^)]*\bappend-only\b[^)]*\)\s*$/i.test(String(raw ?? ''));

// 'dashboard\v2\_kit.js (shared: hook-in only)' -> { path: 'dashboard/v2/_kit.js', dir: false }
function claim(raw) {
  let s = String(raw ?? '').trim().replace(/\s*\([^)]*\)\s*$/, '').trim();
  s = s.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/');
  if (!s || s === '.' || s === '/') return null;
  let dir = s.endsWith('/');
  const star = s.search(/[*?[]/);
  if (star >= 0) { s = s.slice(0, star); s = s.slice(0, s.lastIndexOf('/') + 1); dir = true; }
  s = s.replace(/\/+$/, '');
  return s ? { path: s, dir } : null;
}
const low = (s) => s.toLowerCase();
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const inside = (p, folder) => low(p).startsWith(low(folder) + '/');

const UI_SEGMENTS = /^(screens|pages|views|css|styles|fonts)$/i;
// The UI a design-system file belongs to, or null when the file is not part of one.
function designRoot(c) {
  const segs = c.path.split('/');
  const i = segs.findIndex((s, k) => UI_SEGMENTS.test(s) && (k < segs.length - 1 || c.dir));
  const base = baseOf(c.path);
  const named = /(^|[-_.])(tokens|theme|themes|palette)\.(json|js|mjs|ts)$/i.test(base) && !/^(tools|tests)\//i.test(c.path);
  const styled = /\.(css|scss|sass|less)$/i.test(base) || named || /^_?kit\.[a-z]+$/i.test(base) || /\.(woff2?|ttf|otf)$/i.test(base);
  if (i >= 0) return segs.slice(0, i).join('/') || '.';
  if (styled) return parentOf(c.path) || '.';
  return null;
}

// Package roots: packages/<x>, apps/<x>, and any non-root folder whose package.json or index.html is claimed.
function packageRoots(claims) {
  const roots = new Set();
  for (const c of claims) {
    const m = /^((?:packages|apps)\/[^/]+)(\/|$)/i.exec(c.path);
    if (m) roots.add(m[1]);
    if (!c.dir && /^(package\.json|index\.html)$/i.test(baseOf(c.path)) && parentOf(c.path)) roots.add(parentOf(c.path));
  }
  return [...roots].sort((a, b) => b.length - a.length);
}
function moduleOf(c, roots) {
  const root = roots.find((r) => inside(c.path, r) || (c.dir && low(c.path) === low(r)));
  if (root) return root;
  const m = /^(tools\/lib\/[^/]+)\//i.exec(c.path + (c.dir ? '/' : ''));
  return m ? m[1] : null;
}

const listParts = (ns) => {
  const s = [...ns].sort((a, b) => a - b);
  const runs = [];
  for (const n of s) { const r = runs.at(-1); if (r && n === r[1] + 1) r[1] = n; else runs.push([n, n]); }
  return runs.map(([a, b]) => (b - a >= 2 ? `${a}-${b}` : a === b ? `${a}` : `${a}, ${b}`)).join(', ');
};
function reasonOf(u) {
  const ps = `parts ${listParts(u.parts)}`;
  if (u.kind === 'file') return `${u.key} is claimed by ${ps}`;
  if (u.kind === 'design-system') return `${ps} build on one design system (${u.key === '.' ? 'the repo root UI' : u.key}: tokens, shared CSS, screen kit or screens)`;
  if (u.kind === 'module') return `${ps} touch one module (${u.key})`;
  return `${ps} add files to one folder (${u.key})`;
}

export function couplingScore(parts, { appendOnly = APPEND_ONLY } = {}) {
  const list = Array.isArray(parts) ? parts : [];
  const builders = [];
  list.forEach((p, i) => {
    if (!p || !BUILDER_KINDS.has(p.kind)) return;
    const seen = new Set(), claims = [];
    for (const f of Array.isArray(p.files) ? p.files : []) {
      const c = claim(f);
      if (c && !seen.has(low(c.path))) { seen.add(low(c.path)); claims.push({ ...c, ao: !c.dir && (appendOnlyNote(f) || isAppendOnly(c.path, appendOnly)) }); }
    }
    if (claims.length) builders.push({ n: Number.isFinite(Number(p.n)) && p.n != null ? Number(p.n) : i + 1, claims });
  });
  const roots = packageRoots(builders.flatMap((b) => b.claims));
  // units: kind -> key (lower case) -> { key, kind, parts:Set }
  const units = Object.fromEntries(KIND_ORDER.map((k) => [k, new Map()]));
  const touch = (kind, key, n) => {
    if (key == null || key === '') return;
    const m = units[kind];
    if (!m.has(low(key))) m.set(low(key), { key, kind, parts: new Set() });
    m.get(low(key)).parts.add(n);
  };
  const keysOf = (c) => ({ file: c.path, 'design-system': designRoot(c), module: moduleOf(c, roots), folder: parentOf(c.path) || null });
  for (const b of builders) for (const c of b.claims) { const k = keysOf(c); for (const kind of KIND_ORDER) touch(kind, k[kind], b.n); }
  // a claimed folder overlaps every claim inside it (file level)
  const allClaims = builders.flatMap((b) => b.claims.map((c) => ({ n: b.n, c })));
  for (const { n, c } of allClaims) if (c.dir) for (const o of allClaims) if (o.n !== n && inside(o.c.path, c.path)) { units.file.get(low(o.c.path)).parts.add(n); units.file.get(low(c.path)).parts.add(o.n); }

  // a file any part marks append-only (or the list names) is append-only for every part that claims it
  const aoKeys = new Set(allClaims.filter(({ c }) => c.ao).map(({ c }) => low(c.path)));
  let sum = 0, count = 0;
  for (const b of builders) for (const c of b.claims) {
    const k = keysOf(c);
    let w = 0;
    for (const kind of KIND_ORDER) {
      const u = k[kind] == null ? null : units[kind].get(low(k[kind]));
      if (u && u.parts.size > 1) { w = WEIGHTS[kind]; break; }
    }
    if (aoKeys.has(low(c.path)) && w > APPEND_ONLY_WEIGHT) w = APPEND_ONLY_WEIGHT;   // a contested append-only file weighs 0.1
    sum += w; count++;
  }
  const score = count ? Math.min(1, Math.max(0, Math.round((sum / count) * 100) / 100)) : 0;
  const shared = KIND_ORDER.flatMap((kind) => [...units[kind].values()].filter((u) => u.parts.size > 1)
    .map((u) => ({ key: u.key, kind, parts: [...u.parts].sort((a, b) => a - b) }))
    .sort((a, b) => b.parts.length - a.parts.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
  let reasons = [];
  if (score > 0) {
    reasons = shared.slice(0, MAX_REASONS).map(reasonOf);
    if (shared.length > MAX_REASONS) reasons.push(`and ${shared.length - MAX_REASONS} more shared units`);
  }
  return { score, shared, reasons };
}
// the module exports only couplingScore, so the append-only list and its matchers ride on it
// as properties; tools/lib/holds.mjs reads them there.
Object.assign(couplingScore, { APPEND_ONLY, isAppendOnly, appendOnlyNote });
