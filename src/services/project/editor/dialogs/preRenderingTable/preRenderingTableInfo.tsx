import { modal } from '@src/services/modal';
import { PreRenderingTableDialog } from './PreRenderingTableDialog';

// Appears only once the pre-render has run this long: a small project's never flashes it
const SHOW_DELAY_MS = 300;

/** Shows the pre-render's info window while `preRendered` runs; resolves with it */
export const showTablePreRender = (preRendered: Promise<void>): Promise<void> =>
  modal.showInfo(PreRenderingTableDialog, {}, preRendered, { delay: SHOW_DELAY_MS });
