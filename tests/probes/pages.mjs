#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Page probes for the guard tests, joined at run time from each billing row's own pieces.
//
//   rawPages()                    Map id -> the page row as config/guard-lists.json writes it (sub, paths, domain)
//   pageProbes(page, lists)       { deny, allow } links for a billing page of loadGuardLists():
//                                   deny   https, the row's first sub, its domain, and a path: a billing word for a
//                                          "words" or "any" row, the first path part list otherwise
//                                   allow  a "words" row: the same host with a path of OTHER only; an "any" row: the
//                                          same path on a host label the row does not list (a row open to any label: a
//                                          made-up test host). decide() no longer counts WebFetch as a browser tool
//                                          for browser-off; the allow checks still pass BROWSER_ON,
//                                          which the made-up browser tools need
//   wordProbes(form, lists)       { deny, allow } for a billing word: a "words" page with the word as its last path part,
//                                  and the same page with the word run on into STEM (a near miss)
//   toolProbes(word, lists)       { tool, deny, allow }: a made-up tool whose name holds the word, a billing page for it to
//                                  open, and a plain page
//   joinedProbes(lists)           { page, ps: { deny, allow }, js: { deny, allow } }: a billing host joined from two
//                                  literal strings at run time by the shell (PowerShell '+', a node -e JS '+'), for the
//                                  first page whose paths are "any"; allow joins a made-up test host the same way
//   PLAIN                         a plain page on a made-up test host
//   BROWSER_ON                    a modes object whose active mode turns the browser flag on
//   denyProbes(lists)             [{ id, text }] every deny link and every billing domain, and the two joined deny
//                                  commands, for tests/probes/no-literal.mjs
//
// Node built-ins, tools/lib/guard-lists.mjs and tools/lib/guard.mjs (in the self-check) only. Run directly it checks the
// probes against decide(); it prints rule ids only, never a link.
import fs from 'node:fs';
import path from 'node:path';
import { loadGuardLists } from '../../tools/lib/guard-lists.mjs';
import { OTHER, ROOT, STEM, isMain, j, tally } from './pieces.mjs';

const SCHEME = j('ht', 'tps', ':', '//');
export const PLAIN = j(SCHEME, OTHER, '.', 'test', '/', 'docs');
export const BROWSER_ON = Object.freeze({ active: 'zq-day', modes: { 'zq-day': { flags: { browser: true } } } });

export function rawPages() {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'guard-lists.json'), 'utf8'));
  return new Map(raw.billing.pages.map((p) => [p.id, p]));
}
const RAW = rawPages();

function hostOf(s, domain) {
  if (s === '') return domain;
  const label = s === '*' ? STEM : Array.isArray(s) ? s.join('.') : s;
  return j(label, '.', domain);
}
const settings = (last) => j('/', 'settings', '/', last);

export function pageProbes(page, lists) {
  const raw = RAW.get(page.id);
  if (!raw) throw new Error(`pageProbes: no defaults row ${page.id}`);
  const word = lists.billing.words[0].forms[0];
  const pathOf = raw.paths === 'any' || raw.paths === 'words' ? settings(word) : j('/', raw.paths[0].join('/'));
  const deny = j(SCHEME, hostOf(raw.sub[0], page.domain), pathOf);
  let allow;
  if (raw.paths !== 'any') allow = j(SCHEME, hostOf(raw.sub[0], page.domain), settings(OTHER));
  else if (raw.sub.includes('*')) allow = j(SCHEME, OTHER, '.', 'test', pathOf);
  else allow = j(SCHEME, OTHER, '.', page.domain, pathOf);
  return { deny, allow };
}

// the first page whose paths are the billing words
function wordsPage(lists) {
  const page = lists.billing.pages.find((p) => RAW.get(p.id)?.paths === 'words');
  if (!page) throw new Error('wordProbes: no page of the defaults takes the billing words as paths');
  return page;
}
export function wordProbes(form, lists) {
  const page = wordsPage(lists);
  const host = hostOf(RAW.get(page.id).sub[0], page.domain);
  return { page: page.id, deny: j(SCHEME, host, settings(form)), allow: j(SCHEME, host, settings(j(form, STEM))) };
}

export function toolProbes(word, lists) {
  return { tool: j('mcp__', OTHER, '__', word, '_open'), deny: pageProbes(lists.billing.pages[0], lists).deny, allow: PLAIN };
}

