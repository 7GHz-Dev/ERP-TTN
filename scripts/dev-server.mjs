// เซิร์ฟเวอร์สำหรับทดสอบในเครื่อง: เสิร์ฟ public/ แบบ cleanUrls เหมือน Vercel และส่ง /api/* ไปที่ไฟล์ใน api/
import './env.mjs';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './env.mjs';

const PORT = Number(process.env.PORT || 4173);
const PUB = join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.pdf': 'application/pdf',
};

async function fileFor(pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  if (clean.startsWith('..')) return null;
  const candidates = pathname.endsWith('/') ? [join(PUB, clean, 'index.html')] : [join(PUB, clean), join(PUB, clean + '.html')];
  for (const f of candidates) {
    try { if ((await stat(f)).isFile()) return f; } catch { /* next */ }
  }
  return null;
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  try { return raw ? JSON.parse(raw) : {}; } catch { return raw; }
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.slice(5).replace(/[^a-z0-9-]/gi, '');
    try {
      const mod = await import(pathToFileURL(join(ROOT, 'api', name + '.js')).href);
      req.body = await readBody(req);
      res.status = (code) => { res.statusCode = code; return res; };
      res.json = (obj) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
      await mod.default(req, res);
    } catch (e) {
      res.statusCode = 500; res.end(String(e.message || e));
    }
    return;
  }
  const f = await fileFor(url.pathname);
  if (!f) { res.statusCode = 404; res.end('not found'); return; }
  res.setHeader('content-type', TYPES[extname(f)] || 'application/octet-stream');
  res.end(await readFile(f));
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
