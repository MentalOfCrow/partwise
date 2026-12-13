// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// Plan intake rule: a plan keeps no release steward part. Partwise lands every part itself (land.mjs: a trial merge
// after the critic's PASS on the exact commit and the user's yes), so a planned part whose job is to merge the other
// parts' branches would land the work twice, and without that yes.
//   dropOwnedStewards(specs, { taskId }) -> { specs, dropped: [{ n, title, line }], landing, note }
//     Steward parts are those of kind merge that list no files and belong to no group; every one is removed. (A merge
//     part inside a shard group stays, since it joins the shards' reports, and anything with files is code work.)
//     Dependencies (dependsOn, inputs) on a removed part are redirected to whatever it depended on, then all numbers
//     are shifted to match the surviving parts; as in the planner's output, a part may only point at lower numbers.
//     dropped holds one line per removed part with the task and part named; dispatch.mjs records each as a plan fix
//     plus a steward-dropped event. note is the reason the task is cancelled when nothing survives, '' otherwise.
//     landing says who lands the work instead: { owner, why }.
//     The input list and its specs are not changed. Never throws: on an error the plan comes back as it was, with error.
//     A second option, cwd, is taken and not used: the lander handles every repo a part works in.
// Pure: no file, git or clock reads.

const LANDER_WHY ='Partwise lands each part itself after its critic\'s PASS and your yes, so a release steward part would land the work twice';
const LANDING = Object.freeze({ owner: 'lander', why: LANDER_WHY });

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const hasFiles = (s) => Array.isArray(s?.files) && s.files.some((f) => String(f ?? '').trim());
const isMergeSteward = (s) => !!s && typeof s === 'object' && s.kind === 'merge' && !hasFiles(s) && !s.group;

// the plan without its release steward parts, dependsOn and inputs rewired and renumbered
function dropStewards(list) {
  const drop = new Set(list.map((s, i) => (isMergeSteward(s) ? i + 1 : 0)).filter(Boolean));
  if (!drop.size) return { specs: list, gone: [] };
  const to = new Map();
  list.forEach((s, i) => { if (!drop.has(i + 1)) to.set(i + 1, to.size + 1); });
  // a removed part's number is swapped for the lower numbers it pointed at; pointing only downwards, the walk stops
  const nums = (s, key, at) => (Array.isArray(s?.[key]) ? s[key] : []).map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d < at)
    .flatMap((d) => (drop.has(d) ? nums(list[d - 1], key, d) : to.has(d) ? [to.get(d)] : []));
  const specs = [];
  list.forEach((s, i) => {
    if (drop.has(i + 1)) return;
    if (!s || typeof s !== 'object') { specs.push(s); return; }
    const out = { ...s };
    for (const key of ['dependsOn', 'inputs']) if (Array.isArray(s[key])) out[key] = [...new Set(nums(s, key, i + 1))].sort((a, b) => a - b);
    specs.push(out);
  });
  return { specs, gone: [...drop] };
}

export function dropOwnedStewards(specs, { taskId = '<task id>' } = {}) {
  let list = Array.isArray(specs) ? specs : [];
  try {
    list = list.map((s) => (s && typeof s === 'object' ? { ...s } : s));
    const { specs: kept, gone } = dropStewards(list);
    if (!gone.length) return { specs: list, dropped: [], landing: LANDING, note: '' };
    const dropped = gone.map((n) => {
      const title = oneLine(list[n - 1].title).slice(0, 120);
      return { n, title, line: `Task ${taskId}: steward part ${n} "${title}" dropped at plan intake: ${LANDER_WHY}` };
    });
    const note = kept.length ? '' : `Nothing left to run: every part of task ${taskId} was a release steward part, and ${LANDER_WHY}.`;
    return { specs: kept, dropped, landing: LANDING, note };
  } catch (e) {
    return { specs: list, dropped: [], landing: null, note: '', error: oneLine(e?.message || e).slice(0, 200) };
  }
}
