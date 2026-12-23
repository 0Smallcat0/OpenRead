/**
 * Choosing what on a page is worth translating.
 *
 * Whole-page translation lives or dies on this decision. Translate too little
 * and the page stays foreign; translate too much and a local model spends
 * minutes on navigation chrome, code samples, and the same string in three
 * nested wrappers. Every rule below exists because of a specific way the naive
 * version — "send every element with text" — goes wrong.
 *
 * DOM-dependent by nature, so it lives in `ui/` rather than the framework-free
 * `core/`. It touches no Chrome API and no network, so jsdom is enough to
 * drive all of it.
 */
import {
  MAX_TOKENS,
  takenIndices,
  tokenFor,
  type ProtectedText,
} from '../core/glossary';
import {
  DRAFTING,
  isDraftDocument,
  ownTextUnseen,
  styleOf,
  subtreeUnseen,
  unseenByAncestry,
} from './unseen';

/**
 * Leaf-level containers of prose. Deliberately not `div` or `span`: those
 * appear at every depth, and including them means translating a paragraph and
 * each of its three ancestors as well.
 */
export const BLOCK_SELECTOR =
  'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, td, th, summary';

/**
 * Never translate inside these. `code`/`pre`/`kbd`/`samp` because a model
 * asked to translate a code sample will cheerfully translate the identifiers;
 * the form controls because their text is user data; `[translate="no"]` and
 * `.notranslate` because the page has explicitly asked, and honouring that is
 * the difference between a tool and a nuisance. `rt` because it is how the
 * word before it is pronounced: read as text, `東京` with its ruby becomes
 * `東京とうきょう`, and the translator is handed every such word twice.
 */
const NOT_TEXT = `script, style, noscript, code, pre, kbd, samp, svg, math, option, rt, rp, ${DRAFTING}`;
const SKIP_WITHIN = `${NOT_TEXT}, [translate="no"], .notranslate`;

/**
 * Navigational chrome. Not "probably not worth translating" — actively wrong
 * to translate: a real browser run on the Wikipedia article for Ollama picked
 * up **325** blocks, of which 277 were the sidebar, the table of contents, and
 * the account links across the top. Because the DOM puts all of that before
 * the article, a queue in document order translated "Create account" and
 * "View history" while the reader waited on paragraph one.
 */
const NAVIGATION =
  'nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [role="search"], .toc, #toc, .navbox, .sidebar';

/**
 * Chrome at the edge of a page, content inside an article.
 *
 * `<header>` around a whole page holds the menu; inside an `<article>` it holds
 * the headline and the standfirst, which are the two sentences a reader most
 * wants. `<aside>` is the same: a rail of links beside the page, a note or a
 * warning within the text of it.
 */
const SIDEBAR = 'aside, [role="complementary"]';
const EDGE_OR_CONTENT: [selector: string, within: string][] = [
  ['header', 'article, main, [role="main"]'],
  [SIDEBAR, 'article, main, [role="main"]'],
];

function isNavigation(element: Element): boolean {
  if (element.matches(NAVIGATION)) return true;
  return EDGE_OR_CONTENT.some(
    ([selector, within]) =>
      element.matches(selector) && !element.parentElement?.closest(within),
  );
}

function isWithinNavigation(element: Element | null): boolean {
  for (let at = element; at; at = at.parentElement) {
    if (isNavigation(at)) return true;
  }
  return false;
}

/**
 * A page that says no as a whole and yes to its content.
 *
 * Mastodon marks the entire app `notranslate`, so that translators keep off
 * its buttons, and every post `translate`. Reading only the outer mark, a
 * timeline of posts was "Nothing to translate on this page".
 */
const DECLINED = '[translate="no"], .notranslate';
const INVITED = '[translate="yes"], .translate';

/** Labels on controls. A second line in a button breaks the button. */
const CONTROLS =
  'button, label, input, [role="button"], [role="tab"], [role="menu"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], [role="tooltip"], [role="listbox"]';

/**
 * A card a reader can click is written `<a role="button">` with a headline and
 * a paragraph in it. That is text to read, whatever it does when pressed.
 */
function isControl(element: Element): boolean {
  if (!element.matches(CONTROLS)) return false;
  if (element.matches('button, label, input')) return true;
  return (element.textContent ?? '').trim().length < 80;
}

