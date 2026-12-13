// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
// The model dropdown: the list the composer's ModelPick shows. The six
// options are static: dashboard/lib/vm/console.js MODEL_CHOICES (pure), typed here. Model ids are the fleet's full
// ids: the runner passes task.model to the CLI.
// Exports: ModelChoice, Effort, ModelChoiceOption, MODEL_CHOICES, modelPair(value), modelShort(value), useModelChoices.
import { useMemo } from 'react';
import type { DropdownOption } from '../components/kit/Dropdown';
import { MODEL_CHOICES as CHOICES, modelChoices, modelPair as pairOf } from '../../../lib/vm/console.js';

export type ModelChoice = 'auto' | 'opus-xhigh' | 'opus-max' | 'opus-ultracode' | 'fable' | 'sonnet';
export type Effort = 'xhigh' | 'max' | 'ultracode';
export interface ModelChoiceOption extends DropdownOption<ModelChoice> {
  short: string;               // the trigger's word: Auto, Opus max, Fable
  hint: string;
  model: string | null;        // what a request sends; Auto is null
  effort: Effort | null;       // Auto is null
}

// Auto, Opus 5.5 · extra high, Opus 5.5 · max, Opus 5.5 · ultracode, Fable 5.1, Sonnet 5.5
export const MODEL_CHOICES = CHOICES as unknown as readonly ModelChoiceOption[];
// the pair a pick sends: Auto is { model: null, effort: null }
export const modelPair = (value: string | null | undefined) => pairOf(value) as { model: string | null; effort: Effort | null };
export const modelShort = (value: string | null | undefined) => (MODEL_CHOICES.find((m) => m.value === value) ?? MODEL_CHOICES[0]).short;

// The six options, each one open to pick.
export function useModelChoices(): ModelChoiceOption[] {
  return useMemo(() => modelChoices() as unknown as ModelChoiceOption[], []);
}
