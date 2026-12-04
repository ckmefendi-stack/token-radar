# Token Radar — a pre-token launch radar (token-radar-01)

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ckmefendi-stack/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ckmefendi-stack/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for the make.fun bounty
[`token-radar-01`](https://make.fun/bounty/token-radar-01): a dashboard that
ranks protocols whose token does not exist yet by an implied value, and shows
a reader how to farm each one. $1,325 in prizes, 1st place $1,000.

## What it does

`main.ts` (Node 22, standard library only) reads the sealed snapshot at
`/input/snapshot.json`, scores every pre-token protocol with the model in
`lib/model.ts`, writes the ranked board to `/output/board.json`, writes the
dashboard's data beside the page, copies `dashboard/` and `screenshots/` to
`/output`, and writes `/output/dossier.json` with the vendored make.fun
library.

## The model (radar-2)

`implied = round(TVL × multiple × growthMult × maturityMult)`

- `multiple` — **measured, not guessed**: the median market-cap / TVL ratio
  of the 119 live, non-CEX protocols in the same snapshot that record a
  market cap (0.2460). Computed at run time; the dashboard prints the set
  size beside it.
- `growthMult = 1 + clamp(change_7d, −60, 120)/100 × 0.5` — the clamp exists
  because one protocol in the snapshot moved +4,448% in a week.
- `maturityMult = 0.6 + min(age_days, 1095)/1095 × 0.4` — age is the time
  since DefiLlama first listed the protocol, the best record of how long it
  has run with no token; unknown age uses 365 days.
- The program validates itself: it splits the calibration set in two by slug
  hash, fits the median on one half and predicts the other half's market
  caps. Hold-out median miss is ×5.06 / ×5.16 — the dashboard prints that
  error bar next to the formula instead of hiding it.

## The board

178 rows: the 40-protocol watchlist, plus **every** pre-token protocol below
the $50M floor that passes the house's own watchlist exclusion rule (138).
72 below-floor protocols were set aside as wrapped, staked or bridged
products of a token that already trades, and 416 live-token protocols are
shown in their own view with their recorded market caps — the board never
mixes a market fact with a model estimate. No protocol name is special-cased.

See [`ANALYSIS.md`](ANALYSIS.md) for the full snapshot analysis, the
reconciliation, and the alternatives that were tested and rejected
(category medians, log-log regression).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
node tools/validate.ts --out out --snapshot <path-to-snapshot.json>
```

`tools/validate.ts` re-implements the gate's seven rows locally
(dashboard files, board, sort order, watchlist coverage, farm steps,
screenshots, dossier match). Two runs of `main.ts` write byte-identical
output.

## Status

Fase 1 done: data pipeline + transparent scoring model, local gate 7/7.
Fase 2 done (2026-11-22): integrity strip on the dashboard, farm-plan
totals + per-protocol "why" lines in the detail view, and fresh screenshots
of the radar-2 board (see ANALYSIS.md §8). Local gate still 7/7, two runs
byte-identical. Remaining before submit: create the GitHub repo under
ckmefendi-stack, add the three live make.fun badges, run the official
`check`, and bundle the build transcript.

Fase 3A / S1 done (2026-11-25, local candidate, NOT submitted): one state +
one derive pipeline, chain filter, pins/watchlist, CSV/JSON export, 3 themes,
prominent weekly actions — model frozen, parity worst diff 0 over 178 rows.
Regression 16 passed / 0 failed / 4 skipped (compare + sandbox are S2),
local gate 7/7, two runs byte-identical (see ANALYSIS.md §9).

Fase 3C / S3 done (2026-12-04, local candidate, NOT submitted): coverage audit
+ decision-grade farm plans. The pre-build gate (3 Dec) failed the expansion
plan — only 20 unscored protocols pass the house rule, the gate required ≥60 —
so no new rows were added: the board stays 178 rows, audited 274 of 758, with
all 96 quarantined rows listed with their exact fail reasons. 8 archetype
playbooks, per-row Bear/Base/Bull NetReturn + break-even from the hold-out
p25/p75 interval, valuation decomposition + p25/p75 interval in every detail
view, curator double-count caveat. Model frozen (0.2460, same board values —
0 value diffs vs S2), parity 12/12, regression 34/34, local gate 7/7, two runs
byte-identical (see ANALYSIS.md §10).

## License

MIT — see `LICENSE`.