/**
 * Citations and reference lists.
 *
 * A bibliography is a lookup key, not prose. Translated, it stops working:
 * one real article turned the publisher `Ollama` into `奧拉瑪` and the article
 * title `"Blog"` into `"博客"`, so a reader could no longer find either. Half
 * of that page's remaining blocks were references — 16 of 48 — so skipping
 * them is also most of a third off the work.
 *
 * `cite` is standard HTML; the rest are the classes MediaWiki emits, which is
 * where a reader is most likely to meet a reference list at all.
 */
const CITATIONS =
  'cite, .citation, .reference, .reflist, .references, ol.references, .mw-references-wrap, .mw-cite-backlink';

/**
 * Where a page keeps the thing it is about. Scoping to this is what makes
 * "document order" mean "reading order": these landmarks exclude the chrome by
 * construction rather than by blocklist, and a page without one falls back to
 * the body, where the blocklist above still applies.
 */
const CONTENT_ROOT = 'main, [role="main"], article';

/**
 * Our own injected UI, which must never become input to itself.
 *
 * Exported because `fullpage.ts` needs the same list to tell its
 * MutationObserver which changes it caused. It kept a second copy for a while,
 * and the copy was missing the selection panel and the floating icon — so
 * opening a translation panel, or every token of a streamed one, read as the
 * page growing new text and scheduled a full re-collection of it.
 */
export const OWN_UI =
  '#oit-translate-panel, #oit-translate-icon, .oit-bilingual, #oit-page-progress, .oit-pdf-translation, .oit-run';

/** Marks a block whose translation has already been appended. */
export const TRANSLATED_ATTR = 'data-oit-translated';

/**
 * Class on the inserted translation node.
 *
 * Lives here rather than in `fullpage.ts` because the collector needs it: the
 * marker above is a claim, and this node is the evidence for it. Re-exported
 * from `fullpage.ts`, which is where callers have always imported it from.
 */
export const BILINGUAL_CLASS = 'oit-bilingual';

/** Wraps a block's own text in translation-only mode. See `fullpage.ts`. */
export const ORIGINAL_CLASS = 'oit-original';

/**
 * Stands for a paragraph that has no element of its own.
 *
 * `<div>First paragraph<p>Second</p></div>` is how Hacker News writes every
 * comment, and a page typed with `<br><br>` between paragraphs is one element
 * from top to bottom. There is no node to append a translation to, and
 * wrapping the text in one would move nodes the page's own scripts hold — in a
 * React app, a crash on its next render. So an empty span goes in after the
 * paragraph's last node, the translation goes in the span, and undo takes the
 * span out again with nothing else having moved.
 */
export const RUN_CLASS = 'oit-run';

/** The nodes a run's marker stands for. Weak: the page owns them. */
const runNodes = new WeakMap<Element, Node[]>();

/** What a block's text is read from: a run's nodes, or its own children. */
export function contentNodes(block: Element): Node[] {
  return runNodes.get(block) ?? Array.from(block.childNodes);
}

/**
 * Shorter than this is almost always chrome — "Home", "12", "Read more" — and
 * each one still costs a full model round trip.
 */
export const MIN_BLOCK_CHARS = 12;

/**
 * Addresses, not prose. A URL, a bare domain or an email has letters in it and
 * nothing to translate, so a model handed one returns an empty generation and
 * the page shows a failure the reader can do nothing about.
 *
 * Found on the Wikipedia article for Ollama: the infobox cell reading
 * `github.com/ollama/ollama` was the one block that failed on every run.
 */
