// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// one or two words are no work: such a line would go in as a task and get planned into parts
// nobody wanted, so the composer's Send waits until a line says a bit more (vm/console.js tooShort).
// Pure ESM with no imports.
//   SHORT_MAX_WORDS   2
//   wordsOf(text)     the words of a line: the pieces between spaces that hold a letter or a digit, read after a
//                     leading slash and a leading @main (those are no words of the line); a lone emoji or a stop is none
//   isFewWords(text)  at most SHORT_MAX_WORDS words (a line of only emoji or stops has none, so it counts too)

export const SHORT_MAX_WORDS = 2;
const WORDY_RE = /[\p{L}\p{N}]/u;

export function wordsOf(text) {
  const s = String(text ?? '').trim().replace(/^\/+/, '').replace(/^@main\b[:,]?/i, '');
  return s.split(/\s+/).filter((w) => WORDY_RE.test(w));
}
export const isFewWords = (text) => wordsOf(text).length <= SHORT_MAX_WORDS;