// the host split inside its domain, so neither literal holds the domain whole
function joinedHost(host, domain) {
  const cut = host.length - domain.length + Math.max(1, Math.floor(domain.length / 2));
  return [host.slice(0, cut), host.slice(cut)];
}
export function joinedProbes(lists) {
  const page = lists.billing.pages.find((p) => RAW.get(p.id)?.paths === 'any');
  if (!page) throw new Error('joinedProbes: no page of the defaults takes any path');
  const [a, b] = joinedHost(hostOf(RAW.get(page.id).sub[0], page.domain), page.domain);
  const [c, d] = joinedHost(j(OTHER, '.', 'test'), 'test');
  const ps = (x, y) => j("$d='", x, "'+'", y, "'; Write-Output \"", SCHEME, '$d/', OTHER, '"');
  const js = (x, y) => j("node -e \"console.log('", SCHEME, "' + '", x, "' + '", y, '/', OTHER, "')\"");
  return { page: page.id, ps: { deny: ps(a, b), allow: ps(c, d) }, js: { deny: js(a, b), allow: js(c, d) } };
}

export function denyProbes(lists) {
  const out = [];
  for (const p of lists.billing.pages) {
    out.push({ id: p.id, text: pageProbes(p, lists).deny });
    out.push({ id: `${p.id} domain`, text: p.domain });
  }
  for (const w of lists.billing.words) out.push({ id: w.id, text: wordProbes(w.forms[0], lists).deny });
  const jp = joinedProbes(lists);
  out.push({ id: `${jp.page} joined ps`, text: jp.ps.deny }, { id: `${jp.page} joined js`, text: jp.js.deny });
  return out;
}

if (isMain(import.meta.url)) {
  const t = tally('probes/pages');
  const lists = loadGuardLists({ overlay: false });
  const { decide } = await import('../../tools/lib/guard.mjs');
  const web = (url, tool = 'WebFetch', modes = null) => decide({ tool, input: { url, prompt: 'read it' }, ctx: null, modes });
  for (const p of lists.billing.pages) {
    const pr = pageProbes(p, lists);
    const d = web(pr.deny);
    t.check(`${p.id}: the deny link is held by this row`, d.action === 'pause-seat' && d.rule === `billing:${p.id}`, `got ${d.action} ${d.rule}`);
    const a = web(pr.allow, 'WebFetch', BROWSER_ON);
    t.check(`${p.id}: the allow link is allowed`, a.action === 'allow', `got ${a.action} ${a.rule}`);
  }
  for (const w of lists.billing.words) {
    for (const form of w.forms) {
      const pr = wordProbes(form, lists);
      const d = web(pr.deny);
      t.check(`${w.id} (${form}): the word as a path part is held`, d.action === 'pause-seat' && d.rule === `billing:${pr.page}`, `got ${d.action} ${d.rule}`);
      t.check(`${w.id} (${form}): the word run on into a made-up stem is allowed`, web(pr.allow, 'WebFetch', BROWSER_ON).action === 'allow');
    }
  }
  for (const b of lists.billing.browserTools) {
    const pr = toolProbes(b.word, lists);
    const named = lists.billing.browserTools.filter((x) => pr.tool.toLowerCase().includes(x.word)).map((x) => x.id);
    t.check(`${b.id}: the made-up tool name holds this word and no other`, named.length === 1 && named[0] === b.id, named.join(' '));
    const d = web(pr.deny, pr.tool);
    t.check(`${b.id}: the tool opening a billing page is held`, d.action === 'pause-seat' && /^billing:/.test(d.rule), `got ${d.action} ${d.rule}`);
    t.check(`${b.id}: the tool opening a plain page with the browser flag on is allowed`, web(pr.allow, pr.tool, BROWSER_ON).action === 'allow');
  }
  t.check('the plain page is allowed for WebFetch with the browser flag on', web(PLAIN, 'WebFetch', BROWSER_ON).action === 'allow');
  t.check('the plain page is allowed for WebFetch with the browser flag off too (no browser tool)', web(PLAIN, 'WebFetch').action === 'allow');
  const jp = joinedProbes(lists);
  const shell = (tool, command) => decide({ tool, input: { command }, ctx: null, modes: null });
  for (const [tool, form] of [['PowerShell', 'ps'], ['Bash', 'js']]) {
    const d = shell(tool, jp[form].deny);
    t.check(`${jp.page} joined from two literals (${form}): held as this page`, d.action === 'pause-seat' && d.rule === `billing:${jp.page}`, `got ${d.action} ${d.rule}`);
    const a = shell(tool, jp[form].allow);
    t.check(`a made-up host joined the same way (${form}): allowed`, a.action === 'allow', `got ${a.action} ${a.rule}`);
    t.check(`neither literal of the joined deny (${form}) holds the billing domain`, !jp[form].deny.toLowerCase().includes(lists.billing.pages.find((p) => p.id === jp.page).domain));
  }
  t.check('denyProbes lists every page, its domain, every word and the two joined commands', denyProbes(lists).length === lists.billing.pages.length * 2 + lists.billing.words.length + 2);
  t.done();
}
