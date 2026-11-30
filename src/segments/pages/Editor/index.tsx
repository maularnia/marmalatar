import { media } from '@src/services/media';
import { menu } from '@src/services/menu';
import { modal } from '@src/services/modal';
import { settings } from '@src/services/settings';
import { KeystrokeZoneContext } from '@src/layout/components/KeystrokeZone/KeystrokeZone';
import { editor, projects } from '@src/services/project';
import { TShade } from '@src/theme/definitions';
import { CSSColor, CSSVar, ThemeColors } from '@src/theme/utils';
import P from '@src/toolkit/P';
import { TTagSize } from '@src/toolkit/Tag';
import { TooltipKeystrokeHint } from '@src/toolkit/Tooltip';
import { TSubtitleLine } from '@src/types';
import { useStealFocus } from '@src/utils/getFocusableElements';
import { useAppSelectors } from '@store/hooks';
import classNames from 'classnames';
import {
  CSSProperties,
  type ReactElement,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import { BuildingTableOverlay } from './components/BuildingTableOverlay';
import FloatingVideoBlock from './components/FloatingVideoBlock/FloatingVideoBlock';
import VirtualizedList, {
  VirtualizedListHandle,
} from './components/VirtualizedList/VirtualizedList';
import EditorTableLine from './components/WorkTable/WorkTableLine/EditorTableLine';
import { makeEditorRowController } from './components/WorkTable/WorkTableLine/editorRowController';
import { useSearchRowProps } from './components/Search/useSearchRowProps';
import { FocusedLinePanel } from './components/WorkTable/WorkTableLine/FocusedLinePanel';
import { type TLineRowState, useLineFingerprint } from './hooks/useLineFingerprint';
import { useMergeCandidateLines } from './hooks/useMergeCandidateLines';
import type { TLineGeometry } from './components/WorkTable/LineBackdrops/BackdropBase';
import { FocusedLineBackdrop } from './components/WorkTable/LineBackdrops/FocusedLineBackdrop';
import {
  MergeCandidateBackdrops,
  MergeCandidateButtons,
  type TMergeCandidate,
} from './components/WorkTable/LineBackdrops/MergeCandidateBackdrops';
import { passesTempo } from '@utils/tempo';
import { useRenderCache } from './hooks/useRenderCache';
import { ExportButton } from './segments/ExportButton';

// The table's rows while the measuring pass after a project opens locks the editor: blurred under
// BuildingTableOverlay. Set with the overlay's delay, so a short pass never flashes it; lifted at once
const LockableTable = styled.div`
  transition: filter 200ms ease;
  &.isLocked {
    filter: blur(${CSSVar('blurLight')});
    transition: filter 200ms ease 300ms;
  }
`;

const PageRoot = styled.div`
  position: relative;
  height: 100%;
  min-height: 0;
`;

const EditorArea = styled.main`
  position: relative;
  height: 100%;
  overflow-y: scroll;
  overflow-x: clip;

  /* Room for the line backdrops spreading past the rows, and the gap towards the control panel
     (which leaves its right side to this padding, EditorLayout.tsx) -- the same on both sides */
  padding: 0 calc(${CSSVar('mainTableFocusBackdropSpacingX')} + ${CSSVar('size10')});
  left: calc(${CSSVar('mainTableFocusBackdropSpacingX')} * -1);

  &::-webkit-scrollbar {
    width: ${CSSVar('appScrollbarWidth')};
  }

  &::-webkit-scrollbar-track {
    background: ${CSSVar('appScrollbarTrackColor')};
    border-radius: ${CSSVar('appScrollbarBorderRadius')};
  }

  &::-webkit-scrollbar-thumb {
    width: calc(${CSSVar('appScrollbarWidth')} * 2);
    background: ${CSSVar('appScrollbarThumbColor')};
    border-radius: ${CSSVar('appScrollbarBorderRadius')};
  }
  /* Small screens: the table takes the full width it's given (no cap), as on large screens it
     grows into free space (EditorLayout.tsx) */
`;

const Root = styled.div`
  position: relative;
  display: flex;
  flex-direction: column;
`;

const EmptyMessage = styled(P)`
  padding: ${CSSVar('size18')} 0;
  text-align: center;
  color: ${CSSColor(ThemeColors.TEXT, TShade.DEFAULT, 60)};
`;

const NavigationHint = styled(P)`
  position: absolute;
  z-index: 2;
  bottom: ${CSSVar('size10')};
  right: ${CSSVar('size10')};
  padding: 0 ${CSSVar('size10')};
  display: flex;
  align-items: center;
  gap: ${CSSVar('size4')};
  font-size: ${CSSVar('sizeTextSmall')};
  color: ${CSSColor(ThemeColors.TEXT, TShade.DEFAULT, 60)};
  pointer-events: none;
`;

const navigationHintKeystroke = (
  <TooltipKeystrokeHint keys={['Alt', 'Arrow']} size={TTagSize.SMALL} />
);

const noop = () => {};

const overscrollAmount = 300;
const estimatedRowHeight = 100;

// The line number column fits the longest number the project has (one width per digit count) plus
// room for the tempo error flag after it, set once for the whole table so the rows never
// re-render for it
function lineNumberWidth(lineCount: number): string {
  const digitsWidth =
    lineCount < 10 ? '15px' : lineCount < 100 ? '22px' : lineCount < 1000 ? '30px' : '38px';
  return `calc(${digitsWidth} + ${CSSVar('size12')})`;
}

// Where the lines that the shared backdrops follow sit in the list
type TTrackedGeometry = {
  focused: TLineGeometry | null;
  candidates: TMergeCandidate[];
};

const NO_GEOMETRY: TTrackedGeometry = { focused: null, candidates: [] };

const isSameLineGeometry = (a: TLineGeometry | null, b: TLineGeometry | null) =>
  a === b || (a != null && b != null && a.top === b.top && a.height === b.height);

const isSameGeometry = (a: TTrackedGeometry, b: TTrackedGeometry) =>
  isSameLineGeometry(a.focused, b.focused) &&
  a.candidates.length === b.candidates.length &&
  a.candidates.every(
    (candidate, i) =>
      candidate.direction === b.candidates[i].direction &&
      isSameLineGeometry(candidate.geometry, b.candidates[i].geometry)
  );
export default function Editor() {
  const { t } = useTranslation('tooltips');
  const { t: tEditor } = useTranslation('editor');
  const [
    focusedLineIndex,
    isSmallScreen,
    isEditMode,
    renderEpoch,
    translationLines,
    displayedLines,
    frozenLineNumbers,
    characterOptions,
    tempo,
    timingIssues,
    isSearchOpen,
    searchQuery,
    projectId,
    isTableLocked,
  ] = useAppSelectors(
    editor.selectFocusedLineIndex,
    settings.selectIsSmallScreen,
    editor.selectIsEditMode,
    editor.selectRenderEpoch,
    editor.selectLines,
    editor.selectDisplayedLines,
    editor.selectFrozenLineNumbers,
    editor.selectCharacterPool,
    projects.selectTempo,
    editor.selectTempoTimingIssues,
    editor.selectIsSearchOpen,
    editor.selectSearchQuery,
    projects.selectId,
    editor.selectIsTableLocked
  );
  const { zoneRef } = use(KeystrokeZoneContext);
  const searchRows = useSearchRowProps();

  // The list shows displayedLines (Find & Replace's results while it's open, every line otherwise),
  // so list positions and project indices differ while it's open. Rows keep their project index
  // (focus, refs and edits are the editor's); the list is driven by the position.
  const lineIndexByLine = useMemo(
    () => new Map(translationLines.map((line, index) => [line, index])),
    [translationLines]
  );
  const focusedItemIndex = useMemo(() => {
    if (focusedLineIndex == null) return -1;
    if (displayedLines === translationLines) return focusedLineIndex;
    const focusedLine = translationLines[focusedLineIndex];
    return focusedLine ? displayedLines.indexOf(focusedLine) : -1;
  }, [focusedLineIndex, displayedLines, translationLines]);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Find & Replace lists its results from the top, and each new query starts there again; closing
  // puts the table back where it was (focus restoring, if asked, follows on the next frame)
  const scrollTopBeforeSearchRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (isSearchOpen) {
      scrollTopBeforeSearchRef.current ??= container.scrollTop;
      container.scrollTop = 0;
      return;
    }
    if (scrollTopBeforeSearchRef.current !== null) {
      container.scrollTop = scrollTopBeforeSearchRef.current;
      scrollTopBeforeSearchRef.current = null;
    }
  }, [isSearchOpen, searchQuery]);

  // Arriving at /workspace by any route grabs focus for the editor: the last focused line, or the
  // first one, focused as soon as its row mounts (same "steal focus on render" hook the static pages
  // use, given the editor's own target). Opening or creating a project also steals focus as part of
  // the project service's own action, so switching projects without remounting this page works too.
  useStealFocus(() => editor.goToLine('last'));

  // The focused line must never be thrown out by virtualization -- otherwise scrolling it
  // off-screen (e.g. via ctrl+2/arrow navigation) would unmount it out from under its own focus.
  const pinnedIndices = useMemo(
    () => (focusedItemIndex >= 0 ? [focusedItemIndex] : []),
    [focusedItemIndex]
  );

  const columnTemplate = isEditMode ? '2fr 200px' : '2fr 200px 2fr';

  /** Virtualization **/
  const virtualizedListRef = useRef<VirtualizedListHandle>(null);

  const { getCached, setCached } = useRenderCache<TSubtitleLine, number, ReactElement>(
    displayedLines,
    (line) => line.line_no
  );

  /** Hooks **/
  const { getLineFingerprint } = useLineFingerprint();
  const mergeCandidateLines = useMergeCandidateLines();

  // What moves between rows -- the focused line's backdrop and panel, the merge candidates'
  // backdrops and buttons -- lives outside the rows, as static content of the list: it scrolls with
  // them natively and is only re-anchored when a tracked line moves (focus or the merge modifier
  // changing, or the list reporting a layout change). The rows themselves never re-render for it.
  const [geometry, setGeometry] = useState<TTrackedGeometry>(NO_GEOMETRY);
  const syncLineGeometry = useCallback(() => {
    const list = virtualizedListRef.current;
    const at = (index: number | null): TLineGeometry | null =>
      list && index != null && index >= 0
        ? {
            top: list.getElementPositionByIndex(index),
            height: list.getElementHeightByIndex(index),
          }
        : null;
    const next: TTrackedGeometry = {
      focused: at(focusedItemIndex),
      // Merge candidates are project neighbours: not shown over Find & Replace's results
      candidates: isSearchOpen
        ? []
        : [...mergeCandidateLines].flatMap((index) => {
            const candidate = at(index);
            if (!candidate) return [];
            return [{ direction: index < focusedItemIndex ? 'up' : 'down', geometry: candidate }];
          }),
    };
    setGeometry((previous) => (isSameGeometry(previous, next) ? previous : next));
  }, [focusedItemIndex, mergeCandidateLines, isSearchOpen]);
  useLayoutEffect(syncLineGeometry, [syncLineGeometry, displayedLines, renderEpoch]);

  // The focused backdrop's border follows the focused line's own state: red while it breaks a
  // tempo limit (the same check its row makes; Find & Replace's rows make none), none while it's
  // frozen
  const focusedLine = focusedLineIndex != null ? translationLines[focusedLineIndex] : undefined;
  const isFocusedFrozen = focusedLine ? frozenLineNumbers.includes(focusedLine.line_no) : false;
  const isFocusedTempoFailed =
    focusedLine != null &&
    focusedLineIndex != null &&
    !isSearchOpen &&
    tempo.enabled &&
    (Boolean(timingIssues[focusedLineIndex]) ||
      !passesTempo(
        isEditMode ? focusedLine.input : (focusedLine.output ?? ''),
        focusedLine.start_time,
        focusedLine.end_time,
        tempo
      ));

  // A row's data: rendered as the row's props and fingerprinted for the render cache (and for the
  // list, which re-measures a row when its fingerprint changes), from one place
  const buildRowState = (line: TSubtitleLine): TLineRowState => {
    const lineIndex = lineIndexByLine.get(line) ?? -1;
    return {
      lineIndex,
      lineNo: line.line_no,
      sourceText: line.input,
      translatedText: line.output ?? '',
      startTime: line.start_time,
      endTime: line.end_time,
      character: line.character ?? '',
      isCompleted: Boolean(line.completed),
      isFrozen: frozenLineNumbers.includes(line.line_no),
    };
  };

  // The row's own fingerprint, plus what Find & Replace adds to it while open
  const getRowFingerprint = (row: TLineRowState) =>
    searchRows.fingerprint
      ? `${getLineFingerprint(row)}::${searchRows.fingerprint}`
      : getLineFingerprint(row);

  // Every row is rendered once up front to measure it (the list's measureOnInit), so positions far
  // from the rendered window are exact. The pass after a project opens locks the editor -- rows out
  // of reach behind the table's overlay with its progress, shortcuts, controls and playback off --
  // and hands focus to the editor when it ends. Later passes (rows added since) run unseen; a
  // resize keeps the heights. The list is keyed by the project, so another project starts without
  // the previous one's heights.
  const initialMeasureRef = useRef<{ projectId: string | null; isDone: boolean }>({
    projectId,
    isDone: false,
  });
  if (initialMeasureRef.current.projectId !== projectId) {
    initialMeasureRef.current = { projectId, isDone: false };
  }
  const handleMeasureStart = (total: number) => {
    if (initialMeasureRef.current.isDone) return;
    // The video stays stopped while the editor is locked (playFocusedLine refuses until then)
    media.pause();
    editor.setTableMeasure({ measured: 0, total });
  };
  const handleMeasureProgress = (measured: number, total: number) => {
    if (initialMeasureRef.current.isDone) return;
    editor.setTableMeasure({ measured, total });
  };
  const handleMeasureComplete = () => {
    if (initialMeasureRef.current.isDone) return;
    initialMeasureRef.current.isDone = true;
    editor.setTableMeasure(null);
  };
  // A project closed or switched mid-pass never reports its end: the lock goes with it
  useEffect(
    () => () => {
      editor.setTableMeasure(null);
    },
    [projectId]
  );
  // The lock lifted: the focused line's input takes focus, wherever it is now -- opening the
  // project asked for it while the rows couldn't take it. In an effect, not in the completion
  // callback: the rows stay inert until this render commits, and an inert input refuses focus.
  // Not while an overlay or a dialog is open: focus belongs to it, and the overlay hands it back
  // to the editor itself when it closes (Overlay's FocusTrap onUnmount).
  const wasTableLockedRef = useRef(isTableLocked);
  useEffect(() => {
    const wasLocked = wasTableLockedRef.current;
    wasTableLockedRef.current = isTableLocked;
    if (!wasLocked || isTableLocked) return;
    if (menu.get.isOverlayOpen() || modal.get.isOpen()) return;
    editor.goToLine('last');
  }, [isTableLocked]);

  // `isPreRender`: the list renders the row only to measure it (measureOnInit), out of sight and out
  // of reach. It looks the same, but registers nowhere and acts on nothing, and isn't cached: the
  // cached node is the row's real one. Spellcheck needs nothing here: text is checked on focus,
  // which the pre-rendered row never gets.
  const renderVirtualizedLine = (
    line: TSubtitleLine,
    onMeasure: (height: number) => void,
    isPreRender = false
  ) => {
    const row = buildRowState(line);
    const { lineIndex } = row;
    const fingerprint = getRowFingerprint(row);

    if (!isPreRender) {
      const cached = getCached(line.line_no, fingerprint);
      if (cached) return cached;
    }

    const node = (
      <EditorTableLine
        key={lineIndex}
        {...row}
        {...searchRows.getRowProps?.(row)}
        onMeasure={onMeasure}
        controller={makeEditorRowController(lineIndex, zoneRef, { isPreRender })}
        characterOptions={characterOptions}
        onFocus={
          isPreRender
            ? noop
            : () => {
                media.seekToLine(lineIndex);
                media.pause();
              }
        }
        onCharacterChange={
          isPreRender
            ? noop
            : (character) => editor.updateTranslationCharacter({ lineIndex, character })
        }
        onOutputTextChange={
          isPreRender
            ? noop
            : (text) => editor.updateLineText({ lineIndex, text, column: 'output' })
        }
        onSourceTextChange={
          isPreRender
            ? noop
            : (text) => editor.updateLineText({ lineIndex, text, column: 'source' })
        }
      />
    );

    if (!isPreRender) setCached(line.line_no, fingerprint, node);
    return node;
  };

  return (
    <PageRoot>
      <EditorArea
        tabIndex={1}
        className={classNames({ isSmallScreen })}
        ref={scrollContainerRef}
        style={
          {
            '--current-grid-template': columnTemplate,
            '--line-number-width': lineNumberWidth(translationLines.length),
          } as CSSProperties
        }
      >
        <Root>
          <BuildingTableOverlay scrollContainerRef={scrollContainerRef} />
          <FloatingVideoBlock
            scrollContainerRef={scrollContainerRef}
            virtualizedListRef={virtualizedListRef}
            focusedItemIndex={focusedItemIndex}
            focusedLineIndex={focusedLineIndex}
          />
          {/* Not positioned, so the list's offsetTop is unchanged */}
          <LockableTable inert={isTableLocked} className={classNames({ isLocked: isTableLocked })}>
            <VirtualizedList
              key={projectId ?? undefined}
              ref={virtualizedListRef}
              items={displayedLines}
              scrollContainerRef={scrollContainerRef}
              getItemFingerprint={(line) => getRowFingerprint(buildRowState(line))}
              pinnedIndices={pinnedIndices}
              overscanPx={overscrollAmount}
              estimatedRowHeight={estimatedRowHeight}
              renderEpoch={renderEpoch}
              onRenderEpochEnded={() => editor.incrementRenderEpoch()}
              renderItem={({ item, onMeasure, isPreRender }) =>
                renderVirtualizedLine(item, onMeasure, isPreRender)
              }
              onLayoutChange={syncLineGeometry}
              measureOnInit
              onInitMeasureStart={handleMeasureStart}
              onInitMeasureProgress={handleMeasureProgress}
              onInitMeasureComplete={handleMeasureComplete}
            >
              {/* Under the rows: the merge candidates' backdrops, then the focused line's */}
              <MergeCandidateBackdrops
                focusedLineIndex={focusedLineIndex}
                candidates={geometry.candidates}
              />
              <FocusedLineBackdrop
                geometry={geometry.focused}
                isTempoFailed={isFocusedTempoFailed}
                isFrozen={isFocusedFrozen}
              />
              {/* Above the rows (their own z-index). The line panel's operations act on the
                  project's lines around it: not over Find & Replace's results */}
              <MergeCandidateButtons
                focusedLineIndex={focusedLineIndex}
                candidates={geometry.candidates}
              />
              {!isSearchOpen && <FocusedLinePanel top={geometry.focused?.top ?? null} />}
            </VirtualizedList>
          </LockableTable>
          {isSearchOpen && displayedLines.length === 0 && (
            <EmptyMessage>{tEditor('findReplace.noResults')}</EmptyMessage>
          )}
          {!isSearchOpen && <ExportButton />}
        </Root>
      </EditorArea>
      <NavigationHint>
        {t('editorTable.navigationHintPrefix')}
        {navigationHintKeystroke}
        {t('editorTable.navigationHintPostfix')}
      </NavigationHint>
    </PageRoot>
  );
}
