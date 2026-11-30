import type { TProjectPosition } from '@bridge/definitions/projectState';
import { getCaretOffset, setCaretOffset } from '@ui-toolkit/TinyDivEditor/caret';
import { getNeighbourBounds } from '@utils/lineTiming';
import { toast } from '@src/services/toast';
import {
  makeCleanupCancelledMessage,
  makeCleanupFailedMessage,
  makeCopyAllCancelledMessage,
  makeCopyAllFailedMessage,
  makeCopyOperationCancelledMessage,
  makeCopyOperationFailedMessage,
  makeEntryTimeShiftBlockedMessage,
  makeLineDeletedMessage,
  makeLineSplitDeclinedMessage,
  makeLineSplitMessage,
  makeLineTooShortToSplitMessage,
  makeLinesMergedMessage,
  makeTextCopiedMessage,
  makeTempoAutoFixCancelledMessage,
  makeTempoAutoFixFailedMessage,
  makeTempoAutoFixNothingMessage,
  makeTempoAutoFixedMessage,
} from '@src/services/project/editor/toasts';
import {
  confirmAutoFixTempo,
  type TAutoFixTempoOptions,
} from './dialogs/autoFixTempo/autoFixTempoConfirmation';
import {
  confirmMergeCharacters,
  confirmRemoveCharacter,
} from './dialogs/characterPool/characterPoolConfirmations';
import { splitCharacterName } from '@utils/characterName';
import { parseCharacterList } from '@utils/characters';
import { autoFixTiming, getSplitTiming, isSplitDecline } from '@utils/tempo';
import { TEMPO_STANDARD_CUSTOM } from '@bridge/definitions/projectEntry';
import { applyTempoStandard } from '@utils/tempoTemplates';
import {
  selectProjectSourceLanguage,
  selectProjectTargetLanguage,
  selectProjectTempo,
  setProjectTempo,
} from '../slice';
import { TCleanupFormValues } from './dialogs/cleanup/CleanupDialog';
import { confirmCleanup } from './dialogs/cleanup/cleanupConfirmation';
import { askForLineNumber } from './dialogs/goToLine/goToLineConfirmation';
import { showTablePreRender } from './dialogs/preRenderingTable/preRenderingTableInfo';
import { confirmCopyAllSourceToOutput } from './dialogs/copyAllSourceToOutput/copyAllSourceToOutputConfirmation';
import { confirmCopyOverride } from './dialogs/copyOverride/copyOverrideConfirmation';
import type { TInputColumn, TSubtitleLine } from '@src/types';
import {
  focusContentEditableToEnd,
  getCaretX,
  selectAllContentEditable,
  setCaretAtX,
} from '@src/utils/contentEditable';
import { findMatches } from '@utils/findMatches';
import { media } from '@src/services/media';
import { Service } from '@src/services/Service';
import { settings } from '@src/services/settings';
import {
  allSourceCopiedToOutput,
  allTranslatedLinesCompleted,
  cleanupLines,
  tempoAutoFixed,
  lineInserted,
  lineRemoved,
  lineSplit,
  linesMerged,
  removeCharacter,
  renameCharacter,
  selectCharacterPool,
  splitCharacter,
  restoreHistory,
  selectFocusedColumn,
  selectFocusedLineIndex,
  selectFrozenLineNumbers,
  selectIsEditMode,
  selectIsTableLocked,
  selectTableMeasure,
  setTableMeasure,
  selectLines,
  setEditorMode,
  setFocusedColumn,
  setFocusedLineIndex,
  setLineCompleted,
  allLinesShifted,
  updateLineTiming,
  lineTextUpdated,
  searchClosed,
  searchOpened,
  searchQueryChanged,
  selectIsReplaceMode,
  selectCanReplaceAll,
  selectDisplayedLines,
  selectSearchQuery,
  selectSearchReplacement,
  selectSearchResultLines,
  selectIsSearchOpen,
  textReplacedInLines,
  type TSearchColumn,
  getSplitRatio,
} from './slice';

// The editor service's operations. They read their own state with Service.select(localSelector), not the
// facade: index.ts builds the facade from this file, so importing it here would be a cycle. Dialogs
// and toasts are reached through the bridges in src/providers/bridges, playback through media.

const lines = (): TSubtitleLine[] => Service.select(selectLines);

// The ai slice imports the editor, so its facade can't be imported here. Edits that restructure
// lines are blocked while a bulk AI translation runs, since its results are matched to lines by
// index; the job's flag is read from the raw state instead.
type TBulkJobState = { ai: { currentBulkJob: { running: boolean } | null } };
const isBulkTranslationRunning = (): boolean =>
  Service.select((state: TBulkJobState) => Boolean(state.ai.currentBulkJob?.running));

// ── Table pre-render ─────────────────────────────────────────────────────────

// Settles the running pre-render's promise (startTablePreRender), once the Editor page reports it
// done
let resolvePreRender: (() => void) | null = null;

// Asks the Editor page's table to measure every row (its VirtualizedList's measuring pass starts
// once the status leaves `idle`), locking the editor meanwhile. Resolves once it's done.
function startTablePreRender(): Promise<void> {
  if (lines().length === 0) {
    Service.dispatch(setTableMeasure({ status: 'preRendered', measured: 0, total: 0 }));
    return Promise.resolve();
  }
  // The video stays stopped while the editor is locked (playFocusedLine refuses until then)
  media.pause();
  resolvePreRender?.();
  return new Promise((resolve) => {
    resolvePreRender = resolve;
    Service.dispatch(
      setTableMeasure({ status: 'preRendering', measured: 0, total: lines().length })
    );
  });
}

/** Pre-renders the table -- every row measured once, so positions are exact everywhere -- behind
 * the info window with its progress. The project service runs it as a project opens, after the
 * table's first render, and goes to the line only once it resolves. */
export function preRenderTable(): Promise<void> {
  return showTablePreRender(startTablePreRender());
}

/** The Editor page's table reports the pre-render's progress */
export function reportTablePreRenderProgress(measured: number, total: number): void {
  if (Service.select(selectTableMeasure).status !== 'preRendering') return;
  Service.dispatch(setTableMeasure({ status: 'preRendering', measured, total }));
}

/** The Editor page's table reports the pre-render done -- also when it unmounts mid-way (the
 * project closed or switched), so whatever awaits it never hangs */
