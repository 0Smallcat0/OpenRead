/**
 * An extension against 50 real pages.
 *
 *   node eval/realsites/run.mjs --ext openread
 *   node eval/realsites/run.mjs --ext rival --dir <unpacked Read Frog>
 *   node eval/realsites/run.mjs --ext immersive --dir <unpacked Immersive Translate>
 *   node eval/realsites/report.mjs
 *
 * --only a,b   those targets      --shard 0/3   a third of the list
 * --out DIR    where results and screenshots go (default .output/realsites)
 *
 * Every target is opened in a throwaway profile, translated the way a reader
 * does it (the toolbar message, or the other extension's own Alt+E), and read
 * down five screens. See `stand-in.mjs` for why both get the same translator
 * and `in-page.js` for what counts as a paragraph.
 *
 * The other extension is not our code: give this a machine or container with
 * nothing of yours on it.
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startStandIn } from './stand-in.mjs';
import { coverage } from './score.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const EXT = arg('ext', 'openread');
const DIR = resolve(arg('dir', '.output/chrome-mv3'));
const OUT = resolve(arg('out', '.output/realsites'));
const ONLY = arg('only', '')?.split(',').filter(Boolean);
const [SHARD, SHARDS] = arg('shard', '0/1').split('/').map(Number);
const CHROME =
  process.env.OPENREAD_CHROME ??
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : '/usr/bin/google-chrome');
const SCREENS = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inPage = readFileSync(new URL('./in-page.js', import.meta.url), 'utf8');
const targets = JSON.parse(
  readFileSync(new URL('./urls.json', import.meta.url), 'utf8'),
)
  .filter((t) => !ONLY.length || ONLY.includes(t.id))
  .filter((_, i) => i % SHARDS === SHARD);

mkdirSync(join(OUT, EXT), { recursive: true });
if (!existsSync(DIR)) throw new Error(`No extension at ${DIR}`);

const api = await startStandIn();
const port = 9500 + ({ rival: 50, immersive: 25 }[EXT] ?? 0) + SHARD;
const profile = mkdtempSync(join(tmpdir(), `realsites-${EXT}-`));
const chromeProcess = spawn(
  CHROME,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    '--lang=en-US',
    '--mute-audio',
    ...(process.env.OPENREAD_HEADLESS ? ['--headless=new'] : []),
    '--autoplay-policy=no-user-gesture-required',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ...(EXT !== 'openread'
      ? [
          `--host-resolver-rules=MAP edge.microsoft.com:443 127.0.0.1:${api.tlsPort}`,
          '--ignore-certificate-errors',
        ]
      : []),
    'about:blank',
  ],
  {
    stdio: 'ignore',
    // Nothing of this shell's environment: it may hold tokens.
    env: {
      PATH: process.env.PATH,
      HOME: profile,
      DISPLAY: process.env.DISPLAY,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
    },
  },
);

let browser;
for (let i = 0; i < 90 && !browser; i++) {
  await sleep(1000);
  browser = await puppeteer
    .connect({
      browserURL: `http://127.0.0.1:${port}`,
      defaultViewport: null,
      protocolTimeout: 60000,
    })
    .catch(() => undefined);
}
const root = await browser.target().createCDPSession();
const { id } = await root.send('Extensions.loadUnpacked', { path: DIR });
await sleep(3000);
const workerOf = async () => {
  const target = await browser.waitForTarget(
    (t) => t.type() === 'service_worker' && t.url().includes(id),
    { timeout: 20000 },
  );
  return target.worker();
};
const inWorker = async (fn, ...args) => {
  for (let i = 0; ; i++) {
    try {
      return await (await workerOf()).evaluate(fn, ...args);
    } catch (error) {
      if (i === 2) throw error;
      await sleep(1000);
    }
  }
};

if (EXT === 'openread') {
  await inWorker(async (base) => {
    await chrome.storage.sync.set({
      engine: 'openai',
      apiBaseUrl: `${base}/v1`,
      apiModel: 'stand-in',
      targetLang: 'Traditional Chinese',
    });
    await chrome.storage.local.set({ apiKey: 'sk-not-a-key' });
  }, `http://127.0.0.1:${api.httpPort}`);
} else if (EXT === 'immersive') {
  await startImmersive();
} else {
  await inWorker(async () => {
    const { config } = await chrome.storage.local.get('config');
    config.language.targetCode = 'zh-Hant';
    config.videoSubtitles.platforms.youtube = 'auto';
    // A fresh install answers the first press with "Log in to use Built-in AI".
    // This is the button beside it, "Use machine translation".
    // Its own rule translates Hacker News on load, and the press would undo it.
    config.pageTranslation.page.autoTranslatePatterns = [];
    config.pageTranslation.providerId = 'microsoft-translate-default';
    config.videoSubtitles.providerId = 'microsoft-translate-default';
    await chrome.storage.local.set({ config });
  });
  await sleep(1500);
}

/**
 * A fresh install answers the first click with a sign-in dialog. Its other
 * button, "Switch to machine translation", leads to the Microsoft engine,
 * which is the one the stand-in answers for.
 */
