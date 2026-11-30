import { createListenerMiddleware } from '@reduxjs/toolkit';
import { Service } from '@src/services/Service';
import type { RootState } from '@store/root';
import { writeProjectEditorState } from './actions';
import { getCaretPosition, isRestoringPosition, onCaretMove } from './editor/actions';
import { selectFocusedColumn, selectFocusedLineIndex, selectLines } from './editor/slice';
import { selectProjectId } from './slice';

// The open project's last editing position on this device -- focused line, column and caret --
// saved to its state in the main process (ProjectState's `position`) as it changes, so it survives
// a quit or a crash. Opening the project goes back there (goToLine('restore')). store.ts adds the
// middleware.

export const projectPositionMemoryMiddleware = createListenerMiddleware();

// How often a moving caret is saved at most (a focus change is saved at once)
const CARET_SAVE_DELAY_MS = 1000;

function savePosition(): void {
  const projectId = Service.select(selectProjectId);
  const lineIndex = Service.select(selectFocusedLineIndex);
  const column = Service.select(selectFocusedColumn);
  // Focus that left the inputs keeps the last position; the open's own focus moves don't count
  if (!projectId || lineIndex === null || column === null || isRestoringPosition()) return;
  const line = Service.select(selectLines)[lineIndex];
  if (!line) return;
  // A convenience: a failed write is dropped, the next change writes again
  void writeProjectEditorState(projectId, {
    position: { lineIndex, lineNo: line.line_no, column, caretOffset: getCaretPosition() },
  }).catch(() => {});
}

projectPositionMemoryMiddleware.startListening({
  predicate: (_action, currentState, previousState) => {
    const next = currentState as RootState;
    const prev = previousState as RootState;
    return (
      next.editor.focusedLineIndex !== prev.editor.focusedLineIndex ||
      next.editor.focusedColumn !== prev.editor.focusedColumn
    );
  },
  effect: () => savePosition(),
});

// The caret moving inside the focused input: saved at most every CARET_SAVE_DELAY_MS, the latest
// position
let caretSaveTimeout: ReturnType<typeof setTimeout> | null = null;
onCaretMove(() => {
  if (caretSaveTimeout !== null) return;
  caretSaveTimeout = setTimeout(() => {
    caretSaveTimeout = null;
    savePosition();
  }, CARET_SAVE_DELAY_MS);
});
