// The token radar's model, version radar-2: one snapshot of the protocol universe in, one ranked
// board out.
//
// What changed from the starter (radar-1), and why — see ANALYSIS.md for the numbers:
//  - The value multiple is MEASURED, not guessed. The starter multiplied TVL by a house guess of
//    0.25. This model computes the median market-cap / TVL ratio of the live-token protocols in
//    the same snapshot (non-CEX, with a recorded market cap; n=119, median 0.2460) at run time,
//    and prints the set size beside it. The multiple is a global scalar, so it scales the
//    dollars, never the rank order — the ranking itself comes from TVL x growth x maturity.
//  - The board has NO early cap. The starter ranked the watchlist plus the 160 biggest
//    pre-token protocols below the floor. This model ranks every pre-token protocol below the
//    floor that passes the house's own watchlist exclusion rule (138 of them), so the board is
//    40 + 138 = 178 rows and nothing is cut by an arbitrary top-N. The 72 below-floor
//    pre-token protocols the rule excludes are wrapped, staked or bridged products of a token
//    that already trades; ranking them as launch candidates would repeat the exact error the
//    watchlist rule exists to prevent.
//  - The program VALIDATES ITSELF. It splits the live-token calibration set in two by slug
//    hash, fits the median on one half, predicts the other half's market caps, and reports
//    the median miss factor (x4-5). The dashboard prints that error bar next to the formula
//    instead of hiding it. Two alternatives were tested and rejected on this same hold-out:
//    category medians (unstable across splits, absurd for thin categories — a single
//    observation would put an $11M-TVL protocol 3rd) and a log-log regression (better miss,
//    but it makes value grow sub-linearly with TVL and turns a one-line auditable formula
//    into a fitted curve).
//
// Implied value follows only from the snapshot's own figures:
//
//   multiple   = median(mcap_usd / tvl_usd) over live, non-CEX protocols with a market cap
//   growth     = clamp(change_7d, -60, 120) per cent   (null change_7d counts as 0)
//   growthMult = 1 + (growth / 100) x GROWTH_WEIGHT
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age_days unknown: 365)
//   implied    = max(1, round(tvl_usd x multiple x growthMult x maturity))
//
// No protocol name is ever special-cased: the same function scores every row. A protocol is
// pre-token when its record carries no token (no market cap, no CoinGecko id, no symbol); the
// snapshot's live-token protocols are kept apart and shown as the market's own values, never
// mixed into the ranked board. The board says a protocol "records no token", never that it
// has none: a record is not proof.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants: the shape of the formula, fixed and stated on the dashboard. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  /** The multiple measured from this snapshot's live set (see Calibration). */
  calibrated_multiple: number;
  /** How many live protocols the multiple was measured from. */
  calibration_n: number;
  /** Hold-out median miss factor of the multiple, both slug-hash splits. */
  holdout_median_miss_a: number;
  holdout_median_miss_b: number;
  /** Hold-out 75th-percentile miss factor, first split. */
  holdout_p75_miss_a: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  calibrated_multiple: 0,
  calibration_n: 0,
  holdout_median_miss_a: 0,
  holdout_median_miss_b: 0,
  holdout_p75_miss_a: 0,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    calibrated_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** The calibration the model measured from this snapshot's live set, with its own error bar. */
export interface Calibration {
  /** Median mcap/TVL over the calibration set. */
  multiple: number;
  /** Size of the calibration set. */
  n: number;
  /** Aggregate mcap / aggregate TVL over the same set, for comparison. */
  aggregate: number;
  /** Median mcap/TVL over ALL live protocols with a market cap (CEX included), for comparison. */
  all_live_median: number;
  /** 25th percentile of the live mcap/TVL ratios (nearest-rank): the Bear end of a row's interval. */
  ratio_p25: number;
  /** 75th percentile of the live mcap/TVL ratios (nearest-rank): the Bull end of a row's interval. */
  ratio_p75: number;
  /** Hold-out median miss factor, split A (fit on even slug hashes, test on odd). */
  holdout_median_miss_a: number;
  /** Hold-out 75th-percentile miss factor, split A. */
  holdout_p75_miss_a: number;
  /** Hold-out median miss factor, split B (the reverse split). */
  holdout_median_miss_b: number;
}

