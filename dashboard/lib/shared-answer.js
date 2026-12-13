// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// One answer, many readers. A page's loader reads a route through read, on its one poll; every other
// reader on the page takes that answer with recent(maxAgeMs), or follows it with get and subscribe, instead of
// asking again. A read in flight is joined, never sent twice. Plain JS with no imports and no DOM, so the React app
// (pages/tasks/shared.tsx, for GET /api/tasks) and the Node test use this one copy.
//   sharedAnswer(fetchOnce, { now }) -> { read, recent, get, subscribe }
//     read            one request (fetchOnce), or the one in flight; its answer is kept with the time it came
//     recent(maxAgeMs)  the kept answer while it is at most maxAgeMs old and no read is in flight, else read
//     get             { at, body } of the newest answer (a new object per answer), or null before the first
//     subscribe(fn)     fn after every new answer; returns the unsubscribe
// A failed read keeps the last answer and leaves nothing in flight, so the next read asks again.

/**
 * @template T
 * @param {() => Promise<T>} fetchOnce
 * @param {{ now?: () => number }} [opts]
 */
export function sharedAnswer(fetchOnce, { now = Date.now } = {}) {
  /** @type {{ at: number, body: T } | null} */
  let kept = null;
  /** @type {Promise<T> | null} */
  let inflight = null;
  /** @type {Set<() => void>} */
  const subs = new Set();

  /** @returns {Promise<T>} */
  function read() {
    if (inflight) return inflight;
    const p = Promise.resolve().then(fetchOnce).then((body) => {
      kept = { at: now(), body };
      for (const fn of [...subs]) { try { fn(); } catch { /* one reader's error never stops the others */ } }
      return body;
    });
    inflight = p;
    const done = () => { if (inflight === p) inflight = null; };
    p.then(done, done);
    return p;
  }

  return {
    read,
    /** @param {number} maxAgeMs @returns {Promise<T>} */
    recent: (maxAgeMs) => (!inflight && kept && now() - kept.at <= maxAgeMs ? Promise.resolve(kept.body) : read()),
    /** @returns {{ at: number, body: T } | null} */
    get: () => kept,
    /** @param {() => void} fn @returns {() => void} */
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}