async function startImmersive() {
  const page = await browser.newPage();
  await page.goto('https://paulgraham.com/greatwork.html', {
    waitUntil: 'domcontentloaded',
  });
  await sleep(4000);
  await clickBall(page);
  await sleep(5000);
  // The dialog is centred; its button sits 94 px above the middle.
  const middle = await page.evaluate(() => innerHeight / 2);
  await page.mouse.click(822, middle - 94);
  await sleep(4000);
  await inWorker(async () => {
    const { fullLocalUserConfig } = await chrome.storage.local.get();
    await chrome.storage.local.set({
      fullLocalUserConfig: {
        ...fullLocalUserConfig,
        targetLanguage: 'zh-TW',
        translationService: 'bing',
        userTranslationServices: { translationService: 'bing-free' },
        updatedAt: new Date().toISOString(),
        localUpdatedAt: new Date().toISOString(),
      },
    });
  });
  await sleep(1500);
  await page.close();
}

/** The floating button, where it sits in a window of this size. */
async function clickBall(page) {
  await page.mouse.move(1243, 353);
  await sleep(500);
  await page.mouse.click(1243, 353);
}

const press = async (page) => {
  if (EXT === 'immersive') return clickBall(page);
  if (EXT === 'rival') {
    // A page that focuses its search box on load would swallow the keys.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.down('Alt');
    await page.keyboard.press('KeyE');
    await page.keyboard.up('Alt');
    return;
  }
  await inWorker(async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
    });
    await chrome.tabs.sendMessage(tab.id, { type: 'TRANSLATE_PAGE' });
  });
};
const shot = (page, target, name) =>
  page
    .screenshot({
      path: join(OUT, EXT, `${target.id}-${name}.jpg`),
      type: 'jpeg',
      quality: 55,
    })
    .catch(() => undefined);

/** Until nothing new has arrived for `quiet` ms. */
const settled = async (page, quiet = 2000, limit = 25000) => {
  const start = Date.now();
  for (;;) {
    await sleep(250);
    const c = await page.evaluate(() => window.__rs.clock());
    if (Date.now() - start > limit) return;
    if (
      c.now - Math.max(c.last, 0) > (c.first ? quiet : 9000) &&
      Date.now() - start > quiet
    )
      return;
  }
};

