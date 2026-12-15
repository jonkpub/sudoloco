// Serve one immutable build per process. Restart after rebuilding dist/web.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { gzipSync } = require('node:zlib');
const root = path.join(__dirname, '../dist/web');
const types = {
  '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon',
};
const assets = new Map();
for (const name of fs.readdirSync(root, { recursive: true })) {
  if (name.startsWith('.') || (name.includes('/') && !name.startsWith('snippets/'))) continue;
  const type = types[path.extname(name)];
  const file = path.join(root, name);
  if (!type || !fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) continue;
  const body = fs.readFileSync(file);
  assets.set('/' + name, {type, body, gzip: gzipSync(body)});
}
if (!assets.has('/app_bg.wasm')) throw Error('Build the PWA first');
http.createServer((req, res) => {
  const route = req.url.split('?')[0];
  const asset = assets.get(route === '/' ? '/index.html' : route);
  if (!asset || !['GET', 'HEAD'].includes(req.method)) return res.writeHead(404).end();
  const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const data = gzip ? asset.gzip : asset.body;
  res.writeHead(200, {
    'Content-Type': asset.type, 'Content-Length': data.length,
    'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding',
    ...(gzip ? {'Content-Encoding': 'gzip'} : {}),
  });
  res.end(data);
}).listen(18765, '127.0.0.1');
