// =========================================================================
// worker.scan.js —— 相册扫描子进程（2026-10-22）
//
// 为什么独立进程：扫描要跑 sharp（占满 libuv 线程池）+ 大量磁盘 IO。
// 与 HTTP 接口同进程时，其他接口的异步 fs 只能排队，表现为「一扫描全站变慢」。
// 独立进程有自己��� libuv 线程池 / V8 堆 / GC，主进程完全不受影响。
//
// 注意：这里**不用 worker_threads** —— libuv 线程池是进程级全局静态，
// 所有 Worker 共用同一个池子，Worker 只能隔离 V8 堆与 JS CPU，
// 而sharp 的解码/重采样全在原生线程池上。只有独立进程才能隔离它。
//
// 协议（主进程 ⇄ 子进程，全部经 process.send / process.on('message')）：
//   主 → 子  { cmd:'start',  slug, albumId, token, mode, resumeFrom }
//           { cmd:'stop',   slug, albumId, token }
//           { cmd:'resume', tasks:[{slug,albumId,token,mode,resumeFrom}] }
//           { cmd:'demand', slug, ids:[photoId,...] }  // 主进程配额闸放不下的补图需求
//           { cmd:'lock',    slug }  // 恢复/登出前停该库在飞扫描+关连接，回 locked 回执
//           { cmd:'shutdown' }
//   子 → 主  { type:'ready' }
//           { type:'progress', slug, albumId, scanned, total }
//           { type:'thumbs',  slug, entries:[[photoId, thumbPath], ...] }  // 预热主进程缩略图索引
//           { type:'demand-done', slug, count }
//           { type:'done',    slug, albumId }
//           { type:'error',   slug, albumId, message }
//           { type:'locked',  slug, ok, reason }  // 锁库回执：停手+关连接后才回，恢复方据此放行
//
// 状态真源在库表 album_scan_tasks（跨进程共享），IPC 只承载「派活/报活」，
// 这样即便 IPC 短暂不可用，暂停/停止/断点也不会丢（主进程改 state，子进程在检查点读表）。
//
// 启动：懒启动（第一个扫描请求才 fork），主进程跑完一段时间后会发 shutdown 让它退出。
// =========================================================================

const dbManager = require('./dbManager/dbManager');
const albumScan = require('./albumScan');
const slugScopes = require('./utils/slugScopes');

// slug → conn：每个库在本进程里各开一个独立连接。
// 不用 withDb —— 那是给「请求上下文 ALS」用的（靠 auth 中间件写入 slug），子进程没有请求。
// 直接 openFile 开自己的连接；WAL 下读写不互斥，与主进程各写各的。
const openConns = new Map();
// 超级隐私模式：主进程在派活消息里带上本次登录解锁的库钥匙（仅进程间 IPC，不落盘），
// 子进程没有请求上下文，只能靠它开库；未带钥匙且受保护时直接放弃本次扫描。
const keyCache = new Map();
function connFor(slug) {
  let conn = openConns.get(slug);
  if (conn) return conn;
  const reg = dbManager.registryFindBySlug(slug);
  if (!reg) return null;
  const encrypted = reg.encrypted !== 0;
  if (reg.protect === 1 && !keyCache.has(slug)) return null;
  const passphrase = encrypted
    ? (keyCache.get(slug) || dbManager.unwrapKey(reg.wrapped_key))
    : null;
  conn = dbManager.openFile(dbManager.dbFilePath(slug), passphrase, encrypted);
  openConns.set(slug, conn);
  return conn;
}

function send(msg) {
  try { if (process.send) process.send(msg); } catch (_) { /* best-effort: 父进程已断开 */ }
}

// 已生成的缩略图攒一批就报给主进程（让它预热内存索引，避免首屏走磁盘读）。
//
// **必须按 slug 分桶**：各库的 album_photos.id 独立自增，且 demand 与 scan 两路
// 在 process.on('message') 里可以交错执行（async handler + await genThumb 会让出事件循环）。
// 用一份全局数组 + 「flush 那一刻的 slug」整批上报，会把 A 库攒的条目挂到 B 库名下：
// 主进程 rememberThumb(B, A的id, A的磁盘路径) → A 库再请求该 id 时读到 B 库的图（串图）。
// 分桶后每次 flush 只带同一个库的条目，且 slug 来自条目入桶时的那个库，与谁触发 flush 无关。
const THUMB_REPORT_BATCH = 50;
const thumbReport = slugScopes.createSlugBatch({
  limit: THUMB_REPORT_BATCH,
  flush: (slug, entries) => send({ type: 'thumbs', slug, entries }),
});
function reportThumb(slug, photoId, thumbPath) {
  thumbReport.push(slug, [photoId, thumbPath]);
}
function flushThumbs(slug) {
  thumbReport.flush(slug);
}

