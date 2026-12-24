// The extension directory, read from the database at every request, so what a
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

// {"schema": 1, "official": {id: entry}, "community": {id: entry}}
export async function readDirectory(db) {
  const [extensions, releases] = await db.batch([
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
  return directory;
}

const json = value => new Response(JSON.stringify(value) + '\n', {
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' },
});

async function answer(path, env, origin) {
  const directory = await readDirectory(env.DB);
  if (path === 'index.json') return json(directory);
  // Servers of before the community directory read this one.
  if (path === 'official.json') return json(directory.official);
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
  const { pathname, origin } = new URL(request.url);
  const path = /^\/extensions(?:\/([^/]*))?(\/?)$/.exec(pathname);
  if (!path || path[1] === 'publish' || !['GET', 'HEAD'].includes(request.method)) return null;
  const [, id = '', slash] = path;
  try {
    const response = await answer(id, env, origin);
    // One address per page, as the files have it.
    const page = !id.endsWith('.json');
    if (response && page && !pathname.endsWith('/')) return Response.redirect(`${origin}${pathname}/`, 307);
    return page || !slash ? response : null;
  } catch (error) {
    console.error('extensions:', error);
    // A Gamma server keeps its own copy after anything but a complete index.
    return new Response('The extension directory is not available right now. Try again in a few minutes.\n', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '300', 'Cache-Control': 'no-store' },
    });
  }
}
