#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// funding: funding.json at the repo root is a FLOSS/fund manifest (version v1.0.0) that offers a contact route only,
// and it says what README.md's "## Funding" section says: open a GitHub issue.
//
//   node tests/hygiene/funding.mjs [root]      check the funding.json and README.md of the folder given (by default
//                                             the repo root, found from this file's own place)
//   node tests/hygiene/funding.mjs --self-test check planted manifests and README texts in memory, and pass only when
//                                             each rule fires on its plant and on no other, and the clean pair passes
//
// Prints one line per finding, "<file>:<rule>  <what>", never a value it found, then one summary line. Exit 0 when
// clean, 1 on any finding, 2 on a usage error. Node built-ins only: it reads the two files, writes nothing and starts
// no process.
//
// Rules
//   parse    funding.json is a JSON object (a leading byte order mark is fine) and README.md can be read.
//   keys     the top-level keys are version, entity, projects and funding, no more and no fewer; version is v1.0.0;
//            entity is an object; projects is an array with at least one project; funding is an object whose keys
//            are channels, plans and history, no more and no fewer, each an array.
//   channel  there is at least one channel, and every channel has type "other": no bank, payment provider, cheque or
//            cash route.
//   plan     no plan carries an amount or a currency key.
//   private  no key, at any depth, named like email, phone, bank, iban, swift, postal, price or revenue holds a value
//            (null, an empty string and an empty array or object hold none).
//   string   no string, key or value, holds an at-sign or a run of 7 or more digits (a number counts by its digits).
//   route    every channel's description, and README.md's "## Funding" section (its heading to the next heading of
//            the same or a higher level), say to open a GitHub issue.
//
// The planted values of the self-test are built from pieces at run time, so this file holds no at-sign value and no
// long digit run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
export const REPO_ROOT = path.resolve(path.dirname(SELF), '..', '..');

export const MANIFEST = 'funding.json';
export const README = 'README.md';
export const VERSION = 'v1.0.0';
export const TOP_KEYS = Object.freeze(['version', 'entity', 'projects', 'funding']);
export const FUNDING_KEYS = Object.freeze(['channels', 'plans', 'history']);
export const CHANNEL_TYPE = 'other';
export const PLAN_MONEY_KEYS = Object.freeze(['amount', 'currency']);
export const PRIVATE_KEY_WORDS = Object.freeze(['email', 'phone', 'bank', 'iban', 'swift', 'postal', 'price', 'revenue']);
export const RULES = Object.freeze(['parse', 'keys', 'channel', 'plan', 'private', 'string', 'route']);
export const ROUTE = /\bopen\s+a\s+GitHub\s+issue\b/i;
export const MIN_DIGIT_RUN = 7;

const AT = String.fromCharCode(64);
const BOM = String.fromCharCode(0xfeff);
const BOM_AT_START = new RegExp(`^${BOM}`);
const DIGIT_RUN = new RegExp(`\\d{${MIN_DIGIT_RUN},}`);
const PRIVATE_KEY = new RegExp(PRIVATE_KEY_WORDS.join('|'), 'i');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, want) => {
  const have = Object.keys(o);
  return have.length === want.length && want.every((k) => have.includes(k));
};

// a value counts as held unless it is undefined, null, an empty string or an empty array or object
const holdsValue = (v) => {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  if (isObj(v)) return Object.keys(v).length > 0;
  return true;
};

// README text -> its "## Funding" section (heading included), or null when it has none
export function fundingSection(text) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Funding\s*#*\s*$/i.test(l));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^#{1,2}\s/.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join('\n');
}

// every value under v, as { where, key, value }, depth first, in file order: key is the object key that holds the
// value, or null for an array item
function walkValues(v, where, out) {
  if (Array.isArray(v)) v.forEach((x, i) => { out.push({ where: `${where}[${i}]`, key: null, value: x }); walkValues(x, `${where}[${i}]`, out); });
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) { out.push({ where: `${where}.${k}`, key: k, value: x }); walkValues(x, `${where}.${k}`, out); }
  return out;
}