export function reportTablePreRendered(): void {
  const measure = Service.select(selectTableMeasure);
  if (measure.status === 'preRendering') {
    Service.dispatch(setTableMeasure({ ...measure, status: 'preRendered' }));
  }
  const resolve = resolvePreRender;
  resolvePreRender = null;
  resolve?.();
}

/** The project's opening is over -- pre-rendered, and the editor went to its line: the table shows
 * sharp (it's blurred until then) */
export function markTableReady(): void {
  const measure = Service.select(selectTableMeasure);
  if (measure.status === 'ready') return;
  Service.dispatch(setTableMeasure({ ...measure, status: 'ready' }));
}

// ── Line inputs ──────────────────────────────────────────────────────────────

// The DOM inputs of the rendered lines, per line and column. DOM elements aren't store state, so
// they live here, next to the operations that focus them.
type TRowInputMap = Record<TInputColumn, HTMLElement | null>;

const lineInputs = new Map<number, TRowInputMap>();

// `el === null` removes the input, and a row goes once all its columns are empty. Each row
// registers itself on mount and nulls its entries on unmount (EditorTableLine.tsx), so the map
// cleans itself as rows of one project unmount and rows of the next one mount.
export function registerLineInput(
  lineIndex: number,
  column: TInputColumn,
  el: HTMLElement | null
): void {
  if (el === null) {
    const row = lineInputs.get(lineIndex);
    if (!row) return;
    row[column] = null;
    if (!row.source && !row.output && !row.character) lineInputs.delete(lineIndex);
    // The focused input is going away while it holds DOM focus (its row remounts: a new render
    // epoch, another project's lines): bring focus back once it registers again. Only when focus
    // really dropped out with it -- this runs in the row's effect cleanup, after the node left the
    // DOM, so an input that had focus leaves it on body. The editor's focused line and column
    // outlive a blur, so otherwise a row leaving the list (a search query that drops it) would
    // pull focus back from wherever the user is (the search field, the menu) once it returns.
    if (
      !pendingFocus &&
      isFocusLost() &&
      Service.select(selectFocusedLineIndex) === lineIndex &&
      Service.select(selectFocusedColumn) === column
    ) {
      pendingFocus = { lineIndex, column, selectAll: false, recover: true };
    }
    return;
  }
  const row = lineInputs.get(lineIndex) ?? { source: null, output: null, character: null };
  row[column] = el;
  lineInputs.set(lineIndex, row);
  resolvePendingFocus(lineIndex, column);
}

function getLineInput(lineIndex: number, column: TInputColumn): HTMLElement | null {
  return lineInputs.get(lineIndex)?.[column] ?? null;
}

/** The text selected inside a line's source input, or null when the selection is empty or lies
 * elsewhere. */
export function getSourceSelection(lineIndex: number): string | null {
  const sourceInput = getLineInput(lineIndex, 'source');
  if (!sourceInput) return null;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  if (!sourceInput.contains(selection.getRangeAt(0).commonAncestorContainer)) return null;
  return selection.toString() || null;
}

// ── Split cursor ─────────────────────────────────────────────────────────────

// The caret offset in the focused line's text, recorded by the line as it changes, for splitting.
let splitCursor: number | null = null;

export function setSplitCursor(offset: number | null): void {
  splitCursor = offset;
  if (offset !== null) caretMoveListeners.forEach((listener) => listener());
}

// Told whenever the focused line's caret moves (setSplitCursor): the project service saves the
// editing position then (positionMemory.ts), and can't be imported from here
const caretMoveListeners = new Set<() => void>();

export function onCaretMove(listener: () => void): () => void {
  caretMoveListeners.add(listener);
  return () => caretMoveListeners.delete(listener);
}

/** The focused line's caret offset in its text: read from its input while that has the caret,
 * otherwise the last one it recorded. Null when unknown (the character column, nothing focused). */
export function getCaretPosition(): number | null {
  const lineIndex = Service.select(selectFocusedLineIndex);
  const column = Service.select(selectFocusedColumn);
  if (lineIndex === null || (column !== 'source' && column !== 'output')) return null;
  const el = getLineInput(lineIndex, column);
  return (el && getCaretOffset(el)) ?? splitCursor;
}

// An offset is only meaningful for the project that recorded it: against the next project's
// differently-indexed lines it would be misread. The project service clears it whenever the open
// project changes (opened, created or closed).
export function clearSplitCursor(): void {
  splitCursor = null;
}

// ── Focus and navigation ─────────────────────────────────────────────────────

// The opened project's last editing position on this device (ProjectState's `position`), set by
// the project service as it opens one, for goToLine('restore'). Used once.
let savedPosition: TProjectPosition | null = null;

export function setSavedPosition(position: TProjectPosition | null): void {
  savedPosition = position;
}

// The line, column and caret goToLine('restore') puts back, kept until focus has really landed
// there: right after a project opens its rows are inert behind the table's build overlay, so the
// first focus fails, and the one made when the overlay lifts (goToLine('last')) must still go to
// that column and place that caret. Any goToLine elsewhere, or another project, drops it.
let restoring: { lineIndex: number; column: TInputColumn; offset: number | null } | null = null;

/** Whether goToLine('restore') is still placing the saved position: the position memory doesn't
 * save meanwhile, or the open's own focus moves would overwrite what's being restored */
export function isRestoringPosition(): boolean {
  return restoring !== null;
}

// The saved position's line and column in the current lines: its index if that line still has its
// number, otherwise the line with that number, otherwise the index clamped to the last line. The
// column the mode doesn't show (output in edit mode) becomes the one it edits.
function resolveSavedPosition(
  position: TProjectPosition
): { lineIndex: number; column: TInputColumn } | null {
  const current = lines();
  if (current.length === 0) return null;
  const byNumber = current.findIndex((line) => line.line_no === position.lineNo);
  const lineIndex =
    current[position.lineIndex]?.line_no === position.lineNo
      ? position.lineIndex
      : byNumber >= 0
        ? byNumber
        : Math.min(position.lineIndex, current.length - 1);
  const isEditMode = Service.select(selectIsEditMode);
  const column: TInputColumn =
    isEditMode && position.column === 'output' ? 'source' : position.column;
  return { lineIndex, column };
}

