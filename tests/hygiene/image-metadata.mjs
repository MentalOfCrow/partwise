#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// image-metadata: no image in the tree carries metadata, and every screenshot has a real route and alt text.
//
//   node tests/hygiene/image-metadata.mjs [root]    check the tree under root. root defaults to the repo root, found
//                                                  from this file's own location
//   node tests/hygiene/image-metadata.mjs --self-test
//                                                  run every check on clean and planted images and shots lists built
//                                                  in memory, and pass only when each clean case passes and each plant
//                                                  fails with its expected finding
//
// Prints one line per finding, "<file>: <what>", then one summary line with PASS or FAIL, and exits 0 or 1. Node
// built-ins only: it reads files under the root, writes no file and starts no process.
//
// Rules
//   png     Every .png in the tree (extension in any case), skipping node_modules, .git and build output (dist, build,
//           out, coverage, dashboard/app) and never following a symlink. The file starts with the 8-byte PNG
//           signature; its chunks are walked by their length field, every chunk fits in the file, IHDR comes first,
//           IEND comes last and no byte follows IEND. tEXt, zTXt, iTXt, tIME and eXIf fail as metadata, and so does
//           any chunk outside PNG_ALLOW (default-deny: iCCP, editor-private and unknown chunks fail).
//   jpeg    Every .jpg and .jpeg: starts FF D8, and its marker segments are walked up to SOS (FF DA). APP1 (EXIF or
//           XMP), APP13 (IPTC) and COM (FF FE) fail, and so does a segment with a malformed length.
//   kind    A file whose bytes do not match its extension fails.
//   shots   Whenever docs/images/ holds anything besides SHOTS.md: docs/images/SHOTS.md exists and holds a table
//           under the header | Image | Route | Alt text |. Every row has exactly 3 cells (so no pipe inside a cell).
//           The image cell is a backticked bare file name that exists in docs/images/, on one row only. Every .png,
//           .jpg and .jpeg in docs/images/ has exactly one row, and the folder holds no other file besides SHOTS.md,
//           so no unchecked format ships there.
//   route   The route cell is a backticked hash starting #/. Its first path segment is a ROUTES name or an ALIASES key
//           of dashboard/lib/routes.js (resolveHash shows Overview for an unknown name, so the name itself is
//           checked), and resolveHash(route).name is in ROUTES and is neither overview nor queue: both views are held
//           out of the screenshots.
//   alt     The alt text has at least 3 words and at most 160 characters, and no image file name, no vendor word in
//           any case, no email address, URL, drive-letter path or home-folder path shape, and no em or en dash. A
//           finding never repeats the alt text.
//
// The vendor word and every planted email, URL and path shape of the self-test are built from pieces at run time,
// so this file holds no literal one.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ROUTES, ALIASES, resolveHash } from '../../dashboard/lib/routes.js';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');

const jn = (...p) => p.join('');
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const PNG_META = Object.freeze(['tEXt', 'zTXt', 'iTXt', 'tIME', 'eXIf']);
export const PNG_ALLOW = Object.freeze(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'pHYs', 'bKGD']);
export const IMAGE_EXT = /\.(png|jpe?g)$/i;
export const SHOTS_DIR = 'docs/images';
export const SHOTS_FILE = 'SHOTS.md';
export const SHOTS_PATH = `${SHOTS_DIR}/${SHOTS_FILE}`;
export const HELD_ROUTES = Object.freeze(['overview', 'queue']);
export const ALT_MIN_WORDS = 3;
export const ALT_MAX_CHARS = 160;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage']);
// Build output found by its path from the root: the dashboard's Vite outDir.
const SKIP_PATHS = new Set(['dashboard/app']);