// { manifestText, readmeText } -> [{ file, rule, what }]; null text means the file could not be read
export function check({ manifestText, readmeText }) {
  const out = [];
  const add = (file, rule, what) => out.push({ file, rule, what });

  if (readmeText === null || readmeText === undefined) add(README, 'parse', 'README.md cannot be read');
  let m;
  if (manifestText === null || manifestText === undefined) add(MANIFEST, 'parse', 'funding.json cannot be read');
  else {
    try { m = JSON.parse(String(manifestText).replace(BOM_AT_START, '')); }
    catch { add(MANIFEST, 'parse', 'funding.json is not valid JSON'); }
    if (m !== undefined && !isObj(m)) { add(MANIFEST, 'parse', 'funding.json is not a JSON object'); m = undefined; }
  }

  if (m) {
    // keys
    if (!sameKeys(m, TOP_KEYS)) add(MANIFEST, 'keys', `the top-level keys are not exactly ${TOP_KEYS.join(', ')}`);
    if (m.version !== VERSION) add(MANIFEST, 'keys', `version is not ${VERSION}`);
    if (!isObj(m.entity)) add(MANIFEST, 'keys', 'entity is not an object');
    if (!Array.isArray(m.projects) || m.projects.length === 0) add(MANIFEST, 'keys', 'projects is not an array with at least one project');
    const f = isObj(m.funding) ? m.funding : null;
    if (!f) add(MANIFEST, 'keys', 'funding is not an object');
    else {
      if (!sameKeys(f, FUNDING_KEYS)) add(MANIFEST, 'keys', `funding's keys are not exactly ${FUNDING_KEYS.join(', ')}`);
      for (const k of FUNDING_KEYS) if (f[k] !== undefined && !Array.isArray(f[k])) add(MANIFEST, 'keys', `funding.${k} is not an array`);
    }
    const channels = f && Array.isArray(f.channels) ? f.channels : [];
    const plans = f && Array.isArray(f.plans) ? f.plans : [];

    // channel
    if (channels.length === 0) add(MANIFEST, 'channel', 'there is no channel: the contact route is missing');
    channels.forEach((c, i) => {
      if (!isObj(c) || c.type !== CHANNEL_TYPE) add(MANIFEST, 'channel', `funding.channels[${i}] is not of type "${CHANNEL_TYPE}"`);
    });

    // plan
    plans.forEach((p, i) => {
      if (!isObj(p)) return;
      for (const k of PLAN_MONEY_KEYS) if (Object.prototype.hasOwnProperty.call(p, k)) add(MANIFEST, 'plan', `funding.plans[${i}] carries ${k === 'amount' ? 'an amount' : 'a currency'}`);
    });

    // private and string, over every key and value
    const all = walkValues(m, '$', []);
    for (const { where, key, value } of all) {
      if (key !== null && PRIVATE_KEY.test(key) && holdsValue(value)) add(MANIFEST, 'private', `${where} holds a value under a private key name`);
    }
    const strings = [];
    for (const { where, key, value } of all) {
      if (key !== null) strings.push({ where: `${where} (key)`, s: key });
      if (typeof value === 'string' || typeof value === 'number') strings.push({ where, s: String(value) });
    }
    for (const { where, s } of strings) {
      if (s.includes(AT)) add(MANIFEST, 'string', `${where} holds an at-sign`);
      if (DIGIT_RUN.test(s)) add(MANIFEST, 'string', `${where} holds a run of ${MIN_DIGIT_RUN} or more digits`);
    }

    // route: the channel side
    channels.forEach((c, i) => {
      if (!isObj(c) || typeof c.description !== 'string' || !ROUTE.test(c.description)) add(MANIFEST, 'route', `funding.channels[${i}].description does not say to open a GitHub issue`);
    });
  }

  // route: the README side
  if (readmeText !== null && readmeText !== undefined) {
    const sec = fundingSection(readmeText);
    if (sec === null) add(README, 'route', 'README.md has no "## Funding" section');
    else if (!ROUTE.test(sec.replace(/\s+/g, ' '))) add(README, 'route', 'README.md\'s "## Funding" section does not say to open a GitHub issue');
  }
  return out;
}

const readOrNull = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

