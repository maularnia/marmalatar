import { modal } from '@src/services/modal';
import { editor } from '@src/services/project';
import { CSSVar } from '@src/theme/utils';
import { TButtonVariant } from '@src/toolkit/Button/types';
import { useAppSelectors } from '@store/hooks';
import Button from '@ui-toolkit/Button/Button';
import { TIcon } from '@ui-toolkit/Icon/icons';
import TextInput from '@ui-toolkit/TextInput';
import Tooltip, { TooltipComplex, TooltipKeystrokeHint } from '@ui-toolkit/Tooltip';
import { type KeyboardEvent as ReactKeyboardEvent, type RefObject, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

// The search and replace fields, at the top of the table's floating block (FloatingVideoBlock)
// while Find & Replace is open, above its read-only table header
const Header = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${CSSVar('size10')};
  padding: ${CSSVar('size4')} ${CSSVar('size6')} ${CSSVar('size4')};
`;

const QueryField = styled.div`
  flex: 1 1 200px;
  display: flex;
  min-width: 0;

  > * {
    flex: 1 1 auto;
  }
`;

type TSearchHeaderProps = {
  /** The table area: a press inside it never closes Find & Replace */
  areaRef: RefObject<HTMLElement | null>;
};

/** Mounted only while Find & Replace is open: its fields, and the listeners that close it. */
// Enter or Down in either field goes to the results, starting at the first one (nothing without
// any)
function goToResultsOnKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
  if (event.key !== 'Enter' && event.key !== 'ArrowDown') return;
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  editor.focusFirstSearchResult();
}

export function SearchHeader({ areaRef }: TSearchHeaderProps) {
  const { t } = useTranslation('editor');
  const [query, replacement, canReplaceAll] = useAppSelectors(
    editor.selectSearchQuery,
    editor.selectSearchReplacement,
    editor.selectCanReplaceAll
  );

  // Esc closes it whatever has focus; in replace mode Ctrl+Enter replaces every match (it plays or
  // pauses the video otherwise). In the capture phase on window, ahead of every other listener (an
  // input, the character selector or a zone that would otherwise take the key -- the editor's own
  // Ctrl+Enter included)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        editor.closeSearch({ restoreFocus: true });
        return;
      }
      const isCtrlEnter =
        event.key === 'Enter' && event.ctrlKey && !event.shiftKey && !event.altKey;
      if (!isCtrlEnter || !editor.get.isReplaceMode()) return;
      event.preventDefault();
      event.stopPropagation();
      if (editor.get.canReplaceAll()) editor.replaceAllSearchMatches();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  // A press anywhere outside the table area closes it, leaving focus wherever that press put it. A
  // dialog window on top is not "outside": it belongs to something running here.
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const area = areaRef.current;
      if (!area) return;
      // Inside by the event's path, taken when it was dispatched (so it still counts if the target
      // is gone from the DOM by now), or by where the press landed: a press on the area itself is
      // never "outside", whatever element the browser hit-tested it to
      if (event.composedPath().includes(area)) return;
      const rect = area.getBoundingClientRect();
      if (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      )
        return;
      // The editor controls' Find & Replace buttons act on it themselves
      if ((event.target as Element).closest?.('[data-search-control]')) return;
      if (modal.get.isOpen()) return;
      editor.closeSearch();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [areaRef]);

  return (
    <Header>
      <QueryField>
        <TextInput
          ref={(el: HTMLInputElement | null) => editor.registerSearchHeaderInput('query', el)}
          aria-label={t('findReplace.searchLabel')}
          placeholder={t('findReplace.searchLabel')}
          value={query}
          onChange={(event) => editor.setSearchQuery(event.currentTarget.value)}
          onKeyDown={goToResultsOnKeyDown}
        />
      </QueryField>
      <QueryField>
        <TextInput
          ref={(el: HTMLInputElement | null) => editor.registerSearchHeaderInput('replacement', el)}
          aria-label={t('findReplace.replaceLabel')}
          placeholder={t('findReplace.replaceLabel')}
          value={replacement}
          // Nothing to replace until there's something to find
          disabled={!query}
          onChange={(event) => editor.setSearchReplacement(event.currentTarget.value)}
          onKeyDown={goToResultsOnKeyDown}
        />
      </QueryField>
      <Tooltip
        label={
          <TooltipComplex title={t('findReplace.replaceAll')}>
            <TooltipKeystrokeHint keys={['Ctrl', 'Enter']} />
          </TooltipComplex>
        }
      >
        <Button
          icon={TIcon.REPLACE_ALL}
          variant={TButtonVariant.TRANSPARENT}
          aria-label={t('findReplace.replaceAll')}
          disabled={!canReplaceAll}
          onClick={() => editor.replaceAllSearchMatches()}
        />
      </Tooltip>
      <Tooltip
        label={
          <TooltipComplex title={t('findReplace.close')}>
            <TooltipKeystrokeHint keys={['Esc']} />
          </TooltipComplex>
        }
      >
        <Button
          icon={TIcon.CROSS}
          variant={TButtonVariant.TRANSPARENT}
          aria-label={t('findReplace.close')}
          // Focus goes back to the line the user was on, as with Esc
          onClick={() => editor.closeSearch({ restoreFocus: true })}
        />
      </Tooltip>
    </Header>
  );
}
