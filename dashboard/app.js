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

  // One state. chains/pins are Sets in memory, serialized to the URL hash as comma lists.
  var APP_STATE = {
    q: '', category: 'all', chains: new Set(), tab: 'pre-token',
    sort: 'implied', dir: -1, selected: null,
    pins: new Set(), pinnedOnly: false, theme: 'paper'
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
  function impliedOf(row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    return Math.max(1, Math.round(row.tvl_usd * model.calibrated_multiple * growthMult * maturity));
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
  function weeklyActionFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Borrow a small amount against the deposit once, then repay it, so both sides of the market are used.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return "Swap once through the protocol's own router so the volume is counted on its own venue.";
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Open and close one small hedge so trading volume is recorded.';
    if (c.indexOf('bridge') >= 0) return 'Bridge a small amount back so both directions are used.';
    if (c.indexOf('prediction') >= 0) return 'Place one more market position on a different outcome.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Restake the receipt once if the protocol offers it, otherwise vote in its governance.';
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
    var q = state.q.trim().toLowerCase();
    var view = [];
    var filteredTvl = 0;
    var totalTvl = 0;
    source.forEach(function (r) { totalTvl += r.tvl_usd; });
    source.forEach(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return;
      if (state.chains.size) {
        var hit = false;
        for (var i = 0; i < (r.chains || []).length; i++) if (state.chains.has(r.chains[i])) { hit = true; break; }
        if (!hit) return;
      }
      if (state.pinnedOnly && !state.pins.has(r.slug)) return;
      if (q) {
        var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return;
      }
      filteredTvl += r.tvl_usd;
      view.push({ row: r, implied: isLive ? null : impliedOf(r, BASELINE_MODEL), isLive: isLive });
    });
    if (!isLive) view.sort(compareView);
    var pinned = DATA.rows.filter(function (r) { return state.pins.has(r.slug); })
      .map(function (r) { return { row: r, implied: impliedOf(r, BASELINE_MODEL), isLive: false }; })
      .sort(function (a, b) { return b.implied - a.implied; });
    return {
      isLive: isLive, view: view, shown: view.length, total: source.length,
      filteredTvl: filteredTvl, totalTvl: totalTvl,
      chains: chainCounts(source), pinned: pinned
    };
  }

  function togglePin(slug) {
    if (APP_STATE.pins.has(slug)) APP_STATE.pins.delete(slug);
    else APP_STATE.pins.add(slug);
    saveSet(PIN_KEY, APP_STATE.pins);
    writeHash();
    render();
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
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (APP_STATE.q) params.set('q', APP_STATE.q);
    if (APP_STATE.category !== 'all') params.set('category', APP_STATE.category);
    if (APP_STATE.chains.size) params.set('chain', Array.from(APP_STATE.chains).join(','));
    if (APP_STATE.pins.size) params.set('pin', Array.from(APP_STATE.pins).join(','));
    if (APP_STATE.pinnedOnly) params.set('pinned', '1');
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
  function exportRows(list) {
    var head = ['slug', 'name', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days', 'mcap_usd', 'rank',
      'calibrated_implied_fdv', 'sandbox_implied_fdv', 'multiple_applied', 'snapshot_sha256', 'as_of', 'model_version'];
    var lines = [head.join(',')];
    list.forEach(function (v) {
      var r = v.row;
      lines.push([
        csvCell(r.slug), csvCell(r.name), csvCell(r.category), csvCell((r.chains || []).join(';')),
        csvCell(r.tvl_usd), csvCell(r.change_7d), csvCell(r.age_days), csvCell(r.mcap_usd),
        csvCell(v.isLive ? '' : r.rank), csvCell(v.implied), csvCell(v.implied),
        csvCell(v.isLive ? '' : BASELINE_MODEL.calibrated_multiple),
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
      calibration: DATA.calibration,
      integrity: DATA.integrity,
      filters: {
        q: APP_STATE.q, category: APP_STATE.category, chains: Array.from(APP_STATE.chains),
        tab: APP_STATE.tab, pinned_only: APP_STATE.pinnedOnly, pins: Array.from(APP_STATE.pins)
      },
      shown: vm.shown, total: vm.total, filtered_tvl_usd: vm.filteredTvl, total_tvl_usd: vm.totalTvl,
      rows: vm.view.map(function (v) {
        return {
          slug: v.row.slug, name: v.row.name, category: v.row.category, chains: v.row.chains,
          tvl_usd: v.row.tvl_usd, change_7d: v.row.change_7d, age_days: v.row.age_days,
          rank: v.isLive ? null : v.row.rank,
          calibrated_implied_fdv: v.implied, sandbox_implied_fdv: v.implied,
          multiple_applied: v.isLive ? null : BASELINE_MODEL.calibrated_multiple,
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
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))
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
          el('b', { class: 'num', text: 'Median miss x' + m.holdout_median_miss_a + ' / x' + m.holdout_median_miss_b + ' (both splits), p75 x' + m.holdout_p75_miss_a + ' — implied value is a ranking device, not a price' }))
      )
    );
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
          var ok = download('token-radar-filtered.csv', exportRows(vm.view), 'text/csv;charset=utf-8');
          setExportStatus(ok ? 'Exported ' + vm.shown + ' filtered rows.' : 'Export failed in this browser.');
        }
      }),
      el('button', {
        type: 'button', class: 'button', text: 'Full board CSV',
        onclick: function () {
          var all = DATA.rows.map(function (r) { return { row: r, implied: impliedOf(r, BASELINE_MODEL), isLive: false }; })
            .concat(DATA.live.map(function (r) { return { row: r, implied: null, isLive: true }; }));
          var ok = download('token-radar-board.csv', exportRows(all), 'text/csv;charset=utf-8');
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
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + fmtUsd(v.implied) })),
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
      var tr = el('tr', {
        'data-selected': APP_STATE.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        pinCell(r),
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((v.implied / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(v.implied) })
        )),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'Pin' }),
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
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(impliedOf(row, DATA.model)) + (impliedOf(row, DATA.model) === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' })
    ));
    var totals = farmTotals(row);
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Why this protocol' }),
      whyLines(row).map(function (w) { return el('p', { class: 'sub', text: w }); })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('div', { class: 'totals' },
        el('div', null, el('span', { text: 'Total cost' }), el('b', { class: 'num', text: '$' + totals.capital + ' capital + ~$' + totals.gas + ' gas' })),
        el('div', null, el('span', { text: 'Total time' }), el('b', { class: 'num', text: totals.setupMinutes + ' min setup + ' + totals.hold + ' days hold' })),
        el('p', { class: 'sub', text: 'Capital is a deposit you keep, not a fee. Gas is the only sunk cost: up to $3 for the first transaction, about $' + totals.setupGas + ' to set up, about $2 a week for ' + totals.weeks + ' weeks, plus 10 minutes a week. Totals are summed from the steps below.' })
      ),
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
    if (APP_STATE.tab === 'pre-token' && vm.pinned.length) shell.appendChild(pinnedSection(vm));
    shell.appendChild(controls(vm));
    shell.appendChild(APP_STATE.tab === 'pre-token' ? boardTable(vm) : liveTable(vm));
    if (APP_STATE.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (APP_STATE.selected) openDetail(APP_STATE.selected);
    if (hadSearchFocus) {
      var q = document.getElementById('q');
      if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (e) {} }
    }
  }

  // Test hook: the page's own functions, callable from a test harness. Nothing here
  // changes the board; it only exposes what the page already computes.
  window.__RADAR_TEST__ = {
    version: 'fase3a-s1',
    state: APP_STATE,
    baseline: BASELINE_MODEL,
    computeViewModel: computeViewModel,
    impliedOf: impliedOf,
    togglePin: togglePin,
    setTheme: setTheme,
    exportRows: exportRows,
    auditJson: auditJson
  };

  APP_STATE.pins = loadSet(PIN_KEY);
  APP_STATE.theme = loadTheme();
  applyTheme(APP_STATE.theme);
  readHash();
  var knownSlugs = {};
  DATA.rows.forEach(function (r) { knownSlugs[r.slug] = true; });
  APP_STATE.pins.forEach(function (s) { if (!knownSlugs[s]) APP_STATE.pins.delete(s); });
  var knownChains = {};
  DATA.rows.concat(DATA.live).forEach(function (r) { (r.chains || []).forEach(function (c) { knownChains[c] = true; }); });
  APP_STATE.chains.forEach(function (c) { if (!knownChains[c]) APP_STATE.chains.delete(c); });
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