export function scan(root = REPO_ROOT) {
  const manifestText = readOrNull(path.join(root, MANIFEST));
  const readmeText = readOrNull(path.join(root, README));
  const findings = check({ manifestText, readmeText });
  let summary = null;
  if (!findings.length) {
    const m = JSON.parse(manifestText.replace(BOM_AT_START, ''));
    summary = { projects: m.projects.length, channels: m.funding.channels.length, plans: m.funding.plans.length, history: m.funding.history.length };
  }
  return { findings, summary };
}

export const formatFinding = (f) => `${f.file}:${f.rule}  ${f.what}`;

// ---------- the self-test ----------
function cleanManifest() {
  return {
    version: VERSION,
    entity: { type: 'other', role: 'maintainer', name: 'Example maintainers', description: 'The maintainers of an example.' },
    projects: [{ guid: 'example', name: 'Example', description: 'An example project.', licenses: ['spdx:AGPL-3.0-only'], tags: ['example'] }],
    funding: {
      channels: [{ guid: 'github-issue', type: 'other', description: 'Sponsor a feature: open a GitHub issue and say what you have in mind.' }],
      plans: [],
      history: [],
    },
  };
}
const CLEAN_README = ['# Example', '', '## Funding', '', 'To fund it, open a GitHub', 'issue and say what you have in mind.', '', '## License', '', 'AGPL-3.0-only.', ''].join('\n');

