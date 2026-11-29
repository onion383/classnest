// =========================================================================
// scanWorker.js —— 主进程侧的扫描子进程管理器（2026-10-22）
//
// 职责：懒启动 worker.scan.js、派活（start/pause/stop/resume）、收报活（progress/thumbs/done）、
//       转发补图需求（demand）、空闲退出、崩溃重建。主进程自身**不跑扫描**，
//       只跑 HTTP 接口与「少量补图」。
//
// 生命周期：
//   · 懒启动：第一个扫描请求才 fork（跟启动抢 CPU/IO 的事不做）
//   · 空闲退出：最后一次派活后 SCAN_WORKER_IDLE_MS 内没有新活 → 发 shutdown 让它退出
//   · 崩溃重建：worker 意外退出后，主进程延迟 SCAN_WORKER_RESTART_MS 重建（限流防抖动）
//
// 为什么不直接 exit()：worker 是异步执行扫描的，kill 掉会留下「半截事务」。
// 所以走 shutdown 消息，让它自己跑完当前这批再退出。
//
// 状态真源：库表 album_scan_tasks（跨进程共享，pause/stop 写表，子进程在检查点读表）。
// 本文件的 active 只是**主进程视角的「我派出去的活」**（含进度缓存），
// 用来回答 /status 与 /tasks；子进程崩了、或者主进程重启，active 都会清空，
// 所以不会把「上次残留的断点」误报成「正在扫描」。
// =========================================================================

const path = require('path');
const { fork } = require('child_process');
const dbManager = require('./dbManager/dbManager');
const albumThumbs = require('./albumThumbs');
const albumScan = require('./albumScan');

// worker 路径：本文件同级
const WORKER_PATH = path.join(__dirname, 'worker.scan.js');

// 空闲多久后让 worker 退出（毫秒）。扫描通常连续进行，不会在中途触发；
// 用户扫完就走的话，一分钟后自动回收这个进程。
const SCAN_WORKER_IDLE_MS = 60000;
// worker 崩溃后多久重建（毫秒）。给一点延迟，避免连续崩溃时疯狂 fork。
const SCAN_WORKER_RESTART_MS = 1200;
// 每分钟最多重建几次，防止 worker 反复崩溃把 CPU 全烧在重启上。
const RESTART_LIMIT_PER_MIN = 6;

let child = null;             // 当前 worker 进程
let idleTimer = null;         // 空闲退出定时器
let restartTimer = null;      // 崩溃重建定时器
// 崩溃重建的时间窗（一分钟内最多 RESTART_LIMIT_PER_MIN 次）。声明必须在
// scheduleRestart 之前：函数体内引用、声明写在函数之后的写法虽然当前没有顶层
// 调用不会触发 TDZ，但任何一次模块初始化期调用都会直接抛 ReferenceError（K03-15）。
let restartWindow = [];
// 「这个 worker 是我们主动叫它退的」标志。
// 为什么需要：主动 shutdown 走 child.kill() 时，Windows 上 exit 回调拿到的是
// code=null + signal=SIGTERM，与崩溃长得一模一样 → 被当成崩溃去 scheduleRestart。
// 而主进程正准备退出时，重建出来的 worker 没人管，就成了一个永不退出的孤儿进程
//（继续扫库写库、占磁盘 IO，而前端已显示「后端已关闭」）。
let expectExit = false;

// 锁库回执：slug → { resolve }。等 worker 的 { type:'locked' } 消息才放行恢复流程。
// 超时也算失败（resolve ok:false），由恢复方决定中止——绝不带着活着的扫描覆盖文件。
const lockWaits = new Map();
const LOCK_ACK_TIMEOUT_MS = 12000;

// 任务键必须包含 slug：各库的 albumId 独立自增，两班同号相册用裸 id 建键会互串。
// 复合键单点定义在 utils/scanTaskKey，主进程与 worker 共用，避免两处各写一遍分叉。
const { scanTaskKey: taskKey } = require('./utils/scanTaskKey');

