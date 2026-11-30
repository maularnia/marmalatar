import { editor } from '@src/services/project';
import { CSSVar } from '@src/theme/utils';
import { useAppSelector } from '@store/hooks';
import { LogoLoader } from '@ui-toolkit/LogoLoader';
import P from '@ui-toolkit/P';
import ProgressBar, { TProgressBarSize } from '@ui-toolkit/ProgressBar';
import { type RefObject, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components';

// Fixed to the scroll container's box on screen: the table scrolls inside it and is far taller.
// Under the floating video block (z-index 3), which stays in sight (its playback off while locked);
// over the rows, which it keeps out of reach until the table is ready. No background of its own:
// the table blurs itself meanwhile (the Editor page's LockableTable)
const Root = styled.div`
  position: fixed;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: ${CSSVar('size10')};
`;

// A pass that ends sooner than this (a small project) never shows the overlay: it would only flash
const SHOW_DELAY_MS = 300;

const ProgressContainer = styled.div`
  width: min(240px, 60%);
`;

type TBox = { top: number; left: number; width: number; height: number };

/** Covers the table, with the pass's progress, while its measuring pass after a project opens
 * locks the editor (`editor.selectTableMeasure`). */
export function BuildingTableOverlay({
  scrollContainerRef,
}: {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const isBuildingTable = useAppSelector(editor.selectIsTableLocked);
  const [isShown, setIsShown] = useState(false);
  useEffect(() => {
    if (!isBuildingTable) return;
    const timeout = setTimeout(() => setIsShown(true), SHOW_DELAY_MS);
    return () => {
      clearTimeout(timeout);
      setIsShown(false);
    };
  }, [isBuildingTable]);
  if (!isBuildingTable || !isShown) return null;
  return <BuildingTableMessage scrollContainerRef={scrollContainerRef} />;
}

function BuildingTableMessage({
  scrollContainerRef,
}: {
  scrollContainerRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation('editor');
  const measure = useAppSelector(editor.selectTableMeasure);
  const [box, setBox] = useState<TBox>();
  // Kept in step with the container's size and place: a resize mid-wait rebuilds the table too
  useEffect(() => {
    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;
    const update = () => {
      const { top, left, width, height } = scrollContainer.getBoundingClientRect();
      setBox({ top, left, width, height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scrollContainer);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [scrollContainerRef]);
  if (!box) return null;
  return (
    <Root style={box}>
      <LogoLoader size={48} />
      <P>{t('buildingTable')}</P>
      {measure && (
        <ProgressContainer>
          <ProgressBar
            value={measure.measured}
            total={measure.total}
            size={TProgressBarSize.SMALL}
          />
        </ProgressContainer>
      )}
    </Root>
  );
}
