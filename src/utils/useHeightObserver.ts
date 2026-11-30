import { type RefObject, useEffect, useRef } from 'react';

/** Reports an element's height (`offsetHeight`) whenever it changes, as it happens -- on mount, and
 * on any later change in its size (text wrapping as it's typed, content added or removed). A 0
 * height (laid out under a hidden ancestor, which isn't its height) isn't reported: the observer
 * reports again once the element gets its real size. `onHeightChange` may be a new function on
 * every render: the latest one is called.
 * `once`: reports a single height and stops watching -- read right as the element mounts, or, while
 * it's 0, as soon as it has a real one. For an element rendered only to be measured, where every
 * further report is wasted work. */
export function useHeightObserver(
  ref: RefObject<HTMLElement | null>,
  onHeightChange: (height: number) => void,
  { once = false }: { once?: boolean } = {}
): void {
  const onHeightChangeRef = useRef(onHeightChange);
  onHeightChangeRef.current = onHeightChange;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (once) {
      // Read in the mount effect: a batch of elements mounting together shares one layout
      const height = element.offsetHeight;
      if (height > 0) {
        onHeightChangeRef.current(height);
        return;
      }
    }
    const observer = new ResizeObserver(() => {
      const height = element.offsetHeight;
      if (height <= 0) return;
      onHeightChangeRef.current(height);
      if (once) observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, once]);
}
