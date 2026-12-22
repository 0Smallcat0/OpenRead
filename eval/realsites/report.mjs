/**
 * Four runs of `run.mjs` -> RESULTS.md, one row per target.
 *
 *   node eval/realsites/report.mjs --before DIR --first DIR --second DIR --rival DIR
 *        [--now DIR --immersive DIR]
 *
 * `--now` and `--immersive` are one pair of runs of the 30 pages, side by side
 * at the same hour. Each DIR holds the `<target id>.json` files of one run. The verdict is
 * computed here from the numbers and nowhere else, so nobody chose it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) throw new Error(`--${name} is missing`);
  return process.argv[at + 1];
};
const dirs = Object.fromEntries(
  ['before', 'first', 'second', 'rival'].map((name) => [name, arg(name)]),
);
const targets = JSON.parse(
  readFileSync(new URL('./urls.json', import.meta.url), 'utf8'),
);
const load = (run, id) => {
  const file = join(dirs[run], `${id}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};

const missed = (row) => row.paragraphs - row.translated;
/** Places where the page is worse to look at than before the press. */
const broken = (row) =>
  (row.clipped ?? 0) +
  (row.covered ?? 0) +
  (row.moved?.count ?? 0) +
  (row.overflow > 0 ? 1 : 0);
const measured = (row) => Boolean(row && !row.failure && row.paragraphs > 0);

/**
 * Text first: two paragraphs left in the original outweigh everything else.
 * Then a page that got damaged. Then the wait.
 */
function verdict(kind, own, rival) {
  if (!measured(own)) return 'not measured';
  if (kind === 'pdf' || kind === 'youtube') {
    if (kind === 'youtube' && !measured(rival)) return 'not compared';
    const gap = own.share - (rival?.share ?? 0);
    return gap > 0.1 ? 'ahead' : gap < -0.1 ? 'behind' : 'even';
  }
  if (!rival || rival.failure) return 'not compared';
  if (own.translated > 0 && rival.translated === 0) return 'ahead';
  const text = missed(rival) - missed(own);
  if (Math.abs(text) > 1) return text > 0 ? 'ahead' : 'behind';
  const layout = broken(rival) - broken(own);
  if (Math.abs(layout) > 2) return layout > 0 ? 'ahead' : 'behind';
  const wait = rival.screenMs - own.screenMs;
  return wait > 500 ? 'ahead' : wait < -500 ? 'behind' : 'even';
}

const text = (row) =>
  row && !row.failure && row.paragraphs !== undefined
    ? `${row.translated}/${row.paragraphs}`
    : '-';
const seconds = (ms) => (ms ? (ms / 1000).toFixed(1) : '-');
const link = (t) => `[${t.id}](${t.url})`;

const tally = {};
let same = 0;
let compared = 0;
const sum = { before: [0, 0], first: [0, 0], rival: [0, 0] };
const waits = { first: [], rival: [] };
const damage = { first: 0, rival: 0 };

const section = (kind, head, line) => {
  const rows = targets
    .filter((t) => t.kind === kind)
    .map((t) => {
      const r = Object.fromEntries(
        Object.keys(dirs).map((run) => [run, load(run, t.id)]),
      );
      const first = verdict(kind, r.first, r.rival);
      const second = verdict(kind, r.second, r.rival);
      tally[first] = (tally[first] ?? 0) + 1;
      if (measured(r.second)) {
        compared++;
        if (first === second) same++;
      }
      if (kind === 'page') {
        for (const run of ['before', 'first', 'rival']) {
          if (!r[run]?.paragraphs) continue;
          sum[run][0] += r[run].translated;
          sum[run][1] += r[run].paragraphs;
        }
        for (const run of ['first', 'rival']) {
          if (r[run]?.screenMs) waits[run].push(r[run].screenMs);
          if (r[run]) damage[run] += broken(r[run]);
        }
      }
      return `| ${[link(t), ...line(r), first].join(' | ')} |`;
    });
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows,
  ].join('\n');
};
const median = (all) =>
  [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)];
const percent = ([a, b]) => `${((100 * a) / b).toFixed(0)}% (${a} of ${b})`;

const pages = section(
  'page',
  [
    'Page',
    'OpenRead 2.24.0',
    'OpenRead now',
    'Read Frog',
    'Damage, OpenRead',
    'Damage, Read Frog',
    'Screen filled, OpenRead (s)',
    'Screen filled, Read Frog (s)',
    'OpenRead is',
  ],
  (r) => [
    text(r.before),
    text(r.first),
    text(r.rival),
    r.first ? broken(r.first) : '-',
    r.rival ? broken(r.rival) : '-',
    seconds(r.first?.screenMs),
    seconds(r.rival?.screenMs),
  ],
);
const pdfs = section(
  'pdf',
  [
    'PDF',
    'OpenRead 2.24.0',
    'OpenRead now',
    'Read Frog',
    'First paragraph, OpenRead (s)',
    'OpenRead is',
  ],
  (r) => [
    text(r.before),
    text(r.first),
    'none in the viewer',
    seconds(r.first?.firstMs),
  ],
);
const videos = section(
  'youtube',
  ['Video', 'OpenRead', 'Read Frog', 'OpenRead is'],
  (r) => [text(r.first), text(r.rival)],
);

