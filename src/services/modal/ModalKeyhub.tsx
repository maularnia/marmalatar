import {
  EventBus,
  ShortcutScope,
  ShortcutSettings,
  ShortcutStatus,
  ShortcutType,
} from 'react-keyhub';
import { PropsWithChildren, RefObject, useEffect } from 'react';

const dialogShortcuts = {
  confirm: {
    keyCombo: 'y',
    name: 'Confirm dialog',
    description: 'Accept the open confirmation dialog',
    scope: ShortcutScope.LOCAL,
    priority: 100,
    status: ShortcutStatus.ENABLED,
    type: ShortcutType.REGULAR,
  },
  confirmEnter: {
    keyCombo: 'enter',
    name: 'Confirm dialog (Enter)',
    description: 'Accept the open dialog',
    scope: ShortcutScope.LOCAL,
    priority: 100,
    status: ShortcutStatus.ENABLED,
    type: ShortcutType.REGULAR,
  },
  dismiss: {
    keyCombo: 'n',
    name: 'Dismiss dialog',
    description: 'Reject or close the open confirmation dialog',
    scope: ShortcutScope.LOCAL,
    priority: 100,
    status: ShortcutStatus.ENABLED,
    type: ShortcutType.REGULAR,
  },
  dismissEscape: {
    keyCombo: 'esc',
    name: 'Dismiss dialog (Escape)',
    description: 'Reject or close the open confirmation dialog',
    scope: ShortcutScope.LOCAL,
    priority: 100,
    status: ShortcutStatus.ENABLED,
    type: ShortcutType.REGULAR,
  },
} satisfies ShortcutSettings;

const isEditableElement = (el: Element | null): boolean =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLElement && el.isContentEditable);

// Input types that hold text: Enter has no meaning of its own there, so it confirms the dialog
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'radio',
  'range',
  'reset',
  'submit',
]);

// Where Enter confirms the dialog. Not in a textarea or a contentEditable, where it breaks the line,
// nor on the content's own controls (a select's options, a toggle, a button of the form), which
// act on it themselves. Everywhere else -- a text input, the dialog's own buttons (the dismiss
// button has focus when it opens), the dialog itself -- it confirms.
const isEnterConfirming = (el: Element | null): boolean => {
  if (el instanceof HTMLTextAreaElement) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return false;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
  return !el?.closest('[data-modal-content]');
};

type TModalKeyhubProps = PropsWithChildren<{
  dialogRef: RefObject<HTMLElement | null>;
  onConfirm?: () => void;
  onDismiss?: () => void;
  isValid?: boolean;
}>;

// Tab-trapping is handled by <FocusTrap> (see Modals.tsx), which has
// escapeDeactivates: false -- Escape-to-dismiss is owned here instead, alongside the dialog's own
// y/n hotkeys, scoped to the dialog element the same way.
export function ModalKeyhub({
  children,
  dialogRef,
  onConfirm,
  onDismiss,
  isValid,
}: TModalKeyhubProps) {
  useEffect(() => {
    const dialogElement = dialogRef.current;
    if (!dialogElement) return;

    const eventBus = new EventBus(dialogShortcuts, {
      target: dialogElement,
      ignoreInputFields: false,
    });
    eventBus.on('confirm', () => {
      if (!isEditableElement(document.activeElement) && isValid !== false) onConfirm?.();
    });
    eventBus.on('confirmEnter', (event: KeyboardEvent) => {
      if (!isEnterConfirming(document.activeElement)) return;
      // Instead of what Enter would do: press the focused button, which may be the dismiss one
      event.preventDefault();
      if (isValid !== false) onConfirm?.();
    });
    eventBus.on('dismiss', () => {
      if (!isEditableElement(document.activeElement)) onDismiss?.();
    });
    // Escape closes the dialog even while a text field inside it has focus -- unlike 'n', it isn't
    // a printable character, so there's no risk of it clashing with the user typing.
    eventBus.on('dismissEscape', () => {
      onDismiss?.();
    });

    return () => eventBus.destroy();
  }, [dialogRef, onConfirm, onDismiss, isValid]);

  return <>{children}</>;
}
