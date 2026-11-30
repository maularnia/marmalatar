import { modal } from '@src/services/modal';
import i18n from '@src/i18n';
import { GoToLineDialog } from './GoToLineDialog';

const t = i18n.getFixedT(null, 'dialogs');

/** Asks for a line number, from 1 to `lineCount`. Resolves it on confirm, `null` on dismiss. */
export const askForLineNumber = async (lineCount: number): Promise<number | null> => {
  let lineNo: number | null = null;
  const confirmed = await modal.confirm(
    GoToLineDialog,
    { lineCount, onValueChange: (next) => (lineNo = next) },
    {
      confirmButton: { children: t('goToLine.confirmButton') },
      dismissButton: { children: t('shared.cancel') },
      validate: () => lineNo !== null,
    }
  );
  return confirmed ? lineNo : null;
};