// ---------- alt text shapes (built from pieces; the @ is written as a code point) ----------
const VENDOR_RE = new RegExp(jn('cla', 'ude'), 'i');
const AT = '\\u0040';
const EMAIL_RE = new RegExp(`[A-Za-z0-9._%+-]+${AT}(?:[A-Za-z0-9-]+\\.)+[A-Za-z]{2,}`);
const MAILTO_RE = new RegExp(jn('\\b', 'mail', 'to', ':'), 'i');
const SPELLED_EMAIL_RE = /[A-Za-z0-9._%+-]+\s*[[({]\s*at\s*[\])}]\s*[A-Za-z0-9-]+(?:\s*[[({]\s*dot\s*[\])}]\s*[A-Za-z0-9-]+)+/i;
const URL_RE = /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/|\bwww\.[A-Za-z0-9-]/i;
const DRIVE_RE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/;
const HOME_RE = new RegExp([
  '(?:^|[\\s(\'"`])~[\\\\/]',
  jn('[\\\\/](?:', 'Us', 'ers', '|', 'ho', 'me', ')[\\\\/]'),
  jn('%', 'USER', 'PROFILE', '%'),
  jn('%', 'HOME', 'PATH', '%'),
  jn('\\$', 'HOME', '\\b'),
].join('|'), 'i');
const FILE_NAME_RE = /[A-Za-z0-9_.-]+\.(?:png|jpe?g|gif|webp|svg|bmp)\b/i;
const DASH_RE = /[\u2013\u2014]/;

// ---------- JPEG kinds (the XMP namespace ids are built from pieces) ----------
const EXIF_ID = Buffer.from('Exif\0', 'latin1');
const XMP_IDS = [
  jn('ht', 'tp', '://', 'ns.', 'adobe', '.com', '/xap/1.0/'),
  jn('ht', 'tp', '://', 'ns.', 'adobe', '.com', '/xmp/extension/'),
].map((s) => Buffer.from(s, 'latin1'));

const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const startsWith = (buf, prefix) => buf.length >= prefix.length && buf.subarray(0, prefix.length).equals(prefix);

// ---------- the image checks (pure: a Buffer in, findings out) ----------
/** @param {Buffer} buf @returns {'png' | 'jpeg' | null} what the bytes are */
export function sniff(buf) {
  if (startsWith(buf, Buffer.from(PNG_SIGNATURE))) return 'png';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpeg';
  return null;
}

/** @param {string} name @returns {'png' | 'jpeg' | null} what the extension says */
export function kindOfName(name) {
  const m = IMAGE_EXT.exec(String(name));
  if (!m) return null;
  return m[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
}

/** @param {Buffer} buf @returns {string[]} findings for one PNG */
export function checkPng(buf) {
  if (!startsWith(buf, Buffer.from(PNG_SIGNATURE))) return ['no PNG signature in the first 8 bytes'];
  const out = [];
  const chunks = [];
  let at = PNG_SIGNATURE.length;
  let ended = false;
  while (at < buf.length) {
    if (at + 8 > buf.length) { out.push(`truncated chunk header at byte ${at}`); break; }
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) { out.push(`the chunk at byte ${at} has no valid four-letter type`); break; }
    if (len > 0x7fffffff || at + 12 + len > buf.length) { out.push(`truncated ${type} chunk at byte ${at}: it runs past the end of the file`); break; }
    chunks.push({ type, at });
    at += 12 + len;
    if (type === 'IEND') { ended = true; break; }
  }
  if (ended && at < buf.length) out.push(`${buf.length - at} byte(s) after IEND`);
  if (!chunks.length || chunks[0].type !== 'IHDR') out.push('the first chunk is not IHDR');
  if (!ended) out.push('no IEND chunk at the end');
  for (const c of chunks) {
    if (PNG_META.includes(c.type)) out.push(`${c.type} chunk at byte ${c.at}: text, time or EXIF metadata`);
    else if (!PNG_ALLOW.includes(c.type)) out.push(`${c.type} chunk at byte ${c.at}: not on the allowlist (${PNG_ALLOW.join(', ')})`);
  }
  return out;
}

function app1Kind(payload) {
  if (startsWith(payload, EXIF_ID)) return 'EXIF';
  if (XMP_IDS.some((id) => startsWith(payload, id))) return 'XMP';
  return 'EXIF or XMP';
}

