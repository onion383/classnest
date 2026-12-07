// 独立 FFmpeg 定位与按需获取（LGPL 构建）。
//
// 背景：旧实现 `require('ffmpeg-static')` 内嵌的是 GPL 版 FFmpeg 二进制，会引入 GPL
// 传染风险。用户选择改用 LGPL 版 FFmpeg —— LGPL 允许本程序以“独立进程 + 命令行调用”
// 的方式与其组合（mere aggregation），主程序仍可用本源可用协议发布。
//
// 定位策略（依次生效，找到即返回）：
//   1. 环境变量 FFMPEG_PATH（显式指定的可执行文件）
//   2. FFMPEG_HOME 目录（含其一级子目录，兼容解压出的 bin/ 结构）
//   3. <userData>/ffmpeg（缓存目录：按需下载的 LGPL 版落盘于此）
//   4. 随包/源码目录 resources/ffmpeg（构建时若放好 LGPL 二进制则直接使用）
//   5. 系统 PATH 中的 ffmpeg
//
// ensureFfmpeg() 在定位不到时，会从 BtbN/FFmpeg-Builds 下载 LGPL 构建并解压到 <userData>/ffmpeg
// 缓存，保证首次用到视频封面也能生成；下载/解压失败则返回 ''（缩略图回退占位）。

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { promisify } = require('util');
const { pipeline } = promisify(require('stream').pipeline);
const dbManager = require('../dbManager/dbManager');
const { BACKEND_ROOT } = require('../utils/backendRoot');

