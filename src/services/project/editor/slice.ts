import { createSelector, createSlice, current, PayloadAction } from '@reduxjs/toolkit';
import { TColor, TColorCustom } from '@src/theme/definitions';
import { TCharacter, TInputColumn, TSubtitleLine } from '@src/types';
import { parseCharacterList, serializeCharacterList } from '@utils/characters';
import { cleanupEntries, TEntryCleanupOptions } from '@utils/data/entryCleanup';
import { autoFixTiming, findTimingIssues, type TSplitTiming } from '@utils/tempo';
import { replaceMatches } from '@utils/findMatches';
import type { TProjectTempo } from '@bridge/definitions/projectEntry';
import { folder } from '@src/services/folder';
import { selectProjectTempo } from '../slice';

// ─── Types ───────────────────────────────────────────────────────────────────

// The table's pre-render (editor.preRenderTable): `idle` until it's asked for (the table renders
// its rows first), `preRendering` while every row is measured -- `measured` of `total`, behind an
// info window, the editor locked -- then `preRendered`, and `ready` once the project's opening is
// over (the editor went to its line, markTableReady in its actions). The table stays blurred until then.
type TTableMeasure = {
  status: 'idle' | 'preRendering' | 'preRendered' | 'ready';
  measured: number;
  total: number;
};

type EditorSliceState = {
  // Editor UI memory (not persisted)
  focusedLineIndex: number | null;
  focusedColumn: TInputColumn | null;
  renderEpoch: number;
  textSelection: string;
  // Translation
  lines: TSubtitleLine[];
  past: TSubtitleLine[][];
  future: TSubtitleLine[][];
  totalLinesToTranslate: number;
  characterPool: TCharacter[];
  // Lines AI translation skips, by line number
  frozenLineNumbers: number[];
  // Device preferences, persisted per project (see project/autosave.ts)
  isVideoCollapsed: boolean;
  // The table's pre-render after a project opens, and its progress
  tableMeasure: TTableMeasure;
  mode: TEditorMode;
  // Find & Replace: the search shown in place of the table's lines (not persisted)
  search: TSearchState;
};

type TEditorMode = 'edit' | 'translate';

// The columns Find & Replace searches and moves between. The character column is never part of it.
export type TSearchColumn = 'source' | 'output';

