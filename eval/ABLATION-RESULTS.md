# OpenRead - Harness Ablation (decay check)

Offline, deterministic, 23 fixtures, no network. Counts are fixtures still showing the defect after the pipeline (lower is better).

| Component removed | Preamble | Echo | Simplified leak | Total defects | Delta | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| none (baseline) | 0 | 0 | 0 | 0 | - | - |
| preamble | 8 | 0 | 0 | 8 | +8 | KEEP (removal adds defects) |
| echo | 0 | 2 | 0 | 2 | +2 | KEEP (removal adds defects) |
| buffer | 8 | 2 | 0 | 10 | +10 | KEEP (removal adds defects) |
| opencc | 0 | 0 | 7 | 7 | +7 | KEEP (removal adds defects) |

_preamble = cleanAIArtifacts narration/quote stripping; echo = stripEcho; buffer = reluctant opening buffer (flush on first delta); opencc = Simplified->Traditional transform._