const ADDRESS_LIKE = [
  /https?:\/\/\S+/gi,
  /\b[\w.-]+@[\w.-]+\.\w+\b/g,
  // A bare domain, optionally with a path. The `[a-z]{2,}` tail keeps this off
  // ordinary prose: "version 2.5.0" and "e.g." have no two-letter word after
  // the dot, so neither is mistaken for a host.
  /\b(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?/gi,
];

/**
 * The text of an element as a reader sees it, ignoring descendants that are
 * not prose.
 *
 * `textContent` is the obvious call and it is wrong: it concatenates the
 * contents of `<style>` and `<script>` children too. Measured on one Wikipedia
 * reference item, `textContent` was **2,158 characters of which 2,100 were a
 * stylesheet** — and that CSS went to the translator, which dutifully rendered
 * `no-repeat` as `無重複` and `center` as `中心` inside a rule set.
 *
 * `closest()` cannot catch this, because it looks at ancestors and the problem
 * is a child. `innerText` would, but it forces layout and jsdom does not
 * implement it, which would put this rule beyond the reach of every test.
 *
 * Skipping our own insertions here too means a re-run reads the original text
 * rather than the original plus last run's translation.
 */
/**
 * Inline elements whose text is code rather than prose.
 *
 * A translator asked to translate `allow="fullscreen"` does not decline — it
 * removes it. Measured on MDN: `This attribute is considered a legacy attribute
 * and redefined as allow="fullscreen *".` came back as
 * `此屬性被視為遺留屬性並重新定義為 。`, with the thing the sentence is *about*
 * simply gone. On a documentation page that is most of the value of the
 * sentence, and the reader has no way to tell anything was dropped.
 */
export const VERBATIM = 'code, kbd, samp, var, tt';

/**
 * A block's text with its code spans hidden behind placeholders.
 *
 * The same mechanism the glossary uses, and the same placeholder, measured
 * against nine target languages — see `core/glossary.ts` for why it looks like
 * that. Returns no values when the block has no code in it, which is the
 * common case and must cost nothing.
 */
export function protectedText(element: Element): ProtectedText {
  const plain = visibleText(element);
  const taken = takenIndices(plain);
  const values: string[] = [];
  const indices: number[] = [];
  let next = 0;

  const walk = (nodes: Node[]): string => {
    let out = '';
    for (const child of nodes) {
      if (child.nodeType === 3) {
        if (isSeenText(child)) out += child.nodeValue ?? '';
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (isUnseenElement(el)) continue;
      // Before the skip list, not after: `code`, `kbd` and `samp` are *in*
      // that list, which is how the code came to be missing from the
      // translation in the first place. Dropping it from what is sent and
      // dropping it from what is shown are two different decisions, and only
      // the first one was ever made.
      if (el.matches(VERBATIM) && values.length < MAX_TOKENS) {
        const literal = visibleText(el);
        // Nothing worth protecting, and a placeholder standing in for nothing
        // is one more thing that can fail to come back.
        if (!literal.trim()) continue;
        while (taken.has(next)) next++;
        taken.add(next);
        values.push(literal);
        indices.push(next);
        out += tokenFor(next);
        continue;
      }
      if (
        el.matches(SKIP_WITHIN) ||
        el.matches(OWN_UI) ||
        el.matches(CITATIONS)
      ) {
        continue;
      }
      out += el.tagName === 'BR' ? ' ' : walk(Array.from(el.childNodes));
    }
    return out;
  };

  const text = walk(contentNodes(element));
  // A block that is only code has nothing left to translate, and a lone
  // placeholder has no language for the engine to detect.
  if (
    values.length === 0 ||
    !/\p{L}/u.test(text.replace(/\[\[\s*\d+\s*\]\]/g, ' '))
  ) {
    return { text: plain, values: [], indices: [] };
  }
  return { text, values, indices };
}

export function visibleText(element: Element): string {
  return textOf(contentNodes(element));
}

function textOf(nodes: Node[]): string {
  let out = '';
  for (const node of nodes) {
    // 3 = TEXT_NODE, 1 = ELEMENT_NODE. Numeric because `Node` is a DOM global
    // and this file is read in environments that do not define it.
    if (node.nodeType === 3) {
      if (isSeenText(node)) out += node.nodeValue ?? '';
    } else if (node.nodeType === 1) {
      const child = node as Element;
      if (
        isUnseenElement(child) ||
        child.matches(SKIP_WITHIN) ||
        child.matches(OWN_UI) ||
        // Citations are excluded here as well as by `closest` above, because
        // the same ancestor-only blind spot applies: a paragraph that ends in
        // an inline <cite> should have its prose translated and the citation
        // left alone, and a paragraph that is *only* a citation then has no
        // visible text at all and drops out by itself.
        child.matches(CITATIONS)
      ) {
        continue;
      }
      // A line break is where two words meet: without a space they become one.
      out +=
        child.tagName === 'BR' ? ' ' : textOf(Array.from(child.childNodes));
    }
  }
  return out;
}

function isSeenText(node: Node): boolean {
  const owner = node.parentElement;
  // Our own translation-only mode hides the original; it is still the text.
  return (
    !owner || !!owner.closest(`.${ORIGINAL_CLASS}`) || !ownTextUnseen(owner)
  );
}

function isUnseenElement(element: Element): boolean {
  return !element.classList.contains(ORIGINAL_CLASS) && subtreeUnseen(element);
}

/**
 * May this block's text go to a translator now? Asked again at the moment of
 * sending: a queued paragraph can have been folded away, or turned into an
 * editor, since it was collected.
 */
export function maySend(block: Element): boolean {
  // A run's marker is an empty span, which pages hide with `span:empty`.
  const at = block.classList.contains(RUN_CLASS) ? block.parentElement : block;
  return (
    !!at &&
    !isDraftDocument(at.ownerDocument) &&
    !at.closest(NOT_TEXT) &&
    !unseenByAncestry(at)
  );
}

/** Does this text contain anything a translator could act on? */
export function hasTranslatableText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_BLOCK_CHARS) return false;
  // A block of digits, punctuation, or emoji has nothing to translate but
  // would still cost a round trip and come back mangled.
  if (!/\p{L}/u.test(trimmed)) return false;
  // Coordinates, a date, a score: more digits than letters is a reading, and
  // reads the same in any language.
  const digits = (trimmed.match(/\p{Nd}/gu) ?? []).length;
  if (digits > 0 && digits >= (trimmed.match(/\p{L}/gu) ?? []).length)
    return false;

  // Measure what is left once the addresses are removed. A sentence that
  // merely mentions a URL keeps its prose and stays; a cell that is only a URL
  // has nothing left and goes.
  let prose = trimmed;
  for (const pattern of ADDRESS_LIKE) prose = prose.replace(pattern, ' ');
  prose = prose.trim();

  return prose.length >= MIN_BLOCK_CHARS && /\p{L}/u.test(prose);
}

