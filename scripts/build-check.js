/**
 * "Build" step for hosting panels that insist on one.
 *
 * There is nothing to compile — this is plain ES modules. Instead of a no-op,
 * this verifies the things that actually break a deploy: Node version, that
 * every source file parses, and that the deps resolve.
 *
 *   npm run build
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fail = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};

// 1. Node version + which SQLite backend will be used
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 18) {
  fail(`Node ${process.versions.node} is too old. This bot needs Node 18 or newer.`);
}
const native = major > 22 || (major === 22 && minor >= 5);
console.log(
  `✓ Node ${process.versions.node} — SQLite backend: ${native ? 'node:sqlite (built in)' : 'node-sqlite3-wasm (fallback)'}`
);
if (!native && !fs.existsSync(path.join(ROOT, 'node_modules/node-sqlite3-wasm'))) {
  fail(
    `Node ${process.versions.node} has no built-in SQLite, and the fallback is not installed.\n` +
      `  Run: npm install node-sqlite3-wasm`
  );
}

// 2. Every source file parses
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });

const files = walk(path.join(ROOT, 'src'));
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    fail(`Syntax error in ${path.relative(ROOT, file)}\n${err.stderr?.toString() ?? err.message}`);
  }
}
console.log(`✓ ${files.length} source files parse`);

// 3. Dependencies are installed
for (const dep of Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies)) {
  if (!fs.existsSync(path.join(ROOT, 'node_modules', dep))) {
    fail(`Dependency "${dep}" is missing. Run: npm ci --omit=dev`);
  }
}
console.log('✓ dependencies installed');

// 4. The word list is readable
const words = path.join(ROOT, 'src/data/badwords.txt');
if (!fs.existsSync(words)) fail('src/data/badwords.txt is missing');
const count = fs
  .readFileSync(words, 'utf8')
  .split(/\r?\n/)
  .filter((l) => l.trim() && !l.trim().startsWith('#')).length;
console.log(`✓ word list readable (${count} entries)`);

// 5. .env present? Warn only — the panel may inject env vars instead.
if (!fs.existsSync(path.join(ROOT, '.env'))) {
  console.warn('! no .env file found — make sure BOT_TOKEN and ADMIN_IDS are set in the environment');
}

console.log('\nBuild check passed. Start with: npm start\n');