/** The snapshot's own reconciliation, computed from its protocols at run time: the
 *  totals must add up (pre-token + live-token = all), and the dashboard prints them
 *  beside the snapshot's SHA-256 so a reader can check the input bytes, not a claim. */
export interface Integrity {
  /** SHA-256 of the snapshot.json bytes this run read (empty when the caller did not pass it). */
  snapshot_sha256: string;
  total_protocols: number;
  pre_token_count: number;
  live_token_count: number;
  total_tvl_usd: number;
  pre_token_tvl_usd: number;
  live_token_tvl_usd: number;
  watchlist_tvl_usd: number;
  watchlist_count: number;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  integrity: Integrity;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  /** Protocols set aside below the floor for failing the watchlist exclusion rule. */
  set_aside_size: number;
  /** The set-aside pool itself, with each row's exact fail reasons (the audit drawer). */
  set_aside_rows: SetAsideRow[];
  calibration: Calibration;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** A deterministic 32-bit hash of a string, for the hold-out split (no randomness). */
function hash32(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol records a token and a market cap the calibration can use. */
function isCalibratable(p: SnapshotProtocol): boolean {
  return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

/**
 * The multiple, measured from the snapshot itself: the median market-cap / TVL ratio of the
 * live, non-CEX protocols that record a market cap. CEX tokens are excluded because an
 * exchange token is an equity proxy, not a protocol launch — and the board holds no CEX row.
 * The function also validates itself: it splits the set in two by slug hash, fits the median
 * on one half and predicts the other half's market caps, reporting the miss factor
 * max(pred/actual, actual/pred) for both splits. A miss of x5 means the typical prediction
 * is off by a factor of five either way — the honest error bar of any TVL-multiple model.
 */
export function calibrate(snapshot: Snapshot): Calibration {
  const live = snapshot.protocols.filter(isCalibratable);
  const set = live.filter((p) => p.category !== 'CEX');
  const ratios = set.map((p) => p.mcap_usd! / p.tvl_usd);
  const multiple = median(ratios);
  const aggregate =
    set.reduce((a, p) => a + p.mcap_usd!, 0) / set.reduce((a, p) => a + p.tvl_usd, 0);
  const allLiveMedian = median(live.map((p) => p.mcap_usd! / p.tvl_usd));

  const miss = (fit: SnapshotProtocol[], test: SnapshotProtocol[]): number[] => {
    const fitMultiple = median(fit.map((p) => p.mcap_usd! / p.tvl_usd));
    return test
      .map((p) => {
        const pred = Math.max(1, p.tvl_usd * fitMultiple);
        return Math.max(pred / p.mcap_usd!, p.mcap_usd! / pred);
      })
      .sort((a, b) => a - b);
  };
  const even = set.filter((p) => hash32(p.slug) % 2 === 0);
  const odd = set.filter((p) => hash32(p.slug) % 2 === 1);
  const missA = miss(even, odd);
  const missB = miss(odd, even);
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  // The ratio quartiles use the same sorted ratios the median came from
  // (nearest-rank: sorted[floor((n-1) * q)]). They are the Bear/Bull ends of a
  // row's valuation interval — the spread of the live set itself, not a new fit.
  const sortedRatios = [...ratios].sort((a, b) => a - b);
  const quartile = (q: number): number =>
    Math.round(sortedRatios[Math.floor((sortedRatios.length - 1) * q)]! * 1e4) / 1e4;
  return {
    multiple: Math.round(multiple * 1e4) / 1e4,
    n: set.length,
    aggregate: Math.round(aggregate * 1e4) / 1e4,
    all_live_median: Math.round(allLiveMedian * 1e4) / 1e4,
    ratio_p25: quartile(0.25),
    ratio_p75: quartile(0.75),
    holdout_median_miss_a: round2(missA[Math.floor(missA.length / 2)]!),
    holdout_p75_miss_a: round2(missA[Math.floor(missA.length * 0.75)]!),
    holdout_median_miss_b: round2(missB[Math.floor(missB.length / 2)]!),
  };
}

/** The three multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): { implied: number; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const base = protocol.tvl_usd * model.calibrated_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult));
  return { implied, growthPct, growthMult, maturityMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** Categories the watchlist rule treats as a wrapped, staked or bridged product. */
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
/** A whole word `wrapped`, `staked` or `staking` anywhere in the name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** A name that begins with an exchange's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Whether a protocol passes the house's own watchlist exclusion rule (the floor aside):
 * not a wrapped, staked or bridged product of a token that already trades, not a CEX, not
 * a versioned pool, not an exchange's product. `parentProtocol` is not one of the snapshot's
 * ten fields, so above the floor the watchlist itself — not this function — is authoritative.
 */
export function passesWatchlistRule(p: SnapshotProtocol): boolean {
  return (
    p.category !== null &&
    !EXCLUDED_CATEGORIES.has(p.category) &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

/** Every check of the watchlist rule one protocol fails, in plain words — the
 *  audit drawer lists these verbatim, so a row's exclusion is checkable, not asserted.
 *  A row can fail more than one check; the list names each one that fired. */
export function failReasons(p: SnapshotProtocol): string[] {
  const reasons: string[] = [];
  if (p.category === null) reasons.push('no category recorded');
  else if (EXCLUDED_CATEGORIES.has(p.category)) reasons.push(`category "${p.category}" is excluded`);
  if (VERSIONED.test(p.name)) reasons.push('name ends in a version marker');
  const wrapped = p.name.match(WRAPPED_WORD);
  if (wrapped !== null) reasons.push(`name contains "${wrapped[0].toLowerCase()}"`);
  const exchange = p.name.match(EXCHANGE_PREFIX);
  if (exchange !== null) reasons.push(`name starts with exchange name "${exchange[0]}"`);
  return reasons;
}

/** One set-aside protocol for the audit drawer: below the floor, pre-token, and
 *  failing the watchlist rule — with the exact reasons it failed. */
export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  reasons: string[];
}

/** The set-aside pool, strongest TVL first: the same loop buildBoard counts, so
 *  this list's length is exactly the board's set-aside size (72). Above-floor
 *  protocols are never in it — the board only ranks the watchlist above the floor. */
export function setAsideRows(snapshot: Snapshot): SetAsideRow[] {
  const watchlist = new Set(snapshot.watchlist);
  const rows: SetAsideRow[] = [];
  for (const p of snapshot.protocols) {
    if (watchlist.has(p.slug) || p.tvl_usd >= snapshot.floor_usd) continue;
    if (!isPreToken(p)) continue;
    if (passesWatchlistRule(p)) continue;
    rows.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      reasons: failReasons(p),
    });
  }
  rows.sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  return rows;
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): { board: BoardRow[]; earlySize: number; setAsideSize: number } {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot,
  // but the board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: EVERY pre-token protocol below the watchlist floor that passes the
  // watchlist's own exclusion rule. No TVL top-N cut, no hand-picking: a chosen protocol
  // stays chosen, and every protocol that passes the rule is in.
  let setAside = 0;
  for (const p of snapshot.protocols) {
    if (chosen.has(p.slug) || p.tvl_usd >= snapshot.floor_usd) continue;
    if (!isPreToken(p)) continue;
    if (!passesWatchlistRule(p)) {
      setAside++;
      continue;
    }
    chosen.set(p.slug, p);
  }
  const earlySize = chosen.size - snapshot.watchlist.length;

  const scored = [...chosen.values()].map((p) => {
    const { implied, growthPct, growthMult, maturityMult, age } = impliedValue(p, snapshot.as_of, model);
    return { p, implied, growthPct, growthMult, maturityMult, age };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const board = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      calibrated_multiple: model.calibrated_multiple,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
  return { board, earlySize, setAsideSize: setAside };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The weekly qualifying action, by category: the second use of the protocol, not a repeat deposit. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'Borrow a small amount against the deposit once, then repay it, so both sides of the market are used.';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'Swap once through the protocol\'s own router so the volume is counted on its own venue.';
  if (c.includes('perpetual') || c.includes('derivative')) return 'Open and close one small hedge so trading volume is recorded.';
  if (c.includes('bridge')) return 'Bridge a small amount back so both directions are used.';
  if (c.includes('prediction')) return 'Place one more market position on a different outcome.';
  if (c.includes('staking') || c.includes('restak')) return 'Restake the receipt once if the protocol offers it, otherwise vote in its governance.';
  if (c.includes('curator') || c.includes('allocator')) return 'Vote in the vault’s governance or re-allocate once, so the position is active, not idle.';
  return 'Make one qualifying action each week, such as a deposit, a swap or a vote.';
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. The plan is
 * derived from the protocol's own record (category, chains, TVL, age), never from a
 * hand-written list of names. Step 7 is a verification step: the plan never claims a points
 * program exists — it tells the reader to check the protocol's own page first.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const secondChain = p.chains.length > 1 ? ` (also on ${p.chains[1]})` : '';
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: `Before you deposit, open the protocol's own site from its DefiLlama listing${secondChain} and confirm it names a points or rewards program; if it names none, treat the position as a plain deposit, not a farm.`,
      cost: 'no fee to check',
      time: '10 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyActionFor(p),
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
  };
}

/** The snapshot reconciled against itself: counts and TVL by token status, plus the
 *  watchlist's own TVL. Pre-token + live-token must equal the all-protocols total;
 *  the dashboard prints all three numbers so the sum is checkable on the page. */
export function reconcile(snapshot: Snapshot, snapshotSha256 = ''): Integrity {
  let preCount = 0;
  let liveCount = 0;
  let preTvl = 0;
  let liveTvl = 0;
  for (const p of snapshot.protocols) {
    if (isPreToken(p)) {
      preCount++;
      preTvl += p.tvl_usd;
    } else {
      liveCount++;
      liveTvl += p.tvl_usd;
    }
  }
  const index = bySlug(snapshot.protocols);
  let watchlistTvl = 0;
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) watchlistTvl += p.tvl_usd;
  }
  return {
    snapshot_sha256: snapshotSha256,
    total_protocols: snapshot.protocols.length,
    pre_token_count: preCount,
    live_token_count: liveCount,
    total_tvl_usd: preTvl + liveTvl,
    pre_token_tvl_usd: preTvl,
    live_token_tvl_usd: liveTvl,
    watchlist_tvl_usd: watchlistTvl,
    watchlist_count: snapshot.watchlist.length,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
  snapshotSha256 = '',
): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot);
  const fullModel: ModelConstants = {
    ...model,
    calibrated_multiple: calibration.multiple,
    calibration_n: calibration.n,
    holdout_median_miss_a: calibration.holdout_median_miss_a,
    holdout_median_miss_b: calibration.holdout_median_miss_b,
    holdout_p75_miss_a: calibration.holdout_p75_miss_a,
  };
  const { board, earlySize, setAsideSize } = buildBoard(snapshot, fullModel);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: fullModel,
    model_version: MODEL_VERSION,
    integrity: reconcile(snapshot, snapshotSha256),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlySize,
    live_size: live.length,
    set_aside_size: setAsideSize,
    set_aside_rows: setAsideRows(snapshot),
    calibration,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
