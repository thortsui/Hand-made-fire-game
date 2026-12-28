// 本機測試用的靜態伺服器（只聽 127.0.0.1）。用法：node tools/serve.mjs [埠號]
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.argv[2]) || 8123;
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json', '.task': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8',
};

createServer((req, res) => {
  try {
    let path = resolve(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    if (path !== root && !path.startsWith(root + sep)) throw new Error('路徑超出範圍');
    if (statSync(path).isDirectory()) path = join(path, 'index.html');
    const { size } = statSync(path);
    res.writeHead(200, {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      'Content-Length': size, 'Cache-Control': 'no-cache',
    });
    createReadStream(path).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('找不到檔案');
  }
}).listen(port, '127.0.0.1', () => console.log(`鑽木取火：http://localhost:${port}/`));
