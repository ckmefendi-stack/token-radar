// Local re-implementation of the token-radar-01 gate's seven rows, for development use.
// The server is the only real grader; this script catches regressions before a submit.
// Usage: node tools/validate.ts --out out --snapshot <path-to-snapshot.json>
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildDossier } from '../vendor/makefun-board.ts';

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const out = arg('out', 'out');
const snapshotPath = arg('snapshot', '');
const failures: string[] = [];
const passes: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passes.push(name);
  else failures.push(`${name}: ${detail}`);
}

const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8')) as {
  protocols: { slug: string }[];
  watchlist: string[];
};

// 1. dashboard_files
{
  const dir = join(out, 'dashboard');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const files = names.filter((n) => statSync(join(dir, n)).isFile());
  const totalBytes = files.reduce((a, n) => a + statSync(join(dir, n)).size, 0);
  const nameOk = /^[\w.-]{1,128}$/;
  let bad = '';
  for (const n of files) {
    if (!nameOk.test(n) || n.startsWith('.') || n.startsWith('-')) bad = n;
    const text = readFileSync(join(dir, n), 'utf8');
    if (/https?:\/\//.test(text)) bad = `${n} names an http(s) address`;
  }
  check(
    'dashboard_files',
    existsSync(join(dir, 'index.html')) &&
      files.some((n) => n.endsWith('.css')) &&
      files.some((n) => n.endsWith('.js')) &&
      files.length <= 400 &&
      totalBytes <= 4_194_304 &&
      bad === '',
    bad || `files=${files.length} bytes=${totalBytes}`,
  );
}

// 2. board_file, 3. sorted_by_value, 4. coverage, 5. farm_steps
{
  const raw = readFileSync(join(out, 'board.json'), 'utf8');
  const board = JSON.parse(raw) as {
    rows: { slug: string; name: string; rank: number; implied_value_usd: number; farm_steps: string[] }[];
  };
  const rows = board.rows;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const badSlug = rows.find((r) => !slugs.has(r.slug));
  check(
    'board_file',
    rows.length >= 100 &&
      rows.length <= 4000 &&
      Buffer.byteLength(raw) <= 8_388_608 &&
      badSlug === undefined &&
      rows.every(
        (r) =>
          typeof r.name === 'string' &&
          r.name.length > 0 &&
          Number.isSafeInteger(r.rank) &&
          r.rank > 0 &&
          Number.isSafeInteger(r.implied_value_usd) &&
          r.implied_value_usd > 0 &&
          r.implied_value_usd <= 100_000_000_000_000,
      ),
    badSlug ? `unknown slug ${badSlug.slug}` : `rows=${rows.length}`,
  );
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  const sorted = ranks.every((r, i) => r === i + 1) && rows.every((r, i) => i === 0 || rows[i - 1]!.implied_value_usd >= r.implied_value_usd);
  const allSame = rows.length >= 2 && rows.every((r) => r.implied_value_usd === rows[0]!.implied_value_usd);
  check('sorted_by_value', sorted && !allSame, `ranks 1..${rows.length}, non-rising implied values`);
  const have = new Set(rows.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !have.has(s));
  check('coverage', missing.length === 0, `missing watchlist: ${missing.slice(0, 5).join(', ')}`);
  const badSteps = rows.find(
    (r) =>
      r.farm_steps.length < 3 ||
      r.farm_steps.length > 12 ||
      r.farm_steps.some((s) => s.trim().length < 20 || s.trim().length > 600),
  );
  check('farm_steps', badSteps === undefined, badSteps ? badSteps.slug : `${rows.length} rows x ${rows[0]!.farm_steps.length} steps`);
}

// 6. screenshots
{
  const dir = join(out, 'screenshots');
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith('.')) : [];
  let detail = '';
  let ok = names.length >= 3 && names.length <= 4;
  for (const n of names) {
    const buf = readFileSync(join(dir, n));
    if (buf.length > 524_288) {
      ok = false;
      detail = `${n} is ${buf.length} bytes`;
    }
    const isPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
    if (isPng) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (Math.max(w, h) > 1440 || Math.min(w, h) < 800) {
        ok = false;
        detail = `${n} is ${w}x${h}`;
      }
    } else if (!isJpeg) {
      ok = false;
      detail = `${n} is not a whole PNG or JPEG`;
    }
  }
  check('screenshots', ok, detail || `${names.length} images`);
}

// 7. dossier_matches
{
  const written = readFileSync(join(out, 'dossier.json'));
  const rebuilt = buildDossier(out, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  });
  check(
    'dossier_matches',
    Buffer.compare(written, Buffer.from(rebuilt)) === 0 && written.length <= 1_572_864,
    `dossier.json is ${written.length} bytes`,
  );
}

for (const p of passes) process.stdout.write(`PASS ${p}\n`);
for (const f of failures) process.stdout.write(`FAIL ${f}\n`);
process.stdout.write(`${passes.length} passed, ${failures.length} failed\n`);
process.exit(failures.length > 0 ? 1 : 0);
