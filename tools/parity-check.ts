// Step-zero assertion script for Token Radar Fase 3 (S1).
// Verifies the snapshot and reconciliation numbers BEFORE dashboard/app.js is touched,
// and proves the dashboard's data.js carries exactly the numbers the model computes.
// Usage: node tools/parity-check.ts --snapshot <path-to-snapshot.json> --data out/data.js
// Exit 0 when every assertion passes, 1 otherwise. No writes, no network.
import { readFileSync } from 'node:fs';
import { buildRadar, impliedValue, isPreToken, parseSnapshot, setAsideRows } from '../lib/model.ts';

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const snapshotPath = arg(
  'snapshot',
  '/home/hatch/workspace/goals/juara-1-make-fun/hidden_files/token-radar-01-kit/input/snapshot.json',
);
const dataPath = arg('data', 'out/data.js');

const failures: string[] = [];
const passes: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes.push(name);
  else failures.push(`${name}: ${detail}`);
}

const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
const { board, radar } = buildRadar(snapshot, undefined, radarShaPlaceholder());
function radarShaPlaceholder(): string {
  // buildRadar takes the snapshot SHA as an argument; the real run passes the file bytes' hash.
  // For the numbers below the hash value itself is irrelevant, only that it is a 64-hex string.
  return '0'.repeat(64);
}

// data.js as shipped: window.RADAR={...};
const dataText = readFileSync(dataPath, 'utf8');
const dataMatch = dataText.match(/^window\.RADAR=(\{.*\});\n?$/s);
if (dataMatch === null) {
  failures.push('data_js_parse: out/data.js is not window.RADAR={...};');
  process.stdout.write(`${failures.join('\n')}\n0 passed, ${failures.length} failed\n`);
  process.exit(1);
}
const data = JSON.parse(dataMatch[1]!) as typeof radar;

// 1. Snapshot shape: 758 protocols, 342 pre-token + 416 live.
const pre = snapshot.protocols.filter(isPreToken);
const live = snapshot.protocols.filter((p) => !isPreToken(p));
check('snapshot_counts', snapshot.protocols.length === 758 && pre.length === 342 && live.length === 416,
  `protocols=${snapshot.protocols.length} pre=${pre.length} live=${live.length}`);

// 2. TVL reconciles: total = pre + live, exact dollars.
const preTvl = pre.reduce((a, p) => a + p.tvl_usd, 0);
const liveTvl = live.reduce((a, p) => a + p.tvl_usd, 0);
check('tvl_reconciles', preTvl === 135800922716 && liveTvl === 329898383150 && preTvl + liveTvl === 465699305866,
  `pre=$${preTvl} live=$${liveTvl} total=$${preTvl + liveTvl}`);

// 3. Calibration: multiple 0.2460 (stored 0.246), n=119 live non-CEX.
check('calibration', radar.calibration.multiple === 0.246 && radar.calibration.n === 119,
  `multiple=${radar.calibration.multiple} n=${radar.calibration.n}`);

// 4. Board shape: 178 rows = 40 watchlist + 138 early, 72 set aside.
check('board_shape', board.length === 178 && radar.watchlist_size === 40 && radar.early_size === 138 && radar.set_aside_size === 72,
  `board=${board.length} watchlist=${radar.watchlist_size} early=${radar.early_size} set_aside=${radar.set_aside_size}`);

// 5. Every board row's implied value equals a fresh recompute of the model, exactly.
let worst = 0;
let worstSlug = '';
for (const row of board) {
  const p = snapshot.protocols.find((x) => x.slug === row.slug)!;
  const again = impliedValue(p, snapshot.as_of, radar.model);
  const diff = Math.abs(again.implied - row.implied_value_usd);
  if (diff > worst) { worst = diff; worstSlug = row.slug; }
}
check('board_implied_exact', worst === 0, `worst diff ${worst} at ${worstSlug}`);

// 6. data.js rows carry exactly the board's implied values (parity baseline, < 1e-9).
let worstData = 0;
let worstDataSlug = '';
for (const row of data.rows) {
  const b = board.find((x) => x.slug === row.slug);
  if (b === undefined) { worstData = Infinity; worstDataSlug = row.slug; break; }
  const diff = Math.abs(row.implied_value_usd - b.implied_value_usd);
  if (diff > worstData) { worstData = diff; worstDataSlug = row.slug; }
}
check('data_js_parity', data.rows.length === 178 && worstData === 0, `rows=${data.rows.length} worst diff ${worstData} at ${worstDataSlug}`);

// 7. Rank 1 is Steakhouse Financial at $534,937,903.
check('rank_1', board[0]!.slug === 'steakhouse-financial' && board[0]!.implied_value_usd === 534937903,
  `rank1=${board[0]!.slug} $${board[0]!.implied_value_usd}`);