function setFocusedLine(lineIndex: number | null): void {
  Service.dispatch(setFocusedLineIndex(lineIndex));
  splitCursor = null;
}

// The column the current mode edits: edit mode hides the output column.
const modeColumn = (): TSearchColumn => (Service.select(selectIsEditMode) ? 'source' : 'output');

type TGoToLineOptions = {
  /** The column to focus. Defaults to the one the current mode edits (source in edit mode, output
   * in translation mode); for `'last'`, to the column last focused */
  column?: TInputColumn;
  /** Selects the column's whole text instead of putting the caret at its end */
  selectAll?: boolean;
  /** Puts the caret at this on-screen position instead (moving between lines by arrow keys) */
  caretEntry?: TCaretEntry;
  /** Also seeks the video to the line, for jumps the row's own onFocus seek won't follow: the input
   * may already have focus, or (off screen) only get it once its row mounts */
  seek?: boolean;
  /** Scrolls the line into view even when its input already has focus (which otherwise is left
   * where it is: an input syncing the store from its own onFocus mustn't move) */
  reveal?: boolean;
};

/** Goes to a line: makes it (and a column) the focused one, moving DOM focus to its input unless the
 * input already has it, and so scrolling the table to it. A line scrolled out of the table still
 * becomes focused, which pins it, and its input takes focus as soon as it mounts.
 * - a line index: that line. Returns whether its input exists (is rendered)
 * - `'last'`: wherever the user last was, falling back to the first line when nothing was focused
 *   yet (an overlay just closed). Returns false when there are no lines
 * - `'restore'`: the opened project's saved position (setSavedPosition): its line, column and
 *   caret, found again if lines moved; `'last'` without one (a project never edited here)
 * - `null`: only clears the focused column (the focus left the line's inputs), keeping the line */
export function goToLine(target: null): void;
export function goToLine(target: number | 'last' | 'restore', options?: TGoToLineOptions): boolean;
export function goToLine(
  target: number | 'last' | 'restore' | null,
  options: TGoToLineOptions = {}
): boolean | void {
  if (target === null) {
    Service.dispatch(setFocusedColumn(null));
    return;
  }
  if (target === 'restore') {
    const position = savedPosition;
    savedPosition = null;
    const resolved = position && resolveSavedPosition(position);
    if (!position || !resolved) return goToLine('last', options);
    restoring = {
      ...resolved,
      offset: resolved.column === 'character' ? null : position.caretOffset,
    };
    return goToLine(resolved.lineIndex, { ...options, column: resolved.column });
  }
  if (target === 'last') {
    const focusedLineIndex = Service.select(selectFocusedLineIndex);
    // The remembered line, in its column, even when it isn't rendered (it's pinned, or waits for the
    // table): only a line that's gone falls back to the first
    if (focusedLineIndex !== null && lines()[focusedLineIndex]) {
      // A line still being restored hasn't had its column focused yet: the restored one
      const restoringColumn =
        restoring?.lineIndex === focusedLineIndex ? restoring.column : undefined;
      const column =
        options.column ?? Service.select(selectFocusedColumn) ?? restoringColumn ?? undefined;
      return goToLine(focusedLineIndex, { ...options, column });
    }
    if (lines().length === 0) return false;
    return goToLine(0, options);
  }
  const {
    column = modeColumn(),
    selectAll = false,
    caretEntry,
    seek = false,
    reveal = false,
  } = options;
  if (!lines()[target]) return false;
  // A position being restored belongs to its own line and column only
  if (restoring && (restoring.lineIndex !== target || restoring.column !== column)) {
    restoring = null;
  }
  const el = getLineInput(target, column);
  if (seek) media.seekToLine(target);
  if (!el) {
    // A line scrolled out of the virtualized list has no input, but still becomes focused -- which
    // pins it, so the list mounts it on the next render. DOM focus follows once it's there:
    // otherwise it stays on the previous row, which unmounts as it scrolls away, and focus drops
    // out of the editor (a held Ctrl+Down used to stop that way).
    setFocusedLine(target);
    pendingFocus = { lineIndex: target, column, selectAll, caretEntry };
    return false;
  }
  // The newest request wins: an older one waiting for its row must not fire later
  pendingFocus = null;
  // Inputs call this from their own onFocus to sync the store: moving the caret or scrolling then
  // would undo where the user just clicked. An explicit selectAll still applies.
  if (selectAll || !el.contains(document.activeElement)) {
    focusInput(el, column, selectAll, caretEntry);
  } else if (reveal) {
    scrollIntoSight(el);
  }
  setFocusedLine(target);
  Service.dispatch(setFocusedColumn(column));
  return true;
}

/** Asks for a line number (the Go to dialog, Ctrl+G) and goes to that line, with the video seeked
 * there. The dialog resolves after its exit animation, once its focus trap has handed focus back,
 * so the line's input can take it. */
export async function openGoToLine(): Promise<void> {
  const lineCount = lines().length;
  if (lineCount === 0) return;
  const lineNo = await askForLineNumber(lineCount);
  // Dismissed: back to where the user was -- not to the control panel button the dialog's focus
  // trap would hand focus back to
  if (lineNo === null) {
    goToLine('last');
    return;
  }
  // By the number the table shows; the lines are numbered from 1, so that's its index otherwise
  const foundIndex = lines().findIndex((line) => line.line_no === lineNo);
  goToLine(foundIndex >= 0 ? foundIndex : lineNo - 1, { seek: true });
}

// The nearest ancestor that scrolls vertically: the table's scroll container
function getScrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

// How far beyond the edge a line is brought when scrolled to: a share of the part of the table in
// sight, so a few neighbouring lines show around it
const REVEAL_MARGIN_RATIO = 0.1;

// The one way the table scrolls to a line: only when it isn't wholly in sight, and then only as far
// as it takes, plus a margin. The part of the table in sight is the scroll container's box below
// its scroll-padding-top, which keeps out the floating video block above the rows
// (FloatingVideoBlock sets it). A line above it lands that margin below its top, one below lands
// that margin above its bottom; a line taller than it lands at its top. A line already in sight
// stays where it is, so moving between lines on screen never moves the table.
function scrollIntoSight(el: HTMLElement): void {
  const container = getScrollParent(el);
  if (!container) return;
  const area = container.getBoundingClientRect();
  const top = area.top + (parseFloat(getComputedStyle(container).scrollPaddingTop) || 0);
  const bottom = area.bottom;
  const margin = (bottom - top) * REVEAL_MARGIN_RATIO;
  const rect = el.getBoundingClientRect();
  let delta = 0;
  if (rect.top < top || rect.height > bottom - top) delta = rect.top - top - margin;
  else if (rect.bottom > bottom) delta = rect.bottom - bottom + margin;
  if (delta !== 0) container.scrollBy({ top: delta, behavior: 'instant' });
}