async function runPage(page, target, row) {
  const response = await page.goto(target.url, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  row.status = response?.status() ?? 0;
  await sleep(6000);
  await page.evaluate(inPage);
  row.title = (await page.title()).slice(0, 80);
  await page.evaluate(() => window.__rs.snapControls());
  await sleep(1500);
  await page.evaluate(() => window.__rs.settleControls());
  const overflowBefore = await page.evaluate(() => window.__rs.overflow());
  await shot(page, target, 'before');

  await page.evaluate(() => window.__rs.watch());
  await press(page);
  await settled(page);
  const clock = await page.evaluate(() => window.__rs.clock());
  row.firstMs = Math.round(clock.first);
  row.screenMs = Math.round(clock.last);
  await shot(page, target, 'after');
  row.moved = await page.evaluate(() => window.__rs.movedControls());

  const truth = new Map();
  const ids = new Set();
  let clipped = 0,
    covered = 0;
  const examples = [];
  for (let screen = 0; screen < SCREENS; screen++) {
    if (screen > 0) {
      const more = await page.evaluate(() => {
        const was = scrollY;
        scrollBy({ top: innerHeight * 0.9, behavior: 'instant' });
        return scrollY > was + 20;
      });
      if (!more) break;
      await sleep(700);
      await settled(page, 1500, 12000);
    }
    const seen = await page.evaluate(() => ({
      truth: window.__rs.truth(),
      rendered: window.__rs.rendered(),
    }));
    for (const text of seen.truth) truth.set(text, true);
    for (const one of seen.rendered.ids) ids.add(one);
    clipped += seen.rendered.clipped;
    covered += seen.rendered.covered;
    examples.push(...seen.rendered.examples);
    if (screen === 2) await shot(page, target, 'scrolled');
  }
  const sources = [...ids].map((i) => api.sources.get(i) ?? '');
  const first = coverage([...truth.keys()], sources);
  // Neither extension owes the reader a paragraph the page moved out of reach.
  const gone = await page.evaluate(
    (all) => all.filter((t) => window.__rs.pushedOut(t)),
    first.missed,
  );
  const score = coverage(
    [...truth.keys()].filter((t) => !gone.includes(t)),
    sources,
  );
  score.missed = score.missed.slice(0, 12).map((t) => t.slice(0, 100));
  Object.assign(row, score, {
    clipped,
    covered,
    examples: examples.slice(0, 6),
  });
  row.missedAt = await page.evaluate(
    (all) => all.map((t) => window.__rs.where(t)),
    row.missed.slice(0, 5),
  );
  row.overflow = Math.max(
    0,
    (await page.evaluate(() => window.__rs.overflow())) - overflowBefore,
  );
}

async function runPdf(page, target, row) {
  await page
    .goto(target.url, { waitUntil: 'domcontentloaded', timeout: 90000 })
    .catch(() => undefined);
  await sleep(9000);
  row.openedAs = page.url().slice(0, 100);
  if (EXT !== 'openread') {
    // Its content script sits in Chrome's own viewer and offers to send the
    // file to its website; nothing is translated here.
    await shot(page, target, 'before');
    await press(page);
    await sleep(6000);
    await shot(page, target, 'after');
    const found = await page
      .evaluate(
        () => (document.body?.innerText.match(/※[一-龥]{4}/g) ?? []).length,
      )
      .catch(() => 0);
    Object.assign(row, {
      paragraphs: 0,
      translated: found,
      share: 0,
      missed: [],
      note: 'no translation in the PDF viewer',
    });
    return;
  }
  await page.waitForSelector('.textLayer span', { timeout: 40000 });
  await sleep(1500);
  await page.evaluate(inPage);
  await shot(page, target, 'before');
  await page.evaluate(() => window.__rs.watch());
  await press(page);
  await settled(page, 3000, 40000);
  const clock = await page.evaluate(() => window.__rs.clock());
  row.firstMs = Math.round(clock.first);
  for (let n = 1; n <= 3; n++) {
    await page.evaluate(
      (k) =>
        document
          .querySelector(`.page[data-page-number="${k}"]`)
          ?.scrollIntoView(),
      n,
    );
    await sleep(1500);
    await settled(page, 3000, 40000);
    if (n === 1)
      await page.evaluate(() =>
        document.querySelector('.oit-pdf-translation')?.scrollIntoView(),
      );
    if (n === 1) await shot(page, target, 'after');
  }
  row.screenMs = Math.round(
    (await page.evaluate(() => window.__rs.clock())).last,
  );
  const seen = await page.evaluate(() => {
    const pages = [1, 2, 3]
      .map((k) => document.querySelector(`.page[data-page-number="${k}"]`))
      .filter(Boolean);
    return {
      // The text layer, a line at a time: a long line is prose.
      lines: pages
        .flatMap((p) =>
          Array.from(p.querySelectorAll('.textLayer span')).map((s) =>
            s.textContent.trim(),
          ),
        )
        .filter(
          (t) =>
            t.length >= 40 &&
            (t.match(/[a-z]/gi) ?? []).length > t.length * 0.6,
        ),
      ids: Array.from(document.body.innerText.matchAll(/※([一-龥]{4})/g)).map(
        (m) => m[1],
      ),
    };
  });
  Object.assign(
    row,
    coverage(
      seen.lines,
      seen.ids.map((i) => api.sources.get(i) ?? ''),
    ),
  );
}

/** YouTube reloads itself now and then in a profile it has not seen before. */
async function runVideo(page, target, row) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await watchVideo(page, target, row);
    } catch (error) {
      if (attempt === 3 || !/context was destroyed/.test(String(error)))
        throw error;
    }
  }
}

