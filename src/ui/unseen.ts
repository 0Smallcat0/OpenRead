/**
 * What on a page a reader cannot see, or is still writing.
 *
 * Both are things that must not leave the browser: a draft is the writer's own,
 * and hidden text is something nobody asked to have read. Judged on computed
 * style rather than on attributes, because a page can override `hidden`, and
 * on style rather than geometry, because text that is merely off to the side
 * (the next slide of a carousel) is text a reader is about to read.
 */

/**
 * Where text is being written. `contenteditable` in any spelling but `false`,
 * and everything inside one: `closest()` also finds the editor around a
 * `contenteditable="false"` chip, which is still part of the draft.
 */
export const DRAFTING =
  'textarea, select, datalist, [contenteditable]:not([contenteditable="false" i]), [role="textbox"]:not([aria-readonly="true"]), [role="searchbox"], [role="combobox"]';

/** The whole document is one editor. */
export function isDraftDocument(doc: Document): boolean {
  return doc.designMode?.toLowerCase() === 'on';
}

/** Further out than any layout puts something it means to show. */
const FAR_AWAY = -5000;

export function styleOf(element: Element): CSSStyleDeclaration | undefined {
  // jsdom throws on MathML, which it gives no `style`; browsers give it one.
  if (!('style' in element)) return undefined;
  return element.ownerDocument.defaultView?.getComputedStyle(element);
}

function farAway(value: string): boolean {
  return Number.parseFloat(value) <= FAR_AWAY;
}

/** Nothing inside this element can be seen, whatever its children say. */
export function subtreeUnseen(element: Element): boolean {
  const style = styleOf(element);
  if (!style) return false;
  if (style.display === 'none') return true;
  // No box, so none of what follows applies to it.
  if (style.display === 'contents') return false;
  if (style.opacity !== '' && Number(style.opacity) === 0) return true;
  if (style.getPropertyValue('content-visibility') === 'hidden') return true;
  // Folded shut.
  if (style.maxHeight === '0px' && style.overflow === 'hidden') return true;
  if (style.position !== 'absolute' && style.position !== 'fixed') return false;
  // The usual ways of writing something for screen readers only.
  if (/^rect\((0|1)(px)?[, ]/.test(style.clip)) return true;
  if (/^inset\((50|100)%/.test(style.clipPath)) return true;
  if (style.overflow === 'hidden') {
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    if (width <= 1 && height <= 1) return true;
  }
  return farAway(style.left) || farAway(style.top);
}

/**
 * The element's own text cannot be seen, though a child's may be: a child can
 * set `visibility: visible` or a font size again.
 */
export function ownTextUnseen(element: Element): boolean {
  const style = styleOf(element);
  if (!style) return false;
  return (
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    (style.fontSize !== '' && Number.parseFloat(style.fontSize) === 0) ||
    farAway(style.textIndent)
  );
}

/** Is this element, or anything around it, hiding it? Crosses shadow roots. */
export function unseenByAncestry(element: Element): boolean {
  let at: Element | null = element;
  while (at) {
    if (subtreeUnseen(at)) return true;
    const root = at.getRootNode();
    at =
      at.parentElement ??
      (root.nodeType === 11 && 'host' in root
        ? (root as ShadowRoot).host
        : null);
  }
  return false;
}
