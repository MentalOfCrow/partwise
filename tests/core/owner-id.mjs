#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// tests/core/owner-id.mjs: the user's id as an actor, a persona and a Needs you lane is 'owner', and every name built
// on it uses that word: the waiting status a presence record carries, the project registry key and the dispatcher's
// ask function. Stored values read as they were written: there is no mapping from any earlier id, and actor.mjs keeps
// no copy of one.
//
// The test drops the Claude Code and partwise variables from its env and points HQ_ENV at its own scratch state folder,
// so config.mjs never reads the user's config and nothing outside the scratch folder is read or written.
//   A. actor.mjs: OWNER is 'owner', ACTORS names it first, actorText says the user for it and isActor takes it. The
//      module exports no id mapping (no ownerId, no withOwnerIds), and its source holds no digest and no crypto import.
//   B. stored values as written: pause.mjs readPaused over a modes.json and a pause-hold.json in the scratch state
//      folder gives back the stored by (owner, main or a made-up name) unchanged, and never rewrites the files.
//      needs-you.mjs normalizeBy reads owner, no name and main as before, and a made-up name as main with its origin.
//   C. hq.mjs sessionState: a presence record whose status is waiting_for_owner reads as waiting on a question.
//   D. todo.mjs: REGISTRY_KEYS names needsOwner; readProjects over a context/projects.json in the scratch folder keeps
//      a project's needsOwner list and gives [] without one; readTodo reads a #needs-owner tag as written; KNOWN_TAGS
//      and a new to-do file's help line name #needs-owner.
//   E. dispatch.mjs: its test hooks (_internals) name askOwner, a function.
//   F. the lists agree: plan-section PERSONAS is routing.mjs PERSONAS (the neutral roles, never owner: the owner is
//      the user, not a persona a part runs as), needs-you.mjs USER_BY is owner.
//
// Run: node tests/core/owner-id.mjs [--keep]    (--keep leaves the scratch folder for a look)
// Prints PASS or FAIL per check, then "owner-id: <n> passed, <m> failed"; exits 0 only when no check failed.
import fs from 'node:fs';
import path from 'node:path';
import { argv, env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..', '..');
const KEEP = argv.includes('--keep');
const { scratchDir } = await import(pathToFileURL(path.join(ROOT, 'tests', 'lib', 'scratch.mjs')).href);
const SCRATCH = scratchDir('owner-id', { keep: () => KEEP });
const STATE = path.join(SCRATCH, 'state');
const inside = (p, root) => { const a = path.resolve(p).toLowerCase(), r = path.resolve(root).toLowerCase(); return a === r || a.startsWith(r + path.sep); };
if (inside(STATE, ROOT)) { console.log('FAIL  the scratch state folder is inside the repo'); process.exit(1); }
fs.mkdirSync(path.join(STATE, 'runtime'), { recursive: true });
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_CONFIG_DIR|HQ|HQ_.*|MOCK_.*)$/i.test(k)) delete env[k];
env.HQ_ENV = STATE;
env.HQ_REAL_ENV = ROOT;

const mod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const ACTOR = await mod('tools/lib/actor.mjs');
const PAUSE = await mod('tools/lib/pause.mjs');
const NY = await mod('tools/lib/needs-you.mjs');
const TODO = await mod('tools/lib/todo.mjs');
const PLAN = await mod('tools/lib/strategy/plan-section.mjs');
const HQ = await mod('tools/hq.mjs');
const DISPATCH = await mod('tools/lib/dispatch.mjs');
const ROUTING = await mod('tools/lib/routing.mjs');

const OWNER = 'owner';
const MADE_UP = 'a-made-up-name';

