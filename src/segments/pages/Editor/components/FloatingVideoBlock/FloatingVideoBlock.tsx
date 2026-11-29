import { media } from '@src/services/media';
import { settings } from '@src/services/settings';
import { editor } from '@src/services/project';
import { TScreenSize } from '@src/theme/types';
import { useAppSelectors } from '@store/hooks';
import { RefObject, useEffect, useRef } from 'react';
import classNames from 'classnames';
import styled from 'styled-components';
import VideoPlayer from '../VideoPlayer/VideoPlayer';
import type { VirtualizedListHandle } from '../VirtualizedList/VirtualizedList';
import Waveform from '../Waveform/Waveform';
import { EditorTableHeader } from '../WorkTable/EditorTableHeader';
import { SearchHeader } from '../Search/SearchHeader';
import { CSSVar } from '@src/theme/utils';

const VideoBlock = styled.div`
  position: sticky;
  z-index: 3;
  display: flex;
  flex-direction: column;
  top: 0;
  width: 100%;
  overflow: hidden;
  padding: 0 0 ${CSSVar('size18')};

  /* One background and blur for the whole floating stack (player on small screens, waveform,
     table header) instead of one per part. They live on a layer under the content, masked so that
     both fade out towards the bottom -- a backdrop-filter can't be graded itself, and masking the
     block would fade its content too. Isolation keeps the layer's negative z-index inside the
     block. */
  isolation: isolate;
  &::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    background: ${CSSVar('mainTableHeaderBg')};
    backdrop-filter: ${CSSVar('mainTableHeaderBackdrop')};
    mask-image: ${CSSVar('mainTableHeaderMaskWithVideo')};
    pointer-events: none;
  }
  /* Larger screens hold only the table header here */
  &.isLargeScreen::before {
    mask-image: ${CSSVar('mainTableHeaderMask')};
  }
  /* Find & Replace's fields: above everything in the rows (their line numbers sit at 5), so a
     press on them never reaches a row scrolled under them */
  &.isSearchOpen {
    z-index: 6;
  }
`;

const OverflowContainer = styled.div`
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
`;

const estimatedRowHeight = 100;

type FloatingVideoBlockProps = {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  virtualizedListRef: RefObject<VirtualizedListHandle | null>;
  /** The focused line's index in the listed lines (-1 when none), for scrolling it into view */
  focusedItemIndex: number;
  /** The focused line's index in the project, for the waveform, which shows every line */
  focusedLineIndex: number | null;
};

