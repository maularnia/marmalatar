import { type RefObject, useEffect, useRef } from 'react';

/** Reports an element's height (`offsetHeight`) whenever it changes, as it happens -- on mount, and
 * on any later change in its size (text wrapping as it's typed, content added or removed). A 0
 * height (laid out under a hidden ancestor, which isn't its height) isn't reported: the observer
 * reports again once the element gets its real size. `onHeightChange` may be a new function on
 * every render: the latest one is called. */
export function useHeightObserver(
  ref: RefObject<HTMLElement | null>,
  onHeightChange: (height: number) => void
): void {
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const height = element.offsetHeight;
      if (height > 0) onHeightChangeRef.current(height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
}
