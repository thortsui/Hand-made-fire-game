// 訓練與測試共用：開本機伺服器和無頭瀏覽器。
// 環境變數：GAME=遊戲資料夾　HANDS=放 hand_real.glb、hand_anime.glb 的資料夾　TOOLS=有 node_modules（playwright、three）的資料夾
//          BG=背景照片資料夾（可省略）　GL=egl 時用 Linux 的 NVIDIA EGL，其他用這台電腦的預設
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const E = process.env, type = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png' };
for (const k of ['GAME', 'HANDS', 'TOOLS']) if (!E[k]) { console.error('請設定 GAME、HANDS、TOOLS'); process.exit(2); }

/** 背景照片：訓練、調參、最後驗證各用各的，互不重複 */
export function photoList(split) {
  if (!E.BG || !existsSync(E.BG)) return [];
  // 訓練用的放在最上層；調參和最後驗證各有自己的資料夾，不會和訓練重疊
  const dir = split === 'train' ? '' : split + '/', at = join(E.BG, dir);
  return existsSync(at) ? readdirSync(at).filter((f) => f.endsWith('.jpg')).sort().map((f) => '/bg/' + dir + f) : [];
}

export async function host({ split = 'train', save = null } = {}) {
  const root = resolve(E.GAME), photos = JSON.stringify(photoList(split));
  const three = [join(E.TOOLS, 'node_modules', 'three'), join(E.THREE ?? E.TOOLS, 'three')].find(existsSync);
  const server = createServer((req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (req.method === 'POST') { const b = []; req.on('data', (d) => b.push(d)).on('end', () => { save(p, Buffer.concat(b)); res.end('ok'); }); return; }
      let body;
      if (p === '/photos.json') body = photos;
      else if (/^\/hand_\w+\.glb$/.test(p)) body = readFileSync(join(E.HANDS, p.slice(1)));
      else if (p.startsWith('/bg/')) body = readFileSync(join(E.BG, p.slice(4)));
      else if (p.startsWith('/x/')) body = readFileSync(join(E.EXTRA, p.slice(3)));
      else if (p.startsWith('/t/three/')) body = readFileSync(join(three, p.slice(9))).toString().replace(/from 'three'/g, "from '/t/three/build/three.module.js'");
      else body = readFileSync(join(root, p.endsWith('/') ? p + 'index.html' : p));
      res.writeHead(200, { 'Content-Type': type[extname(p)] ?? 'application/octet-stream', 'Cache-Control': p.startsWith('/bg/') ? 'max-age=999' : 'no-store' }); res.end(body);
    } catch { res.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { chromium } = createRequire(join(resolve(E.TOOLS), 'x.js'))('playwright');
  const args = E.GL === 'egl' ? ['--use-angle=gl-egl', '--no-sandbox'] : ['--use-angle=d3d11'];
  const browser = await chromium.launch({ channel: 'chromium', headless: true, args: [...args, '--enable-gpu', '--ignore-gpu-blocklist'] });
  return { base: `http://127.0.0.1:${server.address().port}`, browser, close: async () => { await browser.close(); server.close(); } };
}
export { appendFileSync, writeFileSync };