// 计算文件 sha256（十六进制小写）
function sha256Hex(filePath) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(64 * 1024);
  let pos = 0, bytes;
  try {
    while ((bytes = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
      h.update(buf.subarray(0, bytes));
      pos += bytes;
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}
function verifySha256(filePath, expected) {
  try {
    return sha256Hex(filePath).toLowerCase() === String(expected).toLowerCase();
  } catch (_) { return false; }
}

const IS_WIN = process.platform === 'win32';
const EXE_NAME = IS_WIN ? 'ffmpeg.exe' : 'ffmpeg';
// 兜底下载 LGPL 版 FFmpeg（不含 GPL-only 编码器）；可用 FFMPEG_LGPL_URL 覆盖。
// 正常情况下随包已内置 LGPL 版 ffmpeg.exe（resources/ffmpeg），此处仅为极端兜底。
// 采用 BtbN/FFmpeg-Builds 的 "latest" 固定标签（长期可用），LGPL 资产 ZIP 解压后为
// ffmpeg-master-latest-win64-lgpl/bin/ffmpeg.exe，可由下方 findFfmpeg 的一级子目录探测命中。
const LGPL_URL = process.env.FFMPEG_LGPL_URL ||
  'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-lgpl.zip';
// 缓存目录：<数据根>/cache/ffmpeg（可再生的下载缓存）
const CACHE_DIR = dbManager.ffmpegCacheDir;

function exists(p) {
  try { return !!(p && fs.statSync(p).isFile()); } catch (_) { return false; }
}
function isDir(p) {
  try { return !!(p && fs.statSync(p).isDirectory()); } catch (_) { return false; }
}

// 在若干目录（含一级子目录）中查找 ffmpeg 可执行文件
function findFfmpeg(subjects) {
  for (const subj of subjects) {
    if (!subj) continue;
    const exe = path.join(subj, EXE_NAME);
    if (exists(exe)) return exe;
    // 一级子目录（兼容 BtbN 解压出的 ffmpeg-master-latest-win64-lgpl/bin 等结构）
    if (isDir(subj)) {
      for (const name of dirsIn(subj)) {
        const child = path.join(subj, name, EXE_NAME);
        if (exists(child)) return child;
        const nested = path.join(subj, name, 'bin', EXE_NAME);
        if (exists(nested)) return nested;
      }
    }
  }
  return '';
}

function dirsIn(dir) {
  try { return fs.readdirSync(dir); } catch (_) { return []; }
}

// 下载前记录缓存目录的顶层子目录；下载成功后清掉不再被使用的新旧版本目录。
// 缓存的二进制可再生，多版本切换/反复下载留下的旧包没有保留价值（P2-09）。
async function pruneOldVersions(cacheDir, beforeDirs, foundPath) {
  const root = path.resolve(cacheDir)
  const keep = new Set()
  let p = path.resolve(foundPath || '')
  while (p.startsWith(root + path.sep)) {
    keep.add(p)
    p = path.dirname(p)
  }
  for (const name of beforeDirs) {
    const full = path.resolve(cacheDir, name)
    if (keep.has(full)) continue
    await fsp.rm(full, { recursive: true, force: true }).catch(() => {}) // best-effort: 过期缓存项删不掉就留着，下次仍会跳过
  }
}

// 空闲缓存清扫（V12-11）：缓存二进制可再生，但旧版本目录若只在「下次成功下载后」才清，
// 反复失败/旧版本残留会一直占盘。这里在下载前按 mtime 与总容量各扫一遍，
// 正在使用的版本（foundPath 所在子树）保留；纯函数式——传入 now 与阈值，便于单测。
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_MAX_BYTES = 500 * 1024 * 1024;
async function pruneIdleCache(cacheDir, options = {}) {
  const now = options.now == null ? Date.now() : options.now;
  const maxAge = options.maxAge == null ? CACHE_MAX_AGE_MS : options.maxAge;
  const maxBytes = options.maxBytes == null ? CACHE_MAX_BYTES : options.maxBytes;
  const keepPath = options.keepPath || findFfmpeg([cacheDir]);
  const root = path.resolve(cacheDir);
  const keep = new Set();
  let p = path.resolve(keepPath || '');
  while (p.startsWith(root + path.sep)) { keep.add(p); p = path.dirname(p); }

  const entries = dirsIn(cacheDir).filter((n) => !n.startsWith('.') && n !== 'tmp.mp4zip');
  const items = [];
  let total = 0;
  for (const name of entries) {
    const full = path.join(cacheDir, name);
    if (keep.has(path.resolve(full))) continue;
    let st;
    try { st = await fsp.stat(full); } catch (_) { continue; }
    if (!st.isDirectory()) continue;
    const size = await dirSize(full);
    items.push({ full, mtimeMs: st.mtimeMs, size });
    total += size;
  }
  // 先按时间淘汰：超过 maxAge 的目录一律清；仍超容量则按最旧优先淘汰到限额内。
  const doomed = new Set();
  for (const it of items) if (now - it.mtimeMs > maxAge) doomed.add(it.full);
  if (total > maxBytes) {
    const byAge = [...items].filter((it) => !doomed.has(it.full)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    let over = total - [...doomed].reduce((n, f) => n + (items.find((i) => i.full === f)?.size || 0), 0) - maxBytes;
    for (const it of byAge) {
      if (over <= 0) break;
      doomed.add(it.full);
      over -= it.size;
    }
  }
  let removed = 0;
  for (const full of doomed) {
    await fsp.rm(full, { recursive: true, force: true }).catch(() => {}); // best-effort
    removed++;
  }
  return removed;
}

async function dirSize(dir) {
  let total = 0;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += await dirSize(full);
      else total += (await fsp.stat(full)).size;
    } catch (_) { /* best-effort: 文件在读的过程中消失，统计少算一个文件不影响缓存判定 */ }
  }
  return total;
}

// 递归检测目录内是否存在符号链接（用于解压后的安全校验）
function hasSymlink(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return false; }
  for (const e of entries) {
    if (e.isSymbolicLink()) return true;
    if (e.isDirectory() && hasSymlink(path.join(dir, e.name))) return true;
  }
  return false;
}

