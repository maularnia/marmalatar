import { editor } from '@src/services/project';
import Tag, { TTagSize, TTagVariant } from '@ui-toolkit/Tag';
import { TooltipSimple } from '@ui-toolkit/Tooltip';
import { ThemeColors } from '@src/theme/utils';
import { useAppSelectors } from '@store/hooks';
import { findMatches, type TTextRange } from '@utils/findMatches';
import { type ComponentProps, type KeyboardEvent, useMemo } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { TLineRowState } from '../../hooks/useLineFingerprint';
import type EditorTableLine from '../WorkTable/WorkTableLine/EditorTableLine';

type TSearchRowProps = Pick<
  ComponentProps<typeof EditorTableLine>,
  | 'allowSpellcheck'
  | 'checkTempo'
  | 'isCharacterDisabled'
  | 'sourceMarks'
  | 'outputMarks'
  | 'markTooltip'
  | 'onMarkKeyDown'
  | 'onKeyDown'
>;

// The key in the highlights' "Press Enter to replace" tooltip, as the tooltips' keystroke hints
// show keys (TooltipKeystrokeHint)
const enterKeyTag = (
  <Tag variant={TTagVariant.SECONDARY} color={ThemeColors.TEXT} size={TTagSize.NANO} />
);

const NO_MARKS: TTextRange[] = [];

const isPlainEnter = (event: KeyboardEvent) =>
  event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey;

/** What the table's rows add while Find & Replace is open: no spellcheck, tempo check or character
 * edits, the query's highlights, and Enter: in replace mode it replaces the highlight the caret
 * is in, otherwise it leaves the search on the row's line, wherever the caret is. `fingerprint` is what that
 * adds to the rows' render cache key (empty while closed); `getRowProps` is undefined while
 * closed. */
export function useSearchRowProps(): {
  fingerprint: string;
  getRowProps: ((row: TLineRowState) => TSearchRowProps) | undefined;
} {
  const { t } = useTranslation('editor');
  const [isOpen, query, isReplaceMode, isEditMode] = useAppSelectors(
    editor.selectIsSearchOpen,
    editor.selectSearchQuery,
    editor.selectIsReplaceMode,
    editor.selectIsEditMode
  );

  return useMemo(() => {
    if (!isOpen) return { fingerprint: '', getRowProps: undefined };
    // Edit mode searches the source only (its table has no output column)
    const searchesOutput = !isEditMode;
    return {
      fingerprint: ['search', query, isReplaceMode ? 1 : 0].join('::'),
      getRowProps: (row) => ({
        allowSpellcheck: false,
        checkTempo: false,
        isCharacterDisabled: true,
        // Highlights follow the row's current text, so they move with the user's edits while the
        // list itself stays as the query found it
        sourceMarks: query ? findMatches(row.sourceText, query) : NO_MARKS,
        outputMarks: query && searchesOutput ? findMatches(row.translatedText, query) : NO_MARKS,
        // Says what Enter does on the highlight the caret is in. The replacement is read when it's
        // shown: rows are cached across replacement edits (it only changes while focus is in its
        // field anyway)
        markTooltip: () => (
          <TooltipSimple>
            {isReplaceMode ? (
              <Trans
                t={t}
                i18nKey="findReplace.enterToReplace"
                values={{ text: editor.get.searchReplacement() }}
                components={{ key: enterKeyTag, text: <strong /> }}
              />
            ) : (
              <Trans
                t={t}
                i18nKey="findReplace.enterToGoToLine"
                components={{ key: enterKeyTag }}
              />
            )}
          </TooltipSimple>
        ),
        // Replace mode: Enter with the caret in a highlight replaces that match (elsewhere it stays
        // a line break)
        onMarkKeyDown: isReplaceMode
          ? (column, event, mark) => {
              if (!isPlainEnter(event)) return;
              event.preventDefault();
              editor.replaceSearchMatch(row.lineNo, column, mark.start, mark.end);
            }
          : undefined,
        // Search mode: Enter anywhere in the text never edits it, it leaves the search for the
        // table on this line (the row's input already has focus, so the caret stays where it is)
        onKeyDown: isReplaceMode
          ? undefined
          : (_column, event) => {
              if (!isPlainEnter(event)) return;
              event.preventDefault();
              editor.closeSearch({ restoreFocus: true });
            },
      }),
    };
  }, [isOpen, query, isReplaceMode, isEditMode, t]);
}