// taskKey → true：本进程已派活出去、正在跑的扫描。
// 只用于「同相册不重复起」（真正跨进程的状态真源在 album_scan_tasks 表）。
const dispatched = new Map();

// taskKey → 任务视图（主进程视角）：进度缓存 + 暂停/取消标记。
// 由派活时创建、progress 消息更新、done/error/worker 退出时清除。
const active = new Map();

// 「子进程把这批缩略图生成好了」的回调（供 album.js 清掉自己的待生成集合）。
let thumbGeneratedListener = null;
function onThumbGenerated(fn) {
  thumbGeneratedListener = fn;
}

// ---- worker 启动 ----
function spawnWorker() {
  if (child) return child;
  clearTimeout(restartTimer);
  restartTimer = null;
  expectExit = false;

  // fork 时继承主进程 env：DATA_DIR / DB_MASTER_KEY / ALBUM_THUMBS_DIR 等主进程已注入，
  // worker 需要它们来定位库文件与缩略图目录，所以不能另起 env。
  child = fork(WORKER_PATH, [], {
    env: { ...process.env },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const proc = child;

  child.on('message', onWorkerMessage);
  child.on('error', (err) => {
    console.error('[scanWorker] worker error:', err && err.message);
  });
  child.on('exit', (code, signal) => {
    // 可能已经有人接替它了（shutdown 之后又派活 → spawnWorker 建了新 child）：
    // 这时**不能**动 child/active，否则会把新 worker 的派活记录一起清掉。
    if (child !== proc) return;
    // 清掉派活记录：worker 挂了，正在跑的扫描自然也不跑了，
    // 主进程不能继续以为它们还活着（否则 /status 永远报 scanning:true）。
    dispatched.clear();
    active.clear();
    const wanted = expectExit;
    child = null;
    expectExit = false;
    // 主动叫退（空闲退出 / shutdown / 进程退出）不算崩溃，不重建。
    // 注意光看 code===0 不够：Windows 上 child.kill() 得到的是 code=null + signal='SIGTERM'。
    if (wanted || code === 0) return;
    // 非零退出 = 崩溃，延迟重建（限流）
    console.warn(`[scanWorker] worker 异常退出 code=${code} signal=${signal}，准备重建`);
    scheduleRestart();
  });

  return child;
}

function scheduleRestart() {
  const nowTs = Date.now();
  restartWindow = restartWindow.filter(t => nowTs - t < 60000);
  restartWindow.push(nowTs);
  if (restartWindow.length > RESTART_LIMIT_PER_MIN) {
    console.error('[scanWorker] worker 一分钟内崩溃超过 ' + RESTART_LIMIT_PER_MIN + ' 次，暂不重建（等下次业务请求再拉起）');
    return;
  }
  restartTimer = setTimeout(() => {
    if (child) return;         // 已经有人在跑就不重复起
    spawnWorker();
  }, SCAN_WORKER_RESTART_MS);
}

function onWorkerMessage(msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case 'ready':
      break;
    case 'locked': {
      // 锁库回执：把该 slug 的等待者全部放行，ok 为 false 时恢复方会中止覆盖。
      const wait = lockWaits.get(msg.slug);
      if (wait) {
        lockWaits.delete(msg.slug);
        clearTimeout(wait.timer);
        wait.resolve({ ok: msg.ok !== false, reason: msg.reason || '' });
      }
      break;
    }
    case 'progress': {
      // 进度真源本来就是库表 album_scan_tasks（/status 读表），这里只更新一个内存计数
      // 供 /status 与 /tasks 快速展示用；不必每次都发事件到渲染进程（前端自己会轮询 /status）。
      const t = active.get(taskKey(msg.slug, msg.albumId));
      if (t) {
        t.scanned = msg.scanned || 0;
        t.total = msg.total || 0;
        // 全量扫描分两阶段，各自从 0 数；不带上阶段名，前端会看到进度条往回跳
        t.phase = msg.phase || t.phase;
        // 单文件失败计数（D-029）：/status 要能报「有 N 张读不出来」，
        // 只报总数、不带样本名 —— 样本只用于日志与排查，不必进接口。
        t.failed = msg.failed || 0;
        t.failedSamples = Array.isArray(msg.failedSamples) ? msg.failedSamples : [];
      }
      break;
    }
    case 'thumbs':
      // worker 生成了一批缩略图 → 主进程预热内存索引，
      // 这样前端请求这些图时直接零磁盘 IO 命中（否则要走异步读盘，慢约 10 倍）。
      if (Array.isArray(msg.entries)) {
        for (const [photoId, thumbPath] of msg.entries) {
          albumThumbs.rememberThumb(msg.slug, photoId, thumbPath, albumScan.THUMB_VERSION, null);
        }
        // 通知调用方（album.js）：这批 id 不用再排��了
        // slug 必须一起传下去：各库的 album_photos.id 独立自增，只给 ids 的话
        // 下游没法知道该清哪个库的待生成集合，只能退回「裸 id 全局 Map」（跨库串）。
        // 协议里 thumbs 报文本来就带 slug，是这里转发时丢了，根因在这一行。
        if (thumbGeneratedListener) {
          try { thumbGeneratedListener(msg.slug, msg.entries.map(e => e[0])); } catch (_) {} // best-effort: 单个缩略图监听器异常不影响其余条目转发
        }
      }
      break;
    case 'done':
      dispatched.delete(taskKey(msg.slug, msg.albumId));
      active.delete(taskKey(msg.slug, msg.albumId));
      scheduleIdleShutdown();
      break;
    case 'demand-done':
      // 补图需求处理完毕（可能还有下一批），重新开始计空闲
      scheduleIdleShutdown();
      break;
    case 'error':
      dispatched.delete(taskKey(msg.slug, msg.albumId));
      active.delete(taskKey(msg.slug, msg.albumId));
      console.error('[scanWorker] 扫描出错:', msg.message);
      scheduleIdleShutdown();
      break;
  }
}

function scheduleIdleShutdown() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    // 没活了就让 worker 自己收工退出
    if (dispatched.size === 0 && child) {
      expectExit = true;   // 别把这次主动退出当成崩溃去重建
      try { child.send({ cmd: 'shutdown' }); } catch (_) {} // best-effort: 子进程已退出时发关停令失败可忽略
    }
  }, SCAN_WORKER_IDLE_MS);
}

