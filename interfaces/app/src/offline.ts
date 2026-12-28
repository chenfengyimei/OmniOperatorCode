import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { protocol, type Session } from 'electron';
import { assets } from './sidecar.js';

export const offlineURL = 'omni-cache://local/';
protocol.registerSchemesAsPrivileged([
  { scheme: 'omni-cache', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Only the exact files pinned by this workbench are available. There is no
// proxy to WB, no network and no generic file handler on this scheme.
export function serveCache(session: Session) {
  const { files } = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'));
  session.protocol.handle('omni-cache', (request) => {
    const raw = request.url;
    if (!raw.startsWith(offlineURL) || request.method !== 'GET') return new Response(null, { status: 403 });
    const file = raw.slice(offlineURL.length) || 'index.html';
    if ((file !== 'index.html' && !/^assets\/[\w.-]+\.(js|css)$/.test(file)) || !Object.hasOwn(files, file))
      return new Response(null, { status: 404 });
    const contents = readFileSync(join(assets, file));
    if (createHash('sha256').update(contents).digest('hex') !== files[file])
      return new Response(null, { status: 409 });
    return new Response(contents, {
      headers: {
        'Content-Type': file.endsWith('.js')
          ? 'text/javascript'
          : file.endsWith('.css')
            ? 'text/css'
            : 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Cache-Control': 'no-store',
      },
    });
  });
}
