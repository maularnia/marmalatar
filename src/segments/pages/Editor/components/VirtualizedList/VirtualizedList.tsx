import {
  ReactElement,
  ReactNode,
  Ref,
  RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import styled from 'styled-components';
import { useTranslation } from 'react-i18next';
import classNames from 'classnames';
import { CSSVar } from '@src/theme/utils';
import { LogoLoader } from '@ui-toolkit/LogoLoader';
import P from '@ui-toolkit/P';
import { useResizeWatch } from '@src/segments/pages/Editor/components/VirtualizedList/useResizeWatch';

type VirtualizedItem = {
  line_no: number;
};

type VisiblePortion<T> = {
  item: T;
  key: string | number;
  fingerprint: string | number;
  index: number;
  top: number;
};

export type VirtualizedListHandle = {
  containerRef: RefObject<HTMLDivElement | null>;
  scrollToIndex: (index: number, options?: { offset?: number; animate?: boolean }) => void;
  getListOffsetTop: () => number;
  getElementPositionByIndex: (index: number) => number;
  /** The item's measured height, or the row height estimate until it's measured */
  getElementHeightByIndex: (index: number) => number;
  isRenderedByIndex: (index: number) => boolean;
  forceRerender: () => void;
};

type VirtualizedListProps<T extends VirtualizedItem> = {
  ref?: Ref<VirtualizedListHandle>;
  items: T[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  getItemFingerprint?: (item: T) => string | number;
  overscanPx?: number;
  estimatedRowHeight?: number;
  /** Indices that must stay mounted regardless of scroll position -- e.g. the currently-focused
   * line, so it never gets thrown out (and loses focus) when scrolled off-screen. */
  pinnedIndices?: number[];
  renderEpoch?: number;
  onRenderEpochEnded?: () => void;
  /** `isPreRender`: the item is rendered only to be measured (measureOnInit), out of sight and out
   * of reach -- it should look the same, but register nowhere and act on nothing */
  renderItem: (params: {
    item: T;
    onMeasure: (height: number) => void;
    isPreRender?: boolean;
  }) => ReactElement;
  /** Called whenever rendered item positions change (measurement, resize, items change), so
   * consumers positioning things against items (via `getElementPositionByIndex`) can re-sync. */
  onLayoutChange?: () => void;
  /** Renders every item once, one at a time, out of sight, until each has a measured height, so
   * positions far from the rendered window are exact rather than estimated (renderItem gets
   * `isPreRender` for those). A pass runs whenever
   * some item has no height: on mount, as items without one arrive, and after a resize drops them
   * all. The first pass after mount shows "Preparing the list" over dimmed items; later ones run
   * unseen. */
  measureOnInit?: boolean;
  /** A measuring pass starts, with the number of items */
  onInitMeasureStart?: (total: number) => void;
  /** The pass measured more items (reported per whole percent) */
  onInitMeasureProgress?: (measured: number, total: number) => void;
  /** Every item has a height: the pass is over */
  onInitMeasureComplete?: () => void;
  /** Static content rendered inside the list's content container, before the virtualized items.
   * It scrolls together with the items and shares their coordinate space. */
  children?: ReactNode;
};

const Container = styled.div`
  position: relative;
  width: 100%;
  transition: opacity 300ms linear;

  /* The first measuring pass: the items are there, but not ready to work with */
  &.isPreparing {
    opacity: ${CSSVar('opacity-5')};
  }
`;

// The first measuring pass's message, at the dead centre of the scroll container's viewport --
// fixed to its box on screen, as the list itself scrolls and is far taller
const PreparingMessage = styled.div`
  position: fixed;
  z-index: 10;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: ${CSSVar('size10')};
  pointer-events: none;
`;

// Where an item is rendered only to be measured: as wide as the rows, entirely above the list
// (bottom: 100%) so it never covers one, out of sight and out of reach
const MeasureSlot = styled.div`
  position: absolute;
  left: 0;
  bottom: 100%;
  width: 100%;
  visibility: hidden;
  pointer-events: none;
`;

const Slot = styled.div`
  position: absolute;
  left: 0;
  width: 100%;
  transition:
    transform 300ms cubic-bezier(0.37, 0, 0.63, 1),
    opacity 300ms linear;
`;

export default function VirtualizedList<T extends VirtualizedItem>({
  ref,
  items,
  scrollContainerRef,
  getItemFingerprint,
  overscanPx = 300,
  estimatedRowHeight = 50,
  pinnedIndices,
  renderEpoch = 0,
  onRenderEpochEnded,
  renderItem,
  onLayoutChange,
  measureOnInit = false,
  onInitMeasureStart,
  onInitMeasureProgress,
  onInitMeasureComplete,
  children,
}: VirtualizedListProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedIndexSet = useMemo(() => new Set(pinnedIndices ?? []), [pinnedIndices]);
  const slotNodesRef = useRef<Map<string | number, HTMLDivElement>>(new Map());
  const rowHeightEstimateRef = useRef<number>(estimatedRowHeight);
  const visibleKeyRef = useRef('');
  const itemHeightsRef = useRef<Map<string | number, number>>(new Map());
  const [visiblePortion, setVisiblePortion] = useState<Array<VisiblePortion<T>>>([]);
  const visiblePortionRef = useRef<Array<VisiblePortion<T>>>([]);
  visiblePortionRef.current = visiblePortion;

  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  // Read through a ref: callers pass it inline (a new function every render), and as a dependency
  // it made the measuring effect below re-run -- and re-set the visible portion -- on every render.
  // With rows whose positions don't settle (scrolling near the end of the list on small screens),
  // that fed itself until React gave up (maximum update depth).
  const getItemFingerprintRef = useRef(getItemFingerprint);
  getItemFingerprintRef.current = getItemFingerprint;

  const getItemKey = useCallback((item: T) => item.line_no, []);
  const getListOffsetTop = () => containerRef.current?.offsetTop ?? 0;

  // Heights of items no longer listed are kept, not pruned: the same items come back (Find &
  // Replace lists a subset, then every line again), and dropping theirs would send each of them
  // through measuring again. The consumer remounts the list for different content (another
  // project), whose keys would otherwise reuse these.

  // ── Measuring pass (measureOnInit) ──
  // Only the first pass after mount shows itself (isPreparing): later ones, after a resize, run
  // while the list is in use
  const [isPreparing, setIsPreparing] = useState(false);
  const hasPreparedRef = useRef(false);
  // The item being measured, by key: rendered alone in MeasureSlot, replaced by the next one as
  // soon as it reports its height
  const [measuringKey, setMeasuringKey] = useState<string | number | null>(null);
  const isMeasuringRef = useRef(false);
  const measureProgressRef = useRef(-1);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const measureCallbacksRef = useRef({
    onInitMeasureStart,
    onInitMeasureProgress,
    onInitMeasureComplete,
  });
  measureCallbacksRef.current = {
    onInitMeasureStart,
    onInitMeasureProgress,
    onInitMeasureComplete,
  };

  // Picks the next item without a height, starting or ending the pass as needed
  const advanceMeasure = useCallback(() => {
    if (!measureOnInit) return;
    const currentItems = itemsRef.current;
    const callbacks = measureCallbacksRef.current;
    let measured = 0;
    let next: T | undefined;
    for (const item of currentItems) {
      if (itemHeightsRef.current.has(getItemKey(item))) measured += 1;
      else next ??= item;
    }
    if (!next) {
      if (isMeasuringRef.current) {
        isMeasuringRef.current = false;
        hasPreparedRef.current = true;
        setMeasuringKey(null);
        setIsPreparing(false);
        callbacks.onInitMeasureComplete?.();
      }
      return;
    }
    const total = currentItems.length;
    if (!isMeasuringRef.current) {
      isMeasuringRef.current = true;
      measureProgressRef.current = -1;
      if (!hasPreparedRef.current) setIsPreparing(true);
      callbacks.onInitMeasureStart?.(total);
    }
    const percent = Math.floor((measured / total) * 100);
    if (percent !== measureProgressRef.current) {
      measureProgressRef.current = percent;
      callbacks.onInitMeasureProgress?.(measured, total);
    }
    setMeasuringKey(getItemKey(next));
  }, [measureOnInit, getItemKey]);
  const advanceMeasureRef = useRef(advanceMeasure);
  advanceMeasureRef.current = advanceMeasure;

  useEffect(() => {
    advanceMeasure();
  }, [items, advanceMeasure]);

  const recalculateRef = useRef<() => boolean>(() => false);

  const recalculateVisiblePortion = useCallback(() => {
    if (!scrollContainerRef.current || !containerRef.current) return false;

    const scrollContainer = scrollContainerRef.current;
    const viewportHeight = scrollContainer.offsetHeight;
    const scrollTop = scrollContainer.scrollTop;
    const listOffsetTop = getListOffsetTop();

    const topLimit = Math.max(scrollTop - listOffsetTop - overscanPx, 0);
    const bottomLimit = topLimit + viewportHeight + overscanPx;

    let acc = 0;
    const nextVisible: Array<VisiblePortion<T>> = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const key = getItemKey(item);
      const fingerprint = getItemFingerprintRef.current?.(item) ?? '';
      const height = itemHeightsRef.current.get(key) ?? rowHeightEstimateRef.current;
      const itemTop = acc;
      const itemBottom = itemTop + height;
      if ((itemTop < bottomLimit && itemBottom > topLimit) || pinnedIndexSet.has(index)) {
        nextVisible.push({ item, key, fingerprint, index, top: itemTop });
      }
      acc += height;
    }

    rowHeightEstimateRef.current = items.length ? acc / items.length : rowHeightEstimateRef.current;
    containerRef.current.style.height = `${acc}px`;

    const nextVisibleKey = nextVisible
      .map((portion) => `${portion.key}:${portion.top}:${portion.fingerprint}`)
      .join('|');
    if (nextVisibleKey === visibleKeyRef.current) {
      return true;
    }

    visibleKeyRef.current = nextVisibleKey;
    setVisiblePortion(nextVisible);
    onLayoutChangeRef.current?.();
    return true;
  }, [getItemKey, items, overscanPx, pinnedIndexSet, scrollContainerRef]);

  recalculateRef.current = recalculateVisiblePortion;

  const getElementPositionByIndexImpl = (index: number): number => {
    let acc = 0;
    for (let i = 0; i < index && i < items.length; i++) {
      const key = getItemKey(items[i]);
      acc += itemHeightsRef.current.get(key) ?? rowHeightEstimateRef.current;
    }
    return acc;
  };
  const getElementPositionByIndexRef = useRef(getElementPositionByIndexImpl);
  getElementPositionByIndexRef.current = getElementPositionByIndexImpl;

  useImperativeHandle(ref, () => ({
    containerRef,
    scrollToIndex: (index, options) => {
      const scrollContainer = scrollContainerRef.current;
      if (!scrollContainer) return;
      const position = getElementPositionByIndexRef.current(index);
      const target = getListOffsetTop() + position + (options?.offset ?? 0);
      scrollContainer.scrollTo({
        top: target,
        behavior: options?.animate ? 'smooth' : 'instant',
      });
    },
    getListOffsetTop,
    getElementPositionByIndex: (index) => getElementPositionByIndexRef.current(index),
    getElementHeightByIndex: (index) => {
      const item = items[index];
      if (!item) return 0;
      return itemHeightsRef.current.get(getItemKey(item)) ?? rowHeightEstimateRef.current;
    },
    isRenderedByIndex: (index) =>
      visiblePortionRef.current.some((portion) => portion.index === index),
    forceRerender: () => {
      visibleKeyRef.current = '';
      recalculateRef.current();
    },
  }));

  useEffect(() => {
    let to: ReturnType<typeof setTimeout>;
    const measure = () => {
      const done = recalculateVisiblePortion();
      if (!done) {
        to = setTimeout(measure, 20);
      }
    };
    measure();
    return () => clearTimeout(to);
  }, [items, overscanPx, scrollContainerRef, pinnedIndexSet, recalculateVisiblePortion]);

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;

    const handleScroll = () => {
      recalculateRef.current();
    };

    scrollContainer.addEventListener('scroll', handleScroll);

    return () => {
      scrollContainer.removeEventListener('scroll', handleScroll);
    };
  }, [scrollContainerRef]);

  // Whatever currently has focus inside the list should never drift out of view -- typing,
  // navigating, or any other keystroke while focus is on a pinned-but-scrolled-away row snaps the
  // viewport back to it, the same way `handleChangeFocusedColumn` already does when focus first
  // lands there.
  // Lands it a third of the way down the container (rather than flush against an edge, which is
  // all `scrollIntoView`'s `block` options offer) so there's more context visible below the cursor
  // -- only actually scrolls when the element isn't already fully in view.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleKeyDown = () => {
      const active = document.activeElement;
      const scrollContainer = scrollContainerRef.current;
      if (!(active instanceof HTMLElement) || !scrollContainer || !container.contains(active))
        return;

      const containerRect = scrollContainer.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      const isOutOfView =
        activeRect.top < containerRect.top || activeRect.bottom > containerRect.bottom;
      if (!isOutOfView) return;

      const targetTop = containerRect.top + containerRect.height / 3;
      scrollContainer.scrollBy({ top: activeRect.top - targetTop, behavior: 'auto' });
    };

    container.addEventListener('keydown', handleKeyDown);

    return () => {
      container.removeEventListener('keydown', handleKeyDown);
    };
  }, [scrollContainerRef]);

  // Row height is fundamentally width-dependent (text reflows), so any resize of the scroll
  // container invalidates every cached measurement -- not just on window resize, but on any cause
  // (sidebar toggle, column collapse, etc.). The resize is always a deliberate user action, so
  // bumping `resizeEpoch` to remount the currently-visible rows is fine here; the remount re-runs
  // each row's own measurement effect, which reports back through the existing `onMeasure` path.
  useResizeWatch(scrollContainerRef, 100, () => {
    itemHeightsRef.current.clear();
    onRenderEpochEnded?.();
    visibleKeyRef.current = '';
    recalculateRef.current();
    // Every height is gone: measure them all again
    advanceMeasureRef.current();
  });

  const onMeasureByKey = (key: string | number, height: number) => {
    if (height < 0) return;
    const currentHeight = itemHeightsRef.current.get(key);
    if (!currentHeight || currentHeight !== height) {
      itemHeightsRef.current.set(key, height);
      recalculateVisiblePortion();
    }
    // Any item reporting (the measured one, or a visible row measuring itself) moves the pass on
    if (isMeasuringRef.current) advanceMeasure();
  };

  // Always look up items from the current `items` prop, not from visiblePortion.
  // visiblePortion is updated via an effect (one render behind) so its item references
  // can be stale. Using the latest items ensures renderItem always gets fresh data.
  const itemsByKey = useMemo(
    () => new Map(items.map((item) => [getItemKey(item), item])),
    [items, getItemKey]
  );

  const renderedVisibleItems = visiblePortion.map(({ key, top }) => {
    const item = itemsByKey.get(Number(key));
    if (!item) return null;
    return (
      <Slot
        key={`virtualized-slot-${key}-${renderEpoch}`}
        style={{ top }}
        ref={(node) => {
          if (node) {
            slotNodesRef.current.set(key, node);
          } else {
            slotNodesRef.current.delete(key);
          }
        }}
      >
        {renderItem({
          item,
          onMeasure: (height) => onMeasureByKey(key, height),
        })}
      </Slot>
    );
  });

  const measuringItem = measuringKey !== null ? itemsByKey.get(Number(measuringKey)) : undefined;

  return (
    <>
      {isPreparing && <PreparingOverlay scrollContainerRef={scrollContainerRef} />}
      <Container ref={containerRef} className={classNames({ isPreparing })}>
        {children}
        {renderedVisibleItems}
        {/* Keyed by the item: the previous one unmounts as the next mounts */}
        {measuringItem && (
          <MeasureSlot key={`measure-slot-${measuringKey}`} inert aria-hidden>
            {renderItem({
              item: measuringItem,
              onMeasure: (height) => onMeasureByKey(measuringKey as string | number, height),
              isPreRender: true,
            })}
          </MeasureSlot>
        )}
      </Container>
    </>
  );
}

// Laid over the scroll container's box on screen (kept in step with its size), with the loader and
// the message in its middle
function PreparingOverlay({
  scrollContainerRef,
}: {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation('editor');
  const [box, setBox] = useState<{ top: number; left: number; width: number; height: number }>();
  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    const update = () => {
      const { top, left, width, height } = scrollContainer.getBoundingClientRect();
      setBox({ top, left, width, height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scrollContainer);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [scrollContainerRef]);
  if (!box) return null;
  return (
    <PreparingMessage style={box}>
      <LogoLoader size={48} />
      <P>{t('virtualizedList.preparing')}</P>
    </PreparingMessage>
  );
}
