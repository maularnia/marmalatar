import { useEffect, useRef, useState } from 'react';

/** A debounced callback: call it as often as you like, the wrapped function runs at most once per
 * delay, with the latest call's arguments */
export type TDebounced<A extends unknown[]> = ((...args: A) => void) & {
  /** Drops a run still waiting for its delay */
  cancel: () => void;
  /** Runs a waiting run now (nothing when none is waiting) */
  flush: () => void;
};

type TDebouncedOptions = {
  /** Runs a call at once when `delayMs` has passed since the last run, instead of waiting `delayMs`
   * first (the default). For work that must answer the first call immediately (a drag seeking the
   * video); calls inside the delay still collapse into one at its end. */
  leading?: boolean;
  /** What a run still waiting when the component unmounts does: dropped (`'cancel'`, the default),
   * or run right then (`'flush'`), for work that must not be lost (a settings commit). */
  onUnmount?: 'cancel' | 'flush';
};

/** Rate-limits `fn`: it runs at most once per `delayMs`, and calls made in between collapse into a
 * single run with the latest call's arguments -- the last call is never lost. By default the first
 * call waits `delayMs` too (see `leading`).
 *
 * The returned function keeps its identity for the component's life (safe in dependency arrays)
 * and always runs the latest `fn`, so `fn` may be a new closure on every render. */
export function useDebouncedCallback<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number,
  { leading = false, onUnmount = 'cancel' }: TDebouncedOptions = {}
): TDebounced<A> {
  // Read at call time, so the returned function never goes stale
  const latestRef = useRef({ fn, delayMs, leading });
  latestRef.current = { fn, delayMs, leading };
  const onUnmountRef = useRef(onUnmount);
  onUnmountRef.current = onUnmount;

  const [debounced] = useState(() => {
    let lastRunAt: Date | null = null;
    let pendingArgs: A | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const runPending = () => {
      timeout = null;
      const args = pendingArgs;
      pendingArgs = null;
      if (!args) return;
      lastRunAt = new Date();
      latestRef.current.fn(...args);
    };

    const call = ((...args: A) => {
      const { delayMs: delay, leading: isLeading } = latestRef.current;
      pendingArgs = args;
      if (timeout !== null) return;
      const sinceLastRun = lastRunAt ? new Date().getTime() - lastRunAt.getTime() : Infinity;
      if (isLeading && sinceLastRun >= delay) {
        runPending();
        return;
      }
      // Leading: the rest of the delay since the last run; trailing: a whole delay from this call
      timeout = setTimeout(runPending, isLeading ? delay - sinceLastRun : delay);
    }) as TDebounced<A>;

    call.cancel = () => {
      if (timeout !== null) clearTimeout(timeout);
      timeout = null;
      pendingArgs = null;
    };

    call.flush = () => {
      if (timeout === null) return;
      clearTimeout(timeout);
      runPending();
    };

    return call;
  });

  useEffect(
    () => () => {
      if (onUnmountRef.current === 'flush') debounced.flush();
      else debounced.cancel();
    },
    [debounced]
  );

  return debounced;
}
