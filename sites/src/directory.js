// The extension directory, as the database has it at every request, so what a
// maintainer approves is there at once and no list is part of a deployment
// (docs/extensions/standard.md "The directory"). It only reads: the one way
// in is Cloudflare's own access to the database (sites/README.md).
import { detailPage, listPage } from './pages.js';

const parts = version => version.split('.').map(Number);
function newestFirst(a, b) {
  const [x, y] = [parts(a.version), parts(b.version)];
  const i = x.findIndex((n, at) => n !== y[at]);
  return i < 0 ? 0 : y[i] - x[i];
}

// D1 counts every row a query reads, so a request reads one, the revision,
// and takes the directory from Cloudflare's cache under it. A change of the
// register is a new revision. Raise SHAPE when readDirectory returns another
// shape: the copies outlive a deployment.
const SHAPE = 1;
const REVISION = 'SELECT revision FROM register';
const tagged = ([{ revision }]) => `${SHAPE}-${revision}`;
// In the path, since a rule of the zone can make the cache ignore a query.
const copy = tag => `https://gammapdf.com/extensions/_copy/${tag}`;

async function current(db, tag) {
  const cache = globalThis.caches?.default; // the tests may have none
  const kept = await cache?.match(copy(tag));
  if (kept) return kept.json();
  const read = await readDirectory(db);
  await cache?.put(copy(read.tag), new Response(JSON.stringify(read.directory), { headers: { 'Cache-Control': 'max-age=86400' } }));
  return read.directory;
}

// {"schema": 1, "official": {id: entry}, "community": {id: entry}}, and the
// revision of exactly these rows.
export async function readDirectory(db) {
  const [revision, extensions, releases] = await db.batch([
    db.prepare(REVISION),
    db.prepare('SELECT id, repository, official, withdrawn, stars, updated FROM extensions ORDER BY id'),
    db.prepare('SELECT extension, version, api, sha, manifest FROM releases'),
  ]);
  const versions = Map.groupBy(releases.results, row => row.extension);
  const directory = { schema: 1, official: {}, community: {} };
  for (const { id, repository, official, withdrawn, stars, updated } of extensions.results) {
    const listed = versions.get(id)?.sort(newestFirst);
    if (!listed) continue; // its first release was not written
    const manifest = JSON.parse(listed[0].manifest);
    directory[official ? 'official' : 'community'][id] = {
      name: manifest.name, repository, manifest,
      releases: listed.map(({ version, api, sha }) => ({ version, apiVersion: JSON.parse(api), commit: sha })),
      ...(withdrawn !== null && { withdrawn }), ...(stars && { stars }), ...(updated && { updated }),
    };
  }
  return { tag: tagged(revision.results), directory };
}

async function answer(path, env, origin, known) {
  const tag = tagged((await env.DB.prepare(REVISION).all()).results);
  if (['index.json', 'official.json'].includes(path)) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ETag: `"${tag}"` };
    // Cloudflare marks the tag of a compressed answer as weak.
    if (known?.replace('W/', '') === headers.ETag) return new Response(null, { status: 304, headers });
    const directory = await current(env.DB, tag);
    // Servers of before the community directory read official.json.
    return new Response(JSON.stringify(path === 'index.json' ? directory : directory.official) + '\n', { headers });
  }
  const directory = await current(env.DB, tag);
  const channel = ['official', 'community'].find(name => Object.hasOwn(directory[name], path));
  if (path && !channel) return null;
  // The frame is a file of the build. Its headers are the site's (_headers),
  // which Cloudflare adds to files only.
  const frame = await env.ASSETS.fetch(new URL('/extensions/_shell', origin));
  if (!frame.ok) throw new Error(`The frame of the pages answered ${frame.status}.`);
  const shell = await frame.text();
  const headers = new Headers(frame.headers);
  for (const name of ['ETag', 'Content-Length', 'Last-Modified']) headers.delete(name);
  headers.set('Cache-Control', 'no-cache');
  return new Response(path ? detailPage(shell, path, directory[channel][path], channel) : listPage(shell, directory), { headers });
}

// Answers what the database holds under /extensions/. null leaves the request
// to the files: the publishing page, and the 404 page for an unknown id.
export async function extensions(request, env) {
  const { pathname, origin, search } = new URL(request.url);
  const path = /^\/extensions(?:\/([^/]*))?(\/?)$/.exec(pathname);
  if (!path || path[1] === 'publish' || !['GET', 'HEAD'].includes(request.method)) return null;
  const [, id = '', slash] = path;
  try {
    const response = await answer(id, env, origin, request.headers.get('If-None-Match'));
    // One address per page, as the files have it.
    const page = !id.endsWith('.json');
    if (response && page && !pathname.endsWith('/')) return Response.redirect(`${origin}${pathname}/${search}`, 307);
    return page || !slash ? response : null;
  } catch (error) {
    console.error('extensions:', error);
    // A Gamma server keeps its own copy after anything but a complete index.
    return new Response('The extension directory is not available right now. Try again in a few minutes.\n', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '300', 'Cache-Control': 'no-store' },
    });
  }
}