export interface CollectOptions {
  /**
   * Whether an element is actually on screen. Injected because the honest
   * implementation needs layout, which jsdom does not do — leaving it
   * implicit would mean this file could only be tested in a real browser.
   */
  isVisible: (element: HTMLElement) => boolean;
  /** Skip blocks already in the target language (the same check selection uses). */
  shouldSkipText?: (text: string) => boolean;
  /**
   * Put a marker in the page for each paragraph with no element of its own.
   *
   * Only a run that is about to translate wants that. Without it such a
   * paragraph is reported as the element it sits in, which is enough to count.
   */
  markRuns?: boolean;
}

/** Longer than this in one element, and its line breaks separate paragraphs. */
const LONG_RUN_CHARS = 700;

/** Ideographs and kana carry a sentence in a third of the characters. */
const DENSE_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/gu;

/**
 * Does text in an element that is not a paragraph read like one?
 *
 * A `<p>` says what it is. A `<div>` says nothing, and most of the ones holding
 * text directly are a name, a date, a price or a count. Four words, or ten
 * characters of a script that writes no spaces, is where sentences begin.
 */
function readsLikeProse(text: string, nodes: Node[]): boolean {
  const trimmed = text.trim();
  const dense = (trimmed.match(DENSE_SCRIPT) ?? []).length;
  if (dense < 10) {
    if (trimmed.length < 24) return false;
    if (trimmed.split(/\s+/).length < 4) return false;
  }
  return !isLinkRow(trimmed, nodes);
}

function isAllLinks(nodes: Node[]): boolean {
  return nodes.every(
    (node) =>
      node.nodeName === 'A' ||
      !(node.textContent ?? '').trim() ||
      (node.nodeType === 1 && isAllLinks(Array.from(node.childNodes))),
  );
}

/** Long enough to be one, or closed like one: a menu entry is neither. */
function isSentence(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 40 || /[.!?。！？…]["'”’」』)）]*$/u.test(trimmed);
}

/** `parent | next | favorite`: controls that happen to be written as text. */
function isLinkRow(text: string, nodes: Node[]): boolean {
  if (text.length > 160) return false;
  const links: Element[] = [];
  for (const node of nodes) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    if (element.tagName === 'A') links.push(element);
    links.push(...Array.from(element.querySelectorAll('a')));
  }
  if (links.length < 3) return false;
  const total = links.reduce(
    (sum, link) => sum + (link.textContent ?? '').trim().length,
    0,
  );
  return total / links.length < 14;
}

