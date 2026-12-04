// Token Radar Fase 3A (S1) browser tests + screenshots.
// Drives the chromium headless shell via CDP with Node's built-in WebSocket (no new
// dependencies). Set CHROME_HEADLESS_SHELL to the headless-shell binary, or leave the
// default Playwright cache path. Run from the repo root: node tools/browser-test.mjs [test|shots|all]
// Usage: node tools/browser-test.mjs test   # regression tests + parity + invariant
//        node tools/browser-test.mjs shots  # 6 screenshots (4 submission + 2 S2 evidence), 1440x900, into screenshots/
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME_HEADLESS_SHELL || '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = `file://${REPO}/out/dashboard/index.html`;
const SHOTS = `${REPO}/screenshots`;

const errors = [];
let ws = null;
let nextId = 1;
const pending = new Map();
let loadResolve = null;

function launch(port, profile) {
  return new Promise((resolve, reject) => {
    const child = spawn(CHROME, [
      '--headless', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
      '--force-device-scale-factor=1', '--window-size=1440,900',
      `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: 'ignore' });
    child.on('error', reject);
    const t0 = Date.now();
    const tick = async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (r.ok) return resolve(child);
      } catch (e) { /* not up yet */ }
      if (Date.now() - t0 > 20000) return reject(new Error('chrome did not start'));
      setTimeout(tick, 200);
    };
    tick();
  });
}

async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('exception: ' + JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('console.error: ' + JSON.stringify(msg.params.args).slice(0, 500));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('log.error: ' + msg.params.entry.text.slice(0, 500));
    }
    if (msg.method === 'Page.loadEventFired' && loadResolve) {
      const f = loadResolve; loadResolve = null; f();
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
}

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
    }, 20000);
  });
}

async function navigate(url) {
  const p = new Promise((r) => { loadResolve = r; });
  await send('Page.navigate', { url });
  await Promise.race([p, sleep(15000)]);
  await sleep(400);
}

async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result.value;
}

async function shot(name, dir = SHOTS) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${dir}/${name}`, Buffer.from(r.data, 'base64'));
}

async function close(child) {
  try { ws.close(); } catch (e) { /* already closed */ }
  child.kill('SIGKILL');
  await sleep(300);
}

const results = [];
function record(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${status} ${name}${detail ? ' — ' + detail : ''}`);
}

async function runTests() {
  // Fresh profile every run: pins/theme from a previous run must not leak in.
  rmSync('/tmp/shot/profile-test', { recursive: true, force: true });
  const child = await launch(9222, '/tmp/shot/profile-test');
  try {
    await connect(9222);
    await navigate(PAGE);

    // T1 initial load: 178 rows, 758 protocols, shell rendered.
    record('01 initial load 758', (await ev(`window.RADAR && window.RADAR.integrity.total_protocols === 758 && document.querySelectorAll('.panel:not(.farm) table tbody tr').length === 178 && !!document.querySelector('.shell')`)) ? 'PASS' : 'FAIL',
      `rows=${await ev(`document.querySelectorAll('.panel:not(.farm) table tbody tr').length`)}`);

    // T22 starter pins: a fresh profile starts with the top 3 pre-pinned (S2).
    record('22 starter pins (top 3)', (await ev(`(() => { const T = window.__RADAR_TEST__; return T.state.pins.size === 3 && ['steakhouse-financial', 'gauntlet', 'veda'].every(s => T.state.pins.has(s)) && document.querySelector('.pinned h2').textContent.includes('(3)'); })()`)) ? 'PASS' : 'FAIL');

    // T2 baseline multiple exactly 0.2460.
    record('02 baseline multiple 0.2460', (await ev(`window.__RADAR_TEST__.baseline.calibrated_multiple === 0.246`)) ? 'PASS' : 'FAIL');

    // T3 pre-token filter excludes live-token rows.
    record('03 pre-token view has no live rows', (await ev(`(() => { const vm = window.__RADAR_TEST__.computeViewModel(window.__RADAR_TEST__.state); return vm.shown === 178 && vm.view.every(v => v.row.mcap_usd === null); })()`)) ? 'PASS' : 'FAIL');

    // T4 chain filter: click the Base chip.
    await ev(`[...document.querySelectorAll('button.chip')].find(b => b.textContent.startsWith('Base')).click()`);
    await sleep(300);
    const baseShown = await ev(`window.__RADAR_TEST__.computeViewModel(window.__RADAR_TEST__.state).shown`);
    const baseExpected = await ev(`window.RADAR.rows.filter(r => (r.chains||[]).includes('Base')).length`);
    const hashHasChain = await ev(`window.location.hash.includes('chain=Base')`);
    record('04 chain filter Base', baseShown === baseExpected && hashHasChain ? 'PASS' : 'FAIL', `shown=${baseShown} expected=${baseExpected} hash=${hashHasChain}`);

    // T5 filter + sort consistent: sort by TVL descending while Base is on.
    await ev(`[...document.querySelectorAll('th button')].find(b => b.textContent.trim().startsWith('TVL')).click()`);
    await sleep(300);
    record('05 filter+sort consistent', (await ev(`(() => { const vm = window.__RADAR_TEST__.computeViewModel(window.__RADAR_TEST__.state); return vm.view.every((v, i) => i === 0 || vm.view[i-1].row.tvl_usd >= v.row.tvl_usd); })()`)) ? 'PASS' : 'FAIL');
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Clear chains').click()`);
    await sleep(300);

    // T6 pin persists after reload (localStorage, clean URL without hash).
    // S2 starter pins pre-pin the top 3 on a fresh profile, so clear first; and
    // clearing all pins must stay cleared (no starter re-apply on reload).
    await ev(`window.__RADAR_TEST__.clearPins()`);
    await sleep(300);
    await ev(`[...document.querySelectorAll('button.pin-btn')][0].click()`);
    await sleep(300);
    const pinnedBefore = await ev(`document.querySelector('.pinned') !== null && document.querySelector('.pinned h2').textContent.includes('(1)')`);
    await navigate(PAGE);
    const pinnedAfter = await ev(`document.querySelector('.pinned') !== null && document.querySelector('.pinned h2').textContent.includes('Steakhouse Financial') || (document.querySelector('.pinned') !== null && document.querySelector('.pinned-list').textContent.includes('Steakhouse Financial'))`);
    await ev(`window.__RADAR_TEST__.togglePin('steakhouse-financial')`);
    await sleep(300);
    await navigate(PAGE);
    const noReapply = await ev(`window.__RADAR_TEST__.state.pins.size === 0`);
    record('06 pin persists after reload', pinnedBefore && pinnedAfter && noReapply ? 'PASS' : 'FAIL', `before=${pinnedBefore} after=${pinnedAfter} noReapply=${noReapply}`);

    // T7 compare exactly 4: select 4 rows, panel shows 4 columns in rank order.
    await ev(`window.__RADAR_TEST__.clearCompare()`);
    await sleep(200);
    await ev(`[...document.querySelectorAll('input.cmp-box')].slice(0, 4).forEach(b => b.click())`);
    await sleep(300);
    const cmp4 = await ev(`(() => { const T = window.__RADAR_TEST__; return T.state.compare.size === 4 && document.querySelectorAll('.cmp-matrix thead th').length === 5 && document.querySelector('.cmp-panel h2').textContent.includes('4 selected'); })()`);
    record('07 compare exactly 4', cmp4 ? 'PASS' : 'FAIL');
    // T8 compare 5th rejected: remaining boxes disabled, hook call shows the toast.
    const cmp5dom = await ev(`[...document.querySelectorAll('input.cmp-box')].slice(4).every(b => b.disabled)`);
    await ev(`window.__RADAR_TEST__.toggleCompare('upshift')`);
    await sleep(300);
    const cmp5 = await ev(`(() => { const T = window.__RADAR_TEST__; const toast = document.getElementById('toast'); return T.state.compare.size === 4 && !T.state.compare.has('upshift') && toast.getAttribute('data-show') === 'true' && toast.textContent.includes('4 protocols'); })()`);
    record('08 compare 5th rejected', cmp5dom && cmp5 ? 'PASS' : 'FAIL', `disabled=${cmp5dom} toast=${cmp5}`);
    // T8b Compare Top 3 replaces the selection with the current top 3.
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Compare Top 3').click()`);
    await sleep(300);
    const top3 = await ev(`(() => { const T = window.__RADAR_TEST__; const ids = [...T.state.compare]; return ids.length === 3 && ids.includes('steakhouse-financial') && ids.includes('gauntlet') && ids.includes('veda'); })()`);
    record('08b compare Top 3 replaces', top3 ? 'PASS' : 'FAIL');
    await ev(`window.__RADAR_TEST__.clearCompare()`);
    await sleep(200);

    // T9 CSV full board: 178 pre-token + 24 live, required columns, BOM.
    const csvFull = await ev(`(() => { const T = window.__RADAR_TEST__; const all = window.RADAR.rows.map(r => ({row: r, implied: T.impliedOf(r, T.baseline), isLive: false})).concat(window.RADAR.live.map(r => ({row: r, implied: null, isLive: true}))); return T.exportRows(all); })()`);
    const csvLines = csvFull.split('\r\n');
    const headOk = ['calibrated_implied_fdv', 'sandbox_implied_fdv', 'multiple_applied', 'snapshot_sha256'].every((c) => csvLines[0].includes(c));
    record('09 CSV full board 202 rows', csvFull.charCodeAt(0) === 0xfeff && csvLines.length === 204 && headOk ? 'PASS' : 'FAIL',
      `bom=${csvFull.charCodeAt(0) === 0xfeff} lines=${csvLines.length} headOk=${headOk}`);
    // RFC-4180 escaping, probed with a fabricated row (comma + quote in the name).
    const esc = await ev(`window.__RADAR_TEST__.exportRows([{row: {slug: 'x', name: 'A, "quoted" fund', category: 'DEX', chains: ['Base'], tvl_usd: 100, change_7d: 1, age_days: 10, mcap_usd: null, rank: 1}, implied: 24, isLive: false}])`);
    record('09b CSV RFC-4180 escaping', esc.includes('"A, ""quoted"" fund"') ? 'PASS' : 'FAIL', esc.split('\r\n')[1]);

    // T10 CSV filtered: Base filter on, export matches the shown rows.
    await ev(`[...document.querySelectorAll('button.chip')].find(b => b.textContent.startsWith('Base')).click()`);
    await sleep(300);
    const csvF = await ev(`(() => { const T = window.__RADAR_TEST__; return T.exportRows(T.computeViewModel(T.state).view); })()`);
    const fLines = csvF.split('\r\n').filter((l) => l.length > 0);
    const fShown = await ev(`window.__RADAR_TEST__.computeViewModel(window.__RADAR_TEST__.state).shown`);
    const fAllBase = fLines.slice(1).every((l) => l.includes('Base'));
    record('10 CSV filtered matches view', fLines.length === fShown + 1 && fAllBase ? 'PASS' : 'FAIL', `lines=${fLines.length} shown=${fShown}`);
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Clear chains').click()`);
    await sleep(300);

    // T11 sandbox reset to baseline: dirty it (M-only: dollars rescale, ranks hold),
    // then reset — all 178 implied values + ranking identical to the snapshot.
    const sb11 = await ev(`(async () => {
      const T = window.__RADAR_TEST__;
      const snap = () => T.computeViewModel(T.state).view.map(v => v.implied).join(',');
      const before = snap();
      T.setSandbox({multiple: 0.38});
      const vmDirty = T.computeViewModel(T.state);
      const dirtyOk = vmDirty.sandbox.active && vmDirty.sandbox.dTotal > 0 && vmDirty.sandbox.moved === 0;
      // DOM path: set the Multiple range to the calibrated value and release.
      const r = document.getElementById('sb-multiple');
      r.value = '0.246'; r.dispatchEvent(new Event('input', {bubbles: true})); r.dispatchEvent(new Event('change', {bubbles: true}));
      const vmDom = T.computeViewModel(T.state);
      const domOk = !vmDom.sandbox.active && Math.abs(Number(document.getElementById('sb-multiple').value) - 0.246) < 1e-9;
      T.resetSandbox();
      const after = snap();
      const vmClean = T.computeViewModel(T.state);
      return {dirtyOk, domOk, resetOk: !vmClean.sandbox.active && before === after};
    })()`);
    record('11 sandbox reset to baseline', sb11.dirtyOk && sb11.domOk && sb11.resetOk ? 'PASS' : 'FAIL', `dirtyOk=${sb11.dirtyOk} domOk=${sb11.domOk} resetOk=${sb11.resetOk}`);

    // T12 sandbox recompute: growth weight 1.0 moves ranks (non-uniform) and the
    // table shows per-row deltas + rank deltas; reset restores the baseline.
    const sb12 = await ev(`(async () => {
      const T = window.__RADAR_TEST__;
      T.setSandbox({growthWeight: 1.0});
      const vm = T.computeViewModel(T.state);
      const movedOk = vm.sandbox.active && vm.sandbox.moved > 0;
      const deltaShown = [...document.querySelectorAll('.delta')].length > 0;
      const rankDeltaShown = [...document.querySelectorAll('.rank-delta')].length > 0;
      T.resetSandbox();
      const clean = T.computeViewModel(T.state);
      return {movedOk, deltaShown, rankDeltaShown, cleanOk: !clean.sandbox.active};
    })()`);
    record('12 sandbox recompute', sb12.movedOk && sb12.deltaShown && sb12.rankDeltaShown && sb12.cleanOk ? 'PASS' : 'FAIL', `movedOk=${sb12.movedOk} delta=${sb12.deltaShown} rankDelta=${sb12.rankDeltaShown} clean=${sb12.cleanOk}`);

    // T13 theme: obsidian + terminal change the page, choice persists.
    await ev(`window.__RADAR_TEST__.setTheme('obsidian')`);
    await sleep(200);
    const obs = await ev(`document.documentElement.getAttribute('data-theme') === 'obsidian' && window.localStorage.getItem('novel-oscillator-theme') === 'obsidian'`);
    const obsBg = await ev(`getComputedStyle(document.body).backgroundColor`);
    await ev(`window.__RADAR_TEST__.setTheme('terminal')`);
    await sleep(200);
    const term = await ev(`document.documentElement.getAttribute('data-theme') === 'terminal'`);
    await ev(`window.__RADAR_TEST__.setTheme('paper')`);
    await sleep(200);
    const paper = await ev(`document.documentElement.getAttribute('data-theme') === 'paper'`);
    record('13 theme switcher (3 themes)', obs && term && paper ? 'PASS' : 'FAIL', `obsidian bg=${obsBg} term=${term} paper=${paper}`);

    // T14 empty filter + clear restores the board.
    await ev(`const q = document.getElementById('q'); q.value = 'zzzz-no-such-protocol'; q.dispatchEvent(new Event('input', {bubbles: true}));`);
    await sleep(300);
    const emptyShown = await ev(`document.querySelector('.empty h2') !== null && document.querySelector('.empty h2').textContent.includes('No protocol matches')`);
    await ev(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Clear filters').click()`);
    await sleep(300);
    const restored = await ev(`document.querySelectorAll('.panel:not(.farm) table tbody tr').length === 178`);
    record('14 empty filter + clear', emptyShown && restored ? 'PASS' : 'FAIL', `empty=${emptyShown} restored=${restored}`);

    // T15 missing fields render without NaN; every implied is finite.
    const nanFree = await ev(`!document.body.innerText.includes('NaN')`);
    const allFinite = await ev(`(() => { const vm = window.__RADAR_TEST__.computeViewModel(window.__RADAR_TEST__.state); return vm.view.every(v => Number.isFinite(v.implied)); })()`);
    const nullGrowth = await ev(`window.RADAR.rows.some(r => r.change_7d === null) && [...document.querySelectorAll('tbody td')].some(td => td.textContent === 'n/a')`);
    record('15 missing fields, no NaN', nanFree && allFinite && nullGrowth ? 'PASS' : 'FAIL', `nanFree=${nanFree} finite=${allFinite} nullGrowthShown=${nullGrowth}`);

    // T17 parity: derived implied equals the board's number for all 178 rows on defaults.
    const parity = await ev(`(() => { const T = window.__RADAR_TEST__; const vm = T.computeViewModel(T.state); let worst = 0; let orderOk = true; vm.view.forEach((v, i) => { worst = Math.max(worst, Math.abs(v.implied - v.row.implied_value_usd)); if (v.row.rank !== i + 1) orderOk = false; }); return {worst, orderOk, n: vm.view.length}; })()`);
    record('17 parity <1e-9, 178 rows, order', parity.worst === 0 && parity.orderOk && parity.n === 178 ? 'PASS' : 'FAIL', `worst diff=${parity.worst} orderOk=${parity.orderOk}`);

    // T18 baseline invariant: pin + theme + filter round-trip leaves implied + ranking identical.
    const inv = await ev(`(async () => { const T = window.__RADAR_TEST__; const snap = () => T.computeViewModel(T.state).view.map(v => v.implied).join(','); const before = snap(); T.togglePin('steakhouse-financial'); T.setTheme('obsidian'); T.state.chains.add('Base'); T.computeViewModel(T.state); T.togglePin('steakhouse-financial'); T.setTheme('paper'); T.state.chains.clear(); const after = snap(); return {same: before === after}; })()`);
    record('18 baseline invariant (state round-trip)', inv.same ? 'PASS' : 'FAIL');

    // T19 URL sync: chains + pins survive a reload through the hash.
    await ev(`window.__RADAR_TEST__.clearPins()`);
    await sleep(200);
    await ev(`[...document.querySelectorAll('button.chip')].find(b => b.textContent.startsWith('Solana')).click()`);
    await sleep(200);
    await ev(`[...document.querySelectorAll('button.pin-btn')][0].click()`);
    await sleep(200);
    const hash = await ev(`window.location.hash`);
    await navigate(PAGE + hash);
    const restoredHash = await ev(`window.__RADAR_TEST__.state.chains.has('Solana') && window.__RADAR_TEST__.state.pins.size === 1`);
    record('19 URL sync chains+pins', hash.includes('chain=Solana') && hash.includes('pin=') && restoredHash ? 'PASS' : 'FAIL', `hash=${hash}`);

    // T20 parity chip: the integrity strip reports the live 178/178 check.
    record('20 parity chip 178/178', (await ev(`[...document.querySelectorAll('.integrity-item b')].some(b => b.textContent.includes('Parity ✓ 178/178'))`)) ? 'PASS' : 'FAIL');

    // T21 pin-to-farm sync: pinning recomputes the farm totals for the pinned set,
    // unpinning updates them; the farm panel shows the totals in the DOM.
    const farm21 = await ev(`(async () => {
      const T = window.__RADAR_TEST__;
      T.state.chains.clear(); T.state.category = 'all'; T.state.q = ''; T.state.pinnedOnly = false;
      T.clearPins();
      T.togglePin('steakhouse-financial');
      T.togglePin('gauntlet');
      T.setFarmView('pinned');
      const vm = T.computeViewModel(T.state);
      const t = vm.farm.totals;
      const s = T.farmTotals(window.RADAR.rows.find(r => r.slug === 'steakhouse-financial'));
      const g = T.farmTotals(window.RADAR.rows.find(r => r.slug === 'gauntlet'));
      const ok = vm.farm.set.length === 2 && t.capital === s.capital + g.capital && t.gas === s.gas + g.gas;
      const domOk = document.querySelector('.farm') !== null && document.querySelector('.farm-totals').textContent.includes('$' + t.capital);
      T.togglePin('steakhouse-financial');
      const vm2 = T.computeViewModel(T.state);
      const unpinOk = vm2.farm.set.length === 1 && vm2.farm.totals.capital === g.capital;
      T.setFarmView('all');
      T.clearPins();
      return {ok, domOk, unpinOk};
    })()`);
    record('21 pin-to-farm sync', farm21.ok && farm21.domOk && farm21.unpinOk ? 'PASS' : 'FAIL', `ok=${farm21.ok} dom=${farm21.domOk} unpin=${farm21.unpinOk}`);

    // T23 export sandbox columns: dirty sandbox splits calibrated vs sandbox
    // implied and flags sandbox_active=1; reset restores equality and flag 0.
    const exp23 = await ev(`(async () => {
      const T = window.__RADAR_TEST__;
      T.setSandbox({multiple: 0.38});
      const vm = T.computeViewModel(T.state);
      const csvDirty = T.exportRows(vm.view, {multiple: 0.38, active: true});
      const lines = csvDirty.split('\\r\\n').filter(l => l.length > 0);
      const head = lines[0].split(',');
      const ci = head.indexOf('calibrated_implied_fdv'), si = head.indexOf('sandbox_implied_fdv'), fi = head.indexOf('sandbox_active');
      const first = lines[1].split(',');
      const splitOk = ci >= 0 && si >= 0 && fi >= 0 && first[ci] !== first[si] && first[fi] === '1';
      T.resetSandbox();
      const vm2 = T.computeViewModel(T.state);
      const csvClean = T.exportRows(vm2.view, {multiple: 0.246, active: false});
      const lines2 = csvClean.split('\\r\\n').filter(l => l.length > 0);
      const first2 = lines2[1].split(',');
      const cleanOk = first2[ci] === first2[si] && first2[fi] === '0';
      return {splitOk, cleanOk};
    })()`);
    record('23 export sandbox columns', exp23.splitOk && exp23.cleanOk ? 'PASS' : 'FAIL', `split=${exp23.splitOk} clean=${exp23.cleanOk}`);

    // T24 hash round-trip: #sb= + #cmp= restore the sandbox and the comparison.
    // (The ?t24=1 query forces a real reload: a fragment-only navigation would
    // not re-run the boot-time hash read.)
    await navigate(PAGE + '?t24=1#sb=0.38,0.5,0.6,-60,120,1095&cmp=steakhouse-financial,gauntlet');
    const hash24 = await ev(`(() => { const T = window.__RADAR_TEST__; const vm = T.computeViewModel(T.state); return T.state.sandbox.multiple === 0.38 && vm.sandbox.active && T.state.compare.size === 2 && document.querySelector('.cmp-panel') !== null; })()`);
    record('24 hash sb+cmp round-trip', hash24 ? 'PASS' : 'FAIL');
    await navigate(PAGE);

    // T25 audit waterfall: 758 -> 274 audited -> 96 quarantined -> 178 clean,
    // and the completeness line 178 of 178 eligible (100%).
    const audit25 = await ev(`(() => { const s = document.querySelector('.audit'); if (!s) return {ok: false}; const t = s.textContent; const sum = window.__RADAR_TEST__.auditSummary(); return {ok: t.includes('758') && t.includes('274') && t.includes('96') && t.includes('178') && t.includes('178 of 178 eligible (100%)') && sum.universe === 758 && sum.audited === 274 && sum.quarantined === 96 && sum.clean === 178 && sum.remainder === 484 && sum.liveOutside === 392 && sum.aboveFloorPre === 92, sum}; })()`);
    record('25 audit waterfall 758-274-96-178', audit25.ok ? 'PASS' : 'FAIL', JSON.stringify(audit25.sum));

    // T26 audit drawer: opens, lists 72 set-aside + 24 live rows, every
    // set-aside row names a reason; closes again (later tests count panel rows).
    await ev(`[...document.querySelectorAll('.audit button')].find(b => b.textContent.startsWith('Show the 96')).click()`);
    await sleep(300);
    const audit26 = await ev(`(() => { const rows = [...document.querySelectorAll('.audit-table tbody tr')]; if (rows.length !== 96) return {ok: false, n: rows.length}; const noReason = rows.slice(0, 72).filter(tr => !tr.textContent.includes('Set aside —')); const liveOk = rows.slice(72).every(tr => tr.textContent.includes('Already trades')); const reasoned = rows.slice(0, 72).every(tr => /category|version|wrapped|staked|staking|exchange|no category/i.test(tr.textContent)); return {ok: noReason.length === 0 && liveOk && reasoned, n: rows.length, noReason: noReason.length, liveOk, reasoned}; })()`);
    record('26 audit drawer 96 rows with reasons', audit26.ok ? 'PASS' : 'FAIL', `n=${audit26.n} noReason=${audit26.noReason} liveOk=${audit26.liveOk}`);
    await ev(`[...document.querySelectorAll('.audit button')].find(b => b.textContent.startsWith('Hide the 96')).click()`);
    await sleep(300);

    // T27 p25/p75 interval + decomposition: Steakhouse's interval brackets the
    // implied value, the stepwise product returns the implied value, and the
    // page's numbers match an independent recompute from the snapshot figures.
    const iv27 = await ev(`(() => {
      const T = window.__RADAR_TEST__;
      const row = window.RADAR.rows.find(r => r.slug === 'steakhouse-financial');
      const iv = T.intervalOf(row);
      const dec = T.decompositionOf(row);
      const g = Math.min(120, Math.max(-60, row.change_7d === null ? 0 : row.change_7d));
      const G = 1 + (g / 100) * 0.5;
      const age = row.age_days === null ? 365 : row.age_days;
      const A = 0.6 + (Math.min(Math.max(age, 0), 1095) / 1095) * 0.4;
      const lo = Math.max(1, Math.round(row.tvl_usd * window.RADAR.calibration.ratio_p25 * G * A));
      const hi = Math.max(1, Math.round(row.tvl_usd * window.RADAR.calibration.ratio_p75 * G * A));
      T.openDetail('steakhouse-financial');
      const hasDecomp = document.querySelectorAll('.decomp div').length === 4;
      const intervalText = document.body.innerText.includes('Range from live ratios (p25–p75)');
      return {ivOk: iv.lo === lo && iv.hi === hi && iv.base === row.implied_value_usd && iv.lo < iv.base && iv.base < iv.hi, decOk: Math.abs(dec.afterA - dec.implied) <= 1 && dec.afterM > 0 && dec.afterG > 0, hasDecomp, intervalText};
    })()`);
    record('27 interval + decomposition', iv27.ivOk && iv27.decOk && iv27.hasDecomp && iv27.intervalText ? 'PASS' : 'FAIL', `iv=${iv27.ivOk} dec=${iv27.decOk} dom=${iv27.hasDecomp} text=${iv27.intervalText}`);

    // T28 curator double-count caveat: shown for Steakhouse (Risk Curators),
    // absent for a plain Lending row.
    const cav28 = await ev(`(() => {
      const T = window.__RADAR_TEST__;
      T.openDetail('steakhouse-financial');
      const has = document.querySelector('.caveat') !== null && document.querySelector('.caveat').textContent.includes('counted twice');
      const lending = window.RADAR.rows.find(r => r.category === 'Lending');
      T.openDetail(lending.slug);
      const lacks = document.querySelector('.caveat') === null;
      return {has, lacks, lending: lending.slug};
    })()`);
    record('28 curator caveat only on curators', cav28.has && cav28.lacks ? 'PASS' : 'FAIL', `steakhouse=${cav28.has} lending(${cav28.lending})=${cav28.lacks}`);

    // T29 farm ROI math: recomputed from the snapshot figures — capital by TVL
    // tier, gas, hold, opportunity cost at 5% APR, capture at 7.5% of implied
    // value pro-rata by TVL share; break-even is cost / (implied x share).
    const roi29 = await ev(`(() => {
      const T = window.__RADAR_TEST__;
      try { document.getElementById('detail').close(); } catch (e) { /* already closed */ }
      const row = window.RADAR.rows.find(r => r.slug === 'steakhouse-financial');
      const roi = T.roiFor(row);
      const capital = row.tvl_usd >= 5e9 ? 250 : row.tvl_usd >= 1e9 ? 150 : row.tvl_usd >= 1e8 ? 100 : 50;
      const hold = row.age_days === null ? 30 : row.age_days < 180 ? 60 : row.age_days < 365 ? 45 : 30;
      const weeks = Math.ceil(hold / 7);
      const gas = 3 + (capital >= 150 ? 8 : 4) + 2 * weeks;
      const opp = capital * 0.05 * hold / 365;
      const cost = gas + opp;
      const share = capital / row.tvl_usd;
      const g = Math.min(120, Math.max(-60, row.change_7d === null ? 0 : row.change_7d));
      const G = 1 + (g / 100) * 0.5;
      const age = row.age_days === null ? 365 : row.age_days;
      const A = 0.6 + (Math.min(Math.max(age, 0), 1095) / 1095) * 0.4;
      const lo = Math.max(1, Math.round(row.tvl_usd * window.RADAR.calibration.ratio_p25 * G * A));
      const hi = Math.max(1, Math.round(row.tvl_usd * window.RADAR.calibration.ratio_p75 * G * A));
      const net = (v) => v * 0.075 * share - cost;
      const be = (v) => cost / (v * share) * 100;
      const close = (a, b) => Math.abs(a - b) < 0.01;
      const ok = roi.capital === capital && roi.gas === gas && roi.hold === hold && close(roi.opp, opp) && close(roi.cost, cost) && close(roi.share, share) && close(roi.bear, net(lo)) && close(roi.base, net(row.implied_value_usd)) && close(roi.bull, net(hi)) && close(roi.beBase, be(row.implied_value_usd)) && roi.beBase > 0 && roi.beBase < 100;
      const heads = [...document.querySelectorAll('.farm-table thead th')].map(th => th.textContent);
      const colsOk = heads.includes('Net return (Base)') && heads.includes('Break-even');
      const totalsOk = document.querySelector('.farm-totals').textContent.includes('NetReturn (Base)');
      const noteOk = document.body.innerText.includes('ROI assumptions (not measured)');
      return {ok, colsOk, totalsOk, noteOk, base: roi.base, beBase: roi.beBase};
    })()`);
    record('29 farm ROI math', roi29.ok && roi29.colsOk && roi29.totalsOk && roi29.noteOk ? 'PASS' : 'FAIL', `math=${roi29.ok} cols=${roi29.colsOk} totals=${roi29.totalsOk} note=${roi29.noteOk} baseNet=${roi29.base} be=${roi29.beBase}`);

    // T30 archetype playbooks: 8 playbooks, counts sum to 178, every board
    // category maps to exactly one playbook, and the block renders in the farm.
    const pb30 = await ev(`(() => {
      const T = window.__RADAR_TEST__;
      const cats = [...new Set(window.RADAR.rows.map(r => r.category || 'Other'))];
      const keys = ['lending', 'perp', 'curator', 'yield', 'dex', 'bridge', 'rwa', 'specialty'];
      const mapped = cats.every(c => keys.includes(T.archetypeFor(c)));
      const counts = {};
      window.RADAR.rows.forEach(r => { const k = T.archetypeFor(r.category); counts[k] = (counts[k] || 0) + 1; });
      const sum = Object.values(counts).reduce((a, b) => a + b, 0);
      const allKeys = keys.every(k => (counts[k] || 0) > 0);
      const domRows = document.querySelectorAll('.playbook-table tbody tr').length;
      return {mapped, sum, allKeys, domRows, counts};
    })()`);
    record('30 archetype playbooks 8/178', pb30.mapped && pb30.sum === 178 && pb30.allKeys && pb30.domRows === 8 ? 'PASS' : 'FAIL', `mapped=${pb30.mapped} sum=${pb30.sum} keys=${pb30.allKeys} dom=${pb30.domRows}`);

    // T31 enrichment: an early row's detail shows its playbook, TVL tier,
    // age, momentum and a derived thesis line naming the early radar.
    const enr31 = await ev(`(() => {
      const T = window.__RADAR_TEST__;
      const row = window.RADAR.rows.find(r => r.slug === 'shift-defi');
      const enr = T.enrichmentFor(row);
      T.openDetail('shift-defi');
      const txt = document.body.innerText;
      const ok = enr.archetype === 'yield' && enr.tvlTier.indexOf('early radar') >= 0 && enr.thesis.indexOf('early radar') >= 0 && txt.includes('Early intelligence') && txt.includes(enr.archetypeName);
      return {ok, enr};
    })()`);
    record('31 early-row enrichment', enr31.ok ? 'PASS' : 'FAIL', JSON.stringify(enr31.enr));

    // T32 top-20 order is the S2 order (no reshuffle on defaults).
    const top32 = await ev(`(() => {
      const want = ['steakhouse-financial', 'gauntlet', 'veda', 'usdd', 'upshift', 'nonce-capital', 'onre', 'bittensor-dtao', 'symbiotic', 'opentrade', 'rockawayx', 'plume-vaults', 'hive-protocol', 'hyperithm', 'k3-capital', 'lightning-network', 'r25', 'b14g', 'lagoon', 'clearstar'];
      const got = window.RADAR.rows.slice(0, 20).map(r => r.slug);
      return {ok: want.every((s, i) => s === got[i]), got: got.join(',')};
    })()`);
    record('32 top-20 unchanged', top32.ok ? 'PASS' : 'FAIL', top32.got);

    // T16 console errors (checked last, after all interactions).
    await sleep(300);
    record('16 console: no uncaught errors', errors.length === 0 ? 'PASS' : 'FAIL', errors.slice(0, 3).join(' | '));
  } finally {
    await close(child);
  }
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  const skip = results.filter((r) => r.status === 'SKIP').length;
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped (S3 scope)`);
  return fail;
}

async function runShots() {
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(`${SHOTS}/s2-evidence`, { recursive: true });
  mkdirSync(`${SHOTS}/s3-evidence`, { recursive: true });
  const jobs = [
    { name: '1-board.png', url: PAGE, note: 'default board (S2: ribbon + starter pins)' },
    { name: '2-detail.png', url: PAGE + '#p=steakhouse-financial', note: 'rank 1 detail + weekly callout' },
    { name: '3-filtered.png', url: PAGE + '#chain=Base', note: 'chain filter Base', scroll: '.controls' },
    { name: '4-pinned.png', url: PAGE + '#pin=steakhouse-financial,gauntlet', note: 'pinned section + obsidian theme', theme: 'obsidian' },
    // S2 evidence shots (not part of the 4-image submission set — main.ts copies
    // only files in screenshots/, never subdirectories, so these stay out of out/).
    { name: '5-sandbox.png', dir: `${SHOTS}/s2-evidence`, url: PAGE + '#sb=0.38,0.5,0.6,-60,120,1095', note: 'Bull preset: sandbox active, deltas visible', scroll: '.sandbox' },
    { name: '6-compare.png', dir: `${SHOTS}/s2-evidence`, url: PAGE + '#cmp=steakhouse-financial,gauntlet,veda', note: 'compare Top 3 matrix', scroll: '.cmp-panel' },
    // S3 evidence shots (same rule: subdirectories never reach out/screenshots).
    { name: '7-audit.png', dir: `${SHOTS}/s3-evidence`, url: PAGE, note: 'coverage audit waterfall + drawer open', audit: true, scroll: '.audit' },
    { name: '8-roi.png', dir: `${SHOTS}/s3-evidence`, url: PAGE, note: 'farm ROI columns + archetype playbooks', scroll: '.farm' },
  ];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const port = 9230 + i;
    const child = await launch(port, `/tmp/shot/profile-shot-${i}`);
    try {
      await connect(port);
      await navigate(job.url);
      if (job.theme) { await ev(`window.__RADAR_TEST__.setTheme('${job.theme}')`); await sleep(300); }
      if (job.audit) { await ev(`[...document.querySelectorAll('.audit button')].find(b => b.textContent.startsWith('Show the 96')).click()`); await sleep(300); }
      // Scroll the feature into the 1440x900 viewport: the S2 ribbon + pinned
      // section push the table below the fold, so an unscrolled shot of a
      // filtered/compared view looks identical to the default board.
      if (job.scroll) { await ev(`(document.querySelector('${job.scroll}') || document.body).scrollIntoView()`); await sleep(300); }
      await shot(job.name, job.dir || SHOTS);
      console.log(`SHOT ${job.dir ? job.dir + '/' : ''}${job.name} (${job.note})`);
    } finally {
      await close(child);
    }
  }
  const { statSync } = await import('node:fs');
  for (const job of jobs) {
    const s = statSync(`${job.dir || SHOTS}/${job.name}`);
    console.log(`${job.dir ? job.dir + '/' : ''}${job.name}: ${s.size} bytes ${s.size <= 524288 ? '(under 512 KiB)' : '(OVER 512 KiB!)'}`);
  }
}

const mode = process.argv[2] || 'all';
let fail = 0;
if (mode === 'test' || mode === 'all') fail = await runTests();
if (mode === 'shots' || mode === 'all') await runShots();
process.exit(fail > 0 ? 1 : 0);