// 同步定位本机已有的 ffmpeg（不做网络请求）
function resolveFfmpegPath() {
  // 1. 显式指定可执行文件
  if (process.env.FFMPEG_PATH && exists(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;

  const candidates = [];
  // 打包后：asarUnpack 会把 exe 解成真实文件，位于 app.asar.unpacked 目录
  if (process.resourcesPath) {
    const unpacked = path.join(process.resourcesPath, 'app.asar.unpacked', 'resources');
    candidates.push(path.join(unpacked, 'ffmpeg'), unpacked);
  }
  // 2. 用户数据目录缓存
  candidates.push(CACHE_DIR, path.join(CACHE_DIR, 'bin'));
  // 3. 随包/源码资源目录（bundle 后 __dirname 语义会变，统一按后端根目录推导）
  candidates.push(path.join(BACKEND_ROOT, '..', 'resources', 'ffmpeg'));
  candidates.push(path.join(BACKEND_ROOT, '..', 'resources'));

  let hit = findFfmpeg(candidates);
  if (hit) return hit;

  // 4. FFMPEG_HOME 目录
  if (process.env.FFMPEG_HOME) {
    hit = findFfmpeg([process.env.FFMPEG_HOME]);
    if (hit) return hit;
  }

  // 5. 系统 PATH
  const envExt = process.env.PATHEXT?.split(';').filter(Boolean) || [];
  for (const dir of String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)) {
    if (!isDir(dir)) continue;
    const names = IS_WIN ? ([EXE_NAME, 'ffmpeg'].concat(envExt.map(e => 'ffmpeg' + e.toLowerCase()))) : [EXE_NAME];
    for (const n of names) {
      if (exists(path.join(dir, n))) return path.join(dir, n);
    }
  }
  return '';
}

// 下载锁文件：同一时刻只允许一个下载任务。进程崩溃会留下该文件，
// 因此带过期时间，超过后视为残留锁并清掉重试，避免永久卡在「已有下载在跑」。
const INFLIGHT_PATH = path.join(CACHE_DIR, '.inflight');
const INFLIGHT_STALE_MS = 30 * 60 * 1000;

async function hasFreshInflight() {
  try {
    const st = await fsp.stat(INFLIGHT_PATH);
    return Date.now() - st.mtimeMs < INFLIGHT_STALE_MS;
  } catch (_) {
    return false;
  }
}

// 异步下载并缓存 LGPL 版 FFmpeg；成功后返回可执行文件路径，失败返回 ''
async function ensureFfmpeg() {
  let beforeDirs = [];
  try {
    const local = resolveFfmpegPath();
    if (local) return local;

    // 下载前先做一次空闲清扫：旧版本/过期目录不必等到「下次成功下载后」才回收（V12-11）。
    // resolveFfmpegPath 已在上面跑过，此处若找到本机版本说明缓存仍有人用，keepPath 会保住它。
    await pruneIdleCache(CACHE_DIR).catch(() => {}); // best-effort: 清扫失败不阻断下载

    if (await hasFreshInflight()) return ''; // 已有并发下载在跑，直接跳过
    // 上次中断残留的锁（进程崩溃/超时）直接清掉再重试
    await fsp.rm(INFLIGHT_PATH, { force: true }).catch(() => {}); // best-effort: 崩溃残留的 inflight 锁清不掉时后续下载会自行处理
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    // 记录解压前已有的顶层目录，成功后据此清理旧版本、失败时清掉本次新建的半成品
    beforeDirs = dirsIn(CACHE_DIR).filter((n) => isDir(path.join(CACHE_DIR, n)));
    await fsp.writeFile(INFLIGHT_PATH, '1', 'utf8');

    const zipPath = path.join(CACHE_DIR, 'tmp.mp4zip');
    console.log(`[ffmpeg] 未找到 ffmpeg，正在下载 LGPL 版: ${LGPL_URL}`);
    await download(LGPL_URL, zipPath);

    // 完整性校验：若配置了 FFMPEG_SHA256（下载的 zip 的 sha256），严格比对，
    // 不匹配即删除并中止，避免被中间人替换为恶意二进制。未配置则跳过（无权威参考值）。
    if (process.env.FFMPEG_SHA256) {
      if (!verifySha256(zipPath, process.env.FFMPEG_SHA256)) {
        await fsp.unlink(zipPath).catch(() => {}); // best-effort: 校验失败时删包失败无妨，接下来直接抛错
        throw new Error('ffmpeg 下载完整性校验失败（sha256 不匹配）');
      }
    }

    // 解压：用自研的 unzipSafe（yauzl 流式），不再依赖 extract-zip
    // —— 后者有「zip 内符号链接写任意路径」的漏洞且无修复版本。
    // unzipSafe 在**解压前**逐条目拦掉符号链接/穿越路径；下面的 hasSymlink 是双保险
    // （自研代码宁可多一道），一旦命中同样 fail-closed。
    const { unzipSafe } = require('./unzipSafe'); // 轻量纯 JS，按需加载
    await unzipSafe(zipPath, CACHE_DIR);

    // 解压后安全校验：正常 LGPL 包内不应存在符号链接（符号链接可被用于穿越写入缓存目录外）。
    // 一旦发现即视为被篡改，清空缓存并放弃使用该二进制（fail-closed）。
    if (hasSymlink(CACHE_DIR)) {
      await fsp.unlink(zipPath).catch(() => {}); // best-effort: 符号链接包删除失败无妨，接下来直接中止
      await fsp.rm(CACHE_DIR, { recursive: true, force: true }).catch(() => {}); // best-effort: 符号链接缓存目录删除失败无妨，接下来直接中止
      throw new Error('解压结果含符号链接，已中止使用（疑似被篡改）');
    }

    await fsp.unlink(zipPath).catch(() => {}); // best-effort: 压缩包清理失败不影响已解压结果
    await fsp.unlink(INFLIGHT_PATH).catch(() => {}); // best-effort: inflight 锁清理失败不影响本次完成

    const found = findFfmpeg([CACHE_DIR]);
    if (found) await pruneOldVersions(CACHE_DIR, beforeDirs, found);
    return found || '';
  } catch (err) {
    await fsp.rm(INFLIGHT_PATH, { force: true }).catch(() => {}); // best-effort: 下载失败清理锁失败无妨，下面已记录错误
    await fsp.rm(path.join(CACHE_DIR, 'tmp.mp4zip'), { force: true }).catch(() => {}); // best-effort: 下载失败清理临时包失败无妨，下面已记录错误
    // 清掉本次新建但未完成的版本目录（V12-11）：残留半截解压包下次也用不上。
    const afterDirs = dirsIn(CACHE_DIR).filter((n) => isDir(path.join(CACHE_DIR, n)));
    for (const name of afterDirs) {
      if (beforeDirs.includes(name)) continue;
      await fsp.rm(path.join(CACHE_DIR, name), { recursive: true, force: true }).catch(() => {}); // best-effort: 失败路径清理半截目录，失败也无妨，下面已记录下载错误
    }
    console.error('[ffmpeg] LGPL 下载失败：', err.message);
    return '';
  }
}

// 单次下载允许的最大重定向跳数。
// 上游（BtbN/FFmpeg-Builds 的 GitHub Releases）正常只会跳 1~2 次；给到 5 次足够宽裕。
// 没有上限时，一个「A → B → A」的重定向环会无限递归 → 爆栈（RangeError），
// 而且每次递归都新建一个 https 连接，服务端也会被拖住。
const MAX_REDIRECTS = 5;

// 传输层可注入（生产用 https；单测用 http 起本地假服务器复现重定向环）。
// 不注入时行为与原来完全一致。
let transport = https;

function download(url, dest, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    transport.get(url, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          return reject(new Error(`重定向次数超过上限 ${MAX_REDIRECTS} 次：${url}`));
        }
        return download(res.headers.location, dest, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`下载失败 HTTP ${res.statusCode}`));
      }
      const out = fs.createWriteStream(dest);
      pipeline(res, out).then(resolve, reject);
    }).on('error', reject);
  });
}

module.exports = {
  resolveFfmpegPath, ensureFfmpeg, download, MAX_REDIRECTS,
  // 仅供单元测试注入本地 http 假服务器，生产代码不要用
  __setTransport: (t) => { transport = t || https; },
  // 仅供单元测试：直接验证旧版本目录清理 / 空闲缓存清扫
  __pruneOldVersions: pruneOldVersions,
  __pruneIdleCache: pruneIdleCache,
};