/** Always a box of their own, so the common tags cost no style lookup. */
const KNOWN_BLOCKS = new Set(
  'P LI H1 H2 H3 H4 H5 H6 BLOCKQUOTE DD DT DL UL OL FIGCAPTION FIGURE TD TH TR TBODY THEAD TFOOT TABLE SUMMARY DETAILS PRE HR'.split(
    ' ',
  ),
);
const KNOWN_INLINE = new Set(
  'A ABBR B BDI BDO BIG CITE CODE DEL DFN EM FONT I IMG INS KBD MARK Q RUBY RB RT RP S SAMP SMALL STRONG SUB SUP TIME TT U VAR WBR'.split(
    ' ',
  ),
);

type Flow = 'inline' | 'block' | 'hidden';

function flowOf(element: Element): Flow {
  if (isUnseenElement(element)) return 'hidden';
  if (KNOWN_BLOCKS.has(element.tagName)) return 'block';
  const display = styleOf(element)?.display ?? '';
  // `contents` has no box of its own, and MathML's `math` is inline: cutting at
  // either sends half a sentence and leaves the other half.
  if (['inline', '', 'contents', 'math', 'inline math'].includes(display))
    return 'inline';
  if (display.startsWith('ruby')) return 'inline';
  if (display.startsWith('inline-')) {
    return KNOWN_INLINE.has(element.tagName) || element.tagName === 'SPAN'
      ? 'inline'
      : 'block';
  }
  return 'block';
}

/**
 * Collect the blocks on `root` worth sending to the model, in document order.
 *
 * Document order matters: a page fills from the top, which is where the reader
 * is looking, so the first translations to arrive are the ones being waited on.
 *
 * One walk down the tree, cutting it where a reader sees a paragraph end: at
 * every box, and at a blank line made of `<br>`. This used to be a query for
 * the elements that mean "paragraph" (`BLOCK_SELECTOR`), and on 40 real pages
 * that missed most of the text on eleven of them — feeds, comment threads and
 * news fronts write in `<div>`. See `eval/realsites`.
 */
export function collectBlocks(
  root: ParentNode,
  options: CollectOptions,
): HTMLElement[] {
  const scope = contentRoot(root);
  const out = collectWithin(scope, options, null);
  // Then what the page says outside its main region, if it says it in
  // sentences: a notice, a teaser, the comments a site keeps beside `<main>`.
  // Left alone it reads as a translator that gave up half way. The menus and
  // account links that scoping exists to avoid are not sentences, and this
  // comes second so the article still does not wait for it.
  if (scope !== root) {
    out.push(...collectWithin(root, options, scope as Element));
  }
  return out;
}

