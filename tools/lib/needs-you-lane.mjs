// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The three kinds of a Needs you item and the lane of the answer each one sits in (the item model is the header of
// tools/lib/needs-you.mjs). Needs you has one lane now, the user's: there is no main's or Ops lane, no router and no
// per-project lane, so every item that exists is counted and nothing else is ever an item.
//
//   KINDS                   ['question', 'guard-hold', 'land-approval'], in the order the answer lists them
//   LANES                   { kind: the key of its list in the answer's needsYou block }
//   laneOf(item)            that key for an item of one of the three kinds, else null (not a Needs you item)
//   isItemKind(kind)        true for one of the three kinds
//   kindRank(kind)          the kind's place in KINDS (Infinity for anything else), for sorting
//   nightShipRowsOf(stall)  [] always: tools/lib/api/overview.mjs still calls it; branch rows are no Needs you items
//
// Pure: no imports, no file reads.

export const LANES = Object.freeze({ question: 'questions', 'guard-hold': 'guardHolds', 'land-approval': 'landApprovals' });
export const KINDS = Object.freeze(Object.keys(LANES));

export const isItemKind = (kind) => typeof kind === 'string' && Object.hasOwn(LANES, kind);
export const laneOf = (item) => (item && isItemKind(item.kind) ? LANES[item.kind] : null);
export const kindRank = (kind) => (isItemKind(kind) ? KINDS.indexOf(kind) : Infinity);

// honest empty: the overview's stall rows call this; a stall is not a Needs you item, so it never has rows here
export function nightShipRowsOf() { return []; }