export function selfTest({ log = console.log } = {}) {
  let pass = 0, fail = 0;
  const ok = (name, good, detail = '') => { good ? pass++ : fail++; log(`${good ? 'PASS' : 'FAIL'}  ${name}${!good && detail ? `  (${detail})` : ''}`); };
  const rulesOf = (fs2) => [...new Set(fs2.map((f) => f.rule))].sort();
  const run = (mutate, readme = CLEAN_README, raw = null) => {
    const m = cleanManifest();
    if (mutate) mutate(m);
    return check({ manifestText: raw !== null ? raw : `${JSON.stringify(m, null, 2)}\n`, readmeText: readme });
  };
  // a plant must fire its own rule and no other
  const only = (name, rule, findings) => ok(`${name}: fires ${rule} and no other rule`, findings.length > 0 && rulesOf(findings).join() === rule, JSON.stringify(findings.map(formatFinding)));
  const digits = (n) => Array.from({ length: n }, (_, i) => String((i + 1) % 10)).join('');

  try {
    const clean = run(null);
    ok('the clean manifest and README pass', clean.length === 0, JSON.stringify(clean.map(formatFinding)));
    ok('a leading byte order mark is fine', run(null, CLEAN_README, `${BOM}${JSON.stringify(cleanManifest(), null, 2)}\n`).length === 0);

    only('a manifest that is not JSON', 'parse', run(null, CLEAN_README, '{ "version": '));
    only('a manifest that is a JSON array', 'parse', run(null, CLEAN_README, '[]'));
    const noFiles = check({ manifestText: null, readmeText: null });
    ok('missing files: both are parse findings, and nothing else fires', noFiles.length === 2 && rulesOf(noFiles).join() === 'parse', JSON.stringify(noFiles.map(formatFinding)));

    only('an extra top-level key', 'keys', run((m) => { m.extra = 'x'; }));
    only('a missing top-level key', 'keys', run((m) => { delete m.entity; }));
    only('another manifest version', 'keys', run((m) => { m.version = 'v0.9.0'; }));
    only('an empty projects list', 'keys', run((m) => { m.projects = []; }));
    only('funding without history', 'keys', run((m) => { delete m.funding.history; }));
    only('plans that is not an array', 'keys', run((m) => { m.funding.plans = {}; }));

    only('a bank channel', 'channel', run((m) => { m.funding.channels.push({ guid: 'acct', type: 'bank', description: 'Or open a GitHub issue.' }); }));
    only('a payment provider channel', 'channel', run((m) => { m.funding.channels[0].type = 'payment-provider'; }));
    const none = run((m) => { m.funding.channels = []; });
    ok('no channel at all: a channel finding', rulesOf(none).join() === 'channel', JSON.stringify(none.map(formatFinding)));

    only('a plan with an amount', 'plan', run((m) => { m.funding.plans.push({ guid: 'p', status: 'active', name: 'P', amount: 5, frequency: 'one-time', channels: ['github-issue'] }); }));
    only('a plan with a currency', 'plan', run((m) => { m.funding.plans.push({ guid: 'p', status: 'active', name: 'P', currency: 'XTS', frequency: 'one-time', channels: ['github-issue'] }); }));
    ok('a plan with neither amount nor currency passes', run((m) => { m.funding.plans.push({ guid: 'p', status: 'active', name: 'P', frequency: 'one-time', channels: ['github-issue'] }); }).length === 0);

    for (const w of PRIVATE_KEY_WORDS) {
      only(`a key named like ${w} with a value`, 'private', run((m) => { m.entity[w] = 'set'; }));
    }
    only('a nested private key with a value (a channel bankName)', 'private', run((m) => { m.funding.channels[0].bankName = 'set'; }));
    ok('private key names holding no value pass (empty string, null, empty array)', run((m) => { m.entity.email = ''; m.entity.phone = null; m.entity.postalAddress = []; }).length === 0);

    only('an at-sign in a value', 'string', run((m) => { m.entity.description = `ask x${AT}example.invalid`; }));
    only('an at-sign in a key', 'string', run((m) => { m.entity[`x${AT}y`] = 'z'; }));
    only('an at-sign in an array item (a tag)', 'string', run((m) => { m.projects[0].tags.push(`x${AT}y`); }));
    only(`a run of ${MIN_DIGIT_RUN} digits in a string`, 'string', run((m) => { m.entity.description = `call ${digits(MIN_DIGIT_RUN)}`; }));
    only(`a number of ${MIN_DIGIT_RUN} digits`, 'string', run((m) => { m.projects[0].guid = Number(digits(MIN_DIGIT_RUN)); }));
    ok(`a run of ${MIN_DIGIT_RUN - 1} digits passes`, run((m) => { m.entity.description = `call ${digits(MIN_DIGIT_RUN - 1)}`; }).length === 0);
    ok('digits split by spaces pass (no run)', run((m) => { m.entity.description = digits(MIN_DIGIT_RUN + 1).split('').join(' '); }).length === 0);

    only('a channel description without the route', 'route', run((m) => { m.funding.channels[0].description = 'Ask us.'; }));
    only('a README without a Funding section', 'route', run(null, '# Example\n\n## License\n\nAGPL-3.0-only.\n'));
    only('a README Funding section without the route', 'route', run(null, '# Example\n\n## Funding\n\nAsk us.\n\n## License\n\nopen a GitHub issue\n'));
    const sec = fundingSection(CLEAN_README);
    ok('the Funding section runs from its heading to the next heading', sec.startsWith('## Funding') && sec.includes('issue and say') && !sec.includes('License'), JSON.stringify(sec));
    ok('a deeper heading inside the section keeps it open', ROUTE.test(fundingSection('## Funding\n\n### How\n\nopen a GitHub issue\n\n## Next\n')));
  } catch (e) {
    ok('self-test ran', false, e && e.message ? e.message : String(e));
  }
  log(`funding --self-test: ${fail ? 'FAIL' : 'PASS'} - ${pass} passed, ${fail} failed`);
  return fail === 0;
}

const USAGE = 'usage: node tests/hygiene/funding.mjs [root] | --self-test';

function main(args) {
  if (args.includes('--self-test')) return selfTest() ? 0 : 1;
  if (args.length > 1 || (args[0] && args[0].startsWith('-'))) { console.error(USAGE); return 2; }
  const root = args[0] ? path.resolve(args[0]) : REPO_ROOT;
  const r = scan(root);
  for (const f of r.findings) console.log(formatFinding(f));
  if (r.findings.length) console.log(`funding: FAIL - ${r.findings.length} finding(s) in ${MANIFEST} and ${README}`);
  else console.log(`funding: PASS - ${MANIFEST} is a ${VERSION} manifest with ${r.summary.projects} project(s), ${r.summary.channels} channel(s), all of type "${CHANNEL_TYPE}", ${r.summary.plans} plan(s) and ${r.summary.history} history row(s); no private key holds a value, no string holds an at-sign or a long digit run; the channel and ${README}'s Funding section both say to open a GitHub issue`);
  return r.findings.length ? 1 : 0;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry && entry.toLowerCase() === SELF.toLowerCase()) process.exitCode = main(process.argv.slice(2));