/** The same pages against Immersive Translate, from a pair of runs of its own. */
function againstImmersive() {
  if (!process.argv.includes('--immersive')) return { line: '', body: '' };
  const read = (dir, id) => {
    const file = join(dir, `${id}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  };
  const total = { own: [0, 0], other: [0, 0] };
  const wait = { own: [], other: [] };
  const harm = { own: 0, other: 0 };
  const count = {};
  const rows = targets
    .filter((t) => t.kind === 'page')
    .map((t) => {
      const row = {
        own: read(arg('now'), t.id),
        other: read(arg('immersive'), t.id),
      };
      const result = verdict('page', row.own, row.other);
      count[result] = (count[result] ?? 0) + 1;
      for (const who of ['own', 'other']) {
        total[who][0] += row[who]?.translated ?? 0;
        total[who][1] += row[who]?.paragraphs ?? 0;
        if (row[who]?.screenMs) wait[who].push(row[who].screenMs);
        if (row[who]) harm[who] += broken(row[who]);
      }
      return `| ${[
        link(t),
        text(row.own),
        text(row.other),
        row.own ? broken(row.own) : '-',
        row.other ? broken(row.other) : '-',
        seconds(row.own?.screenMs),
        seconds(row.other?.screenMs),
        result,
      ].join(' | ')} |`;
    });
  const verdicts = Object.entries(count)
    .map(([name, n]) => `${name} ${n}`)
    .join(', ');
  return {
    line: `- **Against Immersive Translate 1.36.5, the 30 pages**: ${verdicts}. Text: OpenRead
  ${percent(total.own)}, Immersive Translate ${percent(total.other)}. Damage: ${harm.own} against
  ${harm.other}. First screen: ${seconds(median(wait.own))} s against ${seconds(median(wait.other))} s.
`,
    body: `## Pages, against Immersive Translate

A fresh install of Immersive Translate answers the first click with a sign-in
dialog. Its other button, "Switch to machine translation", leads to the
Microsoft engine, which needs no account; that is the engine used here, answered
by the same stand-in. It was started with its floating button and set to
Traditional Chinese. Both extensions ran at the same hour, twice: 27 of 30
verdicts were the same, and the other three went from behind, even and behind to
even, ahead and ahead. The table is the second pair, except The Register, which
turned both away that time. PDFs and videos were not run. Most of its damage is navigation pushed aside: it translates
menus too, which some readers will want.

| Page | OpenRead | Immersive Translate | Damage, OpenRead | Damage, Immersive | Screen filled, OpenRead (s) | Screen filled, Immersive (s) | OpenRead is |
|---|---|---|---|---|---|---|---|
${rows.join('\n')}

`,
  };
}
const immersive = againstImmersive();

const out = `# 50 real targets, OpenRead and its rivals side by side

Generated by \`report.mjs\` from the runs; do not edit by hand.

- **Text translated on the 30 pages**: OpenRead ${percent(sum.first)}, up from
  ${percent(sum.before)} in 2.24.0. Read Frog 1.70.0: ${percent(sum.rival)}.
- **Time until the first screen is translated** (median, same translator):
  OpenRead ${seconds(median(waits.first))} s, Read Frog ${seconds(median(waits.rival))} s.
- **Damage to the page** (text cut off or covered, controls pushed away, sideways
  scrolling), summed: OpenRead ${damage.first}, Read Frog ${damage.rival}.
- **Verdicts against Read Frog, 50 targets**: ${Object.entries(tally)
  .map(([name, n]) => `${name} ${n}`)
  .join(', ')}.
- **Repeat**: a second OpenRead run gave the same verdict on ${same} of ${compared} targets.
${immersive.line}
## How it was measured

Fresh Chrome profile, 1280 x 900, no accounts. The page is opened, translation is
started, and the reader scrolls down five screens. A paragraph counts when at
least 60% of it was in something translated and shown. Menus, footers, cookie
banners and buttons are not counted for either extension. The paragraph list is
read from the page in each run, so its length differs a little between runs.

**Every extension got the same stand-in translator**: a local server that
answers every request after 80 ms with Chinese filler of the usual length. The
table therefore compares what each extension finds, where it puts it and how it
queues it. It says nothing about the quality of a translation, or about the
speed of a real engine.

Pages and PDFs ran on a Linux server, the videos on a Windows PC, because
YouTube asks a server to sign in.

Read Frog was given its default Microsoft engine as the starting point, since a
fresh install asks for a login first, and its default hotkey.

"Damage" is the number of places on those five screens. The verdict looks at text
first (more than one paragraph apart), then damage (more than two places apart),
then the wait (more than half a second apart). For PDFs it is the text on the first three
pages. Read Frog offers to open a PDF on its own website instead; that site was
not tested. For videos it is the share of moments with a caption on screen that
had a translated line, sampled twice a second for up to 50 samples; the videos were
run once.

## Pages

${pages}

${immersive.body}## arXiv PDFs

${pdfs}

## YouTube captions

${videos}

## Run it again

\`\`\`
pnpm build
node eval/realsites/run.mjs --ext openread --dir .output/chrome-mv3 --out .output/first
node eval/realsites/run.mjs --ext rival --dir <unpacked Read Frog> --out .output/rival
node eval/realsites/run.mjs --ext immersive --dir <unpacked Immersive Translate> --out .output/immersive
node eval/realsites/report.mjs --before <dir> --first .output/first/openread --second <dir> --rival .output/rival/rival --now .output/first/openread --immersive .output/immersive/immersive
\`\`\`

Pages change, so the counts will too. Screenshots are written next to the
results and are not committed: they show other people's pages.
`;
writeFileSync(new URL('./RESULTS.md', import.meta.url), out);
console.log(out.split('\n').slice(4, 18).join('\n'));
