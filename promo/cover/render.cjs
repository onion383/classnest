// 重渲 ClassNest B 站封面（源码 cover.html）
// 用法：在 promo/ 下 `node cover/render.cjs`
// 依赖：内置 chrome-headless-shell（~/.cache/hyperframes/chrome/ 下）与项目自带 ffmpeg
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const here = __dirname;               // promo/cover
const promo = path.dirname(here);     // promo
const outDir = path.join(promo, 'out', 'Official');
const tmpHtmlShot = path.join(here, 'cover-16x9.png');
const out16x9 = path.join(outDir, 'ClassNest-封面-16x9.png');
const outBili = path.join(outDir, 'ClassNest-封面-B站.png');
const out4x3 = path.join(outDir, 'ClassNest-封面-4x3.png');
const out9x16 = path.join(outDir, 'ClassNest-封面-9x16.png');

// 找内置 chrome-headless-shell
const chromeRoot = path.join(os.homedir(), '.cache', 'hyperframes', 'chrome');
function findChrome(dir) {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const hit = findChrome(p);
      if (hit) return hit;
    } else if (e.name.toLowerCase() === 'chrome-headless-shell.exe') {
      return p;
    }
  }
  return null;
}
const chrome = findChrome(chromeRoot);
if (!chrome) throw new Error('未找到 chrome-headless-shell，请先运行一次 hyperframes render 生成缓存');
const ffmpeg = path.join(promo, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');
if (!fs.existsSync(ffmpeg)) throw new Error('未找到项目自带 ffmpeg');

fs.mkdirSync(outDir, { recursive: true });
const htmlUrl = 'file:///' + path.join(here, 'cover.html').replace(/\\/g, '/');

// 1) 渲染 1920x1080 16:9 版
execFileSync(chrome, [
  '--headless', '--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1',
  '--window-size=1920,1080', '--hide-scrollbars',
  `--screenshot=${tmpHtmlShot.replace(/\\/g, '/')}`, htmlUrl,
], { stdio: 'inherit' });
fs.copyFileSync(tmpHtmlShot, out16x9);

// 2) 居中裁 1728x1080 缩到 1146x717（B 站 16:10，左右留安全边距）
execFileSync(ffmpeg, [
  '-v', 'error', '-y', '-i', tmpHtmlShot,
  '-vf', 'crop=1728:1080:96:0,scale=1146:717', outBili,
], { stdio: 'inherit' });

// 3) 4:3 专用排版（1600x1200，独立 HTML 适配更方比例）
const shot4x3 = path.join(here, 'cover-4x3.png');
const html4x3Url = 'file:///' + path.join(here, 'cover-4x3.html').replace(/\\/g, '/');
execFileSync(chrome, [
  '--headless', '--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1',
  '--window-size=1600,1200', '--hide-scrollbars',
  `--screenshot=${shot4x3.replace(/\\/g, '/')}`, html4x3Url,
], { stdio: 'inherit' });
fs.copyFileSync(shot4x3, out4x3);

// 4) 9:16 竖版专用排版（1080x1920，抖音竖屏封面）
const shot9x16 = path.join(here, 'cover-9x16.png');
const html9x16Url = 'file:///' + path.join(here, 'cover-9x16.html').replace(/\\/g, '/');
execFileSync(chrome, [
  '--headless', '--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1',
  '--window-size=1080,1920', '--hide-scrollbars',
  `--screenshot=${shot9x16.replace(/\\/g, '/')}`, html9x16Url,
], { stdio: 'inherit' });
fs.copyFileSync(shot9x16, out9x16);

console.log('已生成：');
console.log('  ' + out16x9);
console.log('  ' + outBili);
console.log('  ' + out4x3);
console.log('  ' + out9x16);