// ---- 对外接口 ----

// 生成一次扫描的**归属标识**（token）。
// 为什么要它：album_scan_tasks 一行只代表「当前这次扫描」，主进程与子进程都会写它。
//   · 主进程派活时写 state=running + token；
//   · 子进程只按 token 推进断点（不会被主进程后来写的 cancelled/paused 覆盖回去，
//     也不会把「新扫描刚写的行」当成自己的而删掉）。
// 取 Date.now() + 递增序号：同一毫秒内派两个任务也不会撞（毫秒值远小于 SQLite 64 位整数上限）。
let tokenSeq = 0;
function nextToken() {
  tokenSeq = (tokenSeq + 1) % 1000;
  return Date.now() * 1000 + tokenSeq;
}

// 在当前请求绑定的库上写好扫描任务行（拿不到连接就跳过 —— IPC 那条路仍然能跑，
// 只是失去跨进程真源，停止/暂停改回纯 IPC 通知）。
function claimTask(albumId, mode, token, resumeFrom) {
  const c = safeCurrentConn();
  if (!c) return false;
  try { albumScan.claimScanTask(c, albumId, mode, token, resumeFrom); return true; } catch (_) { return false; }
}

// 派一个扫描任务给 worker。返回 true 表示已派出。
function dispatchScan(slug, albumId, mode, resumeFrom) {
  const key = taskKey(slug, albumId);
  // 同相册不重复起（按账号+相册，不是裸相册号）
  if (dispatched.has(key)) return false;
  if (!child) spawnWorker();
  // 取消空闲退出（又开始干活了）
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  dispatched.set(key, true);
  const token = nextToken();
  active.set(key, {
    albumId,
    slug,
    token,
    mode: mode || 'incremental',
    // 全量扫描的第一阶段是「建索引」；子进程第一次报进度就会用真值覆盖它。
    // 不预置的话，前一百毫秒里前端只能显示「全量更新」，看不出在干什么。
    phase: (mode || 'incremental') === 'full' ? 'index' : 'process',
    scanned: 0,
    total: 0,
    startedAt: new Date().toISOString(),
    paused: false,
    cancelled: false,
  });
  // 派活的**瞬间**就把这一行写好（含 token 与 state=running）。
  // 这一行是跨进程真源：子进程只按 token 推进断点，不会重写 state，
  // 因此用户随后点的暂停/停止不会被子进程顺手抹掉。
  claimTask(albumId, mode || 'incremental', token, resumeFrom || '');
  try {
    child.send({ cmd: 'start', slug, albumId, token, mode: mode || 'incremental', resumeFrom: resumeFrom || '', dbKey: dbManager.getUnlockedKey(slug) });
  } catch (_) {
    dispatched.delete(key);
    active.delete(key);
    return false;
  }
  return true;
}