// 8. Top 10 has no wrapped / staked / bridged / CEX row.
const badTop = board.slice(0, 10).filter((r) =>
  /\b(wrapped|staked|staking)\b/i.test(r.name) ||
  ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX'].includes(r.category ?? '') ||
  /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/.test(r.name));
check('top10_clean', badTop.length === 0, badTop.map((r) => r.slug).join(', '));

// 9. data.js integrity block matches the recomputed reconciliation (except the SHA,
//    which depends on the exact snapshot bytes this run hashed).
check('data_js_integrity',
  data.integrity.total_protocols === 758 &&
  data.integrity.pre_token_count === 342 &&
  data.integrity.live_token_count === 416 &&
  data.integrity.total_tvl_usd === 465699305866 &&
  data.integrity.pre_token_tvl_usd === 135800922716 &&
  data.integrity.live_token_tvl_usd === 329898383150 &&
  data.integrity.watchlist_count === 40 &&
  /^[0-9a-f]{64}$/.test(data.integrity.snapshot_sha256),
  `sha=${data.integrity.snapshot_sha256.slice(0, 12)}...`);

// 10. data.js carries the 72 set-aside rows with their exact fail reasons,
// recomputed from the snapshot by the same rule (length, order, reasons).
const recomputedSetAside = setAsideRows(snapshot);
let setAsideOk =
  data.set_aside_rows.length === 72 && radar.set_aside_size === 72 && recomputedSetAside.length === 72;
if (setAsideOk) {
  for (let i = 0; i < 72; i++) {
    const a = data.set_aside_rows[i]!;
    const b = recomputedSetAside[i]!;
    if (a.slug !== b.slug || a.name !== b.name || a.tvl_usd !== b.tvl_usd || JSON.stringify(a.reasons) !== JSON.stringify(b.reasons)) {
      setAsideOk = false;
      break;
    }
  }
}
check('data_js_set_aside', setAsideOk, `rows=${data.set_aside_rows.length} set_aside_size=${radar.set_aside_size}`);

// 11. Ratio quartiles: p25/p75 of the live mcap/TVL ratios (nearest-rank),
// the Bear/Bull ends of a row's valuation interval.
const calSet = snapshot.protocols.filter(
  (p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX',
);
const ratios = calSet.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
const quartile = (f: number): number => Math.round(ratios[Math.floor((ratios.length - 1) * f)]! * 1e4) / 1e4;
check(
  'calibration_quartiles',
  radar.calibration.ratio_p25 === quartile(0.25) &&
    radar.calibration.ratio_p75 === quartile(0.75) &&
    data.calibration.ratio_p25 === quartile(0.25) &&
    data.calibration.ratio_p75 === quartile(0.75),
  `p25=${radar.calibration.ratio_p25} p75=${radar.calibration.ratio_p75}`,
);

// 12. Top 20 order is the S2 order (no new entrant, no reshuffle on defaults).
const TOP20_S2 = [
  'steakhouse-financial', 'gauntlet', 'veda', 'usdd', 'upshift', 'nonce-capital', 'onre',
  'bittensor-dtao', 'symbiotic', 'opentrade', 'rockawayx', 'plume-vaults', 'hive-protocol',
  'hyperithm', 'k3-capital', 'lightning-network', 'r25', 'b14g', 'lagoon', 'clearstar',
];
check(
  'top20_unchanged',
  board.slice(0, 20).every((r, i) => r.slug === TOP20_S2[i]) &&
    data.rows.slice(0, 20).every((r, i) => r.slug === TOP20_S2[i]),
  `top20=${board.slice(0, 20).map((r) => r.slug).join(',')}`,
);

// 13. Chain inventory for the S1 chain filter (info only, never a failure).
const chainCounts = new Map<string, number>();
for (const row of data.rows) for (const c of row.chains) chainCounts.set(c, (chainCounts.get(c) ?? 0) + 1);
const chains = [...chainCounts.entries()].sort((a, b) => b[1] - a[1]);
process.stdout.write(`INFO distinct chains in board rows: ${chains.length}\n`);
process.stdout.write(`INFO top chains: ${chains.slice(0, 12).map(([c, n]) => `${c}(${n})`).join(', ')}\n`);
const liveChains = new Set<string>();
for (const row of data.live) for (const c of row.chains) liveChains.add(c);
process.stdout.write(`INFO distinct chains in live rows: ${liveChains.size}\n`);

for (const p of passes) process.stdout.write(`PASS ${p}\n`);
for (const f of failures) process.stdout.write(`FAIL ${f}\n`);
process.stdout.write(`${passes.length} passed, ${failures.length} failed\n`);
process.exit(failures.length > 0 ? 1 : 0);