// 任务键与主进程共用单点定义（utils/scanTaskKey），避免两处各写一遍分叉。
const { scanTaskKey: taskKey } = require('./utils/scanTaskKey');

// 锁库时等在飞扫描收工的上限：扫描通常秒级，超时就回执 ok:false 让恢复方中止，
// 绝不带着活着的扫描覆盖库文件。间隔 20ms 对秒级操作可忽略。
const LOCK_IDLE_TIMEOUT_MS = 10000;
const LOCK_IDLE_POLL_MS = 20;

// taskKey → task（本地标志，用于快速响应 stop 指令）
const running = new Map();

// 「已请求停止但任务还没注册」的 albumId 集合。
//
// 为什么需要：用户在扫描刚派出去、子进程还没跑起 runScan 的那一小段窗口里点了停止，
// 此时 running 里还没有这个任务，stop 指令会被「丢弃」——
// 而库表通路此时也已被主进程的 claimScanTask 写好（state=cancelled），子进程进 runScan
// 后第一次检查点读到 cancelled 会自行收工。
// 但主进程可能拿不到连接（未登录/上下文缺失）而只发了 IPC，所以这里仍记一份，双保险。
// 结果就是：用户以为停了，扫描其实继续跑完。
// 这里先记下来，runScan 开头检查一次，把「早到的停止」补上。
const pendingStops = new Set();

// ---- 补图需求队列（主进程配额闸放不下的那些 id 丢过来）----
//
// 为什么在子进程里补：主进程的一次批量请求可能缺几十上百张缩略图，
// 让主进程自己生成会占满它的 libuv 线程池，其他接口就慢了。
// 子进程有独立的线程池，生成这些图对主进程毫无影响。
//
// 需求串行处理：一次只处理一批（DEMAND_BATCH），别跟扫描主流程抢同一个进程的资源。
const DEMAND_BATCH = 8;
const demandQueue = [];
let demandBusy = false;

// 子进程 IPC 入参形状：主进程通常已校验，但子进程是独立的信任边界，
// 非法 slug / albumId 直接进入 connFor/keyCache 会把错误推迟到更难定位的位置。
const SLUG_RE = /^[A-Za-z0-9_@-]{1,64}$/;
function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}
function isValidAlbumId(id) {
  return Number.isInteger(id) && id > 0;
}

async function runDemand() {
  if (demandBusy) return;
  demandBusy = true;
  try {
    while (demandQueue.length) {
      // 按 slug 分组：不同库的 id 不能混在一批里查（album_photos.id 各库独立自增）
      const slug = demandQueue[0].slug;
      const batch = [];
      while (demandQueue.length && demandQueue[0].slug === slug && batch.length < DEMAND_BATCH) {
        batch.push(demandQueue.shift().id);
      }
      const conn = connFor(slug);
      // 连不上库时不能按 batch.length 回执：主进程会误判这批缩略图需求已满足。
      let done = 0;
      if (conn) {
        // 生成 + 写库都在子进程做（主进程不碰这些行的写）
        await albumScan.genThumbsByIds(conn, batch, slug, (photoId, thumbPath) => {
          reportThumb(slug, photoId, thumbPath);
        });
        done = batch.length;
      }
      flushThumbs(slug);
      send({ type: 'demand-done', slug, count: done });
    }
  } catch (err) {
    // 异常时把各库已攒的条目按各自 slug 发干净：留在桶里会等下一次别的库 flush
    // 时被顺带发走（分桶后不会串库，但会白等一趟 / 锁库后丢掉）
    thumbReport.flushAll();
    send({ type: 'error', slug: '', albumId: 0, message: err && err.message });
  } finally {
    demandBusy = false;
  }
}

