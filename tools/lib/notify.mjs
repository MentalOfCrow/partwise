// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Notify hook: an outgoing webhook, a local command, or both, on four events. Off by default. The default payload is
// minimal (event, task id, title); the fuller task text goes out only when the config opts in. The command gets the
// payload as one JSON line on its standard input, never in its arguments or its environment, and runs without a
// shell. Each target gets TIMEOUT_MS; emit always resolves, so a slow or broken target never blocks a run.
//
//   EVENTS                 the four event names, frozen: needs-you, part-landed, task-done, guard-hold
//   TIMEOUT_MS             5000: how long a webhook or a command gets before it counts as failed
//   notifySettings(cfg)    cfg.notify (cfg defaults to USER_CONFIG from ./config.mjs) checked, as
//                          { on, webhook, command, includeText, events }:
//                            on           true only when the config says true
//                            webhook      '' or an http or https address with no user name or password in it
//                            command      [] or an argv array of strings (a string is refused: no shell, no quoting)
//                            includeText  true only when the config says true
//                            events       a missing key means all four; a list keeps the known names; anything
//                                         else is off ([])
//                          A bad value turns that field off. It never throws.
//   buildPayload(event, { taskId, title, text }, settings)
//                          exactly { event, taskId, title }; with settings.includeText true it adds text. Strings
//                          only (a number is written as a string, anything else is ''), cut to 64, 200, 500 and 8000
//                          characters.
//   emit(event, info, { settings, log })
//                          sends the payload to every target set, in parallel. settings defaults to notifySettings()
//                          and is checked again either way. Resolves, never rejects or throws, within about
//                          TIMEOUT_MS plus 1.5 s, to { event, sent, skipped, errors }:
//                            sent     the targets reached: 'webhook' (a 2xx answer), 'command' (exit code 0)
//                            skipped  why nothing was sent ('notify is off', 'unknown event', 'event not in the
//                                     events list', 'no webhook or command set'), or null
//                            errors   short reasons, one per failed target or refused setting
//                          log(line) is optional; its lines name the event and the target, never the payload, the
//                          webhook address or any task text. The result never holds the address either.
//
// This file holds the only outgoing network call in Partwise: the webhook the user sets. It never follows a redirect
// and sends no credentials. A command that outlives TIMEOUT_MS is stopped through its own child handle.
import { spawn } from 'node:child_process';
import { USER_CONFIG } from './config.mjs';

export const EVENTS = Object.freeze(['needs-you', 'part-landed', 'task-done', 'guard-hold']);
export const TIMEOUT_MS = 5000;
// how long a stopped command gets to exit, and the last-resort cap on top of it
const KILL_WAIT_MS = 1000;
const EMIT_MARGIN_MS = KILL_WAIT_MS + 500;
const MAX = { event: 64, taskId: 200, title: 500, text: 8000, webhook: 2048, argv: 64, arg: 4096 };

const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// a field read that survives odd objects (a getter that throws, a proxy)
const field = (obj, key) => { try { return plainObject(obj) ? obj[key] : undefined; } catch { return undefined; } };

// ---------- settings ----------
// the webhook as given, checked: '' when unset or bad
function webhookOf(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || s.length > MAX.webhook) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  return u.href;
}
// the command as given, checked: [] when unset or bad
function commandOf(v) {
  if (!Array.isArray(v) || !v.length || v.length > MAX.argv) return [];
  if (!v.every((a) => typeof a === 'string' && a.length <= MAX.arg && !a.includes('\0'))) return [];
  if (!v[0].trim()) return [];
  return [...v];
}
function eventsOf(v) {
  if (v === undefined) return [...EVENTS];
  if (!Array.isArray(v)) return [];
  return EVENTS.filter((e) => v.includes(e));
}
const OFF = () => ({ on: false, webhook: '', command: [], includeText: false, events: [...EVENTS] });
export function notifySettings(cfg = USER_CONFIG) {
  const n = field(cfg, 'notify');
  const out = OFF();
  // each field on its own, so one odd value (a proxy array, say) turns off only that field
  const set = (key, fn, off) => { try { out[key] = fn(); } catch { out[key] = off; } };
  set('on', () => field(n, 'on') === true, false);
  set('webhook', () => webhookOf(field(n, 'webhook')), '');
  set('command', () => commandOf(field(n, 'command')), []);
  set('includeText', () => field(n, 'includeText') === true, false);
  set('events', () => eventsOf(field(n, 'events')), []);
  return out;
}
// why a target setting was refused, in short words (never the value itself)
function refusals(n) {
  const out = [];
  try {
    const w = field(n, 'webhook'), c = field(n, 'command');
    if (w != null && w !== '' && !webhookOf(w)) out.push('webhook refused: only an http or https address, with no user name or password in it');
    if (typeof c === 'string') { if (c.trim()) out.push('command refused: a string, so it would need a shell; give an argv array'); }
    else if (c != null && !(Array.isArray(c) && !c.length) && !commandOf(c).length) out.push('command refused: not an argv array of strings');
  } catch { out.push('a notify setting could not be read'); }
  return out;
}

