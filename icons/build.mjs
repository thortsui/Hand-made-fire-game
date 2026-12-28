// 由 icons/icon.svg 重新輸出所有 PNG 圖示。playwright 裝在專案外：
//   TOOLS=<有 node_modules 的資料夾> node icons/build.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { TOOLS } = process.env;
if (!TOOLS) { console.error('請設定 TOOLS'); process.exit(2); }
const { chromium } = createRequire(join(resolve(TOOLS), 'x.js'))('playwright');
const dir = fileURLToPath(new URL('.', import.meta.url));
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');

// maskable：手機會把圖示裁成圓形等形狀，主體（包住它的最小圓：圓心 256,308.6、半徑 245）要縮進中央 80% 的圓；背景照樣鋪滿
const MASKABLE = 'translate(256 256) scale(.82) translate(-256 -308.6)';
const OUTPUTS = [
  ['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512],
  ['maskable-192.png', 192, MASKABLE], ['maskable-512.png', 512, MASKABLE],
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const [name, size, transform] of OUTPUTS) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`);
    if (transform) await page.evaluate((t) => document.getElementById('art').setAttribute('transform', t), transform);
    await page.screenshot({ path: join(dir, name) });   // 不透明、直角；圓角由手機系統自己裁
    console.log(`${name} ${size}×${size}`);
  }
} finally { await browser.close(); }
