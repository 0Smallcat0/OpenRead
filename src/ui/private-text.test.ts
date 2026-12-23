// @vitest-environment jsdom
/**
 * What must never leave the page, and what must still be translated.
 * Drafts and unseen text; events a page made up; sentences kept whole; the
 * page's own nodes left where they are.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  translatePage,
  translateBlock,
  stopPageTranslation,
  type PageTranslateDeps,
} from './fullpage';
import { mountHoverTranslate } from './hover';
import { mountSelectionTranslator } from './selection';

let sent: string[] = [];

function deps(over: Partial<PageTranslateDeps> = {}): PageTranslateDeps {
  return {
    targetLang: 'Traditional Chinese',
    isVisible: () => true,
    translate: (text: string) => {
      sent.push(text);
      return Promise.resolve(`[zh] ${text}`);
    },
    ...over,
  };
}

async function run(html: string, over: Partial<PageTranslateDeps> = {}) {
  document.body.innerHTML = html;
  await translatePage(document, deps(over));
  return sent.join('\n');
}

beforeEach(() => {
  sent = [];
});

afterEach(() => {
  stopPageTranslation();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SECRET = 'My private draft letter to the doctor about the results.';
const OPEN = 'This sentence is on the page for anybody to read today.';

describe('drafts are not sent', () => {
  const drafts: [string, string][] = [
    ['contenteditable=""', `<div contenteditable="">${SECRET}</div>`],
    ['plaintext-only', `<div contenteditable="plaintext-only">${SECRET}</div>`],
    ['TRUE', `<div contenteditable="TRUE">${SECRET}</div>`],
    ['inherited', `<div contenteditable><div><p>${SECRET}</p></div></div>`],
    [
      'a fixed chip inside an editor',
      `<div contenteditable="true"><p contenteditable="false">${SECRET}</p></div>`,
    ],
    [
      'inline in a paragraph',
      `<p>${OPEN} <span contenteditable>${SECRET}</span></p>`,
    ],
    ['role=textbox', `<div role="textbox">${SECRET}</div>`],
    ['role=combobox', `<div role="combobox">${SECRET}</div>`],
    ['textarea', `<textarea>${SECRET}</textarea>`],
  ];
  it.each(drafts)('%s', async (_name, html) => {
    const all = await run(`${html}<p>${OPEN}</p>`);
    expect(all).not.toContain('private draft');
    expect(all).toContain(OPEN);
  });

  it('nothing from a designMode document', async () => {
    Object.defineProperty(document, 'designMode', {
      value: 'on',
      configurable: true,
    });
    try {
      expect(await run(`<p>${SECRET}</p>`)).toBe('');
    } finally {
      Reflect.deleteProperty(document, 'designMode');
    }
  });

  it('nothing typed into a paragraph that became an editor after collecting', async () => {
    const all = await run(
      `<p>${OPEN}</p><p id="later">A paragraph that turns into an editor.</p>`,
      {
        translate: (text: string) => {
          sent.push(text);
          document.getElementById('later')?.setAttribute('contenteditable', '');
          return Promise.resolve(`[zh] ${text}`);
        },
      },
    );
    // Two requests may be in flight at once; the second must not be asked twice.
    expect(all.match(/turns into an editor/g)?.length ?? 0).toBeLessThanOrEqual(
      1,
    );
  });

  it('not on hover either', async () => {
    document.body.innerHTML = `<div contenteditable><p id="d">${SECRET}</p></div>`;
    const block = document.getElementById('d') as HTMLElement;
    expect(await translateBlock(block, deps())).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('text nobody can see is not sent', () => {
  const hidden: [string, string][] = [
    ['display:none', `<p style="display:none">${SECRET}</p>`],
    ['visibility:hidden', `<div style="visibility:hidden">${SECRET}</div>`],
    ['opacity:0', `<div style="opacity:0"><p>${SECRET}</p></div>`],
    [
      'content-visibility',
      `<div style="content-visibility:hidden">${SECRET}</div>`,
    ],
    [
      'folded shut',
      `<div style="max-height:0px;overflow:hidden"><p>${SECRET}</p></div>`,
    ],
    ['font-size:0', `<div style="font-size:0px">${SECRET}</div>`],
    [
      'off the page',
      `<div style="position:absolute;left:-9999px">${SECRET}</div>`,
    ],
    ['text-indent', `<div style="text-indent:-9999px">${SECRET}</div>`],
    [
      'screen reader only',
      `<p>${OPEN} <span style="position:absolute;width:1px;height:1px;overflow:hidden">${SECRET}</span></p>`,
    ],
    [
      'clipped',
      `<p>${OPEN} <span style="position:absolute;clip:rect(0px, 0px, 0px, 0px)">${SECRET}</span></p>`,
    ],
    [
      'hidden inside bold',
      `<p>${OPEN} <b><i style="display:none">${SECRET}</i></b></p>`,
    ],
    [
      'hidden beside code',
      `<p>${OPEN} <code>x</code> <span style="display:none">${SECRET}</span></p>`,
    ],
  ];
  it.each(hidden)('%s', async (_name, html) => {
    const all = await run(`${html}<p>${OPEN}</p>`);
    expect(all).not.toContain('private draft');
    expect(all).toContain(OPEN);
  });

  it('still reads a child that makes itself visible again', async () => {
    const all = await run(
      `<div style="visibility:hidden"><p style="visibility:visible">${OPEN}</p></div>`,
    );
    expect(all).toContain(OPEN);
  });

  it('still reads aria-hidden text that is on screen', async () => {
    expect(await run(`<p aria-hidden="true">${OPEN}</p>`)).toContain(OPEN);
  });

  it('reads a paragraph once it has faded in', async () => {
    vi.useFakeTimers();
    await run(`<div id="f" style="opacity:0"><p>${OPEN}</p></div>`);
    expect(sent).toEqual([]);
    const box = document.getElementById('f') as HTMLElement;
    box.style.opacity = '1';
    box.dispatchEvent(new Event('transitionend', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent.join()).toContain(OPEN);
  });
});

describe('a sentence is sent whole', () => {
  it.each([
    ['display:contents', 'span style="display:contents"', 'span'],
    ['a button', 'button', 'button'],
    ['a label', 'label', 'label'],
  ])('%s', async (_name, open, close) => {
    await run(
      `<p>The annual report was <${open}>finally</${close}> published on Tuesday morning.</p>`,
    );
    expect(sent).toEqual([
      'The annual report was finally published on Tuesday morning.',
    ]);
  });

  it('inline math does not cut it', async () => {
    await run(
      `<p>The value of the constant <math style="display:math"><mi>c</mi></math> is very large indeed.</p>`,
    );
    expect(sent).toHaveLength(1);
  });
});

describe('the page keeps its own nodes', () => {
  it('leaves loose text where the page put it in translation-only mode', async () => {
    document.body.innerHTML = `<div id="react">A first paragraph typed loose in a box.<p>${OPEN}</p></div>`;
    const box = document.getElementById('react') as HTMLElement;
    const loose = box.firstChild as Node;
    await translatePage(
      document,
      deps({
        appearance: {
          displayMode: 'translationOnly',
          translationStyle: 'plain',
          translationScale: 'same',
        } as PageTranslateDeps['appearance'],
      }),
    );
    expect(loose.parentNode).toBe(box);
    expect(() =>
      box.insertBefore(document.createElement('b'), loose),
    ).not.toThrow();
  });
});

describe('a page cannot press for the reader', () => {
  it('a made-up mouse move with Alt held translates nothing', async () => {
    document.body.innerHTML = `<p id="a">${OPEN}</p>`;
    const translate = vi.fn(() => Promise.resolve(true));
    document.elementFromPoint = () => document.getElementById('a');
    const unmount = mountHoverTranslate(document, {
      getKey: () => Promise.resolve('alt'),
      translateBlock: translate,
    });
    document.dispatchEvent(new MouseEvent('mousemove', { altKey: true }));
    await new Promise((r) => setTimeout(r, 10));
    unmount();
    expect(translate).not.toHaveBeenCalled();
  });

  it('a made-up selection offers no icon', async () => {
    document.body.innerHTML = `<p>${OPEN}</p>`;
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => OPEN,
      rangeCount: 1,
      getRangeAt: () => ({
        getBoundingClientRect: () => ({ top: 1, left: 1, bottom: 2, right: 2 }),
        getClientRects: () => [{ top: 1, left: 1, bottom: 2, right: 2 }],
        commonAncestorContainer: document.body,
      }),
    } as unknown as Selection);
    vi.stubGlobal('chrome', {
      runtime: { onMessage: { addListener: () => 0, removeListener: () => 0 } },
    });
    const unmount = mountSelectionTranslator({
      getSettings: () => Promise.reject(new Error('must not be asked')),
    });
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'a', ctrlKey: true, bubbles: true }),
    );
    await new Promise((r) => setTimeout(r, 70));
    const icon = document.getElementById('oit-translate-icon');
    unmount();
    vi.restoreAllMocks();
    expect(icon).toBeNull();
  });
});

describe('asking twice', () => {
  it('Alt-hover does not repeat a paragraph already translated in pieces', async () => {
    const long = 'This is one sentence of a very long paragraph indeed. ';
    await run(`<p id="p">${long.repeat(8)}<br><br>${long.repeat(8)}</p>`);
    const before = sent.length;
    const translate = vi.fn(() => Promise.resolve(true));
    document.elementFromPoint = () => document.getElementById('p');
    const unmount = mountHoverTranslate(document, {
      isUserEvent: () => true,
      getKey: () => Promise.resolve('alt'),
      translateBlock: translate,
    } as Parameters<typeof mountHoverTranslate>[1]);
    document.dispatchEvent(new MouseEvent('mousemove', { altKey: true }));
    await new Promise((r) => setTimeout(r, 10));
    unmount();
    expect(before).toBeGreaterThan(1);
    expect(translate).not.toHaveBeenCalled();
  });
});

describe('a busy page that is slow to read', () => {
  it('is not read again and again', async () => {
    vi.useFakeTimers();
    let looks = 0;
    await run(`<p>${OPEN}</p>`, {
      isVisible: () => {
        looks++;
        vi.setSystemTime(Date.now() + 200);
        return false;
      },
    });
    looks = 0;
    for (let i = 0; i < 100; i++) {
      document.body.appendChild(document.createTextNode('.'));
      await vi.advanceTimersByTimeAsync(100);
    }
    // Ten seconds of a ticker: at most a handful of 200 ms reads.
    expect(looks).toBeLessThanOrEqual(5);
  });
});
