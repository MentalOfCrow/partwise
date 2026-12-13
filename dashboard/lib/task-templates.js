// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The task templates the composer's Templates picker ships with: a few generic, made-up examples, so the picker has
// rows before GET /api/templates answers. vm/console.js pickerTemplates merges them by id with that answer, which lists
// the templates file in your state folder when you keep one.
// One row: { id, group, short, meaning, title, text, mode }
//   group     one of vm/console.js TEMPLATE_GROUPS
//   short     the picker's title, at most 4 words; meaning: its one line, at most 60 characters
//   mode      fleet, direct or pair (vm/console.js MODES)
// A plain ES module with no imports, so Node (vm/console.js) and the dashboard build (Templates.tsx, through @lib) both
// load it.
export const TASK_TEMPLATES = Object.freeze([
  {
    id: 'fix-flaky-test',
    group: 'Fix',
    short: 'Fix a flaky test',
    meaning: 'Find why a test fails now and then, fix the cause',
    title: 'Fix a test that fails now and then',
    text: 'One test in this project fails now and then. Find it, make it fail on purpose to learn why, fix the cause rather than the test, and show three green runs in a row.',
    mode: 'fleet',
  },
  {
    id: 'cover-a-module',
    group: 'QA',
    short: 'Cover a module',
    meaning: 'Add tests to the module that has the fewest',
    title: 'Add tests to the least tested module',
    text: 'Pick the module with the fewest tests. Add tests for what it does today, one case per behaviour, and change no code outside the tests.',
    mode: 'pair',
  },
  {
    id: 'docs-match-code',
    group: 'Write',
    short: 'Check the docs',
    meaning: 'Make the README match what the code does',
    title: 'Make the docs match the code',
    text: 'Read the README and every doc it links. Fix each line that no longer matches the code, and list the lines you changed with the reason for each.',
    mode: 'fleet',
  },
  {
    id: 'review-dependencies',
    group: 'Research',
    short: 'Review dependencies',
    meaning: 'List outdated or unused packages, change nothing',
    title: 'Review the dependencies',
    text: 'List the packages this project depends on that are outdated or unused, with the evidence for each. Change nothing: the list is the result.',
    mode: 'fleet',
  },
].map((t) => Object.freeze(t)));
