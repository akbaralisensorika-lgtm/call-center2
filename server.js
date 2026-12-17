// Bank AI Maslahatchi — lokal/VPS server (tashqi kutubxonalarsiz, Node 18+)
// Veb-sahifa + API (lib/handlers.js — Netlify bilan umumiy kod) + IP telefoniya (faqat shu yerda ishlaydi).
// API kalitlar faqat serverda ishlatiladi va brauzerga hech qachon yuborilmaydi.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const ai = require('./lib/ai');
const handlers = require('./lib/handlers');
const telephony = require('./telephony');

const PORT = Number(process.env.PORT) || 3100;
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!ai.API_KEY) {
  console.error('XATO: .env faylida GEMINI_API_KEY topilmadi.');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

const ROUTES = {
  'POST /api/chat': handlers.chat,
  'POST /api/stt': handlers.stt,
  'POST /api/tts': handlers.tts,
  'GET /api/health': handlers.health,
  'GET /api/telephony': (req) => handlers.checkAccess(req) || handlers.json(200, telephony.status()),
};

/** Node so'rovini Web Request'ga aylantirib, handler javobini Node javobiga uzatadi */
async function runHandler(handler, req, res) {
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableFinished) abort.abort(); });
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const request = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, {
    method: req.method,
    headers: req.headers,
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? 'half' : undefined,
    signal: abort.signal,
  });
  let response;
  try {
    response = await handler(request);
  } catch (e) {
    console.error('[API] xato:', e);
    response = handlers.json(500, { error: 'Server xatosi' });
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return res.end();
  const body = Readable.fromWeb(response.body);
  body.on('error', () => res.end());
  body.pipe(res);
}

// ---- Statik fayllar ----
function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Topilmadi'); }
    // no-cache: brauzer har doim eng yangi app.js/index.html ni oladi
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

http
  .createServer((req, res) => {
    const route = ROUTES[`${req.method} ${req.url.split('?')[0]}`];
    if (route) return runHandler(route, req, res);
    if (req.method === 'GET') return serveStatic(req, res);
    res.writeHead(405); res.end();
  })
  .on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`XATO: ${PORT}-port band. .env faylida PORT ni boshqa raqamga o'zgartiring.`);
    else console.error(e);
    process.exit(1);
  })
  .listen(PORT, () => {
    console.log(`Bank AI Maslahatchi ishga tushdi: http://localhost:${PORT}  (model: ${ai.MODEL})`);
    telephony.start();
  });
