/* Runs in the page's own world. Knows neither extension beyond the class names
   listed in OURS, which are only used to keep translations out of the truth. */
(() => {
  if (window.__rs) return;
  const OURS =
    '.oit-bilingual, .oit-pdf-translation, #oit-page-progress, .read-frog-translated-content-wrapper, [class*="read-frog"], [id*="read-frog"]';
  const SKIP =
    'script, style, noscript, rt, rp, code, pre, kbd, samp, svg, math, textarea, select, button, [contenteditable="true"], nav, footer, [role="navigation"], [role="contentinfo"], [role="dialog"], [aria-modal="true"], [id*="cookie" i], [class*="cookie" i], [id*="consent" i], cite, .reference, .references, .reflist, .mw-references-wrap, .navbox, .toc, #toc';
  const MARK = /※([一-龥]{4})/g;

  const parentOf = (n) => n.parentElement ?? n.getRootNode()?.host ?? null;
  const inside = (el, sel) => {
    for (let e = el; e; e = e.getRootNode()?.host ?? null) {
      if (e.closest(sel)) return true;
    }
    return false;
  };
  /** The page's own say on translation: the nearest mark wins. */
  const declined = (el) => {
    const mark = el.closest('[translate], .notranslate, .translate');
    return Boolean(
      mark &&
      !mark.matches('.translate') &&
      (mark.matches('.notranslate') || mark.getAttribute('translate') === 'no'),
    );
  };
  /** Pushed below the last screen looked at, by an image that loaded late. */
  const pushedOut = (text) => {
    for (const n of texts(document.body)) {
      if (
        n.nodeType !== 3 ||
        n.nodeValue.trim().length < 12 ||
        !text.includes(n.nodeValue.replace(/\s+/g, ' ').trim().slice(0, 40))
      )
        continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.height && r.top <= innerHeight) return false;
      if (r.height) return true;
    }
    return false;
  };
  const where = (text) => {
    for (const n of texts(document.body)) {
      if (
        n.nodeType !== 3 ||
        n.nodeValue.trim().length < 12 ||
        !text.includes(n.nodeValue.replace(/\s+/g, ' ').trim().slice(0, 40))
      )
        continue;
      const path = [];
      for (let e = parentOf(n); e && path.length < 14; e = parentOf(e)) {
        path.push(
          e.tagName.toLowerCase() +
            (e.getAttribute('role') ? `[${e.getAttribute('role')}]` : '') +
            (e.className?.split ? '.' + e.className.split(/\s+/)[0] : ''),
        );
      }
      return path.join(' < ').slice(0, 400);
    }
    return '';
  };
  function* texts(root) {
    const walker = document.createTreeWalker(root, 5);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 3) {
        if (n.nodeValue.trim()) yield n;
      } else if (n.shadowRoot) yield* texts(n.shadowRoot);
      else if (n.tagName === 'BR') yield n;
    }
  }
  const blockOf = (node) => {
    let e = parentOf(node);
    while (e) {
      const d = getComputedStyle(e).display;
      if (!d.startsWith('inline') && d !== 'contents' && !d.startsWith('ruby'))
        return e;
      e = parentOf(e);
    }
    return document.body;
  };
  const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;
  const longEnough = (t) =>
    /\p{L}/u.test(t) && ((t.match(CJK) ?? []).length >= 15 || t.length >= 40);
  const visible = (el, rect) => {
    if (rect.width < 2 || rect.height < 2) return false;
    // Text for screen readers: laid out, then cut to one pixel by a parent.
    for (let a = el; a && a !== document.body; a = parentOf(a)) {
      const b = a.getBoundingClientRect();
      if (
        b.width &&
        b.height &&
        Math.min(b.width, b.height) <= 2 &&
        getComputedStyle(a).overflow !== 'visible'
      )
        return false;
    }
    return el.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
    });
  };

  /** Text nodes grouped by the `<br>` between them. */
  const byLine = (nodes) => {
    const lines = [];
    let before = null;
    for (const n of nodes) {
      let broken = !before;
      if (before) {
        const range = document.createRange();
        range.setStartAfter(before);
        range.setEndBefore(n);
        broken = Boolean(range.cloneContents().querySelector('br'));
      }
      if (broken) lines.push({ raw: '', nodes: [] });
      lines.at(-1).raw += n.nodeValue;
      lines.at(-1).nodes.push(n);
      before = n;
    }
    return lines;
  };

  /** Paragraphs of the page's own text that are on screen now. */
  const truth = () => {
    /** Element -> its paragraphs. A blank line made of `<br>` starts another. */
    const groups = new Map();
    for (const n of texts(document.body)) {
      const p = parentOf(n);
      if (!p || inside(p, OURS) || inside(p, SKIP) || declined(p)) continue;
      const b = blockOf(n);
      if (!groups.has(b)) groups.set(b, [{ raw: '', nodes: [], breaks: 0 }]);
      const parts = groups.get(b);
      let last = parts.at(-1);
      if (n.nodeType === 1) {
        last.breaks++;
        last.raw += ' ';
        continue;
      }
      if (last.breaks >= 2)
        parts.push((last = { raw: '', nodes: [], breaks: 0 }));
      last.breaks = 0;
      last.raw += n.nodeValue;
      last.nodes.push(n);
    }
    // Longer than a screenful between blank lines: there a line is a paragraph.
    for (const [b, parts] of groups) {
      groups.set(
        b,
        parts.flatMap((p) =>
          p.raw.length <= 700 || p.nodes.length < 4 || b.matches('p')
            ? [p]
            : byLine(p.nodes),
        ),
      );
    }
    const out = [];
    for (const [el, { raw, nodes }] of [...groups].flatMap(([e, parts]) =>
      parts.map((x) => [e, x]),
    )) {
      if (!nodes.length) continue;
      const text = raw.replace(/\s+/g, ' ').trim();
      if (!longEnough(text) || /※[一-龥]{4}/.test(text)) continue;
      // A row of short links (`parent | next | favorite`) is controls, not text.
      const links = Array.from(
        el.querySelectorAll('a'),
        (a) => a.textContent.trim().length,
      );
      if (
        links.length >= 3 &&
        text.length < 160 &&
        links.reduce((a, b) => a + b, 0) / links.length < 14
      )
        continue;
      const range = document.createRange();
      range.setStartBefore(nodes[0]);
      range.setEndAfter(nodes.at(-1));
      const r = range.getBoundingClientRect();
      if (
        r.bottom < 0 ||
        r.top > innerHeight ||
        r.right < 0 ||
        r.left > innerWidth
      )
        continue;
      if (!visible(el, r)) continue;
      out.push(text);
    }
    return out;
  };

  /** Every translation marker in the page, with how it is laid out. */
  const rendered = () => {
    const ids = [];
    let clipped = 0,
      covered = 0;
    const examples = [];
    for (const n of texts(document.body)) {
      if (n.nodeType !== 3) continue;
      const found = [...n.nodeValue.matchAll(MARK)];
      if (!found.length) continue;
      const el = parentOf(n);
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (
        r.width < 1 ||
        r.height < 1 ||
        !el.checkVisibility({ visibilityProperty: true })
      )
        continue;
      for (const m of found) ids.push(m[1]);
      if (r.bottom < 0 || r.top > innerHeight) continue;
      let isClipped = false,
        by = '',
        unseen = false;
      let fixed = false;
      for (let a = el; a && a !== document.body; a = parentOf(a)) {
        const s = getComputedStyle(a);
        if (s.position === 'fixed' || s.position === 'sticky') fixed = true;
        if (s.display.startsWith('inline') && s.display === 'inline') continue;
        const hidesY = /hidden|clip/.test(s.overflowY),
          hidesX = /hidden|clip/.test(s.overflowX);
        if (!hidesY && !hidesX) continue;
        const b = a.getBoundingClientRect();
        if (b.width <= 2 || b.height <= 2) {
          unseen = true;
          break;
        }
        if (
          (hidesY && r.bottom > b.bottom + 4) ||
          (hidesX && r.right > b.right + 4)
        ) {
          isClipped = true;
          by = `${a.tagName}.${String(a.className).slice(0, 40)} ${Math.round(b.width)}x${Math.round(b.height)} holds ${a.scrollWidth}x${a.scrollHeight}, text ends ${Math.round(r.right - b.left)},${Math.round(r.bottom - b.top)} ${s.webkitLineClamp}`;
          break;
        }
      }
      // Squeezed into a pixel for screen readers: nobody sees it cut.
      if (unseen) continue;
      if (isClipped) {
        clipped++;
        if (examples.length < 4) examples.push(`clipped by ${by}`);
        continue;
      }
      if (fixed) continue;
      const line = range.getClientRects()[0];
      const x = line.left + Math.min(20, line.width / 2),
        y = line.top + line.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      const top = el.getRootNode().elementFromPoint(x, y);
      if (!top || top === el || top.contains(el) || el.contains(top)) continue;
      let floating = false;
      for (let a = top; a; a = parentOf(a)) {
        if (/fixed|sticky/.test(getComputedStyle(a).position)) floating = true;
      }
      if (floating || top.shadowRoot || !top.textContent.trim()) continue;
      covered++;
      if (examples.length < 4)
        examples.push(
          `covered: ${el.textContent.slice(0, 20)} by ${top.tagName}.${top.className}`.slice(
            0,
            90,
          ),
        );
    }
    return { ids, clipped, covered, examples };
  };

  let controls = [];
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.left), Math.round(r.width), r.top];
  };
  const snapControls = () => {
    controls = Array.from(
      document.querySelectorAll(
        'button, input, select, nav a, header a, [role="button"], [role="tab"]',
      ),
    )
      .filter((el) => !el.closest(OURS) && el.checkVisibility())
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 4 &&
          r.top < innerHeight * 2 &&
          r.left >= 0 &&
          r.right <= innerWidth
        );
      })
      .slice(0, 300)
      .map((el) => ({ el, was: box(el) }));
    return controls.length;
  };
  /** Forget the controls that move on their own. */
  const settleControls = () => {
    controls = controls.filter(
      ({ el, was }) =>
        el.isConnected &&
        Math.abs(box(el)[0] - was[0]) < 2 &&
        Math.abs(box(el)[1] - was[1]) < 2,
    );
  };
  const movedControls = () => {
    const moved = controls.filter(({ el, was }) => {
      if (!el.isConnected || !el.checkVisibility()) return false;
      const [x, w] = box(el);
      return (
        Math.abs(x - was[0]) > 8 ||
        Math.abs(w - was[1]) > Math.max(12, was[1] * 0.25)
      );
    });
    return {
      count: moved.length,
      examples: moved
        .slice(0, 3)
        .map(({ el }) =>
          (el.innerText || el.getAttribute('aria-label') || el.tagName)
            .trim()
            .slice(0, 30),
        ),
    };
  };

  const clock = { t0: 0, first: 0, last: 0 };
  const watch = () => {
    clock.t0 = performance.now();
    clock.first = 0;
    clock.last = 0;
    let known = 0;
    const tick = () => {
      let n = 0;
      for (const t of texts(document.body))
        if (
          t.nodeType === 3 &&
          t.nodeValue.includes('※') &&
          /※[一-龥]{4}/.test(t.nodeValue)
        )
          n++;
      if (n > known) {
        const now = performance.now() - clock.t0;
        if (!clock.first) clock.first = now;
        clock.last = now;
        known = n;
      }
      clock.timer = setTimeout(tick, 100);
    };
    tick();
  };
  window.__rs = {
    truth,
    rendered,
    where,
    pushedOut,
    snapControls,
    settleControls,
    movedControls,
    watch,
    clock: () => ({
      first: clock.first,
      last: clock.last,
      now: performance.now() - clock.t0,
    }),
    overflow: () =>
      Math.max(
        0,
        document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
  };
})();