/** @param {Buffer} buf @returns {string[]} findings for one JPEG */
export function checkJpeg(buf) {
  if (buf.length < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) return ['does not start with FF D8 (the JPEG start of image)'];
  const out = [];
  let at = 2;
  for (;;) {
    if (at >= buf.length) { out.push('ends before the SOS segment (FF DA)'); break; }
    if (buf[at] !== 0xff) { out.push(`byte ${at} is not a marker (FF) where a segment should start`); break; }
    let m = at + 1;
    while (m < buf.length && buf[m] === 0xff) m++; // fill bytes before a marker
    if (m >= buf.length) { out.push('ends before the SOS segment (FF DA)'); break; }
    const marker = buf[m];
    const seg = `segment FF ${hex(marker)} at byte ${at}`;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at = m + 1; continue; } // standalone markers
    if (marker === 0x00 || marker === 0xd8 || marker === 0xd9) { out.push(`marker FF ${hex(marker)} at byte ${at} before the SOS segment`); break; }
    if (m + 3 > buf.length) { out.push(`${seg}: malformed length: the file ends inside it`); break; }
    const len = buf.readUInt16BE(m + 1);
    if (len < 2) { out.push(`${seg}: malformed length ${len}, below 2`); break; }
    const end = m + 1 + len;
    if (end > buf.length) { out.push(`${seg}: malformed length ${len}: it runs past the end of the file`); break; }
    const payload = buf.subarray(m + 3, end);
    if (marker === 0xe1) out.push(`APP1 ${seg}: ${app1Kind(payload)} metadata`);
    else if (marker === 0xed) out.push(`APP13 ${seg}: IPTC metadata`);
    else if (marker === 0xfe) out.push(`COM ${seg}: a comment`);
    if (marker === 0xda) break; // SOS: the image data follows
    at = end;
  }
  return out;
}

/** @param {string} name a file name or path @param {Buffer} buf @returns {string[]} findings for one image file */
export function checkImage(name, buf) {
  const want = kindOfName(name);
  if (!want) return [];
  const got = sniff(buf);
  if (got === want) return want === 'png' ? checkPng(buf) : checkJpeg(buf);
  const out = [`the bytes are ${got ? got.toUpperCase() : 'neither PNG nor JPEG'}, not what the ${path.extname(String(name))} extension says`];
  if (got === 'png') out.push(...checkPng(buf));
  else if (got === 'jpeg') out.push(...checkJpeg(buf));
  return out;
}

// ---------- the shots list checks (pure: strings in, findings out) ----------
/** @param {string} route @returns {string[]} findings for one route cell's hash */
export function checkRoute(route) {
  const r = String(route ?? '');
  if (!r.startsWith('#/')) return [`route ${r} does not start with #/`];
  const first = r.slice(2).split('?')[0].split('/')[0];
  if (!ROUTES.includes(first) && !has(ALIASES, first)) return [`route ${r}: ${first || '(empty)'} is not a route name or alias in dashboard/lib/routes.js`];
  const name = resolveHash(r).name;
  if (!ROUTES.includes(name)) return [`route ${r} resolves to ${name}, which is not in ROUTES`];
  if (HELD_ROUTES.includes(name)) return [`route ${r} shows ${name}, which stays out of the screenshots`];
  return [];
}

/** @param {string} alt @returns {string[]} findings for one alt text; none repeats the text */
export function checkAlt(alt) {
  const a = String(alt ?? '').trim();
  if (!a) return ['the alt text is empty'];
  const out = [];
  const words = a.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
  if (words < ALT_MIN_WORDS) out.push(`the alt text has ${words} word(s), needs at least ${ALT_MIN_WORDS}`);
  const chars = [...a].length;
  if (chars > ALT_MAX_CHARS) out.push(`the alt text is ${chars} characters, at most ${ALT_MAX_CHARS}`);
  if (FILE_NAME_RE.test(a)) out.push('the alt text names an image file');
  if (VENDOR_RE.test(a)) out.push('the alt text has the vendor word');
  if (EMAIL_RE.test(a) || MAILTO_RE.test(a) || SPELLED_EMAIL_RE.test(a)) out.push('the alt text has an email address');
  if (URL_RE.test(a)) out.push('the alt text has a URL');
  if (DRIVE_RE.test(a)) out.push('the alt text has a drive-letter path');
  if (HOME_RE.test(a)) out.push('the alt text has a home-folder path');
  if (DASH_RE.test(a)) out.push('the alt text has an em or en dash');
  return out;
}