// 派一批续扫任务（断点续扫）。
function dispatchResume(tasks) {
  if (!tasks || !tasks.length) return 0;
  const list = tasks.filter(t => !dispatched.has(taskKey(t.slug, t.albumId)));
  if (!list.length) return 0;
  if (!child) spawnWorker();
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  for (const t of list) {
    dispatched.set(taskKey(t.slug, t.albumId), true);
    // 续扫同样换新 token：这是一次新的扫描归属，断点（done_path）保留。
    const token = nextToken();
    claimTask(t.albumId, t.mode || 'incremental', token, t.donePath || '');
    active.set(taskKey(t.slug, t.albumId), {
      albumId: t.albumId,
      slug: t.slug,
      token,
      mode: t.mode || 'incremental',
      phase: (t.mode || 'incremental') === 'full' ? 'index' : 'process',
      scanned: t.scanned || 0,
      total: t.total || 0,
      startedAt: new Date().toISOString(),
      paused: false,
      cancelled: false,
    });
    t.token = token;
  }
  try {
    child.send({ cmd: 'resume', tasks: list.map(t => ({
      slug: t.slug, albumId: t.albumId, token: t.token, mode: t.mode || 'incremental', resumeFrom: t.donePath || '',
      dbKey: dbManager.getUnlockedKey(t.slug),
    })) });
    return list.length;
  } catch (_) {
    for (const t of list) { dispatched.delete(taskKey(t.slug, t.albumId)); active.delete(taskKey(t.slug, t.albumId)); }
    return 0;
  }
}