// Its focus is the editor's own (focusedLineIndex/focusedColumn): while it's open the table lists
// the found lines instead of every line, through the same rows, refs and focus
type TSearchState = {
  isOpen: boolean;
  query: string;
  replacement: string;
  // The lines the last query change found, by number. Rebuilt only when the query changes, so a
  // row stays listed while the user edits it, even once it no longer matches.
  resultLineNos: number[];
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

const HISTORY_LIMIT = 5;

function pushCapped(stack: TSubtitleLine[][], lines: TSubtitleLine[]): TSubtitleLine[][] {
  const next = [...stack, lines];
  return next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

// Records the current lines as an undo step, before an edit. The edit makes whatever was undone
// unreachable, so the redo stack is always cleared.
function addToHistory(state: EditorSliceState): void {
  state.past = pushCapped(state.past, current(state.lines));
  state.future = [];
}

function shiftLines(lines: TSubtitleLine[], deltaMs: number): TSubtitleLine[] {
  return lines.map((line) => ({
    ...line,
    start_time: line.start_time + deltaMs,
    end_time: line.end_time + deltaMs,
  }));
}

function clampLineTiming(line: TSubtitleLine, startTime: number, endTime: number): TSubtitleLine {
  return { ...line, start_time: startTime, end_time: endTime };
}

const CHARACTER_POOL_COLORS = Object.values(TColorCustom) as TColor[];

function extractCharactersFromLines(lines: TSubtitleLine[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const line of lines) {
    for (const character of parseCharacterList(line.character)) {
      if (seen.has(character)) continue;
      seen.add(character);
      ordered.push(character);
    }
  }
  return ordered;
}

function assignCharacterColor(
  usedColors: Set<TCharacter['color']>,
  newCharacterIndex: number
): TCharacter['color'] {
  const freeColor = CHARACTER_POOL_COLORS.find((color) => !usedColors.has(color));
  if (freeColor) return freeColor;
  return CHARACTER_POOL_COLORS[newCharacterIndex % CHARACTER_POOL_COLORS.length];
}

function rebuildCharacterPool(existing: TCharacter[], lines: TSubtitleLine[]): TCharacter[] {
  const requiredCharacters = extractCharactersFromLines(lines);
  if (requiredCharacters.length === 0) return [];

  const existingByName = new Map(existing.map((entry) => [entry.name, entry]));
  const nextPool: TCharacter[] = [];
  const usedColors = new Set<TCharacter['color']>();
  let newCharacterIndex = 0;

  for (const character of requiredCharacters) {
    const existingCharacter = existingByName.get(character);
    if (existingCharacter) {
      nextPool.push(existingCharacter);
      usedColors.add(existingCharacter.color);
      continue;
    }
    const color = assignCharacterColor(usedColors, newCharacterIndex);
    nextPool.push({ name: character, color });
    usedColors.add(color);
    newCharacterIndex += 1;
  }
  return nextPool;
}

function mergeText(first: string, second: string): string {
  return `${first ?? ''} ${second ?? ''}`.trim().replace(/\s+/g, ' ');
}

function mergeCharacterLists(first?: string, second?: string): string {
  return serializeCharacterList(
    Array.from(new Set([...parseCharacterList(first), ...parseCharacterList(second)]))
  );
}

function renormalizeLineNumbers(lines: TSubtitleLine[]): TSubtitleLine[] {
  return lines.map((line, i) => ({ ...line, line_no: i + 1 }));
}

function splitLineTimingsInHalf(line: TSubtitleLine): {
  firstEnd: number;
  secondStart: number;
  valid: boolean;
} {
  const mid = line.start_time + Math.floor((line.end_time - line.start_time) / 2);
  const firstEnd = mid - 1;
  const secondStart = mid + 1;
  return {
    firstEnd,
    secondStart,
    valid: firstEnd - line.start_time >= 100 && line.end_time - secondStart >= 100,
  };
}

/** Where in a line's duration the razor cuts it (0..1): at the caret's share of the text it's in;
 * halfway when the caret is at either end (an empty line goes before or after) or isn't known */
export function getSplitRatio(
  line: TSubtitleLine,
  cursorOffset: number | null,
  column: 'source' | 'output'
): number {
  const refLength = column === 'source' ? (line.input?.length ?? 0) : (line.output?.length ?? 0);
  if (cursorOffset === null || refLength === 0) return 0.5;
  if (cursorOffset === 0 || cursorOffset >= refLength) return 0.5;
  return Math.max(0, Math.min(1, cursorOffset / refLength));
}

// ─── Initial state ────────────────────────────────────────────────────────────

const searchInitialState: TSearchState = {
  isOpen: false,
  query: '',
  replacement: '',
  resultLineNos: [],
};

const initialState: EditorSliceState = {
  focusedLineIndex: null,
  focusedColumn: null,
  renderEpoch: 0,
  textSelection: '',
  lines: [],
  past: [],
  future: [],
  totalLinesToTranslate: 0,
  characterPool: [],
  frozenLineNumbers: [],
  isVideoCollapsed: false,
  tableMeasure: { status: 'idle', measured: 0, total: 0 },
  mode: 'translate',
  search: searchInitialState,
};

// ─── Slice ────────────────────────────────────────────────────────────────────

const editorSlice = createSlice({
  name: 'editor',
  initialState,
  reducers: {
    // Editor UI memory
    setFocusedLineIndex(state, action: PayloadAction<number | null>) {
      const lineIndex = action.payload;
      state.focusedLineIndex =
        !lineIndex || lineIndex < 0
          ? 0
          : lineIndex > state.lines.length
            ? state.lines.length - 1
            : lineIndex;
      state.textSelection = '';
    },
    setFocusedColumn(state, action: PayloadAction<TInputColumn | null>) {
      state.focusedColumn = action.payload;
    },
    incrementRenderEpoch(state) {
      state.renderEpoch += 1;
    },
    setTextSelection(state, action: PayloadAction<string>) {
      state.textSelection = action.payload;
    },
    resetEditorMemoryState(state) {
      state.focusedLineIndex = initialState.focusedLineIndex;
      state.focusedColumn = initialState.focusedColumn;
      // Drop any stale render cache
      state.renderEpoch += 1;
      state.textSelection = initialState.textSelection;
      state.tableMeasure = initialState.tableMeasure;
    },

    // Translation
    setLines(state, action: PayloadAction<TSubtitleLine[]>) {
      state.lines = action.payload;
      state.past = [];
      state.future = [];
      state.characterPool = rebuildCharacterPool(state.characterPool, action.payload);
    },
    restoreHistory(state, action: PayloadAction<'backward' | 'forward'>) {
      if (action.payload === 'backward') {
        if (state.past.length === 0) return;
        const snapshot = current(state.past[state.past.length - 1]);
        state.future = pushCapped(state.future, current(state.lines));
        state.lines = snapshot;
        state.past = state.past.slice(0, -1);
      } else {
        if (state.future.length === 0) return;
        const snapshot = current(state.future[state.future.length - 1]);
        // Not addToHistory: redoing must keep the rest of the redo stack
        state.past = pushCapped(state.past, current(state.lines));
        state.lines = snapshot;
        state.future = state.future.slice(0, -1);
      }
      state.characterPool = rebuildCharacterPool(state.characterPool, state.lines);
      // A restored snapshot can reuse line_no keys for different content than what's currently
      // cached (e.g. a past/future state from before a split/merge renumbered lines) -- bump the
      // epoch so VirtualizedList drops its cached row heights instead of reusing stale ones.
      state.renderEpoch += 1;
    },
    addTranslatedLine(state, action: PayloadAction<TSubtitleLine & { skipHistory?: boolean }>) {
      const { skipHistory, ...line } = action.payload;
      const index = state.lines.findIndex((l) => l.line_no === line.line_no);
      if (index < 0) return;
      if (!skipHistory) {
        addToHistory(state);
      }
      state.lines[index] = {
        ...state.lines[index],
        output: line.output,
        character: line.character,
        completed: line.completed,
      };
    },
    updateTranslationCharacter(
      state,
      action: PayloadAction<{ lineIndex: number; character: string }>
    ) {
      const line = state.lines[action.payload.lineIndex];
      if (line) {
        addToHistory(state);
        line.character = action.payload.character;
        state.characterPool = rebuildCharacterPool(state.characterPool, current(state.lines));
      }
    },
    // Changes a character's spelling in every line. Its colour stays; a name another character
    // already has merges the two into that one. Undo restores the lines and the pool is rebuilt by
    // name from them, so a name renamed away comes back with a freshly assigned colour.
    renameCharacter(state, action: PayloadAction<{ from: string; to: string }>) {
      const { from } = action.payload;
      if (!state.characterPool.some((entry) => entry.name === from)) return;
      const to = action.payload.to.trim();
      if (!to || to === from) return;
      addToHistory(state);
      for (const line of state.lines) {
        const names = parseCharacterList(line.character);
        if (!names.includes(from)) continue;
        line.character = serializeCharacterList(names.map((name) => (name === from ? to : name)));
      }
      const isMerge = state.characterPool.some((entry) => entry.name === to);
      state.characterPool = isMerge
        ? state.characterPool.filter((entry) => entry.name !== from)
        : state.characterPool.map((entry) =>
            entry.name === from ? { ...entry, name: to } : entry
          );
    },
    // Replaces a character by several in every line that has it (in its place, repeats within a
    // line dropped). Names the pool already has keep their colour, new ones get a free one.
    splitCharacter(state, action: PayloadAction<{ from: string; into: string[] }>) {
      const { from, into } = action.payload;
      if (!state.characterPool.some((entry) => entry.name === from)) return;
      addToHistory(state);
      for (const line of state.lines) {
        const names = parseCharacterList(line.character);
        if (!names.includes(from)) continue;
        line.character = serializeCharacterList([
          ...new Set(names.flatMap((name) => (name === from ? into : [name]))),
        ]);
      }
      state.characterPool = rebuildCharacterPool(state.characterPool, current(state.lines));
    },
    // Drops a character from the pool and from every line that has it
    removeCharacter(state, action: PayloadAction<string>) {
      const name = action.payload;
      if (!state.characterPool.some((entry) => entry.name === name)) return;
      addToHistory(state);
      for (const line of state.lines) {
        const names = parseCharacterList(line.character);
        if (names.includes(name)) {
          line.character = serializeCharacterList(names.filter((entry) => entry !== name));
        }
      }
      state.characterPool = state.characterPool.filter((entry) => entry.name !== name);
    },
    // A line's source or translation text. Internal: editor.updateLineText also auto-marks a
    // translated line completed
    lineTextUpdated(
      state,
      action: PayloadAction<{ lineIndex: number; text: string; column: 'source' | 'output' }>
    ) {
      const { lineIndex, text, column } = action.payload;
      const line = state.lines[lineIndex];
      if (!line) return;
      addToHistory(state);
      if (column === 'source') line.input = text;
      else line.output = text;
    },
    setLineCompleted(
      state,
      action: PayloadAction<{ lineIndex: number; completed: boolean; skipHistory?: boolean }>
    ) {
      const { lineIndex, completed, skipHistory } = action.payload;
      const line = state.lines[lineIndex];
      if (line) {
        if (!skipHistory) {
          addToHistory(state);
        }
        line.completed = completed;
      }
    },
    linesMerged(state, action: PayloadAction<{ lineIndex: number; direction: 'up' | 'down' }>) {
      const { lineIndex, direction } = action.payload;
      const mergeWithPrevious = direction === 'up';
      const partnerIndex = mergeWithPrevious ? lineIndex - 1 : lineIndex + 1;
      if (partnerIndex < 0 || partnerIndex >= state.lines.length) return;

      const targetIndex = mergeWithPrevious ? partnerIndex : lineIndex;
      const removedIndex = mergeWithPrevious ? lineIndex : partnerIndex;

      const mergedLine: TSubtitleLine = {
        ...state.lines[targetIndex],
        start_time: Math.min(
          state.lines[lineIndex].start_time,
          state.lines[partnerIndex].start_time
        ),
        end_time: Math.max(state.lines[lineIndex].end_time, state.lines[partnerIndex].end_time),
        input: mergeText(state.lines[targetIndex].input, state.lines[removedIndex].input),
        output: mergeText(state.lines[targetIndex].output, state.lines[removedIndex].output),
        character: mergeCharacterLists(
          state.lines[targetIndex].character,
          state.lines[removedIndex].character
        ),
        completed: Boolean(state.lines[lineIndex].completed || state.lines[partnerIndex].completed),
      };

      const newLines = [...state.lines];
      newLines[targetIndex] = mergedLine;
      newLines.splice(removedIndex, 1);

      addToHistory(state);
      state.lines = renormalizeLineNumbers(newLines);
      state.totalLinesToTranslate = state.lines.length;
    },
    // Every line by `amount` ms. Earlier stops at zero: the first line never starts before it
    allLinesShifted(
      state,
      action: PayloadAction<{ direction: 'earlier' | 'later'; amount: number }>
    ) {
      const { direction } = action.payload;
      const requestedAmount = Math.max(0, action.payload.amount);
      if (requestedAmount === 0 || state.lines.length === 0) return;
      if (direction === 'later') {
        addToHistory(state);
        state.lines = shiftLines(state.lines, requestedAmount);
        return;
      }
      const earliestStartTime = Math.min(...state.lines.map((line) => line.start_time));
      const actualShift = Math.min(requestedAmount, Math.max(0, earliestStartTime));
      addToHistory(state);
      state.lines = shiftLines(state.lines, -actualShift);
    },
    lineRemoved(state, action: PayloadAction<number>) {
      addToHistory(state);
      const newLines = [...state.lines];
      newLines.splice(action.payload, 1);
      state.lines = renormalizeLineNumbers(newLines);
      state.totalLinesToTranslate = state.lines.length;
      state.renderEpoch += 1;
    },
    setTotalLinesToTranslate(state, action: PayloadAction<number>) {
      state.totalLinesToTranslate = action.payload;
    },
    updateLineTiming(
      state,
      action: PayloadAction<{ lineIndex: number; startTime: number; endTime: number }>
    ) {
      const line = state.lines[action.payload.lineIndex];
      if (line) {
        addToHistory(state);
        Object.assign(
          line,
          clampLineTiming(line, action.payload.startTime, action.payload.endTime)
        );
      }
    },
    clearFileData(state) {
      state.lines = initialState.lines;
      state.past = [];
      state.future = [];
      state.totalLinesToTranslate = initialState.totalLinesToTranslate;
      state.characterPool = initialState.characterPool;
      state.isVideoCollapsed = initialState.isVideoCollapsed;
      state.tableMeasure = initialState.tableMeasure;
      state.mode = initialState.mode;
    },
    lineInserted(
      state,
      action: PayloadAction<{ lineIndex: number; position: 'before' | 'after' }>
    ) {
      const { lineIndex, position } = action.payload;
      const line = state.lines[lineIndex];
      if (!line) return;
      const { firstEnd, secondStart, valid } = splitLineTimingsInHalf(line);
      if (!valid) return;
      const newLines = [...state.lines];
      if (position === 'after') {
        const newLine: TSubtitleLine = {
          line_no: 0,
          start_time: secondStart,
          end_time: line.end_time,
          input: '',
          output: '',
        };
        newLines[lineIndex] = { ...line, end_time: firstEnd };
        newLines.splice(lineIndex + 1, 0, newLine);
      } else {
        const newLine: TSubtitleLine = {
          line_no: 0,
          start_time: line.start_time,
          end_time: firstEnd,
          input: '',
          output: '',
        };
        newLines[lineIndex] = { ...line, start_time: secondStart };
        newLines.splice(lineIndex, 0, newLine);
      }
      addToHistory(state);
      state.lines = renormalizeLineNumbers(newLines);
      state.totalLinesToTranslate = state.lines.length;
      state.renderEpoch += 1;
    },
    lineSplit(
      state,
      action: PayloadAction<{
        lineIndex: number;
        cursorOffset: number | null;
        column: 'source' | 'output';
        /** Where the halves end and start, worked out (and checked) by splitLine */
        timing: TSplitTiming;
      }>
    ) {
      const { lineIndex, cursorOffset, column, timing } = action.payload;
      const line = state.lines[lineIndex];
      if (!line) return;
      const { firstEnd, secondStart } = timing;
      const ratio = getSplitRatio(line, cursorOffset, column);
      const refLength =
        column === 'source' ? (line.input?.length ?? 0) : (line.output?.length ?? 0);

      let newLines: TSubtitleLine[];

      if (cursorOffset === 0) {
        // Cursor at very beginning → insert empty line before, current line takes second half
        newLines = [...state.lines];
        newLines[lineIndex] = { ...line, start_time: secondStart };
        newLines.splice(lineIndex, 0, {
          line_no: 0,
          start_time: line.start_time,
          end_time: firstEnd,
          input: '',
          output: '',
        });
      } else if (cursorOffset !== null && refLength > 0 && cursorOffset >= refLength) {
        // Cursor at very end → insert empty line after, current line takes first half
        newLines = [...state.lines];
        newLines[lineIndex] = { ...line, end_time: firstEnd };
        newLines.splice(lineIndex + 1, 0, {
          line_no: 0,
          start_time: secondStart,
          end_time: line.end_time,
          input: '',
          output: '',
        });
      } else {
        // Normal split at cursor position
        const outputLength = line.output?.length ?? 0;
        const inputLength = line.input?.length ?? 0;
        const outputSplitAt =
          column === 'source'
            ? Math.round(outputLength * ratio)
            : (cursorOffset ?? Math.round(outputLength / 2));
        const inputSplitAt =
          column === 'source'
            ? (cursorOffset ?? Math.round(inputLength / 2))
            : Math.round(inputLength * ratio);
        newLines = [...state.lines];
        newLines[lineIndex] = {
          ...line,
          end_time: firstEnd,
          output: (line.output ?? '').substring(0, outputSplitAt).trimEnd(),
          input: (line.input ?? '').substring(0, inputSplitAt).trimEnd(),
        };
        newLines.splice(lineIndex + 1, 0, {
          ...line,
          start_time: secondStart,
          output: (line.output ?? '').substring(outputSplitAt).trimStart(),
          input: (line.input ?? '').substring(inputSplitAt).trimStart(),
        });
      }

      addToHistory(state);
      state.lines = renormalizeLineNumbers(newLines);
      state.totalLinesToTranslate = state.lines.length;
      state.renderEpoch += 1;
    },
    cleanupLines(
      state,
      action: PayloadAction<{ targetColumn: 'source' | 'output'; options: TEntryCleanupOptions }>
    ) {
      const { targetColumn, options } = action.payload;
      addToHistory(state);

      const getText = (line: TSubtitleLine): string =>
        (targetColumn === 'source' ? line.input : line.output) ?? '';
      const setText = (line: TSubtitleLine, text: string): TSubtitleLine =>
        targetColumn === 'source' ? { ...line, input: text } : { ...line, output: text };

      const cleaned = cleanupEntries(current(state.lines), options, getText, setText);
      // Cleanup's postcheck can drop whole entries (e.g. a line whose cleaned column had no
      // visible word content left) -- only in that case does VirtualizedList need its epoch
      // bumped, same criterion as every other line-count/identity-changing reducer here.
      const countChanged = cleaned.length !== state.lines.length;

      state.lines = renormalizeLineNumbers(cleaned);
      state.totalLinesToTranslate = state.lines.length;
      if (countChanged) state.renderEpoch += 1;
    },
    // Tempo lives in the project slice, so the operation passes it in. Timings change in place:
    // the line count and identities stay, so no renderEpoch bump.
    tempoAutoFixed(
      state,
      action: PayloadAction<{
        targetColumn: 'source' | 'output';
        tempo: TProjectTempo;
        extendForCps: boolean;
        breakLongLines: boolean;
        maxEndMs: number | null;
      }>
    ) {
      const { targetColumn, tempo, extendForCps, breakLongLines, maxEndMs } = action.payload;
      addToHistory(state);
      const getText = (line: TSubtitleLine): string =>
        (targetColumn === 'source' ? line.input : line.output) ?? '';
      state.lines = autoFixTiming(current(state.lines), tempo, getText, {
        extendForCps,
        maxEndMs,
        breakLongLines: breakLongLines
          ? (line, text) =>
              targetColumn === 'source' ? { ...line, input: text } : { ...line, output: text }
          : undefined,
      }).lines;
    },
    allSourceCopiedToOutput(state, action: PayloadAction<{ overrideExisting: boolean }>) {
      const { overrideExisting } = action.payload;
      addToHistory(state);
      state.lines.forEach((line) => {
        if (overrideExisting || !line.output?.trim()) {
          line.output = line.input ?? '';
        }
      });
    },
    // Find & Replace's "replace all": every occurrence of the query in the given lines' columns,
    // as one undo step. Lines are picked by number, as the search lists them.
    textReplacedInLines(
      state,
      action: PayloadAction<{
        lineNos: number[];
        query: string;
        replacement: string;
        columns: ('source' | 'output')[];
      }>
    ) {
      const { query, replacement, columns } = action.payload;
      if (!query) return;
      const lineNos = new Set(action.payload.lineNos);
      addToHistory(state);
      for (const line of state.lines) {
        if (!lineNos.has(line.line_no)) continue;
        if (columns.includes('source')) {
          line.input = replaceMatches(line.input, query, replacement);
        }
        if (columns.includes('output') && line.output) {
          line.output = replaceMatches(line.output, query, replacement);
        }
      }
    },
    // Find & Replace. No reset on a project change: that can't happen while it's open -- reaching
    // that UI is a click outside it, which closes and resets it first.
    searchOpened(state, action: PayloadAction<{ lineNos: number[] }>) {
      if (state.search.isOpen) return;
      state.search.isOpen = true;
      state.search.resultLineNos = action.payload.lineNos;
    },
    searchClosed(state) {
      state.search = searchInitialState;
    },
    searchQueryChanged(state, action: PayloadAction<{ query: string; lineNos: number[] }>) {
      state.search.query = action.payload.query;
      state.search.resultLineNos = action.payload.lineNos;
    },
    setSearchReplacement(state, action: PayloadAction<string>) {
      state.search.replacement = action.payload;
    },
    allTranslatedLinesCompleted(state) {
      addToHistory(state);
      state.lines.forEach((line) => {
        if (line.output?.trim()) line.completed = true;
      });
    },

    // Character pool
    setCharacterPool(state, action: PayloadAction<TCharacter[]>) {
      state.characterPool = action.payload;
    },

    // Device preferences
    setVideoCollapsed(state, action: PayloadAction<boolean>) {
      state.isVideoCollapsed = action.payload;
    },
    setTableMeasure(state, action: PayloadAction<TTableMeasure>) {
      state.tableMeasure = action.payload;
    },
    setEditorMode(state, action: PayloadAction<TEditorMode>) {
      state.mode = action.payload;
    },
    // Frozen lines
    setFrozenLineNumbers(state, action: PayloadAction<number[]>) {
      state.frozenLineNumbers = action.payload;
    },
    addFrozenLine(state, action: PayloadAction<number>) {
      if (!state.frozenLineNumbers.includes(action.payload)) {
        state.frozenLineNumbers.push(action.payload);
      }
    },
    removeFrozenLine(state, action: PayloadAction<number>) {
      state.frozenLineNumbers = state.frozenLineNumbers.filter((no) => no !== action.payload);
    },
  },
  extraReducers(builder) {
    // Another folder: the open project is closed, so its focus, selection and frozen lines go
    builder.addCase(folder.pathChanged, (state) => {
      state.focusedLineIndex = initialState.focusedLineIndex;
      state.focusedColumn = initialState.focusedColumn;
      state.renderEpoch += 1;
      state.textSelection = initialState.textSelection;
      state.frozenLineNumbers = [];
      state.search = searchInitialState;
    });
  },
  selectors: {
    // Editor UI memory
    selectFocusedLineIndex: (state) => state.focusedLineIndex,
    selectFocusedColumn: (state) => state.focusedColumn,
    selectRenderEpoch: (state) => state.renderEpoch,
    selectTextSelection: (state) => state.textSelection,
    // Translation
    selectLines: (state) => state.lines,
    selectCanUndo: (state) => state.past.length > 0,
    selectCanRedo: (state) => state.future.length > 0,
    // Character pool
    selectCharacterPool: (state) => state.characterPool,
    // Video UI
    selectIsVideoCollapsed: (state) => state.isVideoCollapsed,
    selectTableMeasure: (state) => state.tableMeasure,
    selectIsTableLocked: (state) => state.tableMeasure.status === 'preRendering',
    selectEditorMode: (state) => state.mode,
    selectIsEditMode: (state) => state.mode === 'edit',
    selectFrozenLineNumbers: (state) => state.frozenLineNumbers,
    // Find & Replace
    selectIsSearchOpen: (state) => state.search.isOpen,
    selectSearchQuery: (state) => state.search.query,
    selectSearchReplacement: (state) => state.search.replacement,
    selectSearchResultLineNos: (state) => state.search.resultLineNos,
    // Replace mode: on whenever there's something to replace with
    selectIsReplaceMode: (state) => state.search.replacement !== '',
    selectCanReplaceAll: (state) => state.search.replacement !== '' && state.search.query !== '',
  },
});

export const {
  // Editor UI memory
  setFocusedLineIndex,
  setFocusedColumn,
  incrementRenderEpoch,
  setTextSelection,
  resetEditorMemoryState,
  // Translation
  setLines,
  restoreHistory,
  addTranslatedLine,
  updateTranslationCharacter,
  renameCharacter,
  splitCharacter,
  removeCharacter,
  lineTextUpdated,
  setLineCompleted,
  linesMerged,
  lineInserted,
  lineSplit,
  allLinesShifted,
  lineRemoved,
  setTotalLinesToTranslate,
  clearFileData,
  updateLineTiming,
  cleanupLines,
  tempoAutoFixed,
  allSourceCopiedToOutput,
  allTranslatedLinesCompleted,
  textReplacedInLines,
  // Find & Replace
  searchOpened,
  searchClosed,
  searchQueryChanged,
  setSearchReplacement,
  // Character pool
  setCharacterPool,
  // Device preferences
  setVideoCollapsed,
  setTableMeasure,
  setEditorMode,
  // Frozen lines
  setFrozenLineNumbers,
  addFrozenLine,
  removeFrozenLine,
} = editorSlice.actions;

export const {
  selectFocusedLineIndex,
  selectFocusedColumn,
  selectRenderEpoch,
  selectTextSelection,
  selectLines,
  selectCanUndo,
  selectCanRedo,
  selectCharacterPool,
  selectIsVideoCollapsed,
  selectTableMeasure,
  selectIsTableLocked,
  selectEditorMode,
  selectIsEditMode,
  selectFrozenLineNumbers,
  selectIsSearchOpen,
  selectSearchQuery,
  selectSearchReplacement,
  selectIsReplaceMode,
  selectCanReplaceAll,
} = editorSlice.selectors;

// Find & Replace's listed lines, in project order: the found line numbers that still exist (a line
// merged or removed since, by undo for instance, drops out)
export const selectSearchResultLines = createSelector(
  [editorSlice.selectors.selectSearchResultLineNos, selectLines],
  (lineNos, lines) => {
    const found = new Set(lineNos);
    return lines.filter((line) => found.has(line.line_no));
  }
);

// The lines the table lists: Find & Replace's results while it's open, every line otherwise. Row
// navigation walks this list.
export const selectDisplayedLines = createSelector(
  [selectIsSearchOpen, selectSearchResultLines, selectLines],
  (isSearchOpen, resultLines, lines) => (isSearchOpen ? resultLines : lines)
);

const NO_TIMING_ISSUES: boolean[] = [];

// The tempo rules between lines (interval, overlap), one flag per line index. Computed once per
// change of the lines or the limits; each rendered row indexes into it, so a row re-renders only
// when its own flag flips. Reads the project slice's tempo directly: same service, no cycle.
export const selectTempoTimingIssues = createSelector(
  [selectLines, selectProjectTempo],
  (lines, tempo) => (tempo.enabled ? findTimingIssues(lines, tempo) : NO_TIMING_ISSUES)
);

// How far past the last line's end the timeline reaches without a video
const TIMELINE_TAIL_MS = 30_000;

// The media slice's part this reads, typed here rather than imported: the media service's own
// modules import the editor, so importing it back would be a cycle
type TTimelineMediaState = { media: { videoDurationMs: number | null } };

/** The length of the timeline the waveform shows: the video's, when one is loaded; otherwise the
 * last line's end plus 30 seconds (null with no lines). */
export const selectTimelineDurationMs = createSelector(
  [(state: TTimelineMediaState) => state.media.videoDurationMs, selectLines],
  (videoDurationMs, lines): number | null => {
    if (videoDurationMs != null) return videoDurationMs;
    if (lines.length === 0) return null;
    return Math.max(...lines.map((line) => line.end_time)) + TIMELINE_TAIL_MS;
  }
);

export default editorSlice.reducer;