const HEADER_RE = /^\s*\|\s*Image\s*\|\s*Route\s*\|\s*Alt text\s*\|\s*$/;
const DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** @param {string} line @returns {string[]} the trimmed cells of one table row */
export function splitRow(line) {
  let s = String(line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

/**
 * The table under the header | Image | Route | Alt text |.
 * @param {string} text
 * @returns {{ error: string | null, rows: { line: number, cells: string[] }[] }}
 */
export function parseShots(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const h = lines.findIndex((l) => HEADER_RE.test(l));
  if (h < 0) return { error: 'no table under the header | Image | Route | Alt text |', rows: [] };
  if (h + 1 >= lines.length || !DELIM_RE.test(lines[h + 1])) return { error: `line ${h + 2}: no delimiter row under the table header`, rows: [] };
  const rows = [];
  for (let i = h + 2; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push({ line: i + 1, cells: splitRow(lines[i]) });
  return { error: null, rows };
}

/**
 * Findings for docs/images/: its shots list and the files beside it.
 * @param {string | null} text SHOTS.md, or null when it is missing
 * @param {string[]} files the names of the plain files in docs/images/
 * @returns {string[]} "<where>: <what>" lines
 */
export function checkShots(text, files) {
  const out = [];
  const names = [...files].sort();
  for (const f of names) {
    if (f !== SHOTS_FILE && !IMAGE_EXT.test(f)) out.push(`${SHOTS_DIR}/${f}: neither an image this check reads (.png, .jpg, .jpeg) nor ${SHOTS_FILE}`);
  }
  if (text === null || text === undefined) {
    out.push(`${SHOTS_PATH}: is missing, and ${SHOTS_DIR}/ holds files`);
    return out;
  }
  const { error, rows } = parseShots(text);
  if (error) {
    out.push(`${SHOTS_PATH}: ${error}`);
    return out;
  }
  const seen = new Map();
  for (const r of rows) {
    const at = `${SHOTS_PATH}:${r.line}`;
    if (r.cells.length !== 3) { out.push(`${at}: the row has ${r.cells.length} cell(s), needs exactly 3 (no pipe inside a cell)`); continue; }
    const [img, route, alt] = r.cells;
    const im = /^`([^`\s/\\]+)`$/.exec(img);
    if (!im) out.push(`${at}: the image cell is not a backticked bare file name`);
    else {
      const name = im[1];
      if (!IMAGE_EXT.test(name)) out.push(`${at}: ${name} is not a .png, .jpg or .jpeg file name`);
      else if (!names.includes(name)) out.push(`${at}: ${name} is not in ${SHOTS_DIR}/`);
      if (seen.has(name)) out.push(`${at}: ${name} already has a row (line ${seen.get(name)})`);
      else seen.set(name, r.line);
    }
    const rm = /^`(#\/[^`\s]*)`$/.exec(route);
    if (!rm) out.push(`${at}: the route cell is not a backticked hash starting #/`);
    else for (const w of checkRoute(rm[1])) out.push(`${at}: ${w}`);
    for (const w of checkAlt(alt)) out.push(`${at}: ${w}`);
  }
  for (const f of names) if (IMAGE_EXT.test(f) && !seen.has(f)) out.push(`${SHOTS_PATH}: ${f} has no row in the table`);
  return out;
}

// ---------- the tree ----------
// image paths (root-relative, forward slashes) in a stable order
function walk(dir, rel, out, problems) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    problems.push(`${rel || '.'}: cannot list the folder (${e.code || e.message})`);
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !SKIP_PATHS.has(childRel)) walk(path.join(dir, e.name), childRel, out, problems);
    } else if (e.isFile() && IMAGE_EXT.test(e.name)) {
      out.push(childRel);
    }
  }
}