// Moves DOM focus into a line's input: the caret at the end of a text column (or all of it
// selected), and the input centred in view.
function focusInput(
  el: HTMLElement,
  column: TInputColumn,
  selectAll: boolean,
  caretEntry?: TCaretEntry
): void {
  if (column === 'output' || column === 'source') {
    const restored =
      restoring?.column === column && getLineInput(restoring.lineIndex, column) === el
        ? restoring
        : null;
    if (selectAll) selectAllContentEditable(el);
    else if (caretEntry) {
      // Scrolled first: the caret is placed from the text's on-screen position
      scrollIntoSight(el);
      setCaretAtX(el, caretEntry.x, caretEntry.line);
    } else if (restored?.offset != null) {
      el.focus();
      setCaretOffset(el, restored.offset);
    } else focusContentEditableToEnd(el);
  } else {
    el.focus();
  }
  // The restored position is in place once focus really landed there: an inert row (the table
  // still being built) refused it, and the next focus there tries again
  if (restoring && getLineInput(restoring.lineIndex, restoring.column) === el) {
    if (document.activeElement === el) restoring = null;
  }
  scrollIntoSight(el);
}

// A focus request for a line whose input isn't rendered yet (scrolled out of the virtualized list,
// or the editor's rows not mounted yet after a project opened). The line is already the focused
// one in the store -- which pins it, so the list mounts it -- and DOM focus follows the moment its
// input registers (registerLineInput), not after a guessed number of frames. Any newer focus request
// replaces it, and it's dropped if the focused line moves on before the input appears.
// `recover` marks one registerLineInput left for an input that unmounted with focus, rather than
// a goToLine request: it only applies while focus is still nowhere.
let pendingFocus: {
  lineIndex: number;
  column: TInputColumn;
  selectAll: boolean;
  caretEntry?: TCaretEntry;
  recover?: boolean;
} | null = null;

// Nothing has focus: the focused element was removed, or focus was never placed
const isFocusLost = (): boolean =>
  !document.activeElement || document.activeElement === document.body;

function resolvePendingFocus(lineIndex: number, column: TInputColumn): void {
  if (!pendingFocus || pendingFocus.lineIndex !== lineIndex || pendingFocus.column !== column) {
    return;
  }
  const { selectAll, caretEntry, recover } = pendingFocus;
  pendingFocus = null;
  if (Service.select(selectFocusedLineIndex) !== lineIndex) return;
  // Registration happens while React commits the row: focus once that's done
  queueMicrotask(() => {
    const el = getLineInput(lineIndex, column);
    if (!el || Service.select(selectFocusedLineIndex) !== lineIndex) return;
    // A recovery never takes focus from something the user moved to meanwhile
    if (recover && !isFocusLost()) return;
    focusInput(el, column, selectAll, caretEntry);
    Service.dispatch(setFocusedColumn(column));
  });
}

/** Drops a focus request still waiting for its input. The project service calls it whenever the
 * open project changes, alongside clearSplitCursor: a request is only meaningful for its project. */
export function clearPendingFocus(): void {
  pendingFocus = null;
  savedPosition = null;
  restoring = null;
}

// Several operations (split/merge/insert/remove line, undo/redo) dispatch a change that bumps the
// render epoch, which remounts every visible row (see VirtualizedList's epoch-keyed Slots) -- that
// destroys whatever was focused, so the refocus has to happen on the next frame, after the remount
// has actually happened. Centralized here so every such operation recovers the same way.
function refocusLineAfterRender(lineIndex: number, column?: TInputColumn): void {
  requestAnimationFrame(() => {
    goToLine(lineIndex, { column });
  });
}

// The column left/right of the focused one, or null when there's none to go to. The table steps
// through source, character and output (left stops at the source). Find & Replace moves between
// source and output only, straight across the character column, and edit mode lists only the
// source there.
function getSwitchTargetColumn(
  direction: 'left' | 'right',
  focusedColumn: TInputColumn | null
): TInputColumn | null {
  if (Service.select(selectIsSearchOpen)) {
    if (Service.select(selectIsEditMode)) return null;
    return direction === 'left' ? 'source' : 'output';
  }
  if (direction === 'left') {
    if (focusedColumn === 'source') return null;
    return focusedColumn === 'character' ? 'source' : 'character';
  }
  return focusedColumn === 'source' ? 'character' : 'output';
}

/** Moves focus to the column left/right of the focused one, on the focused line. Without a focused
 * listed line it goes to the first listed one. In the table it only acts while a column has focus;
 * Find & Replace also acts from its header fields, picking up its focused result. */
export function switchColumn(direction: 'left' | 'right'): void {
  const focusedColumn = Service.select(selectFocusedColumn);
  const target = getSwitchTargetColumn(direction, focusedColumn);
  if (!target) return;
  const displayed = displayedLineIndices();
  const focusedLineIndex = Service.select(selectFocusedLineIndex);
  if (focusedLineIndex === null || !displayed.includes(focusedLineIndex)) {
    if (displayed.length > 0) goToLine(displayed[0], { column: target });
    return;
  }
  if (!focusedColumn && !Service.select(selectIsSearchOpen)) return;
  goToLine(focusedLineIndex, { column: target });
}

function hasSelectedTextInElement(element: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return false;
  }
  const range = selection.getRangeAt(0);
  return element.contains(range.startContainer) && element.contains(range.endContainer);
}

// Where the caret goes in a text input entered by moving between lines: its x, on which line
type TCaretEntry = { x: number; line: 'first' | 'last' };

// Project indices of the lines the table lists (Find & Replace's results while it's open)
function displayedLineIndices(): number[] {
  const displayed = Service.select(selectDisplayedLines);
  const all = lines();
  if (displayed === all) return all.map((_, index) => index);
  const indexByLine = new Map(all.map((line, index) => [line, index]));
  return displayed.flatMap((line) => indexByLine.get(line) ?? []);
}

