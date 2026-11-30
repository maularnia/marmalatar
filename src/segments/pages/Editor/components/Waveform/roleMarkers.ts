import { staticVars } from '@src/theme/static';
import { CSSVar } from '@src/theme/utils';
import type { TCharacter } from '@src/types';

// How a waveform block marks its roles: the largest style whose row fits the block, falling back
// one step at a time as the block narrows, down to none at all
export enum TRoleMarkerLevel {
  TAGS = 'tags',
  DOTS = 'dots',
  STRIPES = 'stripes',
  VERTICAL_DOTS = 'verticalDots',
  NONE = 'none',
}

type TStaticVarName = keyof typeof staticVars;

// Each static variable by the reference CSSVar makes to it, so a value written as another
// variable (`CSSVar('size2')`) can be followed to its px
const staticVarByReference = new Map<string, string | number>(
  (Object.keys(staticVars) as TStaticVarName[]).map((name) => [
    CSSVar(name),
    staticVars[name].value as string | number,
  ])
);

// A static size variable in px, following references to other variables. The fit below must use
// the same values the styles do, so a size changed in the theme changes the fit with it
function toPx(name: TStaticVarName): number {
  let value: string | number | undefined = staticVars[name].value as string | number;
  while (typeof value === 'string' && staticVarByReference.has(value)) {
    value = staticVarByReference.get(value);
  }
  return typeof value === 'number' ? value : parseFloat(value ?? '') || 0;
}

// A tag's letter is taken as this wide whatever it is: an estimate is enough to pick a level
const TAG_LETTER_WIDTH_PX = 10;
const BLOCK_BORDER_PX = 1;

const GAP_PX = toPx('waveformRoleGap');
// The markers sit this far from the block's sides and from its bottom (EntryCharacters' offsets);
// a column of vertical dots keeps the same distance from the top
const INSET_X_PX = toPx('size4');
const INSET_Y_PX = toPx('size2');
const TAG_PADDING_X_PX = toPx('tagSpacingNanoX');
const DOT_PX = toPx('waveformRoleDotSize');
const STRIPE_WIDTH_PX = toPx('waveformRoleStripeWidth');
const VERTICAL_DOT_PX = toPx('waveformRoleVerticalDotSize');
const BLOCK_HEIGHT_PX = toPx('waveformHeight');

// n markers of a size in a row (or column), with the gap between them
const run = (count: number, size: number) => count * size + (count - 1) * GAP_PX;

export function getRoleMarkerLevel(characters: TCharacter[], widthPx: number): TRoleMarkerLevel {
  const count = characters.length;
  if (count === 0) return TRoleMarkerLevel.NONE;
  const width = widthPx - 2 * BLOCK_BORDER_PX - 2 * INSET_X_PX;
  const height = BLOCK_HEIGHT_PX - 2 * BLOCK_BORDER_PX - 2 * INSET_Y_PX;

  if (run(count, TAG_LETTER_WIDTH_PX + 2 * TAG_PADDING_X_PX) <= width) return TRoleMarkerLevel.TAGS;
  if (run(count, DOT_PX) <= width) return TRoleMarkerLevel.DOTS;
  if (run(count, STRIPE_WIDTH_PX) <= width) return TRoleMarkerLevel.STRIPES;
  // One column whatever the count: it has to fit the block's height instead
  if (VERTICAL_DOT_PX <= width && run(count, VERTICAL_DOT_PX) <= height) {
    return TRoleMarkerLevel.VERTICAL_DOTS;
  }
  return TRoleMarkerLevel.NONE;
}
