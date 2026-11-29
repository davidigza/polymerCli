import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { safeFile } from '../src/project.js';
export async function staticServer(root) {
  const http = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
      const file = await safeFile(root, path);
      const content = await readFile(file);
      res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' })[extname(file)] ?? 'application/octet-stream');
      res.end(content);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise((accept, reject) => { http.once('error', reject); http.listen(0, '127.0.0.1', accept); });
  return { resolvedUrls: { local: [`http://127.0.0.1:${http.address().port}/`] }, close: () => new Promise((accept, reject) => http.close((error) => error ? reject(error) : accept())) };
}
