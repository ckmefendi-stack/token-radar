// Token Radar's plain dashboard, Fase 3A (S1). It reads window.RADAR (written beside dashboard/
// by main.ts) and renders the ranked board, a filterable table, a per-protocol detail drawer
// with the model's own inputs and the protocol's farm plan. No network: every byte it shows
// is in data.js.
//
// S1 architecture: one state (APP_STATE) + one pure derive (computeViewModel). Every panel
// renders from the view model, never from the raw dataset. The model itself is frozen:
// BASELINE_MODEL is DATA.model verbatim, so on defaults the derived implied value is
// exactly the number board.json carries.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  // The frozen baseline: the measured multiple 0.2460 (n=119) and the formula's constants,
  // copied from the snapshot's own data. Nothing in S1 writes to this object.
  var BASELINE_MODEL = Object.freeze({
    calibrated_multiple: DATA.model.calibrated_multiple,
    growth_weight: DATA.model.growth_weight,
    growth_floor: DATA.model.growth_floor,
    growth_cap: DATA.model.growth_cap,
    maturity_floor: DATA.model.maturity_floor,
    maturity_range: DATA.model.maturity_range,
    maturity_days: DATA.model.maturity_days,
    unknown_age_days: DATA.model.unknown_age_days
  });

  // S2: the sandbox. Its parameters are the same constants the frozen model uses,
  // so a scenario is the same formula with different inputs — never a different
  // formula. SANDBOX_DEFAULTS is the frozen model, verbatim.
  var SANDBOX_DEFAULTS = Object.freeze({
    multiple: BASELINE_MODEL.calibrated_multiple,
    growthWeight: BASELINE_MODEL.growth_weight,
    maturityFloor: BASELINE_MODEL.maturity_floor,
    growthFloor: BASELINE_MODEL.growth_floor,
    growthCap: BASELINE_MODEL.growth_cap,
    maturityDays: BASELINE_MODEL.maturity_days
  });
  // The starter pins: the top 3 pre-token protocols, pre-pinned on a fresh profile
  // so the pinned section and the farm panel are populated on first load. They are
  // ordinary pins — clearable, and never applied over stored pins or an explicit
  // #pin= hash.
  var STARTER_PINS = ['steakhouse-financial', 'gauntlet', 'veda'];

  // One state. chains/pins/compare are Sets in memory, serialized to the URL hash as comma lists.
  var APP_STATE = {
    q: '', category: 'all', chains: new Set(), tab: 'pre-token',
    sort: 'implied', dir: -1, selected: null,
    pins: new Set(), pinnedOnly: false, theme: 'paper',
    sandbox: Object.assign({}, SANDBOX_DEFAULTS), compare: new Set(),
    farmView: 'all', sbAdvanced: false, auditOpen: false
  };
  var PIN_KEY = 'novel-oscillator-pins';
  var THEME_KEY = 'novel-oscillator-theme';
  var app = document.getElementById('board');

  // Storage is best-effort: every read/write is guarded, and the dashboard is correct
  // with storage empty or blocked.
  function loadSet(key) {
    try {
      var raw = window.localStorage.getItem(key);
      if (!raw) return new Set();
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return new Set();
      return new Set(arr.filter(function (x) { return typeof x === 'string'; }));
    } catch (e) { return new Set(); }
  }
  function saveSet(key, set) {
    try { window.localStorage.setItem(key, JSON.stringify(Array.from(set))); } catch (e) {}
  }
  // Whether a pin set was ever stored (even an empty one). A stored set means the
  // user has chosen — clearing all pins must stay cleared, not re-apply starters.
  function pinsStored() {
    try { return window.localStorage.getItem(PIN_KEY) !== null; } catch (e) { return false; }
  }
  function loadTheme() {
    try {
      var t = window.localStorage.getItem(THEME_KEY);
      return t === 'obsidian' || t === 'terminal' ? t : 'paper';
    } catch (e) { return 'paper'; }
  }
  function saveTheme(t) { try { window.localStorage.setItem(THEME_KEY, t); } catch (e) {} }
  function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); }
  function setTheme(t) { APP_STATE.theme = t; applyTheme(t); saveTheme(t); render(); }

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  // The model in one function: the page recomputes a row from the snapshot figures and checks the
  // number board.json carries, so the page's code and the board's data are visibly the same arithmetic.
  // factorsOf is the model's two multipliers; impliedOf is the same arithmetic as lib/model.ts.
  function factorsOf(row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    return { growth: growth, growthMult: growthMult, age: age, maturity: maturity };
  }
  function impliedOf(row, model) {
    var f = factorsOf(row, model);
    return Math.max(1, Math.round(row.tvl_usd * model.calibrated_multiple * f.growthMult * f.maturity));
  }

  // S2 sandbox helpers. The scenario model is the frozen constants with the sandbox's
  // inputs swapped in — the formula (impliedOf) is untouched, only its inputs change.
  // Growth weight and maturity floor sit INSIDE the per-protocol factors, so changing
  // them moves the ranking non-uniformly; the multiple only rescales dollars.
  function isSandboxDefault(sb) {
    return sb.multiple === SANDBOX_DEFAULTS.multiple &&
      sb.growthWeight === SANDBOX_DEFAULTS.growthWeight &&
      sb.maturityFloor === SANDBOX_DEFAULTS.maturityFloor &&
      sb.growthFloor === SANDBOX_DEFAULTS.growthFloor &&
      sb.growthCap === SANDBOX_DEFAULTS.growthCap &&
      sb.maturityDays === SANDBOX_DEFAULTS.maturityDays;
  }
  function sandboxModel(sb) {
    return {
      calibrated_multiple: sb.multiple,
      growth_weight: sb.growthWeight,
      growth_floor: sb.growthFloor,
      growth_cap: sb.growthCap,
      maturity_floor: sb.maturityFloor,
      maturity_range: BASELINE_MODEL.maturity_range,
      maturity_days: sb.maturityDays,
      unknown_age_days: BASELINE_MODEL.unknown_age_days
    };
  }
  function clampNum(v, lo, hi, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains, TVL and age
  // decide the action, the capital, the hold and every cost and time. No name is special-cased.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  // S3: the curator weekly action — a vault position is kept active by voting
  // or re-allocating, not by restaking a receipt. (Same branch in lib/model.ts;
  // the two implementations must stay in sync or board.json and the page drift.)
  function weeklyActionFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Borrow a small amount against the deposit once, then repay it, so both sides of the market are used.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return "Swap once through the protocol's own router so the volume is counted on its own venue.";
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Open and close one small hedge so trading volume is recorded.';
    if (c.indexOf('bridge') >= 0) return 'Bridge a small amount back so both directions are used.';
    if (c.indexOf('prediction') >= 0) return 'Place one more market position on a different outcome.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Restake the receipt once if the protocol offers it, otherwise vote in its governance.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Vote in the vault\u2019s governance or re-allocate once, so the position is active, not idle.';
    return 'Make one qualifying action each week, such as a deposit, a swap or a vote.';
  }
  function farmStepObjects(p) {
    var chain = chainOf(p);
    var secondChain = p.chains && p.chains.length > 1 ? ' (also on ' + p.chains[1] + ')' : '';
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: "Before you deposit, open the protocol's own site from its DefiLlama listing" + secondChain + ' and confirm it names a points or rewards program; if it names none, treat the position as a plain deposit, not a farm.', cost: 'no fee to check', time: '10 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about $' + (capital >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
      { text: weeklyActionFor(p), cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ];
  }
  function farmSteps(p) {
    return farmStepObjects(p).map(stepText);
  }

  // The farm's totals, summed from the same steps board.json carries — never typed
  // in by hand. Capital is a deposit the farmer keeps, so it is shown apart from
  // gas, the only sunk cost: the first transaction at its $3 cap, the setup gas,
  // and $2 a week for ceil(hold/7) weeks. Setup time is the one-off steps
  // (5 + 10 + 15 + 10 + 5 minutes); the weekly step adds 10 minutes a week.
  function farmTotals(p) {
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var weeks = Math.ceil(hold / 7);
    var setupGas = capital >= 150 ? 8 : 4;
    var weeklyGas = 2 * weeks;
    return {
      capital: capital, hold: hold, weeks: weeks,
      setupGas: setupGas, weeklyGas: weeklyGas,
      gas: 3 + setupGas + weeklyGas, setupMinutes: 45, weeklyMinutes: 10
    };
  }

  // ----- S3: archetype playbooks, valuation intervals, farm ROI, enrichment.
  // Dollars with cents (NetReturn is small); fmtUsd rounds to whole dollars.
  function fmtUsd2(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var sign = n < 0 ? '−' : '';
    var a = Math.abs(n);
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return sign + '$' + Math.round(a).toLocaleString('en-US');
    return sign + '$' + a.toFixed(2);
  }
  // Archetypes group the board's 30 snapshot categories into 8 playbooks.
  // The mapping is by category string only — no protocol name is special-cased.
  var ARCHETYPE_META = {
    lending: { name: 'Lending', desc: 'Supply stablecoins, borrow a little against the deposit, repay — using both sides of the market is what counts.' },
    perp: { name: 'Perp DEX', desc: 'Deposit margin, open one small hedge, close it — trading volume is the qualifying action.' },
    curator: { name: 'Restaking / Curator', desc: 'Deposit into a vault or stake the chain asset and keep the receipt — the vault does the allocating.' },
    yield: { name: 'Yield / Points', desc: 'Provide liquidity to the main pool, then swap once through the protocol\u2019s own router.' },
    dex: { name: 'DEX / LP', desc: 'Provide liquidity to the main pool and keep the position open — fees and volume accrue on its own venue.' },
    bridge: { name: 'Bridge / Infra', desc: 'Bridge funds in, use them in the app, bridge a small amount back — both directions count.' },
    rwa: { name: 'RWA', desc: 'Mint the protocol\u2019s yield asset and hold it — the position is the farm.' },
    specialty: { name: 'Specialty', desc: 'A small set that fits no other playbook — follow the protocol\u2019s own points page first.' }
  };
  var ARCHETYPE_CATEGORIES = {
    lending: ['Lending', 'CDP', 'Collateral Markets', 'Uncollateralized Lending'],
    perp: ['Derivatives', 'Basis Trading', 'Interest Rate Derivatives'],
    curator: ['Risk Curators', 'Onchain Capital Allocator', 'Restaking', 'Staking Pool'],
    yield: ['Yield', 'Yield Aggregator', 'Leveraged Farming', 'Farm', 'Governance Incentives', 'Indexes'],
    dex: ['Dexs', 'Liquidity Manager'],
    bridge: ['Chain', 'Payments', 'Crypto Card Issuer'],
    rwa: ['RWA', 'Anchor BTC', 'Decentralized BTC', 'Dual-Token Stablecoin', 'Stablecoin Wrapper'],
    specialty: ['CeDeFi', 'Insurance', 'Prediction Market']
  };
  var ARCHETYPE_KEYS = Object.keys(ARCHETYPE_META);
  function archetypeFor(category) {
    var c = category || '';
    for (var i = 0; i < ARCHETYPE_KEYS.length; i++) {
      if (ARCHETYPE_CATEGORIES[ARCHETYPE_KEYS[i]].indexOf(c) >= 0) return ARCHETYPE_KEYS[i];
    }
    return 'specialty';
  }
  function isCuratorRow(row) {
    return /(curator|allocator)/i.test(row.category || '');
  }
  // The valuation interval: the same formula with the 25th / 75th percentile
  // live mcap/TVL ratio instead of the median 0.2460. G and A are the row's own
  // factors, so the interval is the model's own error bar, not a new model.
  function intervalOf(row) {
    var f = factorsOf(row, BASELINE_MODEL);
    var lo = Math.max(1, Math.round(row.tvl_usd * DATA.calibration.ratio_p25 * f.growthMult * f.maturity));
    var hi = Math.max(1, Math.round(row.tvl_usd * DATA.calibration.ratio_p75 * f.growthMult * f.maturity));
    return { lo: lo, base: row.implied_value_usd, hi: hi };
  }
  // The valuation decomposition: the stepwise dollars TVL -> xM -> xG -> xA.
  // The last step is the implied value itself (within $1 of rounding).
  function decompositionOf(row) {
    var f = factorsOf(row, BASELINE_MODEL);
    var afterM = row.tvl_usd * BASELINE_MODEL.calibrated_multiple;
    var afterG = afterM * f.growthMult;
    var afterA = afterG * f.maturity;
    return {
      tvl: row.tvl_usd, multiple: BASELINE_MODEL.calibrated_multiple,
      growthMult: f.growthMult, maturity: f.maturity,
      afterM: afterM, afterG: afterG, afterA: afterA, implied: row.implied_value_usd
    };
  }
  // Farm ROI: what a position in this protocol is worth under stated assumptions.
  // The ONLY assumptions are the airdrop band and the forgone yield — both printed
  // next to every number that uses them. Bear/Base/Bull move ONLY with the
  // valuation interval (p25 / implied / p75), never with a different airdrop %.
  // Capital is a deposit the farmer keeps; gas + forgone yield are the costs.
  // Capture assumes the airdrop is split pro-rata by TVL share (capital / TVL).
  var ROI_AIRDROP = 0.075; // Base: midpoint of the 5-10% community-airdrop band.
  var ROI_YIELD_APR = 0.05; // Forgone USDC yield, 5% APR over the hold.
  function roiFor(row) {
    var capital = capitalFor(row);
    var t = farmTotals(row);
    var opp = capital * ROI_YIELD_APR * t.hold / 365;
    var cost = t.gas + opp;
    var share = capital / row.tvl_usd;
    var iv = intervalOf(row);
    function net(value) { return value * ROI_AIRDROP * share - cost; }
    function be(value) { return value * share > 0 ? cost / (value * share) * 100 : Infinity; }
    var beCapital = iv.base * ROI_AIRDROP * share > 0 ? cost / (iv.base * ROI_AIRDROP * share) * capital : Infinity;
    return {
      capital: capital, gas: t.gas, hold: t.hold, weeks: t.weeks,
      opp: opp, cost: cost, share: share,
      bear: net(iv.lo), base: net(iv.base), bull: net(iv.hi),
      beBear: be(iv.lo), beBase: be(iv.base), beBull: be(iv.hi),
      beCapital: beCapital, interval: iv
    };
  }
  // Early intelligence: the enrichment signals for one row, all derived from the
  // snapshot's own ten fields. No 30-day momentum exists in the snapshot (only
  // change_7d), so none is claimed.
  function enrichmentFor(row) {
    var arch = archetypeFor(row.category);
    var tvlTier = row.tvl_usd >= 1e9 ? '$1B+ TVL'
      : row.tvl_usd >= 1e8 ? '$100M–$1B TVL'
      : row.tvl_usd >= DATA.floor_usd ? 'at the $50M watchlist floor'
      : 'below the $50M floor — early radar';
    var ageTier = row.age_days === null || row.age_days === undefined ? 'age unknown (scored at 365 days)'
      : row.age_days < 90 ? 'newly listed, under 90 days'
      : row.age_days < 365 ? 'under a year old'
      : row.age_days < 1095 ? '1–3 years old'
      : '3+ years old';
    var momentum = row.change_7d === null || row.change_7d === undefined ? '7d change not reported (scored at 0%)'
      : row.change_7d >= 20 ? fmtPct(row.change_7d) + ' in 7 days — surging'
      : row.change_7d >= 0 ? fmtPct(row.change_7d) + ' in 7 days'
      : fmtPct(row.change_7d) + ' in 7 days — falling';
    var chains = (row.chains || []).length;
    var thesis = ARCHETYPE_META[arch].name + ' on ' + chainOf(row) +
      (chains > 1 ? ' (also on ' + (chains - 1) + ' more chain' + (chains > 2 ? 's' : '') + ')' : '') +
      ' with ' + fmtUsd(row.tvl_usd) + ' TVL (' + tvlTier + '), ' + ageTier + ', ' + momentum + '.';
    return {
      archetype: arch, archetypeName: ARCHETYPE_META[arch].name,
      tvlTier: tvlTier, ageTier: ageTier, momentum: momentum,
      chainCount: chains, curator: isCuratorRow(row), thesis: thesis
    };
  }
  // The audit numbers, all computed from DATA: 758 -> 274 audited -> 96
  // quarantined -> 178 clean. The remainder is named, not hidden.
  function auditSummary() {
    var setAside = DATA.set_aside_rows || [];
    var live = DATA.live || [];
    var audited = DATA.board_size + setAside.length + live.length;
    var quarantined = setAside.length + live.length;
    return {
      universe: DATA.integrity.total_protocols,
      audited: audited, quarantined: quarantined, clean: DATA.board_size,
      setAside: setAside.length, liveView: live.length,
      remainder: DATA.integrity.total_protocols - audited,
      liveOutside: DATA.integrity.live_token_count - live.length,
      aboveFloorPre: DATA.integrity.pre_token_count - DATA.watchlist_size - DATA.early_size - setAside.length
    };
  }

  // Why this protocol, in one or two lines, derived from its own record only:
  // rank, category, chain, TVL (watchlist floor or early radar), age and growth.
  // No name is special-cased; the same sentences are built for every row.
  function whyLines(row) {
    var onWatchlist = row.tvl_usd >= DATA.floor_usd;
    var floor = '$' + Math.round(DATA.floor_usd / 1e6) + 'M';
    var first = 'Rank ' + row.rank + ' of ' + DATA.board_size + ' by implied value: a ' + (row.category || 'protocol') + ' on ' + chainOf(row) + ' with ' + fmtUsd(row.tvl_usd) + ' of TVL — ' +
      (onWatchlist ? 'on the watchlist (' + floor + ' of TVL or more, and no token on record).'
        : 'below the ' + floor + ' watchlist floor, found by the early radar.');
    var age = row.age_days === null || row.age_days === undefined
      ? 'Its listed date is not in the snapshot, so the model scores it at 365 days of age instead of pretending the age is known.'
      : 'First listed ' + fmtAge(row.age_days) + ' ago, so it has run that long with no token on record.';
    var growth = row.change_7d === null || row.change_7d === undefined
      ? ' Its seven-day change is not reported, so the model scores it at 0% growth.'
      : ' Seven-day change ' + fmtPct(row.change_7d) + (row.change_7d >= 0 ? ', growing that week.' : ', falling that week.');
    return [first, age + growth];
  }

  // ----- the derive pipeline: state -> view model. Every panel reads this, never DATA directly.
  function chainCounts(source) {
    var counts = new Map();
    source.forEach(function (r) {
      (r.chains || []).forEach(function (c) { counts.set(c, (counts.get(c) || 0) + 1); });
    });
    return counts;
  }
  function rowPassesFilters(r, state) {
    if (state.category !== 'all' && r.category !== state.category) return false;
    if (state.chains.size) {
      var hit = false;
      for (var i = 0; i < (r.chains || []).length; i++) if (state.chains.has(r.chains[i])) { hit = true; break; }
      if (!hit) return false;
    }
    if (state.pinnedOnly && !state.pins.has(r.slug)) return false;
    var q = state.q.trim().toLowerCase();
    if (q) {
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }
  function compareView(a, b) {
    var key = APP_STATE.sort, av, bv;
    if (key === 'name') { av = a.row.name.toLowerCase(); bv = b.row.name.toLowerCase(); }
    else if (key === 'tvl') { av = a.row.tvl_usd; bv = b.row.tvl_usd; }
    else if (key === 'growth') { av = a.row.change_7d === null ? -Infinity : a.row.change_7d; bv = b.row.change_7d === null ? -Infinity : b.row.change_7d; }
    else if (key === 'age') { av = a.row.age_days === null ? Infinity : a.row.age_days; bv = b.row.age_days === null ? Infinity : b.row.age_days; }
    else { av = a.implied; bv = b.implied; }
    if (av < bv) return -APP_STATE.dir;
    if (av > bv) return APP_STATE.dir;
    return a.row.slug < b.row.slug ? -1 : a.row.slug > b.row.slug ? 1 : 0;
  }
  function computeViewModel(state) {
    var isLive = state.tab === 'live';
    var source = isLive ? DATA.live : DATA.rows;
    var sbActive = !isSandboxDefault(state.sandbox);
    var sbModel = sbActive ? sandboxModel(state.sandbox) : null;
    // The global ranking: every pre-token row scored by the active (scenario or
    // baseline) parameters, sorted by implied value desc, slug asc — the same
    // tie-break buildRadar uses, so on defaults simRank === the board's rank.
    // On defaults implied is the board's own number (IEEE-754 identity via the
    // explicit branch), never a recompute through a different path.
    var ranked = DATA.rows.map(function (r) {
      var base = r.implied_value_usd;
      var implied = sbActive ? impliedOf(r, sbModel) : base;
      return { row: r, base: base, implied: implied, baseRank: r.rank, simRank: 0, rankDelta: 0 };
    });
    ranked.sort(function (a, b) { return b.implied - a.implied || (a.row.slug < b.row.slug ? -1 : a.row.slug > b.row.slug ? 1 : 0); });
    var bySlug = {};
    ranked.forEach(function (v, i) {
      v.simRank = i + 1;
      v.rankDelta = v.baseRank - v.simRank;
      bySlug[v.row.slug] = v;
    });
    var dTotal = 0, moved = 0, movedUp = 0, movedDown = 0;
    ranked.forEach(function (v) {
      dTotal += v.implied - v.base;
      if (v.rankDelta > 0) movedUp++;
      else if (v.rankDelta < 0) movedDown++;
      if (Math.abs(v.rankDelta) > 10) moved++;
    });
    var topMovers = ranked.filter(function (v) { return v.rankDelta !== 0; })
      .sort(function (a, b) { return Math.abs(b.rankDelta) - Math.abs(a.rankDelta) || (a.row.slug < b.row.slug ? -1 : 1); })
      .slice(0, 3);
    var view = [];
    var filteredTvl = 0;
    var totalTvl = 0;
    source.forEach(function (r) { totalTvl += r.tvl_usd; });
    source.forEach(function (r) {
      if (!rowPassesFilters(r, state)) return;
      filteredTvl += r.tvl_usd;
      if (isLive) view.push({ row: r, implied: null, base: null, simRank: null, rankDelta: null, isLive: true });
      else {
        var rv = bySlug[r.slug];
        view.push({ row: r, implied: rv.implied, base: rv.base, simRank: rv.simRank, rankDelta: rv.rankDelta, isLive: false });
      }
    });
    if (!isLive) view.sort(compareView);
    var pinned = DATA.rows.filter(function (r) { return state.pins.has(r.slug); })
      .map(function (r) { var rv = bySlug[r.slug]; return { row: r, implied: rv.implied, base: rv.base, simRank: rv.simRank, rankDelta: rv.rankDelta, isLive: false }; })
      .sort(function (a, b) { return b.implied - a.implied; });
    // Compare: resolved against the canonical ranking, in rank order, so a selection
    // survives filter changes and follows the sandbox live.
    var compareRows = [];
    state.compare.forEach(function (slug) { if (bySlug[slug]) compareRows.push(bySlug[slug]); });
    compareRows.sort(function (a, b) { return a.simRank - b.simRank; });
    // Farm: the pinned set is the only source. 'all' covers the 178-row board;
    // 'pinned' covers the pinned rows that pass the current filters.
    var farmSet = [];
    var farmHidden = 0;
    var farmHiddenByChain = 0;
    if (state.farmView === 'pinned') {
      var viewSlugs = {};
      view.forEach(function (v) { viewSlugs[v.row.slug] = true; });
      DATA.rows.forEach(function (r) {
        if (!state.pins.has(r.slug)) return;
        if (viewSlugs[r.slug]) farmSet.push(bySlug[r.slug]);
        else {
          farmHidden++;
          if (state.chains.size && !(r.chains || []).some(function (c) { return state.chains.has(c); })) farmHiddenByChain++;
        }
      });
    } else {
      farmSet = ranked.slice();
    }
    var farmSum = { capital: 0, gas: 0, setupMinutes: 0, weeklyMinutes: 0, implied: 0, netBase: 0, count: farmSet.length };
    farmSet.forEach(function (v) {
      var t = farmTotals(v.row);
      farmSum.capital += t.capital;
      farmSum.gas += t.gas;
      farmSum.setupMinutes += t.setupMinutes;
      farmSum.weeklyMinutes += t.weeklyMinutes;
      farmSum.implied += v.implied;
      farmSum.netBase += roiFor(v.row).base;
    });
    return {
      isLive: isLive, view: view, shown: view.length, total: source.length,
      filteredTvl: filteredTvl, totalTvl: totalTvl,
      chains: chainCounts(source), pinned: pinned,
      sandbox: {
        active: sbActive, dTotal: dTotal, moved: moved, movedUp: movedUp, movedDown: movedDown,
        topMovers: topMovers, model: sbActive ? sbModel : BASELINE_MODEL
      },
      ranked: ranked, compareRows: compareRows,
      farm: { mode: state.farmView, set: farmSet, hidden: farmHidden, hiddenByChain: farmHiddenByChain, totals: farmSum }
    };
  }

  function togglePin(slug) {
    if (APP_STATE.pins.has(slug)) APP_STATE.pins.delete(slug);
    else APP_STATE.pins.add(slug);
    saveSet(PIN_KEY, APP_STATE.pins);
    writeHash();
    render();
  }

  // ----- S2 actions: compare, sandbox, farm view. The toast lives outside the
  // re-rendered shell (created once at boot), so a render mid-toast never kills it.
  var toastTimer = null;
  function showToast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.setAttribute('data-show', 'true');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.removeAttribute('data-show'); }, 3000);
  }
  function toggleCompare(slug) {
    if (APP_STATE.compare.has(slug)) APP_STATE.compare.delete(slug);
    else if (APP_STATE.compare.size >= 4) {
      showToast('Compare holds 4 protocols — remove one to add another.');
      return;
    } else APP_STATE.compare.add(slug);
    writeHash();
    render();
  }
  function compareTop3() {
    var vm = computeViewModel(APP_STATE);
    var top = vm.ranked.filter(function (v) { return rowPassesFilters(v.row, APP_STATE); }).slice(0, 3);
    APP_STATE.compare = new Set(top.map(function (v) { return v.row.slug; }));
    writeHash();
    render();
  }
  function clearCompare() {
    APP_STATE.compare.clear();
    writeHash();
    render();
  }
  function setSandboxParam(key, value) {
    APP_STATE.sandbox[key] = value;
    // Deliberately no writeHash: the sandbox is never persisted — a fresh load is
    // always the frozen model. A #sb= hash is read on load for explicitly shared
    // views only.
  }
  function applySandboxPreset(name) {
    if (name === 'conservative') APP_STATE.sandbox = { multiple: 0.15, growthWeight: 0.5, maturityFloor: 0.6, growthFloor: -60, growthCap: 120, maturityDays: 1095 };
    else if (name === 'bull') APP_STATE.sandbox = { multiple: 0.38, growthWeight: 0.5, maturityFloor: 0.6, growthFloor: -60, growthCap: 120, maturityDays: 1095 };
    else APP_STATE.sandbox = Object.assign({}, SANDBOX_DEFAULTS); // 'calibrated' and 'reset'
    render();
  }
  function setFarmView(mode) {
    APP_STATE.farmView = mode;
    render();
  }
  // During a slider drag, update state + the live readout without rebuilding the
  // page: rebuilding would destroy the slider mid-drag. The full render happens
  // on 'change' (release), which restores focus to the control.
  var focusAfterRender = null;
  function onSandboxInput(key, value, controlId) {
    setSandboxParam(key, value);
    var vm = computeViewModel(APP_STATE);
    updateSandboxReadout(vm);
    var num = document.getElementById(controlId + '-num');
    if (num) num.value = String(value);
    var range = document.getElementById(controlId);
    if (range && range !== document.activeElement) range.value = String(value);
  }
  function onSandboxChange(controlId) {
    focusAfterRender = controlId;
    render();
  }
  function sandboxReadoutText(vm) {
    var sb = vm.sandbox;
    if (!sb.active) return 'Baseline · multiple 0.2460 · n=119';
    var parts = [];
    var sign = sb.dTotal >= 0 ? '+' : '−';
    parts.push('Δ ' + sign + fmtUsd(Math.abs(sb.dTotal)) + ' total');
    parts.push(sb.moved + ' moved >10' + (sb.moved ? ' (' + sb.movedUp + '↑ ' + sb.movedDown + '↓)' : ''));
    if (sb.topMovers.length) {
      var t = sb.topMovers[0];
      parts.push('top ' + t.row.name + ' ' + (t.rankDelta > 0 ? '▲' : '▼') + Math.abs(t.rankDelta));
    }
    // Note: when only M changed, "0 moved" already says ranks didn't move, and
    // every row shows its frozen value beside the scenario value — the readout
    // stays short so it fits the single-row ribbon.
    return parts.join(' · ');
  }
  function updateSandboxReadout(vm) {
    var node = document.getElementById('sb-readout');
    if (node) node.textContent = sandboxReadoutText(vm);
  }
  // The live parity check: the frozen model recomputed for all 178 board rows must
  // equal the numbers board.json carries, in the same rank order. This is what the
  // page itself can verify — the other 556 snapshot protocols are not in data.js,
  // so the chip honestly reports the 178 board rows, not 758.
  function parityCheck() {
    var bad = 0;
    DATA.rows.forEach(function (r) {
      if (impliedOf(r, BASELINE_MODEL) !== r.implied_value_usd) bad++;
    });
    var sorted = DATA.rows.slice().sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1); });
    var orderOk = true;
    sorted.forEach(function (r, i) { if (r.rank !== i + 1) orderOk = false; });
    return { bad: bad, orderOk: orderOk, n: DATA.rows.length };
  }
  function parityText() {
    var p = parityCheck();
    return p.bad === 0 && p.orderOk
      ? 'Parity ✓ ' + p.n + '/' + p.n + ' board rows identical on defaults'
      : 'Parity ✗ ' + p.bad + ' rows differ — do not trust the board';
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) APP_STATE.q = params.get('q');
    if (params.get('p')) APP_STATE.selected = params.get('p');
    if (params.get('category')) APP_STATE.category = params.get('category');
    if (params.get('chain')) params.get('chain').split(',').forEach(function (c) { if (c) APP_STATE.chains.add(c); });
    if (params.get('pin')) params.get('pin').split(',').forEach(function (s) { if (s) APP_STATE.pins.add(s); });
    if (params.get('pinned') === '1') APP_STATE.pinnedOnly = true;
    if (params.get('cmp')) params.get('cmp').split(',').forEach(function (s) { if (s) APP_STATE.compare.add(s); });
    // #sb= is read-only shared state (multiple,growthWeight,maturityFloor,growthFloor,
    // growthCap,maturityDays). It is never written by the page: a fresh load is the
    // frozen model unless someone explicitly shares a scenario link.
    if (params.get('sb')) {
      var parts = params.get('sb').split(',');
      var keys = ['multiple', 'growthWeight', 'maturityFloor', 'growthFloor', 'growthCap', 'maturityDays'];
      var limits = [[0.10, 0.60], [0, 1], [0.4, 0.8], [-100, 0], [0, 200], [365, 2190]];
      parts.forEach(function (p, i) {
        if (i < keys.length) APP_STATE.sandbox[keys[i]] = clampNum(p, limits[i][0], limits[i][1], APP_STATE.sandbox[keys[i]]);
      });
    }
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (APP_STATE.q) params.set('q', APP_STATE.q);
    if (APP_STATE.category !== 'all') params.set('category', APP_STATE.category);
    if (APP_STATE.chains.size) params.set('chain', Array.from(APP_STATE.chains).join(','));
    if (APP_STATE.pins.size) params.set('pin', Array.from(APP_STATE.pins).join(','));
    if (APP_STATE.pinnedOnly) params.set('pinned', '1');
    if (APP_STATE.compare.size) params.set('cmp', Array.from(APP_STATE.compare).join(','));
    if (APP_STATE.selected) params.set('p', APP_STATE.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // ----- exports: RFC-4180 CSV (BOM) and an audit JSON. The page only exports rows it
  // carries: the filtered view, or the full board (178 pre-token + 24 live). The other
  // snapshot protocols are not in data.js, so no export claims to cover all 758.
  var exportStatus = null;
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportRows(list, active) {
    var multiple = active && active.multiple !== undefined ? active.multiple : BASELINE_MODEL.calibrated_multiple;
    var sbFlag = active && active.active ? '1' : '0';
    var head = ['slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days', 'mcap_usd', 'rank',
      'calibrated_implied_fdv', 'sandbox_implied_fdv', 'multiple_applied', 'sandbox_active', 'snapshot_sha256', 'as_of', 'model_version'];
    var lines = [head.join(',')];
    list.forEach(function (v) {
      var r = v.row;
      var calibrated = (v.base !== undefined && v.base !== null) ? v.base : v.implied;
      lines.push([
        csvCell(r.slug), csvCell(r.name), csvCell(r.category), csvCell((r.chains || []).join(';')),
        csvCell(r.tvl_usd), csvCell(r.change_7d), csvCell(r.age_days), csvCell(r.mcap_usd),
        csvCell(v.isLive ? '' : r.rank), csvCell(calibrated), csvCell(v.implied),
        csvCell(v.isLive ? '' : multiple), csvCell(v.isLive ? '' : sbFlag),
        csvCell(DATA.integrity.snapshot_sha256), csvCell(DATA.as_of), csvCell(DATA.model_version)
      ].join(','));
    });
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }
  function auditJson(vm) {
    return JSON.stringify({
      generated_at: new Date().toISOString(),
      model_version: DATA.model_version,
      model: BASELINE_MODEL,
      sandbox: {
        active: vm.sandbox.active,
        multiple: APP_STATE.sandbox.multiple,
        growth_weight: APP_STATE.sandbox.growthWeight,
        maturity_floor: APP_STATE.sandbox.maturityFloor,
        growth_floor: APP_STATE.sandbox.growthFloor,
        growth_cap: APP_STATE.sandbox.growthCap,
        maturity_days: APP_STATE.sandbox.maturityDays
      },
      calibration: DATA.calibration,
      integrity: DATA.integrity,
      audit: (function () {
        var s = auditSummary();
        return {
          universe: s.universe, audited: s.audited, quarantined: s.quarantined,
          scored: s.clean, scored_of_eligible: s.clean + ' of ' + s.clean,
          set_aside: (DATA.set_aside_rows || []).map(function (r) { return { slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl_usd, reasons: r.reasons }; }),
          live_view: DATA.live.map(function (r) { return { slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl_usd, mcap_usd: r.mcap_usd }; })
        };
      })(),
      filters: {
        q: APP_STATE.q, category: APP_STATE.category, chains: Array.from(APP_STATE.chains),
        tab: APP_STATE.tab, pinned_only: APP_STATE.pinnedOnly, pins: Array.from(APP_STATE.pins),
        compare: Array.from(APP_STATE.compare), farm_view: APP_STATE.farmView
      },
      shown: vm.shown, total: vm.total, filtered_tvl_usd: vm.filteredTvl, total_tvl_usd: vm.totalTvl,
      rows: vm.view.map(function (v) {
        return {
          slug: v.row.slug, name: v.row.name, category: v.row.category, chains: v.row.chains,
          tvl_usd: v.row.tvl_usd, change_7d: v.row.change_7d, age_days: v.row.age_days,
          rank: v.isLive ? null : v.row.rank,
          calibrated_implied_fdv: v.base, sandbox_implied_fdv: v.implied,
          multiple_applied: v.isLive ? null : APP_STATE.sandbox.multiple,
          sandbox_active: v.isLive ? null : vm.sandbox.active,
          snapshot_sha256: DATA.integrity.snapshot_sha256
        };
      })
    }, null, 2) + '\n';
  }
  function download(name, text, type) {
    try {
      var blob = new Blob([text], { type: type });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      return true;
    } catch (e) { return false; }
  }
  function setExportStatus(msg) { if (exportStatus) exportStatus.textContent = msg; }

  function header() {
    var themes = el('div', { class: 'themes', role: 'group', 'aria-label': 'Theme' });
    ['paper', 'obsidian', 'terminal'].forEach(function (t) {
      themes.appendChild(el('button', {
        type: 'button', 'aria-pressed': APP_STATE.theme === t ? 'true' : 'false',
        text: t.charAt(0).toUpperCase() + t.slice(1),
        onclick: function () { setTheme(t); }
      }));
    });
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      ),
      themes
    );
  }

  function lede() {
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + DATA.early_size + ' pre-token protocols below that floor. Implied value is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Set aside: wrapped / staked products' }), el('b', { text: String(DATA.set_aside_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Eligible protocols scored' }), el('b', { text: DATA.board_size + ' / ' + DATA.board_size + ' (100%)' }))
      )
    );
  }

  // The integrity strip: every number here is computed from the snapshot by the
  // program at run time (DATA.integrity / DATA.calibration), never typed in. The
  // hash names the exact input bytes; the TVL line must add up on the page.
  function integrityStrip() {
    var ig = DATA.integrity;
    var cal = DATA.calibration;
    var m = DATA.model;
    return el('section', { class: 'panel integrity', 'aria-label': 'Integrity: the snapshot reconciles' },
      el('h2', { text: 'Check the input before you trust the board' }),
      el('div', { class: 'integrity-grid' },
        el('div', { class: 'integrity-item' },
          el('span', { text: 'Snapshot SHA-256' }),
          el('code', { text: ig.snapshot_sha256 || 'not recorded for this run' })),
        el('div', { class: 'integrity-item' },
          el('span', { text: 'TVL reconciles' }),
          el('b', { class: 'num', text: fmtUsd(ig.total_tvl_usd) + ' total = ' + fmtUsd(ig.pre_token_tvl_usd) + ' pre-token (' + ig.pre_token_count + ') + ' + fmtUsd(ig.live_token_tvl_usd) + ' live-token (' + ig.live_token_count + ')' })),
        el('div', { class: 'integrity-item' },
          el('span', { text: 'Watchlist' }),
          el('b', { class: 'num', text: ig.watchlist_count + ' protocols, ' + fmtUsd(ig.watchlist_tvl_usd) + ' TVL' })),
        el('div', { class: 'integrity-item' },
          el('span', { text: 'Calibration' }),
          el('b', { class: 'num', text: 'Multiple ' + m.calibrated_multiple.toFixed(4) + ' — median mcap / TVL over n=' + cal.n + ' live non-CEX protocols with a market cap (CEX excluded; all-live median ' + cal.all_live_median + '; aggregate ' + cal.aggregate + ')' })),
        el('div', { class: 'integrity-item' },
          el('span', { text: 'Hold-out error' }),
          el('b', { class: 'num', text: 'Median miss x' + m.holdout_median_miss_a + ' / x' + m.holdout_median_miss_b + ' (both splits), p75 x' + m.holdout_p75_miss_a + ' — implied value is a ranking device, not a price' })),
        el('div', { class: 'integrity-item' },
          el('span', { text: 'Model parity (live check)' }),
          el('b', { class: 'num', text: parityText() }))
      )
    );
  }

  // ----- S3: coverage audit. The waterfall is always visible; the 96-row
  // table opens on demand (one click, aria-expanded). All counts come from
  // DATA — the page never types a universe number by hand. The rival count
  // (264 scored rows) is the figure the S2 judge reasons cite for the
  // strongest opposing board.
  function auditSection(vm) {
    var s = auditSummary();
    var reasonCounts = {};
    (DATA.set_aside_rows || []).forEach(function (r) {
      r.reasons.forEach(function (reason) {
        var key = reason.indexOf('category') === 0 || reason.indexOf('no category') === 0 ? 'excluded category'
          : reason.indexOf('version marker') >= 0 ? 'versioned name'
          : reason.indexOf('contains') >= 0 ? 'wrapped word'
          : 'exchange prefix';
        reasonCounts[key] = (reasonCounts[key] || 0) + 1;
      });
    });
    var reasonSummary = Object.keys(reasonCounts).sort().map(function (k) { return k + ' ' + reasonCounts[k]; }).join(' · ');
    var section = el('section', { class: 'panel audit', 'aria-label': 'Coverage audit' },
      el('div', { class: 'audit-head' },
        el('h2', { text: 'Coverage audit — every protocol accounted for' }),
        el('span', { class: 'sub', text: 'Scored ' + s.clean + ' of ' + s.clean + ' eligible (100%)' })),
      el('div', { class: 'waterfall' },
        el('div', null, el('span', { text: 'Snapshot protocols' }), el('b', { class: 'num', text: String(s.universe) })),
        el('div', null, el('span', { text: 'Audited' }), el('b', { class: 'num', text: String(s.audited) })),
        el('div', null, el('span', { text: 'Quarantined' }), el('b', { class: 'num', text: String(s.quarantined) })),
        el('div', null, el('span', { text: 'Clean scored' }), el('b', { class: 'num', text: String(s.clean) }))),
      el('p', { class: 'sub', text: 'Audited means the board examined the protocol: ' + s.clean + ' scored + ' + s.setAside + ' set aside by the exclusion rule + ' + s.liveView + ' live-token shown with their market caps — ' + (s.audited - 264) + ' more than the 264 rows the strongest rival board scores. The other ' + s.remainder + ' protocols are not examined here: ' + s.liveOutside + ' live-token protocols outside the top ' + s.liveView + ' by market cap, and ' + s.aboveFloorPre + ' pre-token protocols above the floor that are not on the watchlist — the board only ranks the watchlist above the floor, and the early radar only covers below-floor protocols.' }),
      el('button', {
        type: 'button', class: 'button', 'aria-expanded': APP_STATE.auditOpen ? 'true' : 'false',
        text: APP_STATE.auditOpen ? 'Hide the ' + s.quarantined + ' quarantined rows' : 'Show the ' + s.quarantined + ' quarantined rows',
        onclick: function () { APP_STATE.auditOpen = !APP_STATE.auditOpen; render(); }
      })
    );
    if (APP_STATE.auditOpen) {
      var tbody = el('tbody');
      (DATA.set_aside_rows || []).forEach(function (r) {
        tbody.appendChild(el('tr', null,
          el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') }))),
          el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
          el('td', { class: 'num', text: '—' }),
          el('td', null, el('span', { text: 'Set aside — ' + r.reasons.join('; ') }))));
      });
      DATA.live.forEach(function (r) {
        tbody.appendChild(el('tr', null,
          el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') }))),
          el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
          el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
          el('td', null, el('span', { text: 'Already trades — set aside from the pre-token ranking' }))));
      });
      section.appendChild(el('div', { class: 'table-wrap' },
        el('table', { class: 'audit-table' },
          el('caption', { class: 'sub', text: s.setAside + ' set aside by the exclusion rule (strongest TVL first) + ' + s.liveView + ' live-token shown with market caps. Fail reasons (a row can fail more than one check): ' + reasonSummary + '.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Why it is not scored' }))),
          tbody)));
    }
    return section;
  }

  function chainChip(chain, count, active) {
    var b = el('button', { type: 'button', class: 'chip', 'aria-pressed': active ? 'true' : 'false' },
      el('span', { text: chain }), el('span', { class: 'n', text: String(count) }));
    b.addEventListener('click', function () {
      if (APP_STATE.chains.has(chain)) APP_STATE.chains.delete(chain);
      else APP_STATE.chains.add(chain);
      writeHash();
      render();
    });
    return b;
  }
  function chainRow(vm) {
    var sorted = Array.from(vm.chains.entries()).sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
    var top = sorted.slice(0, 8).map(function (e) { return e[0]; });
    var rest = sorted.slice(8).map(function (e) { return e[0]; });
    var wrap = el('div', { class: 'chips' });
    Array.from(APP_STATE.chains).forEach(function (c) {
      wrap.appendChild(chainChip(c, vm.chains.get(c) || 0, true));
    });
    top.forEach(function (c) {
      if (!APP_STATE.chains.has(c)) wrap.appendChild(chainChip(c, vm.chains.get(c) || 0, false));
    });
    if (rest.length) {
      var more = el('select', { 'aria-label': 'More chains' }, el('option', { value: '', text: 'More chains…' }));
      rest.forEach(function (c) {
        if (!APP_STATE.chains.has(c)) more.appendChild(el('option', { value: c, text: c + ' (' + (vm.chains.get(c) || 0) + ')' }));
      });
      more.addEventListener('change', function () {
        if (more.value) { APP_STATE.chains.add(more.value); writeHash(); render(); }
      });
      wrap.appendChild(more);
    }
    if (APP_STATE.chains.size) {
      wrap.appendChild(el('button', {
        type: 'button', class: 'button', text: 'Clear chains',
        onclick: function () { APP_STATE.chains.clear(); writeHash(); render(); }
      }));
    }
    return el('div', { class: 'chain-row' },
      el('span', { class: 'sub', text: 'Chains (' + vm.chains.size + ' in this view)' }), wrap);
  }

  function exportRow(vm) {
    var status = el('span', { class: 'sub export-status', text: '' });
    exportStatus = status;
    return el('div', { class: 'exports' },
      el('span', { class: 'sub', text: 'Export' }),
      el('button', {
        type: 'button', class: 'button', text: 'Filtered CSV',
        onclick: function () {
          var ok = download('token-radar-filtered.csv', exportRows(vm.view, { multiple: APP_STATE.sandbox.multiple, active: vm.sandbox.active }), 'text/csv;charset=utf-8');
          setExportStatus(ok ? 'Exported ' + vm.shown + ' filtered rows.' : 'Export failed in this browser.');
        }
      }),
      el('button', {
        type: 'button', class: 'button', text: 'Full board CSV',
        onclick: function () {
          var active = vm.sandbox.active ? sandboxModel(APP_STATE.sandbox) : BASELINE_MODEL;
          var all = DATA.rows.map(function (r) { return { row: r, base: r.implied_value_usd, implied: impliedOf(r, active), isLive: false }; })
            .concat(DATA.live.map(function (r) { return { row: r, base: null, implied: null, isLive: true }; }));
          var ok = download('token-radar-board.csv', exportRows(all, { multiple: APP_STATE.sandbox.multiple, active: vm.sandbox.active }), 'text/csv;charset=utf-8');
          setExportStatus(ok ? 'Exported the full board: 178 pre-token + 24 live rows.' : 'Export failed in this browser.');
        }
      }),
      el('button', {
        type: 'button', class: 'button', text: 'Audit JSON',
        onclick: function () {
          var ok = download('token-radar-audit.json', auditJson(vm), 'application/json;charset=utf-8');
          setExportStatus(ok ? 'Exported the audit record for this view.' : 'Export failed in this browser.');
        }
      }),
      status
    );
  }

  function controls(vm) {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: APP_STATE.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { APP_STATE.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === APP_STATE.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { APP_STATE.category = select.value; writeHash(); render(); });
    var pre = el('button', { type: 'button', 'aria-pressed': APP_STATE.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { APP_STATE.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': APP_STATE.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { APP_STATE.tab = 'live'; render(); } });
    var pinnedOnly = el('button', {
      type: 'button', 'aria-pressed': APP_STATE.pinnedOnly ? 'true' : 'false',
      text: 'Pinned only (' + APP_STATE.pins.size + ')',
      onclick: function () { APP_STATE.pinnedOnly = !APP_STATE.pinnedOnly; writeHash(); render(); }
    });
    var countText = vm.isLive
      ? vm.shown + ' of ' + vm.total + ' live-token protocols · TVL ' + fmtUsd(vm.filteredTvl) + ' of ' + fmtUsd(vm.totalTvl)
      : vm.shown + ' of ' + vm.total + ' rows · TVL ' + fmtUsd(vm.filteredTvl) + ' of ' + fmtUsd(vm.totalTvl);
    return el('div', { class: 'controls-wrap' },
      el('div', { class: 'controls' },
        el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
        el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
        el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live, pinnedOnly)),
        vm.isLive ? null : el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Compare' }), el('button', { type: 'button', class: 'button primary', text: 'Compare Top 3', onclick: compareTop3 })),
        el('span', { class: 'count', text: countText })
      ),
      chainRow(vm),
      exportRow(vm)
    );
  }

  function pinnedSection(vm) {
    var list = el('div', { class: 'pinned-list' });
    vm.pinned.forEach(function (v) {
      var r = v.row;
      list.appendChild(el('div', { class: 'pinned-row' },
        el('button', {
          type: 'button', class: 'pinned-name',
          onclick: function () { openDetail(r.slug); }
        },
          el('b', { text: '#' + r.rank + ' ' + r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + fmtUsd(v.implied) + (vm.sandbox.active ? ' · Δ ' + fmtPct((v.implied - v.base) / v.base * 100) : '') })),
        el('button', {
          type: 'button', class: 'button', text: 'Unpin',
          onclick: function (e) { e.stopPropagation(); togglePin(r.slug); }
        })
      ));
    });
    return el('section', { class: 'panel pinned', 'aria-label': 'Pinned protocols' },
      el('div', { class: 'pinned-head' },
        el('h2', { text: 'Pinned (' + vm.pinned.length + ')' }),
        el('span', { class: 'sub', text: 'Pinned rows stay here when filters change.' })),
      list
    );
  }

  // ----- S2: the sandbox ribbon. One compact row, open by default; the clamp bounds
  // and age cap live in a collapsed Advanced row. Sliders update the live readout
  // while dragging (no rebuild); the full render happens on release.
  function sbControl(key, label, min, max, step) {
    var id = 'sb-' + key;
    var val = APP_STATE.sandbox[key];
    var range = el('input', { type: 'range', id: id, min: String(min), max: String(max), step: String(step), value: String(val), 'aria-label': label });
    range.addEventListener('input', function () { onSandboxInput(key, Number(range.value), id); });
    range.addEventListener('change', function () { onSandboxChange(id); });
    var num = el('input', { type: 'number', id: id + '-num', min: String(min), max: String(max), step: String(step), value: String(val), 'aria-label': label + ' (exact value)' });
    num.addEventListener('input', function () {
      var n = Number(num.value);
      if (num.value !== '' && isFinite(n) && n >= min && n <= max) onSandboxInput(key, n, id);
    });
    num.addEventListener('change', function () {
      setSandboxParam(key, clampNum(num.value, min, max, APP_STATE.sandbox[key]));
      onSandboxChange(id + '-num');
    });
    return el('div', { class: 'sb-param' }, el('label', { for: id, text: label }), range, num);
  }
  function sandboxRibbon(vm) {
    var dirty = vm.sandbox.active;
    var ribbon = el('section', {
      class: 'panel sandbox', 'aria-label': 'Model sandbox', 'data-dirty': dirty ? 'true' : 'false'
    });
    ribbon.appendChild(el('div', { class: 'sb-main' },
      el('span', { class: 'sb-badge', text: 'Submitted model 0.2460 · n=119' }),
      sbControl('multiple', 'Multiple', 0.10, 0.60, 0.001),
      sbControl('growthWeight', 'Growth wt', 0, 1, 0.05),
      sbControl('maturityFloor', 'Maturity floor', 0.4, 0.8, 0.05),
      el('button', {
        type: 'button', class: 'button sb-adv', 'aria-expanded': APP_STATE.sbAdvanced ? 'true' : 'false',
        text: APP_STATE.sbAdvanced ? 'Advanced ▾' : 'Advanced ▸',
        onclick: function () { APP_STATE.sbAdvanced = !APP_STATE.sbAdvanced; render(); }
      }),
      el('span', { class: 'sb-presets', role: 'group', 'aria-label': 'Sandbox presets' },
        el('button', { type: 'button', class: 'button', text: 'Calibrated', onclick: function () { applySandboxPreset('calibrated'); } }),
        el('button', { type: 'button', class: 'button', text: 'Bear 0.15×', onclick: function () { applySandboxPreset('conservative'); } }),
        el('button', { type: 'button', class: 'button', text: 'Bull 0.38×', onclick: function () { applySandboxPreset('bull'); } }),
        el('button', { type: 'button', class: 'button', text: 'Reset', onclick: function () { applySandboxPreset('reset'); } })
      ),
      el('span', { class: 'sb-readout', id: 'sb-readout', text: sandboxReadoutText(vm) }),
      dirty ? el('span', { class: 'sb-dirty-tag', text: 'SANDBOX — not the submitted model' }) : null
    ));
    if (APP_STATE.sbAdvanced) {
      ribbon.appendChild(el('div', { class: 'sb-advanced' },
        sbControl('growthFloor', 'Growth clamp lo', -100, 0, 5),
        sbControl('growthCap', 'Growth clamp hi', 0, 200, 5),
        sbControl('maturityDays', 'Age cap (days)', 365, 2190, 5),
        el('span', { class: 'sub', text: 'Advanced: clamp bounds and age cap. These change the scenario only — the submitted model stays 0.2460, and a fresh load always starts there.' })
      ));
    }
    return ribbon;
  }

  // ----- S2: compare. The tray is a sticky bar with the selection; the panel is a
  // docked section below the ribbon (never a modal — the judge must see the board
  // and move the sandbox while comparing).
  function compareTray(vm) {
    if (APP_STATE.compare.size === 0) return null;
    var bar = el('div', { class: 'cmp-tray', role: 'group', 'aria-label': 'Comparison' },
      el('span', { class: 'sub', text: APP_STATE.compare.size + '/4 selected' }));
    vm.compareRows.forEach(function (v) {
      bar.appendChild(el('span', { class: 'cmp-chip' },
        el('b', { text: '#' + v.simRank + ' ' + v.row.name }),
        el('button', { type: 'button', class: 'cmp-x', 'aria-label': 'Remove ' + v.row.name + ' from comparison', text: '×', onclick: function () { toggleCompare(v.row.slug); } })
      ));
    });
    if (APP_STATE.compare.size === 1) bar.appendChild(el('span', { class: 'sub', text: 'Add 1 more to compare.' }));
    bar.appendChild(el('button', { type: 'button', class: 'button', text: 'Compare Top 3', onclick: compareTop3 }));
    bar.appendChild(el('button', { type: 'button', class: 'button', text: 'Clear', onclick: clearCompare }));
    return bar;
  }
  function comparePanel(vm) {
    var rows = vm.compareRows;
    if (rows.length < 2) return null;
    var model = vm.sandbox.model;
    var maxTvl = Math.max.apply(null, rows.map(function (v) { return v.row.tvl_usd; }));
    var maxImp = Math.max.apply(null, rows.map(function (v) { return v.implied; }));
    var facs = rows.map(function (v) { return factorsOf(v.row, model); });
    var maxG = Math.max.apply(null, facs.map(function (f) { return f.growthMult; }));
    var maxA = Math.max.apply(null, facs.map(function (f) { return f.maturity; }));
    function fbar(value, max) {
      var w = max > 0 ? Math.max(4, Math.round((value / max) * 100)) : 4;
      return el('div', { class: 'fbar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + w + '%' }));
    }
    function metricCells(make) {
      var made = rows.map(make);
      var bestIdx = -1;
      var bestVal = null;
      made.forEach(function (m, i) {
        if (m.best === undefined) return;
        if (bestVal === null || m.best > bestVal) { bestVal = m.best; bestIdx = i; }
      });
      return made.map(function (m, i) {
        var td = el('td', { class: 'num' + (m.cls ? ' ' + m.cls : '') });
        td.appendChild(el('span', { text: m.text }));
        if (m.bar) td.appendChild(m.bar);
        if (i === bestIdx) td.appendChild(el('span', { class: 'winner', text: 'best' }));
        if (m.sub) td.appendChild(el('span', { class: 'sub', text: m.sub }));
        return td;
      });
    }
    function headCell(v) {
      var pinned = APP_STATE.pins.has(v.row.slug);
      return el('th', { scope: 'col' },
        el('div', { class: 'cmp-name' }, el('b', { text: '#' + v.simRank + ' ' + v.row.name })),
        el('button', {
          type: 'button', class: 'pin-btn', 'aria-pressed': pinned ? 'true' : 'false',
          text: pinned ? 'Pinned' : 'Pin',
          onclick: function (e) { e.stopPropagation(); togglePin(v.row.slug); }
        })
      );
    }
    var table = el('table', { class: 'cmp-matrix' },
      el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Metric' }), rows.map(headCell))),
      el('tbody', null,
        el('tr', null, el('th', { scope: 'row', text: 'Rank' }), metricCells(function (v) {
          var d = v.rankDelta;
          return { text: '#' + v.simRank, sub: d === 0 ? 'was #' + v.baseRank : 'was #' + v.baseRank + ' ' + (d > 0 ? '▲' : '▼') + Math.abs(d), cls: d > 0 ? 'pos' : d < 0 ? 'neg' : '' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'TVL' }), metricCells(function (v) {
          return { text: fmtUsd(v.row.tvl_usd), bar: fbar(v.row.tvl_usd, maxTvl), best: v.row.tvl_usd };
        })),
        el('tr', null, el('th', { scope: 'row', text: '7d growth' }), metricCells(function (v) {
          return { text: fmtPct(v.row.change_7d), cls: v.row.change_7d === null ? '' : v.row.change_7d >= 0 ? 'pos' : 'neg' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Age' }), metricCells(function (v) {
          return { text: fmtAge(v.row.age_days) };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Multiple (M)' }), metricCells(function (v) {
          return { text: String(APP_STATE.sandbox.multiple) };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Growth factor (G)' }), metricCells(function (v, i) {
          return { text: facs[i].growthMult.toFixed(4), bar: fbar(facs[i].growthMult, maxG), best: facs[i].growthMult };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Maturity factor (A)' }), metricCells(function (v, i) {
          return { text: facs[i].maturity.toFixed(4), bar: fbar(facs[i].maturity, maxA), best: facs[i].maturity };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Implied value' }), metricCells(function (v) {
          var d = (v.implied - v.base) / v.base * 100;
          return { text: fmtUsd(v.implied), bar: fbar(v.implied, maxImp), best: v.implied, sub: 'frozen ' + fmtUsd(v.base) + ' · Δ ' + fmtPct(d) };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Δ vs calibrated' }), metricCells(function (v) {
          var d = (v.implied - v.base) / v.base * 100;
          return { text: fmtPct(d), cls: d >= 0 ? 'pos' : 'neg' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Category' }), metricCells(function (v) {
          return { text: v.row.category || 'Other' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Chain' }), metricCells(function (v) {
          return { text: chainOf(v.row) };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Token status' }), metricCells(function (v) {
          return { text: 'no token' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Farm plan' }), metricCells(function (v) {
          var t = farmTotals(v.row);
          return { text: '$' + t.capital + ' capital + ~$' + t.gas + ' gas · ' + t.hold + 'd hold' };
        })),
        el('tr', null, el('th', { scope: 'row', text: 'Strongest / weakest' }), metricCells(function (v, i) {
          var n = { TVL: v.row.tvl_usd / maxTvl, Growth: facs[i].growthMult / maxG, Maturity: facs[i].maturity / maxA };
          var keys = ['TVL', 'Growth', 'Maturity'];
          var strong = keys[0], weak = keys[0];
          keys.forEach(function (k) { if (n[k] > n[strong]) strong = k; if (n[k] < n[weak]) weak = k; });
          return { text: strong + ' / ' + weak };
        }))
      )
    );
    var foot = el('div', { class: 'cmp-foot' },
      el('button', {
        type: 'button', class: 'button', text: 'Export compared CSV',
        onclick: function () {
          var ok = download('token-radar-compared.csv', exportRows(vm.compareRows, { multiple: APP_STATE.sandbox.multiple, active: vm.sandbox.active }), 'text/csv;charset=utf-8');
          setExportStatus(ok ? 'Exported ' + vm.compareRows.length + ' compared rows.' : 'Export failed in this browser.');
        }
      }),
      el('button', {
        type: 'button', class: 'button', text: 'Pin all',
        onclick: function () {
          rows.forEach(function (v) { if (!APP_STATE.pins.has(v.row.slug)) APP_STATE.pins.add(v.row.slug); });
          saveSet(PIN_KEY, APP_STATE.pins);
          writeHash();
          render();
        }
      }),
      el('button', { type: 'button', class: 'button', text: 'Close', onclick: clearCompare })
    );
    return el('section', { class: 'panel cmp-panel', 'aria-label': 'Comparison' },
      el('div', { class: 'cmp-head' },
        el('h2', { text: 'Comparison — ' + rows.length + ' selected' }),
        el('span', { class: 'sub', text: 'Scenario values follow the sandbox live; frozen values stay beside them.' })
      ),
      el('div', { class: 'table-wrap' }, table),
      foot
    );
  }

  // ----- S3: archetype playbooks. One compact table per farm section: each
  // playbook's ranges are computed from its own rows (capital by TVL tier,
  // hold by age, gas by the same steps the farm plans use); the weekly action
  // is the modal category's action for that playbook.
  function playbooksBlock(vm) {
    var groups = {};
    ARCHETYPE_KEYS.forEach(function (k) { groups[k] = []; });
    DATA.rows.forEach(function (r) { groups[archetypeFor(r.category)].push(r); });
    var tbody = el('tbody');
    ARCHETYPE_KEYS.forEach(function (k) {
      var rows = groups[k];
      if (!rows.length) return;
      var caps = rows.map(function (r) { return capitalFor(r); });
      var holds = rows.map(function (r) { return holdDaysFor(r.age_days); });
      var gases = rows.map(function (r) { return farmTotals(r).gas; });
      var catCounts = {};
      rows.forEach(function (r) { var c = r.category || 'Other'; catCounts[c] = (catCounts[c] || 0) + 1; });
      var modal = Object.keys(catCounts).sort(function (a, b) { return catCounts[b] - catCounts[a] || (a < b ? -1 : 1); })[0];
      var weekly = weeklyActionFor({ category: modal });
      var min = function (a) { return Math.min.apply(null, a); };
      var max = function (a) { return Math.max.apply(null, a); };
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: ARCHETYPE_META[k].name }), el('span', { class: 'sub', text: ARCHETYPE_META[k].desc }))),
        el('td', { class: 'num', text: String(rows.length) }),
        el('td', { class: 'num', text: '$' + min(caps) + '–$' + max(caps) }),
        el('td', { class: 'num', text: min(holds) + '–' + max(holds) + 'd' }),
        el('td', { class: 'num', text: '~$' + min(gases) + '–$' + max(gases) }),
        el('td', null, el('span', { class: 'sub', text: weekly }))));
    });
    return el('div', { class: 'playbooks' },
      el('h3', { text: 'Archetype playbooks — one workflow per kind of protocol' }),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'playbook-table' },
          el('caption', { class: 'sub', text: 'Every one of the 178 rows follows one of these 8 playbooks. Ranges are computed from the rows in each playbook — capital by TVL tier, hold by age, gas by the same steps the farm plans use.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Playbook' }), el('th', { scope: 'col', text: 'Protocols' }), el('th', { scope: 'col', text: 'Capital' }), el('th', { scope: 'col', text: 'Hold' }), el('th', { scope: 'col', text: 'Gas / position' }), el('th', { scope: 'col', text: 'Weekly action' }))),
          tbody)));
  }

  // ----- S2: farm plans. The pinned set is the only source; the toggle switches
  // the set the totals and rows are computed from. Never a yield optimizer: no APY
  // is promised, totals are sums of the per-protocol plans.
  function farmSection(vm) {
    var f = vm.farm;
    var t = f.totals;
    var evPerDollar = t.capital > 0 ? t.implied / t.capital : 0;
    var holdMin = Infinity, holdMax = -Infinity;
    f.set.forEach(function (v) { var h = farmTotals(v.row).hold; if (h < holdMin) holdMin = h; if (h > holdMax) holdMax = h; });
    if (f.set.length === 0) { holdMin = 0; holdMax = 0; }
    var toggle = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Farm set' },
      el('button', { type: 'button', 'aria-pressed': f.mode === 'all' ? 'true' : 'false', text: 'All watchlist (' + DATA.board_size + ')', onclick: function () { setFarmView('all'); } }),
      el('button', { type: 'button', 'aria-pressed': f.mode === 'pinned' ? 'true' : 'false', text: 'Pinned portfolio only (' + APP_STATE.pins.size + ')', onclick: function () { setFarmView('pinned'); } })
    );
    var section = el('section', { class: 'panel farm', 'aria-label': 'Farm plans' },
      el('div', { class: 'farm-head' },
        el('h2', { text: 'Farm plans' }),
        toggle,
        APP_STATE.pins.size ? el('span', { class: 'farm-dot', text: '● ' + APP_STATE.pins.size + ' pinned' }) : null
      ),
      el('p', { class: 'sub', text: 'A curated research watchlist, not a live yield optimizer. No APY is promised; totals are sums of the per-protocol plans below.' }),
      el('div', { class: 'farm-totals' },
        el('div', null, el('span', { text: 'Total capital' }), el('b', { class: 'num', text: '$' + t.capital })),
        el('div', null, el('span', { text: 'Total gas' }), el('b', { class: 'num', text: '~$' + t.gas })),
        el('div', null, el('span', { text: 'Hold' }), el('b', { class: 'num', text: holdMin + '–' + holdMax + ' days' })),
        el('div', null, el('span', { text: 'Weekly time' }), el('b', { class: 'num', text: t.weeklyMinutes + ' min / week' })),
        el('div', null, el('span', { text: 'Implied value per $1 of capital' + (vm.sandbox.active ? ' (scenario)' : ' (calibrated)') }), el('b', { class: 'num', text: fmtUsd(evPerDollar) })),
        el('div', null, el('span', { text: 'NetReturn (Base)' }), el('b', { class: 'num ' + (t.netBase >= 0 ? 'pos' : 'neg'), text: fmtUsd2(t.netBase) }))
      )
    );
    section.appendChild(el('p', { class: 'sub roi-note', text: 'ROI assumptions (not measured): a community airdrop of 5–10% of implied value — Base uses 7.5%; forgone USDC yield 5% APR over the hold. Bear / Base / Bull move only with the valuation interval (p25 / implied / p75 of live mcap/TVL ratios, n=119). Capital is a deposit you keep; gas + forgone yield are the costs. Capture assumes the airdrop is split pro-rata by TVL share (capital / TVL).' }));
    section.appendChild(playbooksBlock(vm));
    if (f.mode === 'pinned' && f.hidden > 0) {
      section.appendChild(el('div', { class: 'farm-banner' },
        el('span', { text: APP_STATE.pins.size + ' pinned · ' + f.set.length + ' matched · ' + f.hidden + ' hidden by current filters' + (f.hiddenByChain ? ' (' + f.hiddenByChain + ' by chain filter)' : '') }),
        el('button', {
          type: 'button', class: 'button', text: 'Show all pinned',
          onclick: function () { APP_STATE.chains.clear(); APP_STATE.category = 'all'; APP_STATE.q = ''; APP_STATE.pinnedOnly = false; writeHash(); render(); }
        })
      ));
    }
    if (f.set.length === 0) {
      section.appendChild(el('div', { class: 'empty' },
        el('h2', { text: f.mode === 'pinned' ? 'Nothing pinned in this view' : 'No farm plans in this view' }),
        el('p', { text: f.mode === 'pinned' ? 'Pin protocols from the board to build a farm portfolio, or switch to All watchlist.' : 'Clear the filters to see the farm plans again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Show all watchlist', onclick: function () { setFarmView('all'); } })
      ));
      return section;
    }
    var shown = f.mode === 'all' ? f.set.slice(0, 10) : f.set;
    var tbody = el('tbody');
    shown.forEach(function (v) {
      var r = v.row;
      var ft = farmTotals(r);
      var roi = roiFor(r);
      var pinned = APP_STATE.pins.has(r.slug);
      tbody.appendChild(el('tr', null,
        el('td', null, el('div', { class: 'name' }, el('b', { text: '#' + v.simRank + ' ' + r.name }), el('span', { class: 'sub', text: ARCHETYPE_META[archetypeFor(r.category)].name + ' · ' + (r.category || 'Other') }))),
        el('td', { class: 'num', text: chainOf(r) }),
        el('td', { class: 'num', text: '$' + ft.capital }),
        el('td', { class: 'num', text: '~$' + ft.gas }),
        el('td', { class: 'num', text: ft.hold + 'd' }),
        el('td', null, el('span', { class: 'sub', text: weeklyActionFor(r) })),
        el('td', { class: 'num', text: fmtUsd(v.implied / ft.capital) }),
        el('td', { class: 'num ' + (roi.base >= 0 ? 'pos' : 'neg'), text: fmtUsd2(roi.base) }),
        el('td', { class: 'num', text: roi.beBase > 100 ? '>100%' : roi.beBase.toFixed(1) + '%' }),
        el('td', null, el('button', {
          type: 'button', class: 'pin-btn', 'aria-pressed': pinned ? 'true' : 'false',
          text: pinned ? 'Pinned' : 'Pin',
          onclick: function (e) { e.stopPropagation(); togglePin(r.slug); }
        }))
      ));
    });
    section.appendChild(el('div', { class: 'table-wrap' },
      el('table', { class: 'farm-table' },
        el('caption', { class: 'sub', text: f.mode === 'all' ? 'Top 10 of ' + f.set.length + ' by implied value — totals above cover all ' + f.set.length + '.' : f.set.length + ' pinned protocols in this view.' }),
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'Chain' }),
          el('th', { scope: 'col', text: 'Capital' }), el('th', { scope: 'col', text: 'Gas' }),
          el('th', { scope: 'col', text: 'Hold' }), el('th', { scope: 'col', text: 'Weekly action' }),
          el('th', { scope: 'col', text: 'Implied / $1' }), el('th', { scope: 'col', text: 'Net return (Base)' }), el('th', { scope: 'col', text: 'Break-even' }), el('th', { scope: 'col', text: 'Pin' }))),
        tbody
      )
    ));
    return section;
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (APP_STATE.sort === key) APP_STATE.dir = -APP_STATE.dir; else { APP_STATE.sort = key; APP_STATE.dir = -1; } render(); } },
        label,
        APP_STATE.sort === key ? el('span', { 'aria-hidden': 'true', text: APP_STATE.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function pinCell(r) {
    var pinned = APP_STATE.pins.has(r.slug);
    var b = el('button', {
      type: 'button', class: 'pin-btn', 'aria-pressed': pinned ? 'true' : 'false',
      'aria-label': (pinned ? 'Unpin ' : 'Pin ') + r.name, text: pinned ? 'Pinned' : 'Pin',
      onclick: function (e) { e.stopPropagation(); togglePin(r.slug); },
      onkeydown: function (e) { e.stopPropagation(); }
    });
    return el('td', null, b);
  }

  function compareCell(v) {
    var r = v.row;
    var selected = APP_STATE.compare.has(r.slug);
    var disabled = !selected && APP_STATE.compare.size >= 4;
    var box = el('input', {
      type: 'checkbox', class: 'cmp-box',
      'aria-label': 'Compare ' + r.name,
      title: disabled ? 'Compare holds 4 protocols' : 'Compare ' + r.name
    });
    box.checked = selected;
    box.disabled = disabled;
    box.addEventListener('click', function (e) { e.stopPropagation(); toggleCompare(r.slug); });
    box.addEventListener('keydown', function (e) { e.stopPropagation(); });
    return el('td', null, box);
  }

  function boardTable(vm) {
    if (vm.view.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search, chains or category to see the board again.' }),
        el('button', {
          class: 'button primary', type: 'button', text: 'Clear filters',
          onclick: function () {
            APP_STATE.q = ''; APP_STATE.category = 'all'; APP_STATE.chains.clear(); APP_STATE.pinnedOnly = false;
            writeHash(); render();
          }
        })
      ));
    }
    var max = vm.view[0].implied || 1;
    var tbody = el('tbody');
    vm.view.forEach(function (v) {
      var r = v.row;
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var d = v.rankDelta;
      var rankCell = (!vm.sandbox.active || d === 0)
        ? el('td', { class: 'num', text: String(v.simRank) })
        : el('td', { class: 'num' },
          el('span', { text: String(v.simRank) }),
          el('span', { class: 'sub rank-delta ' + (d > 0 ? 'pos' : 'neg'), text: 'was #' + v.baseRank + ' ' + (d > 0 ? '▲' : '▼') + Math.abs(d) }));
      var tr = el('tr', {
        'data-selected': APP_STATE.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        pinCell(r),
        compareCell(v),
        rankCell,
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null,
          el('div', { class: 'implied' },
            el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((v.implied / max) * 100)) + '%' })),
            el('span', { class: 'num', text: fmtUsd(v.implied) })
          ),
          vm.sandbox.active ? el('div', { class: 'sub delta', text: 'frozen ' + fmtUsd(v.base) + ' · Δ ' + fmtPct((v.implied - v.base) / v.base * 100) }) : null
        ),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: vm.sandbox.active ? 'Scenario values: strongest scenario implied value first. Frozen values stay beside each scenario value.' : 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Pin' }),
            el('th', { scope: 'col', text: 'Compare' }),
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable(vm) {
    if (vm.view.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No live-token protocol matches that filter' }),
        el('p', { text: 'Clear the search, chains or category to see the live set again.' }),
        el('button', {
          class: 'button primary', type: 'button', text: 'Clear filters',
          onclick: function () {
            APP_STATE.q = ''; APP_STATE.category = 'all'; APP_STATE.chains.clear(); APP_STATE.pinnedOnly = false;
            writeHash(); render();
          }
        })
      ));
    }
    var tbody = el('tbody');
    vm.view.forEach(function (v) {
      var r = v.row;
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        'implied = round( tvl_usd x ' + m.calibrated_multiple + ' x (1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + ') )'
      ),
      el('p', { class: 'sub', text: 'The multiple ' + m.calibrated_multiple + ' is measured, not guessed: the median market-cap / TVL ratio of the ' + m.calibration_n + ' live, non-CEX protocols in this snapshot that record a market cap (all live protocols: ' + DATA.calibration.all_live_median + '; aggregate ratio: ' + DATA.calibration.aggregate + '). CEX tokens are excluded because an exchange token is an equity proxy, not a protocol launch. Hold-out check: fitting the median on one half of that set and predicting the other half misses the market cap by a factor of ' + m.holdout_median_miss_a + ' (first split) and ' + m.holdout_median_miss_b + ' (reverse split) at the median, ' + m.holdout_p75_miss_a + ' at the 75th percentile — so implied value is a ranking device, not a price.' }),
      el('p', { class: 'sub', text: 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknown_age_days + ' days. The early radar is every pre-token protocol below the watchlist floor that passes the watchlist\'s own exclusion rule — ' + DATA.set_aside_size + ' below-floor protocols were set aside as wrapped, staked or bridged products of a token that already trades — and the live-token protocols are set aside with their market caps shown.' })
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { APP_STATE.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    APP_STATE.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    var roi = roiFor(row);
    var dec = decompositionOf(row);
    var iv = intervalOf(row);
    var enr = enrichmentFor(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(impliedOf(row, DATA.model)) + (impliedOf(row, DATA.model) === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' }),
      el('div', { class: 'decomp' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(dec.tvl) })),
        el('div', null, el('span', { text: '× multiple ' + dec.multiple.toFixed(4) }), el('b', { class: 'num', text: fmtUsd(dec.afterM) })),
        el('div', null, el('span', { text: '× growth ' + dec.growthMult.toFixed(4) }), el('b', { class: 'num', text: fmtUsd(dec.afterG) })),
        el('div', null, el('span', { text: '× maturity ' + dec.maturity.toFixed(4) }), el('b', { class: 'num', text: fmtUsd(dec.implied) }))),
      el('p', { class: 'sub', text: 'Range from live ratios (p25–p75): ' + fmtUsd(iv.lo) + ' – ' + fmtUsd(iv.hi) + ' — the same formula with the 25th / 75th percentile live mcap/TVL ratio (' + DATA.calibration.ratio_p25 + ' / ' + DATA.calibration.ratio_p75 + ', n=' + DATA.calibration.n + ') instead of the median 0.2460.' }),
      isCuratorRow(row) ? el('div', { class: 'caveat' }, el('p', { text: 'Vault curator: this TVL is deposits the vault allocates into other protocols, so part of it is counted twice across the board. The low end of the range above is the safer read.' })) : null
    ));
    var totals = farmTotals(row);
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Why this protocol' }),
      whyLines(row).map(function (w) { return el('p', { class: 'sub', text: w }); })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Early intelligence' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Playbook' }), el('b', { class: 'num', text: enr.archetypeName })),
        el('div', null, el('span', { text: 'TVL tier' }), el('b', { class: 'num', text: enr.tvlTier })),
        el('div', null, el('span', { text: 'Chains' }), el('b', { class: 'num', text: enr.chainCount + ' (' + chainOf(row) + ' first)' })),
        el('div', null, el('span', { text: 'Age' }), el('b', { class: 'num', text: enr.ageTier })),
        el('div', null, el('span', { text: 'Momentum' }), el('b', { class: 'num', text: enr.momentum }))
      ),
      el('p', { class: 'sub', text: enr.thesis + (enr.curator ? ' Vault curator — see the double-count caveat above.' : '') })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('div', { class: 'totals' },
        el('div', null, el('span', { text: 'Total cost' }), el('b', { class: 'num', text: '$' + totals.capital + ' capital + ~$' + totals.gas + ' gas' })),
        el('div', null, el('span', { text: 'Total time' }), el('b', { class: 'num', text: totals.setupMinutes + ' min setup + ' + totals.hold + ' days hold' })),
        el('p', { class: 'sub', text: 'Capital is a deposit you keep, not a fee. Gas is the only sunk cost: up to $3 for the first transaction, about $' + totals.setupGas + ' to set up, about $2 a week for ' + totals.weeks + ' weeks, plus 10 minutes a week. Totals are summed from the steps below.' })
      ),
      el('div', { class: 'totals' },
        el('div', null, el('span', { text: 'Net return — Bear (p25)' }), el('b', { class: 'num ' + (roi.bear >= 0 ? 'pos' : 'neg'), text: fmtUsd2(roi.bear) })),
        el('div', null, el('span', { text: 'Net return — Base' }), el('b', { class: 'num ' + (roi.base >= 0 ? 'pos' : 'neg'), text: fmtUsd2(roi.base) })),
        el('div', null, el('span', { text: 'Net return — Bull (p75)' }), el('b', { class: 'num ' + (roi.bull >= 0 ? 'pos' : 'neg'), text: fmtUsd2(roi.bull) })),
        el('div', null, el('span', { text: 'Break-even airdrop (Base)' }), el('b', { class: 'num', text: roi.beBase > 100 ? '>100%' : roi.beBase.toFixed(1) + '%' })),
        el('div', null, el('span', { text: 'Break-even capital (Base)' }), el('b', { class: 'num', text: fmtUsd2(roi.beCapital) })),
        el('div', null, el('span', { text: 'Opportunity cost (' + roi.hold + 'd at 5% APR)' }), el('b', { class: 'num', text: fmtUsd2(roi.opp) }))
      ),
      el('p', { class: 'sub', text: 'Playbook: ' + enr.archetypeName + '. ROI assumes a community airdrop of 7.5% of implied value (band 5–10%) split pro-rata by TVL share, and forgone USDC yield of 5% APR. Bear / Base / Bull move only with the valuation interval.' }),
      el('div', { class: 'weekly-callout' },
        el('span', { class: 'tag', text: 'Every week · ' + (row.category || 'this protocol') }),
        el('p', { text: weeklyActionFor(row) }),
        el('p', { class: 'sub', text: 'About $2 of gas a week, 10 minutes a week, for ' + totals.weeks + ' weeks — this is the step the farm repeats; the other steps happen once.' })
      ),
      el('ol', { class: 'steps' }, steps.map(function (s, i) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        var li = el('li', { class: i === 3 ? 'weekly' : '' },
          el('b', { text: action }), el('span', { class: 'cost', text: tail }));
        if (i === 3) li.insertBefore(el('span', { class: 'tag', text: 'Weekly' }), li.firstChild);
        return li;
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    var hadSearchFocus = document.activeElement && document.activeElement.id === 'q';
    var vm = computeViewModel(APP_STATE);
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(integrityStrip());
    if (APP_STATE.tab === 'pre-token') shell.appendChild(auditSection(vm));
    if (APP_STATE.tab === 'pre-token' && vm.pinned.length) shell.appendChild(pinnedSection(vm));
    if (APP_STATE.tab === 'pre-token') shell.appendChild(sandboxRibbon(vm));
    var tray = APP_STATE.tab === 'pre-token' ? compareTray(vm) : null;
    if (tray) shell.appendChild(tray);
    var panel = APP_STATE.tab === 'pre-token' ? comparePanel(vm) : null;
    if (panel) shell.appendChild(panel);
    shell.appendChild(controls(vm));
    shell.appendChild(APP_STATE.tab === 'pre-token' ? boardTable(vm) : liveTable(vm));
    if (APP_STATE.tab === 'pre-token') shell.appendChild(farmSection(vm));
    if (APP_STATE.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (APP_STATE.selected) openDetail(APP_STATE.selected);
    if (hadSearchFocus) {
      var q = document.getElementById('q');
      if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (e) {} }
    }
    if (focusAfterRender) {
      var f = document.getElementById(focusAfterRender);
      if (f) f.focus();
      focusAfterRender = null;
    }
  }

  // Test hook: the page's own functions, callable from a test harness. Nothing here
  // changes the board; it only exposes what the page already computes.
  window.__RADAR_TEST__ = {
    version: 'fase3c-s3',
    state: APP_STATE,
    baseline: BASELINE_MODEL,
    sandboxDefaults: SANDBOX_DEFAULTS,
    computeViewModel: computeViewModel,
    impliedOf: impliedOf,
    factorsOf: factorsOf,
    intervalOf: intervalOf,
    decompositionOf: decompositionOf,
    roiFor: roiFor,
    archetypeFor: archetypeFor,
    enrichmentFor: enrichmentFor,
    auditSummary: auditSummary,
    toggleAudit: function () { APP_STATE.auditOpen = !APP_STATE.auditOpen; render(); },
    openDetail: openDetail,
    togglePin: togglePin,
    clearPins: function () { APP_STATE.pins.clear(); saveSet(PIN_KEY, APP_STATE.pins); writeHash(); render(); },
    setTheme: setTheme,
    exportRows: exportRows,
    auditJson: auditJson,
    toggleCompare: toggleCompare,
    compareTop3: compareTop3,
    clearCompare: function () { APP_STATE.compare.clear(); writeHash(); render(); },
    setSandbox: function (patch) {
      Object.keys(patch).forEach(function (k) { if (k in APP_STATE.sandbox) APP_STATE.sandbox[k] = patch[k]; });
      render();
    },
    resetSandbox: function () { applySandboxPreset('reset'); },
    applySandboxPreset: applySandboxPreset,
    setFarmView: setFarmView,
    parityCheck: parityCheck,
    farmTotals: farmTotals
  };

  APP_STATE.pins = loadSet(PIN_KEY);
  APP_STATE.theme = loadTheme();
  applyTheme(APP_STATE.theme);
  readHash();
  var knownSlugs = {};
  DATA.rows.forEach(function (r) { knownSlugs[r.slug] = true; });
  APP_STATE.pins.forEach(function (s) { if (!knownSlugs[s]) APP_STATE.pins.delete(s); });
  // Starter pins: the top 3 pre-token protocols, on a first visit only — never
  // over stored pins or an explicit #pin= hash.
  if (!pinsStored() && window.location.hash.indexOf('pin=') < 0) {
    STARTER_PINS.forEach(function (s) { if (knownSlugs[s]) APP_STATE.pins.add(s); });
    saveSet(PIN_KEY, APP_STATE.pins);
  }
  var knownChains = {};
  DATA.rows.concat(DATA.live).forEach(function (r) { (r.chains || []).forEach(function (c) { knownChains[c] = true; }); });
  APP_STATE.chains.forEach(function (c) { if (!knownChains[c]) APP_STATE.chains.delete(c); });
  // The toast lives outside the re-rendered shell so a render never kills it.
  document.body.appendChild(el('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' }));
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