// ---------- payload ----------
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v).slice(0, max) : '');
export function buildPayload(event, info = {}, settings = {}) {
  const p = { event: text(event, MAX.event), taskId: text(field(info, 'taskId'), MAX.taskId), title: text(field(info, 'title'), MAX.title) };
  if (field(settings, 'includeText') === true) p.text = text(field(info, 'text'), MAX.text);
  return p;
}

// ---------- targets ----------
// a short reason from an error: its code or name only, since a message can hold the address
function reasonOf(e) {
  const code = [field(field(e, 'cause'), 'code'), field(e, 'code'), field(e, 'name')].find((c) => typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c));
  return code || 'failed';
}

async function sendWebhook(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    try { await res.body?.cancel(); } catch {}
    if (res.status >= 200 && res.status < 300) return { ok: true, line: `webhook answered ${res.status}` };
    if (res.status === 0 || (res.status >= 300 && res.status < 400)) return { ok: false, error: `webhook answered ${res.status || 'a redirect'}, not followed` };
    return { ok: false, error: `webhook answered ${res.status}` };
  } catch (e) {
    const why = reasonOf(e);
    return { ok: false, error: why === 'TimeoutError' ? `webhook timed out after ${TIMEOUT_MS} ms` : `webhook failed: ${why}` };
  }
}

function runCommand(argv, payload) {
  return new Promise((resolve) => {
    let done = false, timedOut = false, stdinError = '', timer = null, killTimer = null, child = null;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); clearTimeout(killTimer); resolve(r); };
    try {
      child = spawn(argv[0], argv.slice(1), { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
    } catch (e) { return finish({ ok: false, error: `command did not start: ${reasonOf(e)}` }); }
    child.on('error', (e) => finish({ ok: false, error: `command did not start: ${reasonOf(e)}` }));
    child.on('exit', (code, signal) => {
      if (timedOut) return finish({ ok: false, error: `command timed out after ${TIMEOUT_MS} ms and was stopped` });
      if (stdinError) return finish({ ok: false, error: `command stdin failed: ${stdinError}` });
      if (code === 0) return finish({ ok: true, line: 'command exited 0' });
      finish({ ok: false, error: `command exited ${code ?? signal ?? 'early'}` });
    });
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
      killTimer = setTimeout(() => finish({ ok: false, error: `command timed out after ${TIMEOUT_MS} ms; its stop was not confirmed` }), KILL_WAIT_MS);
    }, TIMEOUT_MS);
    try {
      if (!child.stdin) return;
      child.stdin.on('error', (e) => { stdinError = stdinError || reasonOf(e); });
      child.stdin.end(`${JSON.stringify(payload)}\n`);
    } catch (e) { stdinError = stdinError || reasonOf(e); }
  });
}

// ---------- emit ----------
export async function emit(event, info, opts) {
  const out = { event: typeof event === 'string' ? event.slice(0, MAX.event) : null, sent: [], skipped: null, errors: [] };
  let log = null;
  const say = (line) => { if (log) { try { log(line); } catch {} } };
  try {
    const fn = field(opts, 'log');
    if (typeof fn === 'function') log = fn;
    const given = field(opts, 'settings');
    const raw = given === undefined ? field(USER_CONFIG, 'notify') : given;
    const s = notifySettings({ notify: raw });
    const known = EVENTS.includes(event);
    const name = known ? event : 'an unknown event';
    const skip = (why) => { out.skipped = why; say(`notify ${name}: nothing sent (${why})`); return out; };
    if (!s.on) return skip('notify is off');
    if (!known) return skip('unknown event');
    if (!s.events.includes(event)) return skip('event not in the events list');
    for (const why of refusals(raw)) { out.errors.push(why); say(`notify ${event}: ${why}`); }
    if (!s.webhook && !s.command.length) return skip('no webhook or command set');

    const payload = buildPayload(event, info, s);
    const jobs = [];
    if (s.webhook) jobs.push(['webhook', sendWebhook(s.webhook, payload)]);
    if (s.command.length) jobs.push(['command', runCommand(s.command, payload)]);
    const settled = new Map();
    let capTimer = null;
    const cap = new Promise((resolve) => { capTimer = setTimeout(resolve, TIMEOUT_MS + EMIT_MARGIN_MS); });
    const all = Promise.all(jobs.map(([target, p]) => p.then((r) => { settled.set(target, r); }, () => { settled.set(target, { ok: false, error: `${target} failed` }); })));
    await Promise.race([all, cap]);
    clearTimeout(capTimer);
    for (const [target] of jobs) {
      const r = settled.get(target) || { ok: false, error: `${target} gave up waiting` };
      if (r.ok) { out.sent.push(target); say(`notify ${event}: ${r.line}`); }
      else { out.errors.push(r.error); say(`notify ${event}: ${r.error}`); }
    }
  } catch (e) {
    out.errors.push(`notify failed: ${reasonOf(e)}`);
    say(`notify: failed (${reasonOf(e)})`);
  }
  return out;
}
