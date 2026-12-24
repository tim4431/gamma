// Gets the database of the extension directory ready for the code beside it:
// `node database.mjs --remote` before a deployment, `--local` for
// `npm run dev`. It creates the database, applies new migrations, and fills a
// new one with what the website publishes, since a Gamma server refuses a
// directory that lost a release (README.md "The database"). Every part is
// done once, so a run after one that stopped goes on from there.
//
// `wrangler d1 migrations apply` sends a migration to an endpoint of D1 that
// has refused triggers which D1's import takes (cloudflare/workers-sdk#15178).
// So each one goes through the import, with wrangler's own record of it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const where = process.argv[2];
if (!['--remote', '--local'].includes(where)) {
  console.error('Usage: node database.mjs --remote | --local');
  process.exit(2);
}
process.chdir(import.meta.dirname);

const run = (program, ...args) => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 << 20 });
const d1 = (...args) => run(process.execPath, 'node_modules/wrangler/bin/wrangler.js', 'd1', ...args);
const rows = sql => JSON.parse(d1('execute', 'DB', where, '--json', '--command', sql))[0].results;

// All of it or nothing.
function load(sql) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-register-'));
  try {
    const file = path.join(folder, 'change.sql');
    fs.writeFileSync(file, sql);
    d1('execute', 'DB', where, '--yes', '--file', file);
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

function create() {
  try {
    d1('info', 'gammapdf-extensions');
  } catch {
    console.log('Creating the database');
    d1('create', 'gammapdf-extensions');
  }
}

function migrate() {
  rows(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`);
  const applied = new Set(rows('SELECT name FROM d1_migrations').map(({ name }) => name));
  for (const name of fs.readdirSync('migrations').filter(name => name.endsWith('.sql') && !applied.has(name)).sort()) {
    console.log(`Applying ${name}`);
    load(`${fs.readFileSync(path.join('migrations', name), 'utf8')}\nINSERT INTO d1_migrations (name) VALUES ('${name}');\n`);
  }
}

function fill() {
  if (rows('SELECT filled FROM register')[0].filled) return;
  console.log('Filling the register with what is published');
  try {
    load(run(process.platform === 'win32' ? 'python' : 'python3', '../tools/extension_directory.py', 'import'));
  } catch (error) {
    if (where === '--remote') throw error;
    console.warn('The local directory stays empty.');
  }
}

try {
  if (where === '--remote') create();
  migrate();
  fill();
} catch (error) {
  // wrangler writes its reason to stdout when it was asked for JSON.
  console.error(error.stdout || error.message);
  process.exit(1);
}