async function runScan(slug, albumId, mode, resumeFrom, token) {
  // connFor 会做 registry 查找 / 解封钥匙 / 打开文件，任何一步都可能抛错。
  // 必须在 try 内调用：否则异常会逃出消息处理器，变成子进程的 unhandled rejection，
  // 主进程也收不到 error 回执。
  let conn;
  try {
    conn = connFor(slug);
  } catch (err) {
    send({ type: 'error', slug, albumId, message: err && err.message });
    return;
  }
  if (!conn) {
    send({ type: 'error', slug, albumId, message: '库不存在或无法打开' });
    return;
  }
  const key = taskKey(slug, albumId);
  // 同一相册已在跑就不再重复起（主进程已防，这里再兜一层）
  if (running.has(key)) return;
  // token = 本次扫描的归属标识（主进程派活时生成并已写库）。
  // 所有推进断点的写操作都带它，就不会误改/误删「别的那一次扫描」的行。
  const task = albumScan.newTask(mode, token);
  running.set(key, task);

  // 补上「早到的停止」：用户在任务注册前就点了停止，这里直接收工。
  if (pendingStops.has(key)) {
    pendingStops.delete(key);
    task.cancelled = true;
  }

  const onProgress = (t) => {
    flushThumbs(slug);
    // phase 必须一起报：全量扫描分「建索引 / 补缩略图」两阶段，
    // 两阶段的 scanned/total 各自从 0 开始数，不带上阶段名前端会看到进度条往回跳。
    // failed / failedSamples：单文件读不出来（stat / EXIF / 写库失败）的计数与样本，
    // 不带出去的话这些文件既不进索引也没有任何提示（D-029）。
    send({
      type: 'progress', slug, albumId, scanned: t.scanned, total: t.total, phase: t.phase,
      failed: t.failed || 0, failedSamples: t.failedSamples || [],
    });
  };

  try {
    // 三种模式：full=清空重建、incremental=按文件夹增量、virtual=只按已有索引刷新。
    // 虚拟相册没有文件夹，走第三条路（不遍历磁盘、不增删行，只更新字段与缩略图）。
    if (mode === 'virtual') await albumScan.refreshVirtual(conn, albumId, resumeFrom, slug, onProgress, token);
    else if (mode === 'full') await albumScan.fullScan(conn, albumId, resumeFrom, slug, onProgress, token);
    else await albumScan.incrementalScan(conn, albumId, resumeFrom, slug, onProgress, token);
    flushThumbs(slug);
    send({ type: 'done', slug, albumId });
  } catch (err) {
    flushThumbs(slug);
    send({ type: 'error', slug, albumId, message: err && err.message });
  } finally {
    running.delete(key);
  }
}

// 收到主进程的 'lock'（登出）后的全部清理动作（T07-05）：
//   · 关闭该库连接：登出后本进程不能再持有可读句柄；
//   · 丢弃钥匙：隐私模式下钥匙不能留驻；
//   · 先按各自 slug 把残留的缩略图索引发干净（否则会一直等到下一次别的库 flush）；
//   · 清该库的扫描作用域。
// 抽成可导出的纯函数，单测直接执行它，而不是对 worker 源码做「消息名称出现」的正则断言
// —— 那种断言抓不到「消息发了但子进程没处理」，正是 #12 的事故面。
function applyLock(slug, deps = { openConns, keyCache, thumbReport, slugScopes }) {
  const conn = deps.openConns.get(slug);
  if (conn) { try { conn.close(); } catch (_) { /* best-effort: 连接已损坏也要继续丢钥匙 */ } deps.openConns.delete(slug); }
  deps.keyCache.delete(slug);
  deps.thumbReport.flushAll();
  deps.slugScopes.clearAllForSlug(slug);
}

// 锁库前的「先停手」：把该库所有在飞扫描标记取消，让检查点尽快收工。
// 必须在 applyLock 关连接**之前**做——否则扫描还在跑时连接被关，
// 后续检查点写库会撞 SQLITE_BUSY / 半截事务（V9-K01-01 / RC-JOIN）。
// 抽成纯函数直接跑真逻辑，不靠「消息名出现」的正则判据。
function cancelRunningForSlug(slug, deps = { running, pendingStops }) {
  let cancelled = 0;
  for (const [key, task] of deps.running) {
    // key 含 slug 前缀（utils/scanTaskKey：slug|albumId），只动本库
    if (!String(key).startsWith(`${slug}|`)) continue;
    task.cancelled = true;
    task.paused = false;   // 暂停中也要立刻醒过来收工，不然永远停在 waitWhilePaused
    cancelled++;
  }
  return cancelled;
}

// 等该库在飞任务全部从 running 表退出。返回 boolean（超时也算失败，调用方据此回 ok:false）。
// 用轮询而非事件：runScan 在多个检查点收工，没有统一的完成事件；20ms 间隔对扫描这种秒级操作可忽略。
function waitRunningIdle(slug, deps = { running, demandQueue, isDemandBusy: () => demandBusy }, timeoutMs = LOCK_IDLE_TIMEOUT_MS, sleepMs = LOCK_IDLE_POLL_MS) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      let busy = false;
      for (const key of deps.running.keys()) {
        if (String(key).startsWith(`${slug}|`)) { busy = true; break; }
      }
      // V10-K05-02：锁库也要等在途补图与排队需求收工，否则 applyLock 关掉连接后
      // runDemand 仍拿旧连接写库，撞 closed-conn / SQLITE_BUSY。
      const demandPending = (deps.demandQueue || []).some((q) => q && q.slug === slug)
      const demandRunning = typeof deps.isDemandBusy === 'function' && deps.isDemandBusy()
      if (!busy && !demandPending && !demandRunning) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(check, sleepMs);
    };
    check();
  });
}