function collectWithin(
  scope: ParentNode,
  options: CollectOptions,
  /** Already collected; everything else is held to a stricter test. */
  except: Element | null,
): HTMLElement[] {
  const { isVisible, shouldSkipText, markRuns } = options;
  const out: HTMLElement[] = [];

  const start = scope.nodeType === 1 ? (scope as Element) : null;
  if (start && isDraftDocument(start.ownerDocument)) return out;
  if (
    start &&
    (start.closest(NOT_TEXT) ||
      start.closest(CITATIONS) ||
      start.closest(OWN_UI) ||
      isWithinNavigation(start))
  ) {
    return out;
  }

  /** Is this block, whose text we have, one to translate? */
  const wanted = (text: string, visible: () => boolean): boolean =>
    hasTranslatableText(text) && !shouldSkipText?.(text) && visible();

  const inlineCache = new Map<Element, boolean>();
  /** Inline all the way down, so it is part of the sentence around it. */
  const isPhrase = (element: Element): boolean => {
    const known = inlineCache.get(element);
    if (known !== undefined) return known;
    const answer =
      flowOf(element) === 'inline' &&
      !element.shadowRoot &&
      // What is inside a formula is laid out as boxes; the formula is still
      // one word of the sentence.
      (element.localName === 'math' ||
        Array.from(element.children).every(
          (child) =>
            child.matches(OWN_UI) ||
            child.matches(SKIP_WITHIN) ||
            flowOf(child) === 'hidden' ||
            isPhrase(child),
        ));
    inlineCache.set(element, answer);
    return answer;
  };

  const walk = (container: Element): void => {
    const own = container as HTMLElement;
    if (own.hasAttribute?.(TRANSLATED_ATTR)) {
      // The marker claims a translation is appended below this block. React
      // and Vue reconcile a route change by reusing the element and writing
      // new text into it, which destroys the appended node and leaves the
      // marker behind — so the claim outlives the thing it is about, and the
      // new route reads as already translated. Measured on a two-paragraph
      // SPA: after `p.textContent = …`, both blocks still carried the marker,
      // neither carried a translation, and asking for one answered "Nothing
      // to translate on this page".
      //
      // The appended node is the evidence. Without it the marker is stale, so
      // drop it and let the block back into the queue.
      // A direct-child scan rather than `:scope > …`: the rule is "does this
      // block carry its own translation", a parent must not be excused by a
      // child's, and `:scope` inside a shadow root is not something to depend
      // on — jsdom answers it wrong, and a selector that quietly means
      // something else in one tree is a bad foundation for a skip rule.
      if (carriesTranslation(own)) return;
      own.removeAttribute(TRANSLATED_ATTR);
    }

    interface Run {
      nodes: Node[];
      /** A marker from an earlier pass, already standing after these nodes. */
      marker: HTMLElement | null;
    }
    /** This element's own paragraphs, and the elements between them, in order. */
    const parts: (Run | Element)[] = [];
    let nodes: Node[] = [];
    let breaks = 0;

    const cut = (marker: HTMLElement | null = null): void => {
      const said = textOf(nodes);
      if (said.trim()) {
        // Still a screenful between blank lines, so a line is a paragraph
        // here: how a novel on Aozora Bunko is typed, 200 of them in one div.
        const lines =
          marker || said.length <= LONG_RUN_CHARS ? [nodes] : splitLines(nodes);
        for (const line of lines) parts.push({ nodes: line, marker });
      } else if (marker) {
        // The page took the text away and left our marker standing for nothing.
        marker.remove();
      }
      nodes = [];
      breaks = 0;
    };

    const children = Array.from(container.childNodes);
    // A paragraph that says it is one keeps its line breaks: a verse, an
    // address. Past a screenful it is a whole text typed into one element.
    const breaksToCut =
      container.matches(BLOCK_SELECTOR) &&
      textOf(children).length <= LONG_RUN_CHARS
        ? Infinity
        : 2;

    for (const child of children) {
      if (child.nodeType === 3) {
        if ((child.nodeValue ?? '').trim()) breaks = 0;
        nodes.push(child);
        continue;
      }
      if (child.nodeType !== 1) continue;
      const element = child as HTMLElement;
      if (element.classList.contains(RUN_CLASS)) {
        cut(element);
        continue;
      }
      if (element.classList.contains(ORIGINAL_CLASS)) {
        nodes.push(element);
        continue;
      }
      if (element.matches(OWN_UI) || element.matches('script, style, noscript'))
        continue;
      if (element.tagName === 'BR') {
        nodes.push(element);
        breaks++;
        if (breaks >= breaksToCut) {
          // The blank line stays outside, so a translation lands above it.
          while (nodes.length > 0 && isBlank(nodes[nodes.length - 1])) {
            nodes.pop();
          }
          cut();
        }
        continue;
      }
      const flow = flowOf(element);
      if (flow === 'hidden') continue;
      // A button in the middle of a sentence ("Press the Save button to…") is
      // part of the sentence. A row of buttons with no words around it is not.
      const inSentence =
        container.matches(BLOCK_SELECTOR) &&
        element.matches('button, label') &&
        hasOwnText(container) &&
        Array.from(element.children).every(
          (child) => child.matches(SKIP_WITHIN) || isPhrase(child),
        );
      if ((flow === 'inline' && isPhrase(element)) || inSentence) {
        breaks = 0;
        nodes.push(element);
        continue;
      }
      cut();
      parts.push(element);
    }
    cut();

    const alone = parts.length === 1;
    // Asked once per element, not once per paragraph in it: the question makes
    // the browser lay the page out again after every marker added. A novel with
    // 1,975 of them in one `<div>` spent the better part of a minute on that.
    let shown: boolean | undefined;
    const visible = (): boolean => (shown ??= isVisible(own));
    for (const part of parts) {
      if ('nodeType' in part) {
        enter(part);
        continue;
      }
      const text = textOf(part.nodes);
      const said = !except && container.matches(BLOCK_SELECTOR);
      if (!said && !readsLikeProse(text, part.nodes)) continue;
      if (except && !isSentence(text)) continue;
      // A sidebar is mostly a list of other pages' titles, some of them long.
      if (except && isAllLinks(part.nodes) && container.closest(SIDEBAR))
        continue;
      if (alone && !part.marker) {
        if (wanted(text, visible)) out.push(own);
        continue;
      }
      if (part.marker) {
        runNodes.set(part.marker, part.nodes);
        if (part.marker.hasAttribute(TRANSLATED_ATTR)) {
          if (carriesTranslation(part.marker)) continue;
          part.marker.removeAttribute(TRANSLATED_ATTR);
        }
        if (wanted(text, visible)) out.push(part.marker);
        continue;
      }
      if (!wanted(text, visible)) continue;
      if (!markRuns) {
        if (!out.includes(own)) out.push(own);
        continue;
      }
      const marker = container.ownerDocument.createElement('span');
      marker.className = RUN_CLASS;
      const last = part.nodes[part.nodes.length - 1];
      container.insertBefore(marker, last?.nextSibling ?? null);
      runNodes.set(marker, part.nodes);
      out.push(marker);
    }
  };

  /** Walk an element, unless what it is says there is nothing to read in it. */
  function enter(element: Element): void {
    if (
      element === except ||
      element.matches(NOT_TEXT) ||
      element.matches(CITATIONS) ||
      isControl(element) ||
      element.matches(OWN_UI) ||
      (isNavigation(element) && !(except && element.matches(SIDEBAR))) ||
      flowOf(element) === 'hidden'
    ) {
      return;
    }
    if (element.matches(DECLINED) && !element.matches(INVITED)) {
      const invited = Array.from(element.querySelectorAll(INVITED));
      for (const one of invited) {
        if (invited.some((other) => other !== one && other.contains(one)))
          continue;
        if (one.closest(NOT_TEXT) || isWithinNavigation(one)) continue;
        enter(one);
      }
      return;
    }
    walk(element);
  }

  if (start) enter(start);
  else for (const child of Array.from(scope.children)) enter(child);

  // A web component keeps its text in a shadow root, and `querySelectorAll`
  // does not go in. Measured on a page with two paragraphs inside an open
  // shadow root: `Done — 1 translated` — the one paragraph in the light DOM,
  // with the component's own content silently untouched.
  //
  // Each root is collected on its own terms: `contentRoot`, the navigation and
  // citation skips, leaf-most-wins. `closest()` does not cross a shadow
  // boundary either, so a component's internals are their own document as far
  // as those rules go — which is also the right answer, since a component's
  // `<nav>` is its own navigation and not the page's.
  //
  // Open roots only. A closed one is closed to us as much as to the page.
  for (const shadow of openShadowRoots(scope)) {
    if (except?.contains(shadow.host)) continue;
    if (shadow.host.closest(NOT_TEXT)) continue;
    out.push(...collectBlocks(shadow, options));
  }
  return out;
}

