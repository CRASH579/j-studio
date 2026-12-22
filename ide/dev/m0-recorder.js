// Dev-server-only endpoints for the M0 webview test. Writes only under ide/data/m0/.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'm0');
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const ENGINES = new Set(['chrome', 'webkit']);
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

// Returns { engine, name } when the query names a safe render target, otherwise null.
export function parseRenderQuery(search) {
  const params = new URLSearchParams(search);
  const engine = params.get('engine');
  const name = params.get('name');
  return ENGINES.has(engine) && NAME.test(name ?? '') ? { engine, name } : null;
}

const ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

// Browsers send Origin on cross-origin POSTs; reject any page other than this dev server.
// Non-browser clients send none.
export function isAllowedOrigin(origin) {
  return origin === undefined || ORIGINS.has(origin);
}

function forbidden(req, res) {
  if (isAllowedOrigin(req.headers.origin)) return false;
  res.statusCode = 403;
  res.end('forbidden origin');
  return true;
}

function readBody(req, res, onBody) {
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      res.statusCode = 413;
      res.end('too large');
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (!res.writableEnded) onBody(Buffer.concat(chunks));
  });
}

export function m0Recorder() {
  return {
    name: 'm0-recorder',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__m0/render', (req, res) => {
        if (forbidden(req, res)) return;
        const target = req.method === 'POST' ? parseRenderQuery(req.url.split('?')[1] ?? '') : null;
        if (!target) {
          res.statusCode = 400;
          return res.end('bad request');
        }
        readBody(req, res, (body) => {
          const dir = join(DATA_DIR, target.engine);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${target.name}.wav`), body);
          res.end('ok');
        });
      });
      server.middlewares.use('/__m0/log', (req, res) => {
        if (forbidden(req, res)) return;
        if (req.method !== 'POST') {
          res.statusCode = 400;
          return res.end('bad request');
        }
        readBody(req, res, (body) => {
          let entry;
          try {
            entry = JSON.parse(body.toString('utf8'));
          } catch {
            res.statusCode = 400;
            return res.end('bad json');
          }
          mkdirSync(DATA_DIR, { recursive: true });
          appendFileSync(join(DATA_DIR, 'log.jsonl'), JSON.stringify(entry) + '\n');
          res.end('ok');
        });
      });
    },
  };
}
