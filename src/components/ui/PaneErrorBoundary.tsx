import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

import { log } from '@/core/utils/log';
import { cx } from '@/core/utils/cx';

export interface PaneErrorBoundaryProps {
  /** Human-readable name of the isolated pane/surface shown in the fallback card. */
  title: string;
  /** When this key changes (e.g., active tab or node ID), any prior error state resets automatically. */
  resetKey?: string | number | null;
  /** Compact fallback styling for tight containers such as the floating Voice Orb. */
  compact?: boolean;
  /** Optional custom fallback renderer receiving the caught error and a retry callback. */
  fallback?: (error: Error, retry: () => void) => ReactNode;
  children: ReactNode;
}

interface PaneErrorBoundaryState {
  error: Error | null;
}

/**
 * Reusable pane-scoped React Error Boundary (OPT-14).
 * Isolates rendering faults to a single pane, logs diagnostics through `@/core/utils/log`,
 * uses only design tokens from `src/styles/tokens.css`, and recovers cleanly via Retry or `resetKey`.
 */
export class PaneErrorBoundary extends Component<PaneErrorBoundaryProps, PaneErrorBoundaryState> {
  override state: PaneErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): PaneErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unexpected render error'),
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error(`PaneErrorBoundary caught error in ${this.props.title}`, error, {
      componentStack: info.componentStack,
    });
  }

  override componentDidUpdate(prevProps: PaneErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private readonly handleRetry = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.handleRetry);

    const { title, compact = false } = this.props;

    if (compact) {
      return (
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-negative/40 bg-base p-2.5 text-center text-ink"
        >
          <AlertTriangle size={14} className="text-warning" aria-hidden />
          <p className="text-2xs font-medium text-ink-hi">{title} paused</p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1 rounded-xs border border-soft bg-raised px-2 py-0.5 text-2xs text-ink-hi hover:border-accent hover:text-accent"
          >
            <RefreshCw size={10} aria-hidden />
            Retry
          </button>
        </div>
      );
    }

    return (
      <div
        role="alert"
        className={cx(
          'flex min-h-32 flex-1 flex-col items-center justify-center gap-3 rounded-sm border border-hair bg-base px-5 py-6 text-center',
        )}
      >
        <AlertTriangle size={18} strokeWidth={1.6} className="text-warning" aria-hidden />
        <div className="flex max-w-md flex-col gap-1">
          <p className="text-xs font-medium text-ink-hi">{title} ran into an error</p>
          <p className="break-words text-2xs leading-relaxed text-ink-lo">
            {error.message || 'An unexpected error interrupted this pane. Other panes remain unaffected.'}
          </p>
        </div>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex items-center gap-1.5 rounded-xs border border-soft bg-raised px-3 py-1.5 text-2xs font-medium text-ink-hi transition-colors hover:border-accent hover:text-accent"
        >
          <RefreshCw size={11} aria-hidden />
          Retry
        </button>
      </div>
    );
  }
}
