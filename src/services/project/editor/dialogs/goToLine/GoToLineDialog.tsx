import type { TModalContentProps } from '@src/services/modal';
import {
  DialogBodySmall,
  DialogContent,
  DialogTitle,
  DialogTitleContent,
} from '@src/services/modal';
import { TIcon } from '@ui-toolkit/Icon/icons';
import TextInput from '@ui-toolkit/TextInput';
import { keepDigitsOnly } from '@utils/input';
import { type ChangeEvent, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';

type TGoToLineFields = { lineNo: number };

type TGoToLineDialogProps = TModalContentProps & {
  lineCount: number;
  /** The line number typed, null while it isn't one of the project's lines */
  onValueChange: (lineNo: number | null) => void;
};

export function GoToLineDialog({ lineCount, onValidChange, onValueChange }: TGoToLineDialogProps) {
  const { t } = useTranslation(['dialogs', 'errors']);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const {
    register,
    formState: { errors, isValid },
  } = useForm<TGoToLineFields>({ mode: 'onChange' });

  const onValidChangeRef = useRef(onValidChange);
  onValidChangeRef.current = onValidChange;
  useEffect(() => {
    onValidChangeRef.current?.(isValid);
  }, [isValid]);

  // The dialog's FocusTrap focuses its dismiss button as it mounts: the input takes focus on the
  // next frame, once the trap is done
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const rangeMessage = t('errors:goToLine.range', { count: lineCount });
  const { ref, onChange, ...registered } = register('lineNo', {
    required: t('errors:goToLine.required'),
    valueAsNumber: true,
    min: { value: 1, message: rangeMessage },
    max: { value: lineCount, message: rangeMessage },
  });

  return (
    <DialogBodySmall>
      <DialogTitle>
        <DialogTitleContent>{t('dialogs:goToLine.title')}</DialogTitleContent>
      </DialogTitle>
      <DialogContent>
        <TextInput
          icon={TIcon.TARGET}
          inputMode="numeric"
          errors={errors.lineNo ? [errors.lineNo.message] : []}
          {...registered}
          ref={(el: HTMLInputElement | null) => {
            ref(el);
            inputRef.current = el;
          }}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            // Digits only, dropped before the form reads the value
            keepDigitsOnly(e.currentTarget);
            const lineNo = parseInt(e.currentTarget.value, 10);
            onValueChange(lineNo >= 1 && lineNo <= lineCount ? lineNo : null);
            return onChange(e);
          }}
        >
          {t('dialogs:goToLine.inputLabel')}
        </TextInput>
      </DialogContent>
    </DialogBodySmall>
  );
}
