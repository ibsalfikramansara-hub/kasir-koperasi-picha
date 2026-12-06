'use strict';
/** Server lokal: menyajikan folder public/ dan rute /api/* (sama seperti fungsi Vercel). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const api = require('../lib/api');

const PORT = parseInt(process.env.PORT, 10) || 8000;
const ROOT = path.resolve(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const ROUTES = { '/api/health': api.health, '/api/auth': api.auth, '/api/state': api.state };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (ROUTES[p]) return ROUTES[p](req, res);
  if (p.startsWith('/api/')) return api.send(res, 404, { error: 'Tidak ditemukan.' });
  if (p === '/') p = '/index.html';
  let file = path.resolve(ROOT, '.' + p);
  if (!path.extname(file)) file += '.html';
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 Not Found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
});
server.listen(PORT, '127.0.0.1', () => console.log(`Picha lokal: http://localhost:${PORT}`));
