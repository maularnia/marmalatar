export function focusContentEditableToEnd(el: HTMLElement): void {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

export function selectAllContentEditable(el: HTMLElement): void {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}

export function isEditableElement(el: Element | null): boolean {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

type TLineRect = { top: number; bottom: number; left: number; right: number };

// Visual lines of an editable, top to bottom, from what's actually drawn: each text node's line
// fragments, and each <br> (an empty line has no text, only its break). Never the boxes of the
// elements wrapping the text (highlight and spellcheck spans, line divs): a block's box spans every
// line it holds, and taking one of those for a line put a caret several lines into the text "on
// the edge". Fragments on the same line (a highlighted word next to plain text) are merged.
function getLineRects(el: HTMLElement): TLineRect[] {
  const fragments: DOMRect[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR'
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP,
  });
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      range.selectNodeContents(node);
      fragments.push(...Array.from(range.getClientRects()));
    } else {
      fragments.push(...Array.from((node as Element).getClientRects()));
    }
  }
  const lines: TLineRect[] = [];
  fragments
    .filter((rect) => rect.height > 0)
    .sort((a, b) => a.top - b.top)
    .forEach((rect) => {
      const middle = rect.top + rect.height / 2;
      const line = lines.find((candidate) => middle >= candidate.top && middle <= candidate.bottom);
      if (line) {
        line.top = Math.min(line.top, rect.top);
        line.bottom = Math.max(line.bottom, rect.bottom);
        line.left = Math.min(line.left, rect.left);
        line.right = Math.max(line.right, rect.right);
      } else {
        lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
      }
    });
  return lines;
}

function getCollapsedSelectionRange(el: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  return el.contains(range.startContainer) ? range : null;
}

/** The caret's x in viewport coordinates, or null when there's no caret in `el` */
export function getCaretX(el: HTMLElement): number | null {
  const range = getCollapsedSelectionRange(el);
  if (!range) return null;
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return rect.height > 0 || rect.left > 0 ? rect.left : null;
}

/** Whether the caret (collapsed, inside `el`) is on the first (`up`) or last (`down`) visual line:
 * the key would have nowhere left to go inside the text. A selection is never at an edge. */
export function isCaretOnEdgeLine(el: HTMLElement, direction: 'up' | 'down'): boolean {
  const range = getCollapsedSelectionRange(el);
  if (!range) return false;
  const lines = getLineRects(el);
  const caret = range.getClientRects()[0];
  if (!caret || caret.height === 0 || lines.length === 0) {
    // A caret on an empty line has no rect of its own: judge by its place in the text instead
    const before = document.createRange();
    before.selectNodeContents(el);
    before.setEnd(range.startContainer, range.startOffset);
    const offset = before.toString().length;
    return direction === 'up' ? offset === 0 : offset >= (el.textContent ?? '').length;
  }
  // On the edge when no line of the text lies beyond the caret in that direction
  const middle = (line: TLineRect) => (line.top + line.bottom) / 2;
  return direction === 'up'
    ? !lines.some((line) => middle(line) < caret.top)
    : !lines.some((line) => middle(line) > caret.bottom);
}

/** Puts the caret on the first or last visual line of `el`, as near `x` (viewport coordinates) as
 * the text allows -- what moving down/up into it from a line above/below does. */
export function setCaretAtX(el: HTMLElement, x: number, line: 'first' | 'last'): void {
  el.focus();
  const lines = getLineRects(el);
  const rect = line === 'first' ? lines[0] : lines[lines.length - 1];
  const position = rect
    ? document.caretPositionFromPoint(
        Math.min(Math.max(x, rect.left), rect.right),
        (rect.top + rect.bottom) / 2
      )
    : null;
  if (!position || !el.contains(position.offsetNode)) {
    focusContentEditableToEnd(el);
    return;
  }
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
