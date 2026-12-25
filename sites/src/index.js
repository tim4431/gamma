// Two things the static files cannot do. A host- and scheme-based redirect,
// which `_redirects` cannot express: www and plain http both go to
// https://<apex> in a single 301. And the extension directory, whose pages and
// index come from the database (directory.js). Everything else is answered
// from the assets binding, so `_redirects` (short links) and `_headers` apply.
import { extensions } from './directory.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' || url.hostname.startsWith('www.')) {
      url.protocol = 'https:';
      url.hostname = url.hostname.replace(/^www\./, '');
      return Response.redirect(url.href, 301);
    }
    return await extensions(request, env) ?? env.ASSETS.fetch(request);
  },
};
