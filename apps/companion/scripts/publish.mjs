// Builds the companion page into docs/companion/ for GitHub Pages (which serves main:/docs), with
// relative asset paths, and records a hash of its sources in docs/companion/SOURCE_HASH.
//
//   pnpm companion:publish          build into docs/companion/ and record the hash
//   pnpm companion:check            exit 1 when docs/companion/ is stale (sources changed since)
//
// The hash covers what goes into the page: the companion app's files, @freilauf/p2p's sources
// (without tests) and the installed relay library's version. It does not depend on the build
// output, so the check needs no build and gives the same answer on every machine.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const app = path.resolve(here, '..');
const repo = path.resolve(app, '..', '..');
const out = path.join(repo, 'docs', 'companion');
const hashFile = path.join(out, 'SOURCE_HASH');

function walk(dir, filter) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full, filter));
    else if (filter(full)) files.push(full);
  }
  return files;
}

function sourceHash() {
  const files = [
    ...['index.html', 'vite.config.ts', 'package.json', 'tsconfig.json'].map((f) =>
      path.join(app, f),
    ),
    ...walk(path.join(app, 'src'), (f) => !f.endsWith('.test.ts')),
    ...walk(path.join(app, 'public'), () => true),
    path.join(repo, 'packages', 'p2p', 'package.json'),
    ...walk(
      path.join(repo, 'packages', 'p2p', 'src'),
      (f) => !f.endsWith('.test.ts') && !f.includes(`${path.sep}testing${path.sep}`),
    ),
  ].sort();
  const hash = createHash('sha256');
  for (const f of files) {
    hash.update(path.relative(repo, f).split(path.sep).join('/'));
    hash.update('\0');
    // Line endings must not matter (a Windows checkout).
    hash.update(readFileSync(f).toString('latin1').replace(/\r\n/g, '\n'));
    hash.update('\0');
  }
  const trystero = path.join(repo, 'packages', 'p2p', 'node_modules', 'trystero', 'package.json');
  if (existsSync(trystero))
    hash.update(`trystero@${JSON.parse(readFileSync(trystero, 'utf8')).version}`);
  return hash.digest('hex');
}

function size(dir) {
  return walk(dir, () => true).reduce((n, f) => n + statSync(f).size, 0);
}

// `--out <dir>`: just build there (the web build's /companion), no hash file.
const outFlag = process.argv.indexOf('--out');
if (outFlag >= 0) {
  const dir = path.resolve(process.cwd(), process.argv[outFlag + 1] ?? '');
  execFileSync(
    process.execPath,
    [path.join(app, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    {
      cwd: app,
      stdio: 'inherit',
      env: { ...process.env, COMPANION_OUT_DIR: dir },
    },
  );
  process.exit(0);
}

const want = sourceHash();
if (process.argv.includes('--check')) {
  const have = existsSync(hashFile) ? readFileSync(hashFile, 'utf8').split(/\s/)[0] : null;
  if (have === want) {
    console.log('companion: docs/companion is up to date');
    process.exit(0);
  }
  console.error(
    have
      ? 'companion: docs/companion is STALE — the page sources changed. Run `pnpm companion:publish` and commit docs/companion.'
      : 'companion: docs/companion has not been published yet. Run `pnpm companion:publish`.',
  );
  process.exit(1);
}

execFileSync(
  process.execPath,
  [path.join(app, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
  {
    cwd: app,
    stdio: 'inherit',
    env: { ...process.env, COMPANION_OUT_DIR: out },
  },
);
writeFileSync(
  hashFile,
  `${want}\nSHA-256 of the companion page's sources (apps/companion/scripts/publish.mjs). Do not edit.\n`,
);
const bytes = size(out);
console.log(`companion: published to docs/companion (${(bytes / 1024).toFixed(0)} KiB)`);
if (bytes > 1.5 * 1024 * 1024) console.warn('companion: larger than 1.5 MiB — check what grew');
