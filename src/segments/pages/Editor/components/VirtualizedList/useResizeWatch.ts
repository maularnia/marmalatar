import { useDebouncedCallback } from '@utils/useDebouncedCallback';
import { type RefObject, useEffect } from 'react';

/**
 * Observes `elementRef`'s element via `ResizeObserver` and calls `onResize` at most every
 * `debounceMs` while it's being resized, the last call always following the last size change --
 * rate-limited because `ResizeObserver` can fire many times in quick succession during an active
 * drag-resize, and `onResize` is work not worth doing on every one of them.
 */
export function useResizeWatch(
  elementRef: RefObject<Element | null>,
  debounceMs: number,
  onResize: () => void
): void {
  const handleResize = useDebouncedCallback(onResize, debounceMs);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    // ResizeObserver always invokes its callback once immediately upon observe(), reporting the
    // element's current size -- not an actual resize. VirtualizedList wires this into a render-
    // epoch bump that remounts every visible row (to invalidate width-dependent height caches), so
    // treating that spurious first call as a real resize would strip focus from a row the instant
    // it mounts, with nothing to restore it afterward.
    let isFirstCallback = true;
    const observer = new ResizeObserver(() => {
      if (isFirstCallback) {
        isFirstCallback = false;
        return;
      }
      handleResize();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
      handleResize.cancel();
    };
  }, [elementRef, handleResize]);
}
