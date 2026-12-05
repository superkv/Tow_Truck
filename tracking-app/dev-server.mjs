// Local development server that mirrors Vercel's routing for this project:
// static files, vercel.json rewrites/headers, and /api/* Web-standard handlers
// (export async function GET/POST(request) => Response). Production still runs on Vercel.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const rewrites = new Map((config.rewrites || []).map((r) => [r.source, r.destination]));
const globalHeaders = (config.headers || []).flatMap((h) => h.headers);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const BLOCKED = [/^\/\./, /^\/node_modules\//, /^\/lib\//, /^\/migrations\//, /\.(sql|sh|mjs)$/, /^\/package(-lock)?\.json$/, /^\/vercel\.json$/];

function resolveInside(relPath) {
  const full = path.join(ROOT, relPath);
  return full.startsWith(ROOT + path.sep) || full === ROOT ? full : null;
}

async function handleApi(req, res, pathname) {
  const file = resolveInside(pathname + '.js');
  if (!file || !existsSync(file)) return false;

  const mod = await import(pathToFileURL(file).href + `?t=${(await stat(file)).mtimeMs}`);
  const handler = mod[req.method] || (req.method === 'HEAD' ? mod.GET : undefined);
  if (!handler) {
    res.writeHead(405, { Allow: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].filter((m) => mod[m]).join(', ') });
    res.end('Method Not Allowed');
    return true;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const request = new Request(url, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]])),
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? 'half' : undefined,
  });

  const response = await handler(request);
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.appendHeader(key, value));
  if (!response.body || req.method === 'HEAD') return res.end(), true;
  Readable.fromWeb(response.body).pipe(res);
  return true;
}

async function serveStatic(res, pathname) {
  let file = resolveInside(pathname);
  if (!file) return false;
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  res.on('finish', () => console.log(`[dev] ${req.method} ${req.url} ${res.statusCode} ${Date.now() - started}ms`));
  try {
    for (const { key, value } of globalHeaders) res.setHeader(key, value);
    let pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    pathname = rewrites.get(pathname) || pathname;

    if (BLOCKED.some((re) => re.test(pathname))) {
      res.writeHead(404).end('Not Found');
    } else if (pathname.startsWith('/api/')) {
      if (!(await handleApi(req, res, pathname))) res.writeHead(404).end('Not Found');
    } else if (!(await serveStatic(res, pathname))) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
    }
  } catch (err) {
    console.error(`[dev] ${req.method} ${req.url} failed:`, err);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`[dev] RoadReady tracking app on http://localhost:${PORT}`));