function hasOwnText(element: Element): boolean {
  return Array.from(element.childNodes).some(
    (node) => node.nodeType === 3 && /\p{L}/u.test(node.nodeValue ?? ''),
  );
}

function carriesTranslation(block: Element): boolean {
  return Array.from(block.children).some((child) =>
    child.classList.contains(BILINGUAL_CLASS),
  );
}

function isBlank(node: Node | undefined): boolean {
  if (!node) return false;
  if (node.nodeName === 'BR') return true;
  return node.nodeType === 3 && !(node.nodeValue ?? '').trim();
}

function splitLines(nodes: Node[]): Node[][] {
  const lines: Node[][] = [[]];
  for (const node of nodes) {
    if (node.nodeName === 'BR') lines.push([]);
    else lines[lines.length - 1]?.push(node);
  }
  return lines.filter((line) => textOf(line).trim());
}

/** Take every run marker out of the page again. */
export function removeRunMarkers(root: ParentNode): void {
  for (const marker of queryDeep(root, `.${RUN_CLASS}`)) marker.remove();
}

/**
 * Open shadow roots under `root`, hosts in document order, nested ones
 * included via the recursion in `collectBlocks`.
 */
export function openShadowRoots(root: ParentNode): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
    if (element.shadowRoot) found.push(element.shadowRoot);
  }
  return found;
}