/** Moves to the same input of the previous/next listed line -- with Find & Replace open, the
 * previous/next result, not the project's neighbour, which may not be listed. Without a focused
 * line (or one that isn't listed) it goes to the first listed one. `keepCaretX` (the arrow keys at
 * an input's edge) lands the caret at the same x, on the line nearest the one left; otherwise
 * (alt+arrows) it goes to the end, or selects everything when the output had a selection. Returns
 * whether there was a line to go to. */
export function navigateLine(
  direction: 'up' | 'down',
  lineIndex: number | null,
  { keepCaretX = false }: { keepCaretX?: boolean } = {}
): boolean {
  const activeElement = (document.activeElement as HTMLElement | null) ?? document.body;
  const displayed = displayedLineIndices();
  const focusedColumn = Service.select(selectFocusedColumn);
  const column = focusedColumn ?? undefined;
  const position = lineIndex == null ? -1 : displayed.indexOf(lineIndex);
  if (position < 0) {
    if (displayed.length === 0) return false;
    goToLine(displayed[0], { column });
    media.seekToLine(displayed[0]);
    return true;
  }
  const targetIndex = displayed[direction === 'up' ? position - 1 : position + 1];
  if (targetIndex === undefined) return false;
  const caretX = keepCaretX ? getCaretX(activeElement) : null;
  const caretEntry: TCaretEntry | undefined =
    caretX === null ? undefined : { x: caretX, line: direction === 'up' ? 'last' : 'first' };
  const selectAll =
    !caretEntry && focusedColumn === 'output' && hasSelectedTextInElement(activeElement);
  goToLine(targetIndex, { column, selectAll, caretEntry });
  media.seekToLine(targetIndex);
  return true;
}

/** Plays from the focused line, or pauses. Never while the table's measuring pass after a project
 * opens locks the editor: the video stays stopped until the project is ready to work on. */
export function playFocusedLine(): void {
  if (Service.select(selectIsTableLocked)) return;
  const focusedLineIndex = Service.select(selectFocusedLineIndex);
  if (focusedLineIndex === null || !lines()[focusedLineIndex]) return;
  media.seekToLine(focusedLineIndex);
  media.playPause();
}

// ── Line edits ───────────────────────────────────────────────────────────────

/** Sets a line's source or translation text. A translation also marks the line completed (or not,
 * once emptied) when the setting asks for it -- never in edit mode, which has no translation
 * column. The marking stays out of the undo history: undoing the text is one step. */
export function updateLineText({
  lineIndex,
  text,
  column,
}: {
  lineIndex: number;
  text: string;
  column: 'source' | 'output';
}): void {
  Service.dispatch(lineTextUpdated({ lineIndex, text, column }));
  if (
    column === 'output' &&
    settings.get.autoMarkLinesCompleted() &&
    !Service.select(selectIsEditMode)
  ) {
    Service.dispatch(setLineCompleted({ lineIndex, completed: Boolean(text), skipHistory: true }));
  }
}

export async function copySourceToOutput(lineIndex: number): Promise<void> {
  if (Service.select(selectIsEditMode)) return;
  const line = lines()[lineIndex];
  if (!line) return;
  if (line.output?.trim()) {
    let confirmed: boolean;
    try {
      confirmed = await confirmCopyOverride();
    } catch (e) {
      toast.push(
        makeCopyOperationFailedMessage(
          e instanceof Error
            ? e.message
            : 'Critical unexpected error while copying source text to translation column'
        )
      );
      return;
    }
    if (!confirmed) {
      toast.push(makeCopyOperationCancelledMessage());
      return;
    }
  }
  updateLineText({ lineIndex, text: line.input ?? '', column: 'output' });
  goToLine(lineIndex, { column: 'output', selectAll: true });
  toast.push(makeTextCopiedMessage());
}

export function insertLine(lineIndex: number, position: 'before' | 'after'): void {
  const line = lines()[lineIndex];
  if (!line) return;
  const duration = line.end_time - line.start_time;
  const mid = line.start_time + Math.floor(duration / 2);
  if (mid - 1 - line.start_time < 100 || line.end_time - (mid + 1) < 100) {
    toast.push(makeLineTooShortToSplitMessage());
    return;
  }
  const column = Service.select(selectFocusedColumn) ?? undefined;
  Service.dispatch(lineInserted({ lineIndex, position }));
  refocusLineAfterRender(position === 'before' ? lineIndex : lineIndex + 1, column);
}

/** Splits a line at the caret position the line last recorded (`setSplitCursor`). */
export function splitLine(lineIndex: number): void {
  const cursorOffset = splitCursor;
  if (Service.select(selectFrozenLineNumbers).includes(lines()[lineIndex]?.line_no)) return;
  if (isBulkTranslationRunning()) return;
  const focusedColumn = Service.select(selectFocusedColumn);
  if (focusedColumn !== 'source' && focusedColumn !== 'output') return;
  const line = lines()[lineIndex];
  if (!line) return;
  // With tempo on, the halves keep the project's interval apart and its minimum duration each;
  // without it, they just meet at the cut
  const tempo = Service.select(selectProjectTempo);
  const timing = getSplitTiming(
    line.start_time,
    line.end_time,
    getSplitRatio(line, cursorOffset, focusedColumn),
    tempo.enabled ? tempo : null
  );
  if (isSplitDecline(timing)) {
    toast.push(makeLineSplitDeclinedMessage(timing));
    return;
  }
  Service.dispatch(lineSplit({ lineIndex, cursorOffset, column: focusedColumn, timing }));
  refocusLineAfterRender(lineIndex, focusedColumn);
  toast.push(makeLineSplitMessage());
}

export function mergeLines(lineIndex: number, direction: 'up' | 'down'): void {
  const current = lines();
  const partnerIndex = direction === 'up' ? lineIndex - 1 : lineIndex + 1;
  if (partnerIndex < 0 || partnerIndex >= current.length) return;
  const line = current[lineIndex];
  const partnerLine = current[partnerIndex];
  const frozen = new Set(Service.select(selectFrozenLineNumbers));
  if (frozen.has(line.line_no) || frozen.has(partnerLine.line_no)) return;
  if (isBulkTranslationRunning()) return;
  Service.dispatch(linesMerged({ lineIndex, direction }));
  refocusLineAfterRender(direction === 'up' ? partnerIndex : lineIndex);
  toast.push(makeLinesMergedMessage());
}