/** @param {string} root @returns {{ findings: string[], png: number, jpeg: number, rows: number | null }} */
export function checkTree(root) {
  const findings = [];
  let isDir = false;
  try { isDir = fs.statSync(root).isDirectory(); } catch { isDir = false; }
  if (!isDir) return { findings: ['the root folder does not exist or is not a folder'], png: 0, jpeg: 0, rows: null };

  const images = [];
  walk(root, '', images, findings);
  let png = 0;
  let jpeg = 0;
  for (const rel of images) {
    let buf;
    try {
      buf = fs.readFileSync(path.join(root, ...rel.split('/')));
    } catch (e) {
      findings.push(`${rel}: cannot read it (${e.code || e.message})`);
      continue;
    }
    if (kindOfName(rel) === 'png') png++;
    else jpeg++;
    for (const w of checkImage(rel, buf)) findings.push(`${rel}: ${w}`);
  }

  let rows = null;
  const dir = path.join(root, ...SHOTS_DIR.split('/'));
  let st = null;
  try { st = fs.lstatSync(dir); } catch { st = null; }
  if (st && st.isSymbolicLink()) findings.push(`${SHOTS_DIR}: a symlink, not a folder`);
  else if (st && st.isDirectory()) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      findings.push(`${SHOTS_DIR}: cannot list the folder (${e.code || e.message})`);
    }
    const files = [];
    for (const e of entries) {
      if (e.isFile()) files.push(e.name);
      else findings.push(`${SHOTS_DIR}/${e.name}: not a plain file (only images and ${SHOTS_FILE} belong here)`);
    }
    if (entries.some((e) => e.name !== SHOTS_FILE)) {
      let text = null;
      if (files.includes(SHOTS_FILE)) {
        try {
          text = fs.readFileSync(path.join(dir, SHOTS_FILE), 'utf8');
        } catch (e) {
          findings.push(`${SHOTS_PATH}: cannot read it (${e.code || e.message})`);
        }
      }
      findings.push(...checkShots(text, files));
      if (text !== null) rows = parseShots(text).rows.length;
    }
  }
  return { findings, png, jpeg, rows };
}

