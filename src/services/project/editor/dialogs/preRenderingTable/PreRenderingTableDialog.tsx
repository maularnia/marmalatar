import { DialogBodySmall } from '@src/services/modal';
import { CSSVar } from '@src/theme/utils';
import { useAppSelector } from '@store/hooks';
import { LogoLoader } from '@ui-toolkit/LogoLoader';
import P, { TPVariant } from '@ui-toolkit/P';
import ProgressBar, { TProgressBarSize } from '@ui-toolkit/ProgressBar';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';
import { selectTableMeasure } from '../../slice';

// Fixed width, as the loader window's: the progress mustn't resize it
const Root = styled(DialogBodySmall)`
  width: 320px;
  align-items: center;
  gap: ${CSSVar('windowSpacingInnerY')};
  padding: ${CSSVar('windowSpacingY')} ${CSSVar('windowSpacingX')};
`;

const Progress = styled.div`
  width: 100%;
`;

/** The info window over the table while it's pre-rendered (editor.preRenderTable), with its
 * progress */
export function PreRenderingTableDialog() {
  const { t } = useTranslation('editor');
  // The slice's own selector: this window is the editor service's, opened from its actions
  const measure = useAppSelector(selectTableMeasure);
  return (
    <Root>
      <LogoLoader size={48} />
      <P variant={TPVariant.TERTIARY}>{t('buildingTable')}</P>
      <Progress>
        <ProgressBar
          value={measure.measured}
          total={Math.max(measure.total, 1)}
          size={TProgressBarSize.SMALL}
        />
      </Progress>
    </Root>
  );
}