// Split, merge and delete apply at once, without asking: each is one undo step away
export function removeLine(lineIndex: number): void {
  if (isBulkTranslationRunning()) return;
  const lineCount = lines().length;
  const hasNext = lineIndex + 1 < lineCount;
  const hasPrev = lineIndex > 0;
  Service.dispatch(lineRemoved(lineIndex));
  const targetIndex = hasNext ? lineIndex : hasPrev ? lineIndex - 1 : null;
  if (targetIndex != null) refocusLineAfterRender(targetIndex);
  else setFocusedLine(null);
  toast.push(makeLineDeletedMessage());
}

export function toggleCompleted(lineIndex: number): void {
  const current = lines();
  const focusedColumn = Service.select(selectFocusedColumn);
  const completed = !current[lineIndex].completed;
  Service.dispatch(setLineCompleted({ lineIndex, completed }));
  if (completed) {
    // Marking complete advances to the next line.
    if (current[lineIndex + 1]) goToLine(lineIndex + 1);
  } else {
    // Un-completing is a correction -- clicking the toggle itself moved DOM focus away from the
    // line's input, so restore it to whatever column was last focused rather than leaving focus
    // stranded on the toggle button.
    goToLine(lineIndex, { column: focusedColumn ?? undefined });
  }
}

// ── Timing ───────────────────────────────────────────────────────────────────

type TTimeDirection = 'earlier' | 'later';

export function adjustStartTime(lineIndex: number, direction: TTimeDirection): void {
  const current = lines();
  const step = settings.get.timeAdjustmentStep();
  const line = current[lineIndex];
  if (!line) return;
  const next = line.start_time + (direction === 'earlier' ? -step : step);
  // A neighbour the line already overlaps doesn't block it (getNeighbourBounds)
  const { minStart, maxEnd } = getNeighbourBounds(current, lineIndex, line, 0);
  const blocked = next >= line.end_time || next < minStart || next > maxEnd;
  if (blocked) {
    toast.push(makeEntryTimeShiftBlockedMessage());
    return;
  }
  Service.dispatch(updateLineTiming({ lineIndex, startTime: next, endTime: line.end_time }));
}

export function adjustEndTime(lineIndex: number, direction: TTimeDirection): void {
  const current = lines();
  const step = settings.get.timeAdjustmentStep();
  const line = current[lineIndex];
  if (!line) return;
  const next = line.end_time + (direction === 'earlier' ? -step : step);
  // A neighbour the line already overlaps doesn't block it (getNeighbourBounds)
  const { minStart, maxEnd } = getNeighbourBounds(current, lineIndex, line, 0);
  const blocked = next <= line.start_time || next < minStart || next > maxEnd;
  if (blocked) {
    toast.push(makeEntryTimeShiftBlockedMessage());
    return;
  }
  Service.dispatch(updateLineTiming({ lineIndex, startTime: line.start_time, endTime: next }));
}

/** Moves a whole line (start and end) by one step, without overlapping its neighbours -- unless it
 * already overlaps one, which then doesn't block it. */
export function adjustEntryTime(lineIndex: number, direction: TTimeDirection): void {
  const current = lines();
  const step = settings.get.timeAdjustmentStep();
  const line = current[lineIndex];
  if (!line) return;
  const delta = direction === 'earlier' ? -step : step;
  const startTime = line.start_time + delta;
  const endTime = line.end_time + delta;
  const { minStart, maxEnd } = getNeighbourBounds(current, lineIndex, line, 0);
  const blocked = direction === 'earlier' ? startTime < minStart : endTime > maxEnd;
  if (blocked) {
    toast.push(makeEntryTimeShiftBlockedMessage());
    return;
  }
  Service.dispatch(updateLineTiming({ lineIndex, startTime, endTime }));
}

/** Shifts every line earlier or later by the time adjustment step (earlier stops at zero). */
export function shiftAllLines(direction: TTimeDirection): void {
  Service.dispatch(allLinesShifted({ direction, amount: settings.get.timeAdjustmentStep() }));
}

// ── History ──────────────────────────────────────────────────────────────────

export function undoRedo(direction: 'backward' | 'forward'): void {
  if (isBulkTranslationRunning()) return;
  const focusedLineIndex = Service.select(selectFocusedLineIndex);
  const focusedColumn = Service.select(selectFocusedColumn);
  Service.dispatch(restoreHistory(direction));
  if (focusedLineIndex !== null && focusedColumn) {
    refocusLineAfterRender(focusedLineIndex, focusedColumn);
  }
}

// ── Bulk operations ──────────────────────────────────────────────────────────

export async function cleanup(): Promise<void> {
  if (isBulkTranslationRunning()) return;
  let values: TCleanupFormValues | null;
  try {
    values = await confirmCleanup(Service.select(selectIsEditMode));
  } catch (e) {
    toast.push(
      makeCleanupFailedMessage(
        e instanceof Error ? e.message : 'Unexpected critical error while running cleanup'
      )
    );
    return;
  }
  if (!values) {
    toast.push(makeCleanupCancelledMessage());
    return;
  }
  const { targetColumn, ...options } = values;
  Service.dispatch(cleanupLines({ targetColumn, options }));
  // Cleanup can drop lines/renumber, which may bump renderEpoch and remount visible rows -- wait a
  // frame before refocusing, same as refocusLineAfterRender does for other structural changes.
  requestAnimationFrame(() => {
    goToLine('last');
  });
}