// 请求停止：既发 IPC（快速），也改库里的 state（跨进程真源，双保险）。
// conn 可选：调用方能给出当前请求的连接就给出（避免依赖 ALS 上下文）；
// 拿不到就退回 dbManager.current()，再拿不到就跳过（IPC 那条路仍然有效）。
const CANCEL_LINGER_MS = 5 * 60 * 1000;
function requestStop(slug, albumId, conn) {
  const key = taskKey(slug, albumId);
  const token = (active.get(key) || {}).token || 0;
  if (child) { try { child.send({ cmd: 'stop', slug, albumId, token }); } catch (_) {} } // best-effort: 子进程已退出时发停止令失败，索引侧仍会停
  const c = conn || safeCurrentConn();
  if (c) {
    try {
      // 写库 state=cancelled（带 token 限定，别把别的那次扫描的状态搅乱）
      albumScan.setScanState(c, albumId, 'cancelled', token);
      // 用户主动停止 = 放弃，不再续扫。
      // 这里**必须**带 token：上一次扫描的收尾也会删这行，
      // 不限定归属就会把「刚派出去的新扫描」的行一起删掉。
      albumScan.persistScanClear(c, albumId, token);
    } catch (_) { /* best-effort: 未登录/连接不可用等场景忽略，IPC 那条路仍然有效 */ }
  }
  dispatched.delete(key);
  const t = active.get(key);
  if (t) {
    t.cancelled = true;
    // 取消后若 worker 始终不回报终态（卡死/半途换实现），active 条目会带着闭包滞留（P2-04）。
    // 给一个远大于一次扫描收尾的宽限期，到期仍未移除就清掉；迟到的 done 只是 no-op。
    const linger = setTimeout(() => {
      if (active.get(key) === t && t.cancelled) active.delete(key);
    }, CANCEL_LINGER_MS);
    if (linger.unref) linger.unref();
  }
}

// 设置暂停/继续。
function requestPause(slug, albumId, paused, conn) {
  const key = taskKey(slug, albumId);
  const token = (active.get(key) || {}).token || 0;
  if (child) { try { child.send({ cmd: 'pause', slug, albumId, token, paused: !!paused }); } catch (_) {} } // best-effort: 子进程已退出时发暂停令失败，索引侧仍会暂停
  const c = conn || safeCurrentConn();
  if (c) {
    try { albumScan.setScanState(c, albumId, paused ? 'paused' : 'running', token); } catch (_) {} // best-effort: 索引状态回写失败由断点记录兜底
  }
  const t = active.get(key);
  if (t) t.paused = !!paused;
}

// 取当前请求绑定的库连接；没有绑定就返回 null（不抛，避免影响主流程）。
function safeCurrentConn() {
  try { return dbManager.current(); } catch (_) { return null; }
}

// 把「缺缩略图」的需求转给子进程生成。
//
// 分工：主进程负责**用户正在看的那一屏**（预览额度 PREVIEW_LIMIT，固定 48，不看扫描状态），
// 只有等满 PREVIEW_WAIT_MS 仍拿不到额度的那部分才转到这里 —— 以前是「超过 8 张就整批转交」，
// 结果扫描期间一屏 40 张有 32 张被推到这里排到十几分钟后，前端 2.7 秒重试全落空。
// 子进程有独立的 libuv 线程池，生成这些图不影响主进程的其他接口。
function forwardDemand(slug, ids) {
  if (!ids || !ids.length) return 0;
  if (!child) spawnWorker();
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  try {
    // 单批上限 500：回传必须是「实际转发条数」，不能拿请求长度冒充，
    // 否则调用方以为全部已入队，尾部照片永远不生成缩略图（K03-14）。
    const batch = ids.slice(0, 500);
    if (ids.length > batch.length) {
      console.warn(`[scan] 补图需求 ${ids.length} 条超过单批上限，本次只转发 ${batch.length} 条`);
    }
    child.send({ cmd: 'demand', slug, ids: batch, dbKey: dbManager.getUnlockedKey(slug) });
    return batch.length;
  } catch (_) {
    return 0;
  }
}

// 是否真的在跑这个相册（内存记录，仅主进程视角）。必须带 slug 区分跨班同号相册。
function isDispatched(slug, albumId) {
  return dispatched.has(taskKey(slug, albumId));
}

// 主进程视角的任务列表（给 /status 与 /tasks 用）。
function listActive() {
  return Array.from(active.values());
}

function getActive(slug, albumId) {
  return active.get(taskKey(slug, albumId)) || null;
}

