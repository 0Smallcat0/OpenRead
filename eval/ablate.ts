/**
 * Model-upgrade decay check: remove one harness component at a time, replay the
 * offline fixture set, and print the score with and without it.
 *
 * Why: "every component in a harness encodes an assumption about what the model
 * can't do on its own" (Rajasekaran, Anthropic, 2026-03). When the model under
 * OpenRead changes, a component whose removal leaves the score unchanged is a
 * candidate for deletion; one whose removal hurts stays, with the number as the
 * reason. Fully offline and deterministic (same fixtures as `pnpm eval`), so it
 * costs nothing. Run with `pnpm eval:ablate`; writes eval/ABLATION-RESULTS.md.
 *
 * To re-check against a new model, refresh eval/dataset/fixtures.json with that
 * model's raw outputs (see eval/capture-run.ts) and rerun.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamAssembler } from '../src/core/stream';
import { TraditionalTWTransform } from '../src/core/zh-convert';
import { hasPreamble, hasSimplifiedLeak, hasEcho } from './detectors';

interface Fixture {
  id: string;
  source: string;
  targetLang: string;
  rawOutput: string;
}
type Part = 'preamble' | 'echo' | 'buffer' | 'opencc';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  readFileSync(join(here, 'dataset', 'fixtures.json'), 'utf8'),
) as Fixture[];

const wantsTC = (t: string) =>
  t.includes('Traditional') || t.includes('繁體') || t.includes('Taiwan');

function replay(f: Fixture, removed: Part[]): string {
  const a = new StreamAssembler({
    source: f.source,
    transform:
      wantsTC(f.targetLang) && !removed.includes('opencc')
        ? new TraditionalTWTransform()
        : undefined,
    ablate: removed.filter((p): p is 'preamble' | 'echo' | 'buffer' => p !== 'opencc'),
  });
  let out = '';
  for (let i = 0; i < f.rawOutput.length; i += 3) out += a.push(f.rawOutput.slice(i, i + 3));
  return out + a.end();
}

/** Defect counts (lower is better) across the three eval metrics. */
function score(removed: Part[]) {
  const outs = fixtures.map((f) => ({ f, out: replay(f, removed) }));
  return {
    preamble: outs.filter((r) => hasPreamble(r.out)).length,
    echo: outs.filter((r) => hasEcho(r.f.source, r.out)).length,
    simplified: outs.filter((r) => wantsTC(r.f.targetLang) && hasSimplifiedLeak(r.out)).length,
  };
}

const base = score([]);
const total = (s: typeof base) => s.preamble + s.echo + s.simplified;
const rows: string[] = [];
const decision = (d: number) => (d > 0 ? 'KEEP (removal adds defects)' : 'no measurable effect here -> delete candidate');
rows.push(`| none (baseline) | ${base.preamble} | ${base.echo} | ${base.simplified} | ${total(base)} | - | - |`);
for (const part of ['preamble', 'echo', 'buffer', 'opencc'] as Part[]) {
  const s = score([part]);
  const d = total(s) - total(base);
  rows.push(`| ${part} | ${s.preamble} | ${s.echo} | ${s.simplified} | ${total(s)} | ${d >= 0 ? '+' : ''}${d} | ${decision(d)} |`);
}
const report = [
  '# OpenRead - Harness Ablation (decay check)',
  '',
  `Offline, deterministic, ${fixtures.length} fixtures, no network. Counts are fixtures still showing the defect after the pipeline (lower is better).`,
  '',
  '| Component removed | Preamble | Echo | Simplified leak | Total defects | Delta | Decision |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...rows,
  '',
  '_preamble = cleanAIArtifacts narration/quote stripping; echo = stripEcho; buffer = reluctant opening buffer (flush on first delta); opencc = Simplified->Traditional transform._',
  '',
].join('\n');
console.log(report);
writeFileSync(join(here, 'ABLATION-RESULTS.md'), report, 'utf8');