async function watchVideo(page, target, row) {
  await page.goto(target.url, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  // Ready when the film itself runs: an advertisement has no captions.
  await page
    .waitForFunction(
      () =>
        document.querySelector('.ytp-subtitles-button') &&
        !document.querySelector('.ad-showing') &&
        document.querySelector('video')?.currentTime > 2,
      { timeout: 90000, polling: 1000 },
    )
    .catch(() => undefined);
  await page.evaluate(inPage);
  row.title = (await page.title()).slice(0, 80);
  row.playing = await page.evaluate(() => {
    const v = document.querySelector('video');
    return {
      time: v?.currentTime ?? 0,
      cc: Boolean(document.querySelector('.ytp-subtitles-button')),
      text:
        document
          .querySelector(
            '.ytp-error, ytd-enforcement-message-view-model, .playability-reason',
          )
          ?.innerText?.slice(0, 80) ?? '',
    };
  });
  await shot(page, target, 'before');
  await page.evaluate(() => window.__rs.watch());
  await page.evaluate(() => {
    const b = document.querySelector('.ytp-subtitles-button');
    if (b && b.getAttribute('aria-pressed') !== 'true') b.click();
  });
  let shown = 0,
    translated = 0,
    first = 0;
  const start = Date.now();
  // An advertisement plays before the captions do, so the clock may start late.
  while (Date.now() - start < 60000 && shown < 50) {
    await sleep(500);
    const s = await page.evaluate(() => {
      const player = document.querySelector('#movie_player');
      const cc = document.querySelector('.ytp-subtitles-button');
      const on = cc?.getAttribute('aria-pressed') === 'true';
      if (cc && !on) cc.click();
      const all = [];
      const walk = (r) => {
        for (const e of r.querySelectorAll('*')) {
          if (e.shadowRoot) {
            all.push(e.shadowRoot.textContent);
            walk(e.shadowRoot);
          }
        }
      };
      if (player) walk(player);
      const text = `${player?.innerText ?? ''} ${all.join(' ')}`;
      const own = document.querySelector(
        '.ytp-caption-segment, .oit-subs:not([hidden]), [class*="subtitles-view"]',
      );
      return {
        // Short lines carry no id; the filler starts the same way.
        marker: /※[一-龥]{4}|這是/.test(text),
        // An advertisement can start late and has captions of its own.
        caption:
          on &&
          !document.querySelector('.ad-showing') &&
          Boolean(own?.textContent.trim()),
        t: document.querySelector('video')?.currentTime ?? 0,
        text: own?.textContent.trim().slice(0, 80) ?? '',
      };
    });
    if (s.marker || s.caption) shown++;
    if (s.marker) {
      translated++;
      first ||= Date.now() - start;
    }
    if (s.caption && !s.marker) (row.bare ??= []).push([s.t, s.text]);
    row.endTime = s.t;
  }
  await shot(page, target, 'after');
  Object.assign(row, {
    paragraphs: shown,
    translated,
    share: shown ? translated / shown : 0,
    firstMs: first,
    missed: [],
  });
}

const errorsOf = async (page, bucket) => {
  const cdp = await page.createCDPSession();
  await cdp.send('Runtime.enable');
  const mine = (stack, url) =>
    (url ?? '').includes(id) ||
    (stack?.callFrames ?? []).some((f) => f.url.includes(id));
  cdp.on('Runtime.exceptionThrown', ({ exceptionDetails: e }) => {
    if (mine(e.stackTrace, e.url))
      bucket.push(`${e.text} ${e.exception?.description ?? ''}`.slice(0, 200));
  });
  cdp.on('Runtime.consoleAPICalled', (e) => {
    if (e.type === 'error' && mine(e.stackTrace))
      bucket.push(
        e.args
          .map((a) => a.value ?? a.description ?? '')
          .join(' ')
          .slice(0, 200),
      );
  });
};

for (const target of targets) {
  const row = { id: target.id, ext: EXT, errors: [] };
  const page = await browser.newPage();
  await page.bringToFront();
  try {
    await errorsOf(page, row.errors);
    const work = { page: runPage, pdf: runPdf, youtube: runVideo }[target.kind](
      page,
      target,
      row,
    );
    await Promise.race([
      work,
      sleep(240000).then(() => {
        throw new Error('gave up after 240 s');
      }),
    ]);
  } catch (error) {
    row.failure = String(error.message ?? error).slice(0, 200);
  }
  await page.close().catch(() => undefined);
  writeFileSync(
    join(OUT, EXT, `${target.id}.json`),
    JSON.stringify(row, null, 1),
  );
  console.log(
    `${target.id.padEnd(24)} ${String(row.translated ?? '-')}/${String(row.paragraphs ?? '-')}  first ${String(row.firstMs ?? '-')}  screen ${String(row.screenMs ?? '-')}  clip ${String(row.clipped ?? '-')} cover ${String(row.covered ?? '-')} moved ${String(row.moved?.count ?? '-')} over ${String(row.overflow ?? '-')} err ${String(row.errors.length)} ${row.failure ?? ''}`,
  );
}
await browser.close().catch(() => undefined);
chromeProcess.kill();
api.close();
process.exit(0);