// 主动关闭 worker（软件退出时用）。
// 返回 Promise：等 worker 真正退出（或 2 秒兜底强杀后）才 resolve。
// 为什么必须等：SIGTERM 里发完 shutdown 就 process.exit(0) 的话，IPC 消息还在管道里、
// worker 根本没收到，父进程一走它就成了孤儿继续扫库写库（V9-K01-05）。
function shutdown() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  if (!child) {
    dispatched.clear();
    active.clear();
    return Promise.resolve();
  }
  expectExit = true;   // 主动退出，别触发崩溃重建
  const dying = child;
  const done = new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      dying.removeListener('exit', finish);
      resolve();
    };
    dying.once('exit', finish);
    // 兜底：给 2 秒还不走就强杀，强杀后 worker 的 exit 事件也会触发 finish。
    const killTimer = setTimeout(() => {
      try { dying.kill(); } catch (_) {} // best-effort: 子进程已退出时强杀失败可忽略
    }, 2000);
    killTimer.unref?.();
  });
  try { dying.send({ cmd: 'shutdown' }); } catch (_) {} // best-effort: 子进程已退出时发关停令失败可忽略
  child = null;
  dispatched.clear();
  active.clear();
  return done;
}

// 立刻杀掉 worker（不给它收工的机会），走崩溃重建路径。
// 用于「模拟进程被杀」的测试与紧急止损（用户点了停止但子进程不响应时）。
// 与 shutdown 的区别：不发 shutdown、不置 expectExit —— 就是当作崩溃处理，
// 库表里的断点记录会留下来，可供 /tasks/resume 续扫（这正是「被杀」应有的结果）。
function killNow() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  if (child) {
    try { child.kill(); } catch (_) {} // best-effort: 退出清理时子进程已死，强杀失败可忽略
    child = null;
  }
  dispatched.clear();
  active.clear();
}

// 锁库：通知子进程停掉该库在飞扫描、关连接丢钥匙，**等它回执**才继续。
// 返回 Promise<{ok:boolean, reason?:string}>：
//   · 子进程没启动 → 没有在飞扫描，直接 ok:true（恢复/登出照旧能走）；
//   · 收到 locked 回执 → 按回执 ok；
//   · 超时 / 发送失败 / 子进程中途退出 → ok:false，恢复方据此中止覆盖文件。
// 登出路径不关心回执，照旧调用即可（fire-and-forget 仍是合法的 Promise 用法）。
function lockDb(slug) {
  if (!slug || !child) return Promise.resolve({ ok: true, reason: 'worker-not-started' });
  // 同一库并发锁（快照还原 + 账号恢复同时来）只发一次，共享同一个回执。
  const existing = lockWaits.get(slug);
  if (existing) return existing.promise;

  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  const wait = { resolve, timer: null };
  lockWaits.set(slug, wait);
  wait.timer = setTimeout(() => {
    if (lockWaits.get(slug) !== wait) return;
    lockWaits.delete(slug);
    resolve({ ok: false, reason: 'lock-ack-timeout' });
  }, LOCK_ACK_TIMEOUT_MS);

  const settleFail = (reason) => {
    if (lockWaits.get(slug) !== wait) return;
    lockWaits.delete(slug);
    clearTimeout(wait.timer);
    resolve({ ok: false, reason });
  };
  const proc = child;
  const onGone = () => settleFail('worker-exited');
  proc.once('exit', onGone);
  // 回执到达后摘掉这个临时监听，免得后续正常退出误判（exit 时 wait 已不在表里，settleFail 会空转，
  // 但监听本身也是资源，能摘就摘）。
  const origResolve = wait.resolve;
  wait.resolve = (v) => { proc.removeListener('exit', onGone); origResolve(v); };
  try { child.send({ cmd: 'lock', slug }); }
  catch (_) { settleFail('lock-send-failed'); }
  return promise;
}

module.exports = {
  dispatchScan, dispatchResume, requestStop, requestPause,
  forwardDemand, onThumbGenerated, lockDb,
  isDispatched, listActive, getActive, shutdown, killNow,
};