// Retimes overlapping and too-close lines to the project's tempo limits (see autoFixTiming), on
// the lines whose chosen column has text (picked in the dialog in translation mode, output by
// default; always the source in edit mode) -- and, when chosen, breaks too-long lines in that
// column. Asks first; one undo step.
export async function autoFixTempo(): Promise<void> {
  const tempo = Service.select(selectProjectTempo);
  if (isBulkTranslationRunning() || !tempo.enabled) return;
  const isEditMode = Service.select(selectIsEditMode);
  // Lines aren't stretched past the video's end, when there is one
  const maxEndMs = media.get.videoDurationMs();
  // A dry run on the current lines, as the reducer will run it: the dialog previews what it would
  // skip, and an empty fix shouldn't leave an undo step behind
  const dryRun = (
    choice: Pick<TAutoFixTempoOptions, 'targetColumn' | 'extendForCps' | 'breakLongLines'>
  ) => {
    const isSource = choice.targetColumn === 'source';
    const getText = (line: TSubtitleLine): string => (isSource ? line.input : line.output) ?? '';
    return autoFixTiming(lines(), tempo, getText, {
      extendForCps: choice.extendForCps,
      maxEndMs,
      breakLongLines: choice.breakLongLines
        ? (line, text) => (isSource ? { ...line, input: text } : { ...line, output: text })
        : undefined,
    });
  };
  let options: TAutoFixTempoOptions | null;
  try {
    options = await confirmAutoFixTempo(tempo, isEditMode, (choice) => dryRun(choice).skipped);
  } catch (e) {
    toast.push(
      makeTempoAutoFixFailedMessage(
        e instanceof Error ? e.message : 'Unexpected critical error while fixing tempo'
      )
    );
    return;
  }
  if (!options) {
    toast.push(makeTempoAutoFixCancelledMessage());
    return;
  }
  const { targetColumn } = options;
  const { changedCount } = dryRun(options);
  if (!changedCount) {
    toast.push(makeTempoAutoFixNothingMessage());
    return;
  }
  Service.dispatch(
    tempoAutoFixed({
      targetColumn,
      tempo,
      extendForCps: options.extendForCps,
      breakLongLines: options.breakLongLines,
      maxEndMs,
    })
  );
  toast.push(makeTempoAutoFixedMessage(changedCount));
}

export async function copyAllSourceToOutput(): Promise<void> {
  if (isBulkTranslationRunning() || Service.select(selectIsEditMode)) return;
  const hasExistingOutput = lines().some((line) => line.output?.trim());
  let overrideExisting: boolean | null;
  try {
    overrideExisting = await confirmCopyAllSourceToOutput(hasExistingOutput);
  } catch (e) {
    toast.push(
      makeCopyAllFailedMessage(
        e instanceof Error
          ? e.message
          : 'Unexpected critical error while copying all source to output'
      )
    );
    return;
  }
  if (overrideExisting === null) {
    toast.push(makeCopyAllCancelledMessage());
    return;
  }
  Service.dispatch(allSourceCopiedToOutput({ overrideExisting }));
}

// Translate mode only: edit mode has no translations to complete
export function completeAllTranslatedLines(): void {
  if (isBulkTranslationRunning() || Service.select(selectIsEditMode)) return;
  Service.dispatch(allTranslatedLinesCompleted());
}

// ── Mode ─────────────────────────────────────────────────────────────────────

/** Switches between translating and editing, keeping focus on the focused line in the column the
 * new mode works in. A project following a language's tempo standard switches to the standard of
 * the language the new mode checks (the source while editing, the translation otherwise); limits
 * edited by hand (CUSTOM) stay as they are. */
export function toggleEditMode(): void {
  const nextMode = Service.select(selectIsEditMode) ? 'translate' : 'edit';
  const focusedLineIndex = Service.select(selectFocusedLineIndex);
  Service.dispatch(setEditorMode(nextMode));
  if (Service.select(selectProjectTempo).standard !== TEMPO_STANDARD_CUSTOM) {
    const language = Service.select(
      nextMode === 'edit' ? selectProjectSourceLanguage : selectProjectTargetLanguage
    );
    if (language) Service.dispatch(setProjectTempo(applyTempoStandard(language)));
  }
  if (focusedLineIndex !== null) {
    refocusLineAfterRender(focusedLineIndex, nextMode === 'edit' ? 'source' : 'output');
  }
}

/** Saves the spelling typed for a character: a new name renames it in every line, an existing one
 * merges the two, several names (cut by a slash) replace it with all of them, merged with the
 * ones the pool has, an empty one removes the character from the pool and its lines. Merging and
 * removing ask first. Resolves whether anything changed; the name stays as it was when the answer
 * is no. */
export async function saveCharacterName(from: string, to: string): Promise<boolean> {
  const pool = Service.select(selectCharacterPool);
  const character = pool.find((entry) => entry.name === from);
  if (!character || isBulkTranslationRunning()) return false;
  // A slash cuts the name into several characters: each line with this one gets all of them
  const parts = splitCharacterName(to);
  if (parts.length > 1) {
    Service.dispatch(splitCharacter({ from, into: parts }));
    return true;
  }
  const name = parts[0] ?? '';
  if (name === from) return false;
  if (!name) {
    const lineCount = lines().filter((line) =>
      parseCharacterList(line.character).includes(from)
    ).length;
    if (!(await confirmRemoveCharacter(from, character.color, lineCount))) return false;
    Service.dispatch(removeCharacter(from));
    return true;
  }
  const target = pool.find((entry) => entry.name === name);
  if (target && !(await confirmMergeCharacters(from, name, target.color))) return false;
  Service.dispatch(renameCharacter({ from, to: name }));
  return true;
}

// ── Find & Replace ───────────────────────────────────────────────────────────

// Find & Replace lists the lines it finds in place of every line: the same table, rows, input
// registry and focus as the editor, so its rows are focused and navigated by goToLine and
// navigateLine (which walk the listed lines). What's its own is the search and the header inputs.
// Lines are edited through the editor's reducers, so every change lands in the same undo history.

/** The columns searched and replaced in: the ones the current mode shows (edit mode hides the
 * output column). */
function getSearchColumns(): TSearchColumn[] {
  return Service.select(selectIsEditMode) ? ['source'] : ['source', 'output'];
}

const columnText = (line: TSubtitleLine, column: TSearchColumn): string =>
  (column === 'source' ? line.input : line.output) ?? '';

// Every line with the query in a searched column, or every line for an empty query
function findResultLineNos(query: string): number[] {
  const columns = getSearchColumns();
  return lines()
    .filter(
      (line) =>
        !query || columns.some((column) => findMatches(columnText(line, column), query).length)
    )
    .map((line) => line.line_no);
}

type THeaderInput = 'query' | 'replacement';