let pass = 0, fail = 0;
const json = (v) => JSON.stringify(v);
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  (${String(detail).slice(0, 400)})` : ''}`);
}
const writeJson = (file, v) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(v, null, 2)}\n`); };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

try {
  // ---------- A. the owner id, and no mapping ----------
  check('OWNER is owner; ACTORS names owner first', ACTOR.OWNER === OWNER && ACTOR.ACTORS[0] === OWNER, json(ACTOR.ACTORS));
  check('actorText says the user for owner', ACTOR.actorText(OWNER) === 'the user', ACTOR.actorText(OWNER));
  check('isActor: owner is an actor; a made-up name is not', ACTOR.isActor(OWNER) && !ACTOR.isActor(MADE_UP));
  check('actor.mjs exports no id mapping (no ownerId, no withOwnerIds)', !('ownerId' in ACTOR) && !('withOwnerIds' in ACTOR), json(Object.keys(ACTOR)));
  const actorSrc = fs.readFileSync(path.join(ROOT, 'tools', 'lib', 'actor.mjs'), 'utf8');
  check('actor.mjs holds no digest of an earlier id and imports no crypto', !/\b[0-9a-f]{64}\b/i.test(actorSrc) && !/node:crypto/.test(actorSrc));

  // ---------- B. stored values read as written ----------
  const since = '2026-12-01T10:00:00.000Z';
  writeJson(path.join(STATE, 'runtime', 'modes.json'), { paused: { on: true, since, by: OWNER } });
  writeJson(path.join(STATE, 'runtime', 'pause-hold.json'), { on: true, since, by: OWNER });
  const on = PAUSE.readPaused();
  check('readPaused: a stored pause by owner reads as on, by owner, since kept', on.on === true && on.by === OWNER && on.since === since, json(on));
  writeJson(path.join(STATE, 'runtime', 'modes.json'), { paused: { on: false, since: null, by: MADE_UP } });
  writeJson(path.join(STATE, 'runtime', 'pause-hold.json'), { on: false, since: null, by: MADE_UP });
  const off = PAUSE.readPaused();
  check('readPaused: a stored resume by a made-up name reads as off, by that name as written', off.on === false && off.by === MADE_UP, json(off));
  check('the stored files still hold what was written (a read never rewrites them)', readJson(path.join(STATE, 'runtime', 'modes.json')).paused.by === MADE_UP && readJson(path.join(STATE, 'runtime', 'pause-hold.json')).by === MADE_UP);
  writeJson(path.join(STATE, 'runtime', 'modes.json'), { paused: { on: false, since: null, by: 'main' } });
  check('readPaused: a stored by of main stays as written', PAUSE.readPaused().by === 'main', json(PAUSE.readPaused()));
  check('normalizeBy: owner, no name and main read as before', json(NY.normalizeBy(OWNER)) === json({ by: OWNER, origin: null }) && json(NY.normalizeBy('')) === json({ by: OWNER, origin: null }) && json(NY.normalizeBy('main')) === json({ by: 'main', origin: null }));
  check('normalizeBy: a made-up name is main with that name as its origin (never the owner)', json(NY.normalizeBy(MADE_UP)) === json({ by: 'main', origin: MADE_UP }), json(NY.normalizeBy(MADE_UP)));

  // ---------- C. the waiting status ----------
  const now = Date.parse('2026-12-01T10:00:00.000Z');
  const rec = { status: 'waiting_for_owner', pid: 4242, last_seen: new Date(now - 1000).toISOString() };
  const waiting = HQ.sessionState(rec, { now, alive: true });
  check('C1 sessionState: status waiting_for_owner reads as waiting on a question', waiting.state === 'waiting' && /question/.test(waiting.reason), json(waiting));
  const busy = HQ.sessionState({ ...rec, status: 'online', activity: 'turn' }, { now, alive: true });
  check('sessionState: any other status is not that wait (a turn in progress is busy)', busy.state === 'busy', json(busy));

  // ---------- D. the registry key and the needs tag ----------
  check('REGISTRY_KEYS names needsOwner', TODO.REGISTRY_KEYS.includes('needsOwner') && TODO.REGISTRY_KEYS.filter((k) => /^needs/.test(k)).length === 1, json(TODO.REGISTRY_KEYS));
  writeJson(TODO.registryPath(STATE), { projects: [{ id: 'alder', name: 'Alder', needsOwner: ['deploys'] }, { id: 'birch', name: 'Birch' }] });
  const projects = TODO.readProjects(STATE);
  const alder = projects.find((p) => p.id === 'alder'), birch = projects.find((p) => p.id === 'birch');
  check('readProjects: a project keeps its needsOwner list; one without gets []', json(alder?.needsOwner) === json(['deploys']) && json(birch?.needsOwner) === json([]), json(projects));
  const todoFile = path.join(SCRATCH, 'project', 'TODO.md');
  const line = '- [ ] P2 | Check the export #needs-owner #big | details | added 2026-12-01 | from user';
  fs.mkdirSync(path.dirname(todoFile), { recursive: true });
  fs.writeFileSync(todoFile, `# TODO\n\n${line}\n- [ ] P3 | Plain item #night-ok\n`);
  const todo = TODO.readTodo(todoFile);
  const [first, second] = todo.items;
  check('readTodo: the #needs-owner tag and the other tags read as written', todo.items.length === 2 && json(first.tags) === json(['#needs-owner', '#big']) && json(second.tags) === json(['#night-ok']), json(todo.items.map((it) => it.tags)));
  check('the line itself is kept as written (raw and the file text)', first.raw === line && todo.text.includes(line), first.raw);
  check('KNOWN_TAGS lists #needs-owner, the one needs tag', TODO.KNOWN_TAGS.includes('#needs-owner') && TODO.KNOWN_TAGS.filter((t) => t.startsWith('#needs-')).length === 1, json(TODO.KNOWN_TAGS));
  check('a new to-do file\'s help line names #needs-owner', /#needs-owner\b/.test(TODO.todoTemplate('Demo')));

  // ---------- E. the dispatcher's ask ----------
  check('dispatch.mjs _internals names askOwner, a function', typeof DISPATCH._internals?.askOwner === 'function', json(Object.keys(DISPATCH._internals || {}).filter((k) => /^ask/.test(k))));

  // ---------- F. the lists agree ----------
  check('F1 plan-section PERSONAS is routing.mjs PERSONAS, and not owner', json(PLAN.PERSONAS) === json(ROUTING.PERSONAS) && !PLAN.PERSONAS.includes(OWNER), json(PLAN.PERSONAS));
  check('F2 needs-you.mjs USER_BY is owner', NY.USER_BY === OWNER, NY.USER_BY);
} catch (e) {
  check('the test ran to its end', false, e?.stack || e);
}

console.log(`owner-id: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
