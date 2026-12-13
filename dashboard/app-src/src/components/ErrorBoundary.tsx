// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 nimbarkparam
import { Component, type ReactNode } from 'react';
import { Button } from './Button';
import { Disclosure } from './kit/Disclosure';
import { reloadPage } from '../lib/live';

// Never a blank page: the app shell wraps each page in one, inside
// Suspense, with the top bar, the banner slot and the nav outside it. A page that throws (a render error, or a lazy
// chunk a ship removed) shows one card: "This page did not load." with Reload, and the error's first line under
// Details. A new resetKey (the route) clears it, so the next page renders again.
export interface ErrorBoundaryProps { resetKey?: string; children: ReactNode }
interface State { error: Error | null; key: string | undefined }

// the first line of what was thrown, at most 300 characters (the stack stays in the console)
const firstLine = (e: Error) => e.message.split('\n')[0].trim().slice(0, 300) || e.name || 'No message';

export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="glass rise flex flex-col items-center gap-3 p-10 text-center" role="alert">
        <p className="text-[13.5px] text-text2">This page did not load.</p>
        <Button tone="you" onClick={reloadPage}>Reload</Button>
        <Disclosure id="page-error" title="Details" className="w-full max-w-md text-left">
          <p className="break-words pb-2 font-mono text-[11.5px] text-text3">{firstLine(error)}</p>
        </Disclosure>
      </div>
    );
  }
}
