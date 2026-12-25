// The database binding of the Worker over node:sqlite, with the site's own
// migrations. The browser suite of the app uses it too.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

export function openD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of fs.readdirSync(MIGRATIONS).sort()) sqlite.exec(fs.readFileSync(new URL(name, MIGRATIONS), 'utf8'));
  const prepare = sql => ({ sql, all: async () => ({ success: true, results: sqlite.prepare(sql).all() }) });
  const batch = async statements => Promise.all(statements.map(statement => statement.all()));
  // One listed version, as tools/extension_directory.py writes it.
  const list = (repository, manifest, { sha = 'a'.repeat(40), ...columns } = {}) => {
    sqlite.prepare('INSERT INTO extensions (id, repository) VALUES (?, ?) ON CONFLICT (id) DO NOTHING').run(manifest.id, `https://github.com/${repository}`);
    sqlite.prepare('INSERT INTO releases (extension, version, api, sha, manifest, source) VALUES (?, ?, ?, ?, ?, ?)')
      .run(manifest.id, manifest.version, JSON.stringify(manifest.apiVersion), sha, JSON.stringify(manifest), 'a test');
    for (const [name, value] of Object.entries(columns)) sqlite.prepare(`UPDATE extensions SET ${name} = ? WHERE id = ?`).run(value, manifest.id);
  };
  return { prepare, batch, sqlite, list };
}

// The files of the build, as far as the directory needs them.
export const files = shell => ({
  fetch: async request => {
    const { pathname } = new URL(request.url ?? request);
    return pathname === '/extensions/_shell'
      ? new Response(shell, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', ETag: '"1"' } })
      : new Response(`file ${pathname}`, { status: pathname === '/extensions/publish/' ? 200 : 404 });
  },
});
