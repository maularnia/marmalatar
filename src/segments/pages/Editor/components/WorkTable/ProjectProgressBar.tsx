import { editor } from '@src/services/project';
import { useAppSelector } from '@store/hooks';
import ProgressBar, { TProgressBarSize } from '@ui-toolkit/ProgressBar';
import { CSSVar } from '@src/theme/utils';
import styled from 'styled-components';

// Fills the table header from behind (its row isolates it, so it stays under the cells), faint
// enough to read the header over it
const Root = styled.div`
  position: absolute;
  inset: 0;
  z-index: -1;
  opacity: 0.2;
  pointer-events: none;
  /* Rounded corners clip the bar's track and fill alike */
  border-radius: ${CSSVar('size14')};
  overflow: hidden;
`;

/** How far the table's row measuring pass is (the Editor page's VirtualizedList, measureOnInit):
 * shown behind the table header while it runs, gone once every row is measured. */
export function ProjectProgressBar() {
  const measure = useAppSelector(editor.selectTableMeasure);
  if (!measure) return null;
  return (
    <Root>
      <ProgressBar value={measure.measured} total={measure.total} size={TProgressBarSize.FILL} />
    </Root>
  );
}