export default function FloatingVideoBlock({
  scrollContainerRef,
  virtualizedListRef,
  focusedItemIndex,
  focusedLineIndex,
}: FloatingVideoBlockProps) {
  const [
    isSmallScreen,
    activeLineIndex,
    translationLines,
    screenSize,
    isVideoCollapsed,
    videoFilePath,
    timelineDurationMs,
    waveformPeaks,
    isSearchOpen,
  ] = useAppSelectors(
    settings.selectIsSmallScreen,
    media.selectActiveLineIndex,
    editor.selectLines,
    settings.selectScreenSize,
    editor.selectIsVideoCollapsed,
    media.selectVideoFilePath,
    editor.selectTimelineDurationMs,
    media.selectWaveformPeaks,
    editor.selectIsSearchOpen
  );
  const isLargeScreen = screenSize !== TScreenSize.SMALL;
  // Without a video the player shows only its control bar, as if collapsed
  const isCollapsed = isVideoCollapsed || !videoFilePath;

  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const videoContainerShiftRef = useRef<number>(0);
  const maxVideoShiftRef = useRef<number>(1);
  const currentAnchorRef = useRef(0);
  const focusedItemIndexRef = useRef(focusedItemIndex);
  focusedItemIndexRef.current = focusedItemIndex;
  const scrollBeforePlayRef = useRef<number | null>(null);

  const handlePlaybackResume = () => {
    if (!scrollContainerRef.current) return;
    scrollBeforePlayRef.current = scrollContainerRef.current.scrollTop;
    if (settings.get.scrollVideoIntoViewOnPlay())
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollTop - videoContainerShiftRef.current,
        behavior: 'smooth',
      });
  };

  const handlePlaybackPause = () => {
    if (scrollBeforePlayRef.current != null && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: scrollBeforePlayRef.current, behavior: 'smooth' });
      scrollBeforePlayRef.current = null;
    }
  };

  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;

    const handleScroll = (event: Event) => {
      const videoElement = media.getVideoElement();
      if (isLargeScreen || isCollapsed || !videoContainerRef.current || !videoElement) return;
      const scrollTop = (event.currentTarget as HTMLElement).scrollTop;
      const videoHeight = videoElement.clientHeight;
      const maxShift = videoHeight * maxVideoShiftRef.current;

      const focusedIndex = focusedItemIndexRef.current;
      if (focusedIndex >= 0 && virtualizedListRef.current) {
        const listOffsetTop = virtualizedListRef.current.getListOffsetTop();
        const focusedLineTop =
          listOffsetTop + virtualizedListRef.current.getElementPositionByIndex(focusedIndex);
        const focusedLineScreenTop = focusedLineTop - scrollTop;
        const videoBottomAfterMaxShift = videoContainerRef.current.offsetHeight - maxShift;
        if (focusedLineScreenTop < videoBottomAfterMaxShift) {
          videoContainerShiftRef.current = maxShift;
          videoContainerRef.current.style.transform = `translateY(-${maxShift}px)`;
          currentAnchorRef.current = scrollTop - videoContainerRef.current.offsetHeight - maxShift;
          return;
        }
      }

      const relativeScroll = scrollTop - videoContainerRef.current.offsetHeight;
      const distance = relativeScroll - currentAnchorRef.current;

      if (distance >= maxShift) currentAnchorRef.current = relativeScroll - maxShift;
      if (distance <= 0) currentAnchorRef.current = relativeScroll;

      videoContainerShiftRef.current =
        distance < maxShift ? (distance < 0 ? 0 : distance) : maxShift;
      videoContainerRef.current.style.transform = `translateY(-${videoContainerShiftRef.current}px)`;
    };

    scrollContainer.addEventListener('scroll', handleScroll);
    return () => scrollContainer.removeEventListener('scroll', handleScroll);
  }, [scrollContainerRef, virtualizedListRef, isLargeScreen, isCollapsed]);

  useEffect(() => {
    if (focusedItemIndex < 0) return;
    requestAnimationFrame(() => {
      if (
        !virtualizedListRef.current ||
        !scrollContainerRef.current ||
        !videoContainerRef.current ||
        !media.getVideoElement()
      )
        return;
      // Only while focus is in the rows: the focused line can also change position without being
      // moved to (it reappears in the list as a search query changes, while the search field
      // above keeps focus), and the list mustn't jump to it then
      const activeElement = document.activeElement;
      if (
        !scrollContainerRef.current.contains(activeElement) ||
        videoContainerRef.current.contains(activeElement)
      )
        return;
      const listOffsetTop = virtualizedListRef.current.getListOffsetTop();
      const focusedLineTop =
        listOffsetTop + virtualizedListRef.current.getElementPositionByIndex(focusedItemIndex);
      const scrollTop = scrollContainerRef.current.scrollTop;
      const focusedLineScreenTop = focusedLineTop - scrollTop;
      const videoVisibleBottom =
        videoContainerRef.current.offsetHeight - videoContainerShiftRef.current;
      const viewportHeight = scrollContainerRef.current.clientHeight;
      const bottomMargin = estimatedRowHeight;

      if (focusedLineScreenTop < videoVisibleBottom) {
        scrollContainerRef.current.scrollTo({
          top: focusedLineTop - videoContainerRef.current.offsetHeight,
          // Instant: smooth scrolling lags behind fast line switching (a held Ctrl+Down), leaving
          // the next lines outside the rendered window
          behavior: 'instant',
        });
      } else if (focusedLineScreenTop > viewportHeight - bottomMargin) {
        scrollContainerRef.current.scrollTo({
          top: focusedLineTop - (viewportHeight - bottomMargin),
          behavior: 'instant',
        });
      }
    });
  }, [focusedItemIndex, scrollContainerRef, virtualizedListRef]);

  useEffect(() => {
    videoContainerShiftRef.current = 0;
    currentAnchorRef.current = 0;
    if (videoContainerRef.current) {
      videoContainerRef.current.style.transform = '';
    }
  }, [screenSize]);

  // Collapsing freezes the shift at zero (the scroll handler's guard keeps it there).
  // Expanding re-anchors to the current scroll position instead of just zeroing it out,
  // so the video is immediately fully displayed and further scrolling resumes the
  // shrink-on-scroll behavior naturally from here rather than snapping back to a stale anchor.
  useEffect(() => {
    videoContainerShiftRef.current = 0;
    if (videoContainerRef.current) {
      videoContainerRef.current.style.transform = '';
    }
    if (!isCollapsed && scrollContainerRef.current && videoContainerRef.current) {
      currentAnchorRef.current =
        scrollContainerRef.current.scrollTop - videoContainerRef.current.offsetHeight;
    } else {
      currentAnchorRef.current = 0;
    }
  }, [isCollapsed, scrollContainerRef]);

  return (
    <VideoBlock ref={videoContainerRef} className={classNames({ isLargeScreen, isSearchOpen })}>
      {isSmallScreen && (
        <>
          {/* Always there: an empty player (whose control bar picks a video) and a flat waveform until
              a video is picked */}
          <VideoPlayer
            onPlaybackResume={handlePlaybackResume}
            onPlaybackPause={handlePlaybackPause}
          />
          <Waveform
            peaks={waveformPeaks}
            videoDurationMs={timelineDurationMs}
            activeLineIndex={activeLineIndex}
            focusedLineIndex={focusedLineIndex}
            translationLines={translationLines}
            onLineTimingChange={(lineIndex, startTime, endTime) => {
              editor.updateLineTiming({ lineIndex, startTime, endTime });
            }}
          />
        </>
      )}
      {/* Find & Replace's fields over a read-only header: the table lists its results, and the
          header's mode and column controls would act on the whole table */}
      {isSearchOpen && <SearchHeader areaRef={scrollContainerRef} />}
      <OverflowContainer>
        <EditorTableHeader readOnly={isSearchOpen} />
      </OverflowContainer>
    </VideoBlock>
  );
}