// ---------- the self-test (in memory: no file read or written) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const latin = (s) => Buffer.from(s, 'latin1');
function pngChunk(type, data = Buffer.alloc(0)) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([latin(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
// a 1 by 1 grey PNG; `before` chunks go between IHDR and IDAT, `lead` chunks before IHDR
function makePng({ before = [], lead = [] } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth; colour type, compression, filter and interlace stay 0
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE), ...lead, pngChunk('IHDR', ihdr), ...before,
    pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 0]))), pngChunk('IEND'),
  ]);
}
function jpegSeg(marker, payload) {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
// a minimal JPEG: SOI, a JFIF segment (FF E0), the `extra` segments, SOS, two data bytes, EOI
function makeJpeg(extra = []) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSeg(0xe0, latin('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    ...extra,
    jpegSeg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}

export function selfTest({ log = console.log } = {}) {
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => {
    if (ok) pass++;
    else fail++;
    log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `: ${detail}` : ''}`);
  };
  const expectClean = (name, found) => check(`${name} passes`, found.length === 0, found.join('; '));
  const expectHit = (name, found, want) => check(`${name} is caught`, found.some((f) => f.includes(want)), `wanted "${want}", got: ${found.join('; ') || 'nothing'}`);

  try {
    // planted values, from pieces
    const vendor = jn('Clau', 'de');
    const address = jn('some', 'one', String.fromCharCode(64), 'example', '.', 'org');
    const url = jn('ht', 'tps', ':', '/', '/', 'example', '.', 'org', '/made-up');
    const drive = jn('D', ':', '\\', 'made', '\\', 'up');
    const home = jn('~', '/', 'made-up', '/', 'notes');
    const dash = String.fromCharCode(0x2014);

    // PNG
    const png = makePng();
    expectClean('a clean minimal PNG', checkImage('shot.png', png));
    expectClean('a clean PNG with allowlisted chunks', checkPng(makePng({ before: [pngChunk('gAMA', Buffer.from([0, 1, 0x86, 0xa0])), pngChunk('pHYs', Buffer.alloc(9))] })));
    const pngPlants = [
      ['PNG with tEXt', makePng({ before: [pngChunk('tEXt', latin('Comment\0a made-up note'))] }), 'tEXt chunk'],
      ['PNG with zTXt', makePng({ before: [pngChunk('zTXt', Buffer.concat([latin('Comment\0\0'), zlib.deflateSync(latin('made-up'))]))] }), 'zTXt chunk'],
      ['PNG with iTXt', makePng({ before: [pngChunk('iTXt', latin('Comment\0\0\0\0\0made-up'))] }), 'iTXt chunk'],
      ['PNG with tIME', makePng({ before: [pngChunk('tIME', Buffer.from([0x07, 0xd1, 2, 3, 4, 5, 6]))] }), 'tIME chunk'],
      ['PNG with eXIf', makePng({ before: [pngChunk('eXIf', latin('MM\0*\0\0\0\x08'))] }), 'eXIf chunk'],
      ['PNG with iCCP', makePng({ before: [pngChunk('iCCP', Buffer.concat([latin('made-up\0\0'), zlib.deflateSync(latin('x'))]))] }), 'iCCP chunk at byte 33: not on the allowlist'],
      ['PNG with a private chunk', makePng({ before: [pngChunk('prVt', latin('made-up'))] }), 'prVt chunk at byte 33: not on the allowlist'],
      ['PNG with bytes after IEND', Buffer.concat([png, latin('made-up tail')]), 'byte(s) after IEND'],
      ['PNG with a truncated chunk', png.subarray(0, png.length - 20), 'truncated IDAT chunk'],
      ['PNG with IHDR not first', makePng({ lead: [pngChunk('gAMA', Buffer.from([0, 1, 0x86, 0xa0]))] }), 'the first chunk is not IHDR'],
    ];
    for (const [name, buf, want] of pngPlants) expectHit(name, checkImage('shot.png', buf), want);

    // JPEG
    const jpeg = makeJpeg();
    expectClean('a clean minimal JPEG', checkImage('shot.jpg', jpeg));
    expectClean('a clean JPEG with an upper-case .JPEG name', checkImage('shot.JPEG', jpeg));
    const xmpId = jn('ht', 'tp', '://', 'ns.', 'adobe', '.com', '/xap/1.0/');
    const jpegPlants = [
      ['JPEG with an EXIF APP1', makeJpeg([jpegSeg(0xe1, latin('Exif\0\0MM\0*\0\0\0\x08'))]), 'APP1 segment FF E1 at byte 20: EXIF metadata'],
      ['JPEG with an XMP APP1', makeJpeg([jpegSeg(0xe1, latin(`${xmpId}\0<x:xmpmeta/>`))]), 'APP1 segment FF E1 at byte 20: XMP metadata'],
      ['JPEG with an APP13', makeJpeg([jpegSeg(0xed, latin('Photoshop 3.0\0made-up'))]), 'APP13 segment FF ED'],
      ['JPEG with a COM', makeJpeg([jpegSeg(0xfe, latin('a made-up comment'))]), 'COM segment FF FE'],
      ['JPEG with a segment length below 2', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe2, 0x00, 0x01]), jpeg.subarray(2)]), 'malformed length 1'],
      ['JPEG with a segment past the end', Buffer.from([0xff, 0xd8, 0xff, 0xe2, 0x01, 0x00, 0x00]), 'malformed length 256'],
    ];
    for (const [name, buf, want] of jpegPlants) expectHit(name, checkImage('shot.jpg', buf), want);
    expectHit('PNG bytes under a .jpg name', checkImage('shot.jpg', png), 'not what the .jpg extension says');
    expectHit('JPEG bytes under a .png name', checkImage('shot.PNG', jpeg), 'not what the .PNG extension says');

    // routes, against the real route table
    for (const r of ['#/tasks', '#/tasks/<id>', '#/inbox', '#/health', '#/health/guard', '#/modes', '#/guard', '#/task/7']) expectClean(`route ${r}`, checkRoute(r));

    // the shots list
    const files = ['a-one.png', 'b-two.jpg', 'c-three.png', SHOTS_FILE];
    const rowA = '| `a-one.png` | `#/tasks/<id>` | One made-up task with its parts and a timeline |';
    const rowB = '| `b-two.jpg` | `#/guard` | The guard section with a few blocked tool calls |';
    const rowC = '| `c-three.png` | `#/modes` | Three modes, each with a schedule and its flags |';
    const table = (...rows) => ['# Made-up shots', '', 'Two plain lines.', '', '| Image | Route | Alt text |', '|---|---|---|', ...rows, ''].join('\n');
    const withAlt = (alt) => table(`| \`a-one.png\` | \`#/tasks\` | ${alt} |`, rowB, rowC);
    const withRoute = (route) => table(`| \`a-one.png\` | \`${route}\` | One made-up task with its parts and a timeline |`, rowB, rowC);
    expectClean('a clean shots list', checkShots(table(rowA, rowB, rowC), files));
    const shotPlants = [
      ['a row with an empty alt', withAlt(''), files, 'the alt text is empty'],
      ['the vendor word in an alt', withAlt(`The ${vendor.toLowerCase()} helper with its open tasks`), files, 'the vendor word'],
      ['an unknown route name', withRoute('#/reports'), files, 'reports is not a route name or alias'],
      ['the overview route', withRoute('#/overview'), files, 'shows overview, which stays out'],
      ['the overview route through its empty alias', withRoute('#/'), files, 'route #/ shows overview, which stays out'],
      ['a row for a missing file', table(rowA, rowB, rowC, '| `d-four.png` | `#/inbox` | An empty list of things that need you |'), files, 'd-four.png is not in docs/images/'],
      ['an image with no row', table(rowA, rowB, rowC), [...files, 'e-five.png'], 'e-five.png has no row'],
      ['a duplicate row', table(rowA, rowB, rowC, rowA), files, 'a-one.png already has a row'],
      ['a 2-cell row', table(rowA, rowB, rowC, '| `f-six.png` | A row with two cells |'), files, 'has 2 cell(s), needs exactly 3'],
      ['a pipe inside a cell', withAlt('One task | with a pipe inside'), files, 'has 4 cell(s), needs exactly 3'],
      ['another file in the folder', table(rowA, rowB, rowC), [...files, 'notes.txt'], 'notes.txt: neither an image'],
      ['a missing shots list', null, files, 'is missing'],
      ['a shots list with no table', '# Made-up shots\n\nNo table here.\n', files, 'no table under the header'],
      ['an image cell with a folder', table(rowA, rowB, rowC.replace('`c-three.png`', '`sub/c-three.png`')), files, 'not a backticked bare file name'],
      ['a route cell without backticks', withRoute('#/tasks').replace('`#/tasks`', '#/tasks'), files, 'not a backticked hash'],
      ['an alt of two words', withAlt('Two words'), files, 'needs at least 3'],
      ['an alt over 160 characters', withAlt(`A long made-up line ${'and more words '.repeat(12)}`), files, 'characters, at most 160'],
      ['an image file name in an alt', withAlt('The view saved as made-up.png here'), files, 'names an image file'],
      ['an email in an alt', withAlt(`A view that shows ${address} in a row`), files, 'an email address'],
      ['a URL in an alt', withAlt(`A view that links ${url} here`), files, 'a URL'],
      ['a drive-letter path in an alt', withAlt(`A view of the files in ${drive} today`), files, 'a drive-letter path'],
      ['a home-folder path in an alt', withAlt(`A view of the files in ${home} today`), files, 'a home-folder path'],
      ['an em dash in an alt', withAlt(`The task list ${dash} eight open tasks`), files, 'an em or en dash'],
    ];
    for (const [name, text, fl, want] of shotPlants) expectHit(name, checkShots(text, fl), want);
    const emailFound = checkShots(withAlt(`A view that shows ${address} in a row`), files);
    check('a finding never repeats the alt text', emailFound.length > 0 && emailFound.every((f) => !f.includes(address)));
  } catch (e) {
    check('self-test ran', false, e && e.message ? e.message : String(e));
  }
  log(`image-metadata --self-test: ${fail ? 'FAIL' : 'PASS'} - ${pass} passed, ${fail} failed`);
  return fail === 0;
}

// ---------- the command ----------
function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  const root = path.resolve(args[0] ?? REPO_ROOT);
  const { findings, png, jpeg, rows } = checkTree(root);
  for (const f of findings) console.log(f);
  const shots = rows === null ? 'no shots list to check' : `shots list: ${rows} row(s)`;
  if (findings.length) console.log(`image-metadata: FAIL - ${findings.length} finding(s); ${png + jpeg} image(s) checked (${png} PNG, ${jpeg} JPEG), ${shots}`);
  else console.log(`image-metadata: PASS - ${png + jpeg} image(s) checked (${png} PNG, ${jpeg} JPEG) with no metadata; ${shots}, every image on one row`);
  return findings.length ? 1 : 0;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