module.exports = { applyLock, cancelRunningForSlug, waitRunningIdle };

process.on('message', async (msg) => {
  if (!msg || !msg.cmd) return;
  // 任何派活消息携带的库钥匙都先记下（同一库钥匙在会话内恒定）
  if (msg.dbKey && msg.slug) keyCache.set(msg.slug, msg.dbKey);
  if (Array.isArray(msg.tasks)) {
    for (const t of msg.tasks) if (t && t.dbKey && t.slug) keyCache.set(t.slug, t.dbKey);
  }
  switch (msg.cmd) {
    case 'start':
      if (!isValidSlug(msg.slug) || !isValidAlbumId(msg.albumId)) {
        send({ type: 'error', slug: '', albumId: 0, message: '非法的扫描参数' });
        break;
      }
      await runScan(msg.slug, msg.albumId, msg.mode || 'incremental', msg.resumeFrom || '', msg.token || 0);
      break;
    case 'resume':
      for (const t of (Array.isArray(msg.tasks) ? msg.tasks : [])) {
        if (!t || !isValidSlug(t.slug) || !isValidAlbumId(t.albumId)) continue;
        await runScan(t.slug, t.albumId, t.mode || 'incremental', t.resumeFrom || '', t.token || 0);
      }
      break;
    case 'demand': {
      if (!isValidSlug(msg.slug)) {
        send({ type: 'error', slug: '', albumId: 0, message: '非法的扫描参数' });
        break;
      }
      // 主进程配额闸放不下的补图需求：排队到子进程生成
      const ids = Array.isArray(msg.ids) ? msg.ids : [];
      for (const id of ids) {
        if (Number.isInteger(id) && id > 0) demandQueue.push({ slug: msg.slug, id });
      }
      await runDemand();
      break;
    }
    case 'stop': {
      // 快速路径：先改本地标志让扫描尽快在检查点收工。
      const key = taskKey(msg.slug, msg.albumId);
      const t = running.get(key);
      if (t) { t.cancelled = true; t.paused = false; }
      // 任务还没注册（用户抢在扫描启动前点了停止）：记下来，runScan 开头补上。
      // 否则这次停止会被「丢弃」——用户以为停了，扫描照跑。
      else pendingStops.add(key);
      // 注意：**这里不写库**。state 由主进程独占写（只有它知道 token），
      // 子进程再写一遍只会带来「谁后写谁赢」的竞态
      //（比如用户刚点停止、主进程写了 cancelled，子进程随后写 running 就把指令抹了）。
      break;
    }
    case 'pause': {
      const t = running.get(taskKey(msg.slug, msg.albumId));
      if (t) t.paused = !!msg.paused;
      // 同上：暂停/继续只改本地标志（快速路径），跨进程真源交给主进程写。
      // 「任务还没注册时来的 pause」不用另记 —— waitWhilePaused 会按 token
      // 读到主进程写的 state='paused' 并自己置上本地标志（那里已做同样处理）。
      break;
    }
    case 'lock': {
      if (!isValidSlug(msg.slug)) {
        send({ type: 'locked', slug: '', ok: false, reason: '非法的库标识' });
        break;
      }
      // 恢复前的锁库：先停该库在飞扫描 → 等真停了 → 才关连接丢钥匙 → 回执。
      // 光 applyLock 关连接不够：扫描任务还在检查点写库，会撞 SQLITE_BUSY / 半截事务。
      // 回执带 ok，主进程据此决定能否继续覆盖文件（V9-K01-01）。
      const slug = msg.slug;
      cancelRunningForSlug(slug);
      // 丢弃该库尚未开跑的补图需求：锁库后这些 id 不该再写库；
      // 在途批次仍会跑完（waitRunningIdle 等 demandBusy 收工）。
      for (let i = demandQueue.length - 1; i >= 0; i--) {
        if (demandQueue[i] && demandQueue[i].slug === slug) demandQueue.splice(i, 1);
      }
      const idle = await waitRunningIdle(slug);
      try {
        applyLock(slug);
        send({ type: 'locked', slug, ok: idle });
        if (!idle) send({ type: 'error', slug, albumId: 0, message: '锁库超时：在飞扫描未在限定时间内停止' });
      } catch (err) {
        send({ type: 'locked', slug, ok: false, reason: err && err.message });
      }
      break;
    }
    case 'shutdown':
      // 空闲退出前把没发完的批次按各自 slug 发出去；发不出去也只损失内存索引预热
      thumbReport.flushAll();
      process.exit(0);
      break;
  }
});

// 告诉主进程我起来了
send({ type: 'ready' });