/**
 * `querySelectorAll` over a root and every open shadow root beneath it.
 *
 * Needed wherever the extension asks a question about its own inserted nodes —
 * is this page translated, clear it, what language is it in — because the
 * answer stopped being complete the moment blocks could come from a component.
 */
export function queryDeep<T extends Element>(
  root: ParentNode,
  selector: string,
): T[] {
  const found = Array.from(root.querySelectorAll<T>(selector));
  for (const shadow of openShadowRoots(root)) {
    found.push(...queryDeep<T>(shadow, selector));
  }
  return found;
}

/**
 * Narrow to the page's main content when it declares one.
 *
 * Measured on real pages: Wikipedia's article for Ollama goes from 325 blocks
 * to 48, MDN's AbortController page from 135 to 24, and the first block to be
 * translated changes from "Current events" to the opening sentence. A page
 * with no such landmark — example.com, most hand-written HTML — is unaffected.
 */
export function contentRoot(root: ParentNode): ParentNode {
  const landmarks = Array.from(
    root.querySelectorAll<HTMLElement>(CONTENT_ROOT),
  );
  const outermost = landmarks.filter(
    (one) => !landmarks.some((other) => other !== one && other.contains(one)),
  );
  // One, or it is not a landmark. A front page or a feed is a row of
  // `<article>`s, and taking the first of them translated one teaser and
  // reported the page done.
  const only = outermost.length === 1 ? outermost[0] : undefined;
  if (!only) return root;
  // An `<article>` is a promise about itself, not about the rest of the page:
  // a promoted story in a page of `<div>`s is one too. So it has to hold most
  // of the text. `<main>` says outright that it is the content — but some
  // pages ship an empty one and render beside it.
  const inside = proseLength(only);
  const share = only.tagName === 'ARTICLE' ? 0.5 : 0.1;
  return inside >= proseLength(root) * share ? only : root;
}

/** How much text sits in `root` outside its menus, near enough to compare. */
function proseLength(root: ParentNode): number {
  let length = 0;
  for (const element of Array.from(
    root.querySelectorAll('p, h1, h2, h3, li, td, dd, blockquote, div, span'),
  )) {
    for (const node of Array.from(element.childNodes)) {
      const text = node.nodeType === 3 ? (node.nodeValue ?? '').trim() : '';
      if (text.length >= MIN_BLOCK_CHARS && !isWithinNavigation(element)) {
        length += text.length;
      }
    }
  }
  return length;
}

/**
 * The default visibility test: cheap, and it does not need `getComputedStyle`
 * on every candidate. `offsetParent` is null for `display: none` and anything
 * inside it; the rect check catches collapsed and zero-size elements that are
 * technically laid out. `position: fixed` elements report a null offsetParent
 * while being perfectly visible, so they fall through to the rect.
 */
export function isElementVisible(element: HTMLElement): boolean {
  const display =
    element.ownerDocument.defaultView?.getComputedStyle(element).display;
  // No box of its own to measure: it is as visible as what holds it.
  if (display === 'contents' && element.parentElement) {
    return isElementVisible(element.parentElement);
  }
  if (unseenByAncestry(element)) return false;
  // Also covers what style alone does not say: a child no slot picked up.
  if (element.checkVisibility?.() === false) return false;
  const rect = element.getBoundingClientRect();
  // Laid out, and squeezed into a pixel: the usual way to write something for
  // screen readers only. Translating it is a round trip nobody will see.
  if (
    rect.width > 0 &&
    rect.height > 0 &&
    Math.min(rect.width, rect.height) <= 2
  )
    return false;
  if (element.offsetParent !== null) return true;
  return rect.width > 0 && rect.height > 0;
}