const headerInputs: Record<THeaderInput, HTMLInputElement | null> = {
  query: null,
  replacement: null,
};
// Opening asks for an input that mounts with the header: focused once it registers
let pendingHeaderFocus: THeaderInput | null = null;

export function registerSearchHeaderInput(kind: THeaderInput, el: HTMLInputElement | null): void {
  headerInputs[kind] = el;
  if (el && pendingHeaderFocus === kind) {
    pendingHeaderFocus = null;
    el.focus();
  }
}

export function focusSearchHeaderInput(kind: THeaderInput): void {
  const el = headerInputs[kind];
  if (!el) {
    pendingHeaderFocus = kind;
    return;
  }
  // Still disabled from before the query that enables it renders (the replacement field, while
  // ctrl+r puts the selected text in the empty query): a disabled input refuses focus, so it waits
  // a frame for that render
  if (el.disabled) {
    requestAnimationFrame(() => {
      if (!el.disabled) focusSearchHeaderInput(kind);
    });
    return;
  }
  pendingHeaderFocus = null;
  el.focus();
  el.select();
}

// The text selected in the page (a line's text, typically), as a query: null when nothing is
// selected, it's only whitespace, or it spans lines -- the query field holds a single line
function getSelectedQuery(): string | null {
  const text = window.getSelection()?.toString() ?? '';
  if (!text.trim() || text.includes('\n')) return null;
  return text;
}

/** Opens Find & Replace searching for the selected text if there is any (every line is listed
 * otherwise), with focus in the query input -- or, for `replace: true` (ctrl+r) with text selected
 * or a query already typed, in the replacement input. While already open it does the same, keeping the query and results unless a
 * selection replaces them. */
export function openSearch({ replace }: { replace: boolean }): void {
  // Read before anything moves focus, which would drop the selection
  const selectedQuery = getSelectedQuery();
  const wasOpen = Service.select(selectIsSearchOpen);
  Service.dispatch(searchOpened({ lineNos: wasOpen ? [] : findResultLineNos('') }));
  if (selectedQuery !== null) setSearchQuery(selectedQuery);
  if (!wasOpen) media.pause();
  // Ctrl+R goes to the replacement once there's something to replace: selected text, or a query
  // already typed. Without either there's nothing to find yet, so it's the query field, as Ctrl+F
  const hasQuery = Boolean(selectedQuery ?? Service.select(selectSearchQuery));
  focusSearchHeaderInput(replace && hasQuery ? 'replacement' : 'query');
}

/** Closes Find & Replace and resets it, the table listing every line again. `restoreFocus` puts
 * focus back on the focused line (the result the user was on, scrolled to, with the video seeked
 * there) -- not wanted when it closes because the user clicked elsewhere, which already moved
 * focus where they wanted it. */
export function closeSearch({ restoreFocus = false }: { restoreFocus?: boolean } = {}): void {
  if (!Service.select(selectIsSearchOpen)) return;
  pendingHeaderFocus = null;
  // Where the focused line sits on screen among the results, so it can stay right there once the
  // table lists every line again
  const anchor = restoreFocus ? getFocusedLineScreenTop() : null;
  Service.dispatch(searchClosed());
  if (!restoreFocus) return;
  // The table lists every line again from the next render: the line's row may only mount then
  requestAnimationFrame(() => {
    // The table has just been put back where it was before the search: the line is scrolled to the
    // place it had among the results. Without that place (it wasn't listed), it's revealed instead
    // -- even when its input kept focus (Enter in a listed row)
    const isKeptInPlace = anchor !== null && keepLineAtScreenTop(anchor);
    goToLine('last', { seek: true, reveal: !isKeptInPlace });
  });
}

// The focused line's input and its top on screen, or null when it isn't rendered
function getFocusedLineScreenTop(): {
  lineIndex: number;
  column: TInputColumn;
  top: number;
} | null {
  const lineIndex = Service.select(selectFocusedLineIndex);
  if (lineIndex === null) return null;
  const column = Service.select(selectFocusedColumn) ?? modeColumn();
  const el = getLineInput(lineIndex, column);
  if (!el) return null;
  return { lineIndex, column, top: el.getBoundingClientRect().top };
}

// Scrolls the table so a line's input is back at `top` on screen; false when it isn't rendered
function keepLineAtScreenTop({
  lineIndex,
  column,
  top,
}: {
  lineIndex: number;
  column: TInputColumn;
  top: number;
}): boolean {
  const el = getLineInput(lineIndex, column);
  const container = el && getScrollParent(el);
  if (!el || !container) return false;
  container.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' });
  return true;
}

/** Runs the search: the only place the result list is rebuilt, so edits made to the listed rows
 * never add or remove rows -- only a new query does. */
export function setSearchQuery(query: string): void {
  Service.dispatch(searchQueryChanged({ query, lineNos: findResultLineNos(query) }));
}

/** Moves focus from the search field to the first result, in the column the mode edits, with the
 * video seeked there. Only with a query that found something: an empty query lists every line. */
export function focusFirstSearchResult(): void {
  if (!Service.select(selectSearchQuery)) return;
  const [lineIndex] = displayedLineIndices();
  if (lineIndex === undefined) return;
  goToLine(lineIndex, { seek: true });
}

/** Replaces one highlighted match (the range is in the line's current text) with the replacement.
 * Only while there is a replacement. */
export function replaceSearchMatch(
  lineNo: number,
  column: TSearchColumn,
  start: number,
  end: number
): void {
  if (!Service.select(selectIsReplaceMode)) return;
  const lineIndex = lines().findIndex((line) => line.line_no === lineNo);
  if (lineIndex < 0) return;
  const text = columnText(lines()[lineIndex], column);
  const replacement = Service.select(selectSearchReplacement);
  updateLineText({
    lineIndex,
    column,
    text: text.slice(0, start) + replacement + text.slice(end),
  });
}

/** Replaces every match in the listed rows -- exactly what the user sees -- as one undo step. */
export function replaceAllSearchMatches(): void {
  if (!Service.select(selectCanReplaceAll)) return;
  Service.dispatch(
    textReplacedInLines({
      lineNos: Service.select(selectSearchResultLines).map((line) => line.line_no),
      query: Service.select(selectSearchQuery),
      replacement: Service.select(selectSearchReplacement),
      columns: getSearchColumns(),
    })
  );
}
