// ===== 启动分段打点 =====
// 主进程的「后端就绪」只覆盖「fork → listen 成功」这一整段，中间是黑盒；实测线上出现过
// 283ms ~ 5325ms 的 18 倍波动，无法判断是 Node 引导、模块 require 还是 listen 本身。
// 这里按阶段打 stdout（主进程 backendLog 会写进 backend.log），只看不改行为。
// 文字刻意避开 "listening" / "server started" —— 主进程靠正则 detectBackendReady 判就绪，不能被误触。
const _bootT0 = Date.now();
// 2-21：PERF_STARTUP=1 时额外带上绝对 epoch，供主进程把「fork 发起 / 子进程 spawn」与这里的
// 「入口 / 监听成功」按同一时钟相减，拆开「进程创建」和「Node 引导 + bundle 加载」两段空档。
const _bootEpoch = () => (process.env.PERF_STARTUP === '1' ? ` @${Date.now()}` : '');
const _boot = (name) => { try { console.log(`[boot] +${Date.now() - _bootT0}ms ${name}${_bootEpoch()}`); } catch (_) { /* best-effort: 日志失败不影响启动 */ } };
_boot('后端进程入口');

// 2-17 归因：PERF_STARTUP=1 时记录 ≥10ms 的 GC 停顿，判断后端启动期事件循环
// 的 128ms 阻塞是否来自 V8 垃圾回收（不改变任何业务行为）。
if (process.env.PERF_STARTUP === '1') {
  try {
    const { PerformanceObserver } = require('perf_hooks');
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration >= 10) {
          try { console.log(`[boot] GC kind=${e.kind} ${e.duration.toFixed(1)}ms @${Date.now()}`); } catch (_) { /* best-effort: GC 打点失败不影响启动 */ }
        }
      }
    });
    obs.observe({ entryTypes: ['gc'] });
  } catch (_) { /* best-effort: 观察器不可用不影响启动 */ }
}

const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');

const { auth, authStatic, warmupAuth } = require('./middleware/auth');
const { createDynamicTableRouter } = require('./routes/dynamicTable');

// 上传文件的类型校验（扩展名白名单 + 真实字节魔数）已统一到
// services/uploadSignatures.js —— 收据不再只收图片，签名表跟着扩展了，
// 不再在这里留第二份只有图片签名的副本。

const { db } = require('./db');
const dbManager = require('./dbManager/dbManager');
const secureChannel = require('./services/secureChannel');
const { deleteStudentCascade } = require('./services/studentCascadeDelete');
const { errorResponse } = require('./services/errorResponse');
const { studentRelations } = require('./services/studentRelations');
const { resolveNames } = require('./services/provisionalStudents');
const { autoSemester } = require('./utils/semester');

// 关键路由：启动时立即加载（登录必需）
const authRoutes = require('./routes/auth');
const accountRoutes = require('./routes/account');

_boot('核心模块 require 完成（含 db/middleware/auth）');

const app = express();
// 端口只从 config/ports.cjs 取（BACKEND_PORT > PORT > ports.json）；主进程 fork 时注入同一个值。
// 这样默认端口只维护一处，测试后端也能用 PORT 单独起另一个实例。
const { backendPort: PORT } = require('../config/ports.cjs');

// 首屏归因（v6 · 2-13）：PERF_STARTUP=1 时记录 /api/dashboard 到达 Express 的 epoch。
// 与 handler 里的「进入 <epoch>」相减，判断空档在 Node 事件循环/让路链，还是在渲染层/网络。
if (process.env.PERF_STARTUP === '1') {
  app.use((req, res, next) => {
    if (req.path === '/api/dashboard') {
      try {
        console.log(`[boot] dashboard 到达 ${req.method} ${Date.now()}`);
        // 预检（OPTIONS）与真实 GET 是两段：记录各自完成时刻，才能分清「预检响应被事件循环拖住」
        // 与「真实请求到达后排队」。只在显式开关下输出，默认零日志。
        res.on('finish', () => {
          try { console.log(`[boot] dashboard 完成 ${req.method} ${Date.now()}`); } catch (_) { /* best-effort: 打点失败不影响请求处理 */ }
        });
      } catch (_) { /* best-effort: 外层打点失败不影响中间件链 */ }
    }
    next();
  });
}

// CORS 白名单：只允许应用自身来源（app:// 自定义协议）与本机回环页面访问。
// 之前裸 cors() 会回显任意站点的 Origin，任意网页都能把响应读走，配合本机明文凭据会扩大攻击面。
// 应用已从 file:// 迁到 app://local（见 main.protocol.js）：file:// 页面在浏览器里发
// Origin: null，与沙盒 iframe 无法区分 —— 放行 null 等于放行任意沙盒页面跨域读公开 API、
// 对登录/恢复流程做可读的在线口令探测。故 null 与 file:// 一律不再信任。
// app:// 只信任应用自己的 host（local）；裸 `app:\/\/` 会放行任意 app://evil，
// 与白名单初衷相悖。与 main.protocol.js / main.js 里 loadURL 的来源对齐。
const CORS_ORIGIN_RE = /^(?:app:\/\/local(?::\d+)?(?:\/|$)[\s\S]*|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$)/;
function corsOriginAllowed(origin) {
  // 无 Origin：Electron 主进程 / Node 客户端 / 同源请求（不是跨域，没有需要信任的来源）
  if (!origin) return true;
  return CORS_ORIGIN_RE.test(origin);
}
app.use(cors({
  origin(origin, cb) {
    return cb(null, corsOriginAllowed(origin));
  },
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Auth-Proof'],
  // X-Photo-Id：首页随机配图的照片 id，随二进制缩略图一起回，用来从首页点进相册时定位到这一张。
  exposedHeaders: ['X-Auth-Required', 'X-Renewed-Token', 'X-Renewed-Media', 'X-Photo-Id'],
}));

// Host 校验：仅接受本机回环地址的请求，阻断「任意网页/DNS rebinding 探测 localhost API」。
// 本服务是本地单用户后端，且 Token 可通过 Header/Cookie/Query 携带，
// 恶意网页即使跨域发来请求，其 Host 头也不是 localhost，故一律拒绝。
app.use((req, res, next) => {
  const host = String(req.get('host') || '').replace(/:\d+$/, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return next();
  return res.status(403).json({ error: '非法访问' });
});
// JSON 请求体上限：实际吃这个上限的是 /api/data/zip 的 base64 表格条目（收据原件走磁盘路径流式读，不占 body）；
// 备份包恢复走 multipart + multer（4GB 上限，见 routes/account.js backupUploadMw），与本上限无关。
// 但 /mcp 必须跳过：它的鉴权是路由中间件（mcp.server.authMcp），若全局解析器先跑，
// 请求体（最大 200MB）会先被完整读进内存、解析失败还会回 400，未授权的本机进程即可借此打爆进程。
// 所以 /mcp 交给路由自己「先鉴权、再用 1mb 上限解析」（见 mcp.server）。
const jsonLarge = express.json({ limit: '200mb' });
const MCP_PATH_RE = /^\/mcp(?:\/|$)/;
app.use((req, res, next) => (MCP_PATH_RE.test(req.path) ? next() : jsonLarge(req, res, next)));

// 加密通道中间件：请求解密优先于路由处理，响应加密在 express.json 之后
// 仅当有 K_master（SECURE_MASTER 注入）时才真正安装，否则不影响明文请求
if (secureChannel.hasMaster()) {
  app.use(secureChannel.requestDecrypt);
  app.use(secureChannel.responseEncrypt);
  // 信道凭据：解 X-Auth-Proof 为 req.channelToken / 会话绑定身份。
  // 必须排在 requestDecrypt 之后：凭据的 sid 要与请求体加密用的会话一致（见中间件内校验）。
  app.use(secureChannel.requestAuthProof);
  // 握手端点：前置公开，不要求认证
  const secureRouter = express.Router();
  // 启动归因（默认组，只打第一次）：握手是首屏唯一的裸 fetch，前端「握手请求发出 → 响应到达」
  // 那 60~75ms 里，后端处理只占 1~3ms，其余一直无归属。补「进入 / 返回」两个 epoch 后：
  //   前端发出 → 本条进入 = TCP 建连 + 传输（含主进程代理）
  //   进入 → 返回 = 后端 performHandshake
  //   返回 → 前端收到 = 回程
  // 只打第一次：握手成功后会话复用，重连时再打没有启动归因价值，只会刷日志。
  let handshakeTimed = false;
  secureRouter.post('/handshake', (req, res) => {
    const _hsEnter = Date.now();
    try {
      const { pub } = req.body;
      if (!pub || typeof pub !== 'string') {
        return res.status(400).json({ error: 'bad request' });
      }
      const _hsT0 = Date.now();
      const result = secureChannel.performHandshake(pub);
      if (!handshakeTimed) {
        handshakeTimed = true;
        const _hsDone = Date.now();
        try {
          console.log(`[boot] 握手 进入 @${_hsEnter} 处理 ${_hsDone - _hsT0}ms 返回 @${_hsDone}`);
        } catch (_) { /* best-effort: 握手打点失败不影响响应 */ }
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });
  app.use('/api/secure', secureRouter);
  console.log('[secure] 安全通道已启用（K_master 注入），加密传输生效');
} else {
  console.log('[secure] 安全通道未注入密钥，保持明文传输（兼容默认环境）');
}

// 恢复期间的写闸（V11-INCR-06）：离线恢复会 evictConn + 换库文件 + 整份替换目录，
// 期间任何写请求都可能写进「已经被换掉的旧库」，或在正被 rename 的目录里落文件。
// 恢复虽然从登录页发起，但同一账号可能还有另一个窗口在编辑 —— 必须当场拒绝，不能让它写坏。
// 位置放在安全通道之后：503 也要能被响应加密中间件正常加密，否则加密客户端解析不了。
app.use(require('./services/restoreWriteGuard').restoreWriteGuard);

// 静态图片资源鉴权：收据、背景图均需登录（Cookie/Header 校验），避免敏感文件被未授权访问
// 收据按班隔离：URL 形如 /uploads/@班/时间戳-随机.jpg。静态服务不能只按 URL 里的班级号取文件，
// 否则拿到自己令牌的人把 URL 里的号改成别的班就能读别班收据 —— 必须比对令牌里的 dbSlug，
// 不一致直接 401。背景图仍走全局 background 目录（切班背景不变，见 SettingsView 空间管理）。
app.use('/uploads', authStatic(), (req, res, next) => {
  const { checkUploadSlug } = require('./services/uploadsSlugGuard');
  const tokenSlug = String((req.user && req.user.dbSlug) || 'default');
  const guard = checkUploadSlug(req.path, tokenSlug);
  if (!guard.ok) return res.status(401).json({ error: '无权访问其它班级的文件' });
  // 去掉班级号前缀后交给 express.static：它负责 Range / 缓存 / 目录穿越防护。
  req.url = guard.rest || '/';
  return express.static(dbManager.uploadsDirFor(guard.slug))(req, res, next);
});
app.use('/api/background', authStatic(), express.static(dbManager.backgroundDir));

// ===================== 关键路由（登录页必需） =====================
// 引导页学期推荐（免登录）：首次安装时账号还没创建，但「班级与学期」表单要先显示推荐日期。
// 只返回 autoSemester() 的纯日期建议，不读任何用户数据 —— 所以放在鉴权之外是安全的。
// 已登录且库里有当前学期时，前端走 /api/schedule/semesters/prefill（能拿到真实值与 id）。
app.get('/api/setup/semester-prefill', (req, res) => {
  res.json({ id: null, ...autoSemester() });
});
app.use('/api', authRoutes);
app.use('/api/account', accountRoutes);

// ===== 方向 B：班集作为 MCP 服务端 =====
// /mcp 是外部 AI 客户端（Claude Desktop / Cursor）的 Streamable HTTP 端点：
// 自带独立 token 鉴权（mcp.server 内），不走 JWT/secureChannel，故不挂 auth()。
// SDK 懒加载（首次请求才 require），不占启动路径。生产/开发行为一致，必须挂在
// listen 之前，避免首屏期间请求撞 404。
app.use('/mcp', require('./routes/ai/mcp/mcp.server').router);
// 班集侧管理接口（提案确认、token 管理）：教师身份，走标准 auth。
app.use('/api/mcp', auth(['teacher']), require('./routes/ai/mcp/mcp.routes'));
// 数据访问记录（AI / MCP 读了什么）。前端两个面板各看自己的 source。
// 与 /api/mcp 相邻：同属「数据被谁动过」这一组，require 很轻（Router + store）。
app.use('/api/access-log', auth(['teacher']), require('./routes/accessLog'));
// 首屏聚合接口：登录页/首页最早的一条业务请求，必须在 listen 之前就挂好。
// 原先它排在懒加载队列最后一个 loader，队列被拆成逐 tick 让路后，它可能在
// 队列跑完前就到达 —— 路由不存在会直接 404，前端首屏就拿不到数据。
// 这里只 require 一个很轻的 Router；9 个业务读函数仍在 handler 内按需 require。
app.use('/api/dashboard', auth(['teacher']), require('./routes/dashboard'));
// 挂件概览（P3-14）：单请求替代 5 份全量文档；模块本身很轻，随 dashboard 一起提前挂好
app.use('/api/widget-overview', auth(['teacher']), require('./routes/widgetOverview'));
// 首屏 AI 配置：App.vue 挂载后立刻 GET /api/ai/config 决定是否显示浮动按钮，与 dashboard
// 同一条原则 —— 首屏依赖不能交给让路链。慢机器上链要 ~85ms 才跑到 ai 这一步，请求先到
// 就是 404，AI 入口会一直消失到下次刷新。
// 这里只挂 ai.config（顶层仅 express / crypto / aiConfigStore，不碰 pdf-parse 等重模块）；
// 让路链仍在后台注册完整 ai router，其它 /api/ai/* 穿过本 router 落到它，行为不变。
// 两处复用同一个 ai.config 模块，配置读写只有一份实现。
app.use('/api/ai', auth(['teacher']), require('./routes/ai/ai.config'));
app.use('/api/students', auth(['teacher']), createDynamicTableRouter('students', {
  // 内置列全保护：除学号/姓名外，电话两列被请假弹窗（AddLeaveDialog/leaves.js）带出，
  // 年级/班级/年龄/备注被导出固定列使用。删/改这些列会让那些功能读不到值。
  // 与前端 ClassroomView 的 PROTECTED_COLUMNS 同口径，只留自定义列给用户增删。
  protectedColumns: ['学号', '年级', '班级', '姓名', '年龄', '家长联系电话', '学生联系电话', '备注'],
  // 学生管理表格只列正式学生：临时学生是「在值日/座位/分组里直接填名字」自动建的档，
  // 混在名单里既分辨不出、也会被算进人数与导出。它们由工具栏「临时学生」入口统一转正。
  // 其它使用方（分组/座位/值日候选、点名器、桌面小组件）不传 formal，照旧拿到全量。
  listWhere: (req) => (String(req.query.formal) === '1' ? 'is_provisional = 0' : ''),
  extraRoutes: (router) => {
    // 姓名解析：值日/座位/小组成员里直接输入的名字 → 稳定的 students.id。
    // 正式学生唯一同名直接复用；没有就建一条临时学生（is_provisional=1）；
    // 正式名单里本来就有多个同名时返回 candidates，让前端自己让用户选，绝不新建。
    // body: { names: string[], create?: boolean } → { results: [{ name, id, created, is_provisional, ambiguous?, candidates? }] }
    router.post('/resolve', (req, res) => {
      try {
        const names = Array.isArray(req.body && req.body.names) ? req.body.names : [];
        if (!names.length) return res.status(400).json({ error: '缺少姓名' });
        const create = !(req.body && req.body.create === false);
        res.json({ results: resolveNames(names, { create }) });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    });

    // 临时学生列表：在其他表格里直接输入的新名字先落成 is_provisional=1 的学生，
    // 由「学生管理 → 数据管理」统一转正。引用数量复用删除前的关联统计，
    // 让老师在转换前看到「这个人还挂在哪些表里」。
    router.get('/provisional', (req, res) => {
      try {
        const rows = db.prepare('SELECT * FROM students WHERE is_provisional = 1 ORDER BY position, id').all();
        res.json({ data: rows.map((s) => ({ ...s, relations: studentRelations(s) })) });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    });

    // 批量转正：只改成员状态位，id 与所有引用保持不变（转正不需要迁移任何数据）。
    router.post('/provisional/convert', (req, res) => {
      try {
        const raw = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
        const ids = raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
        if (!ids.length) return res.status(400).json({ error: '请选择要转换的临时学生' });
        let converted = 0;
        db.transaction(() => {
          const upd = db.prepare('UPDATE students SET is_provisional = 0 WHERE id = ? AND is_provisional = 1');
          for (const id of ids) converted += upd.run(id).changes;
        })();
        res.json({
          message: converted ? `已转换 ${converted} 名临时学生为正式学生` : '所选学生已经是正式学生',
          converted,
        });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    });

    // 删前影响预览：返回该生关联的 请假/加分/座位/值日 数量。
    // 直接按表统计，不依赖外键：新库 student_id 有 ON DELETE CASCADE，老库靠 id/姓名弱关联，口径一致。
    router.get('/:id/relations', (req, res) => {
            const id = Number(req.params.id);
      const student = db.prepare('SELECT * FROM students WHERE id = ?').get(id);
      if (!student) return res.status(404).json({ error: '学生不存在' });
      res.json(studentRelations(student));

    });

    // 一并删除学生 + 全部关联（六类：请假/加分/座位/值日/小组/班干部）。
    // 一律全删：不接 body.relations 的部分勾选 —— CASCADE 会绕过勾选多删，
    // 而撤销快照只记应用层删的，勾选「保留」的行会静默丢失且撤不回来。
    // 返回被删的整行快照与同事务登记的 undoId。
    router.post('/:id/delete-with-relations', (req, res) => {
      try {
        const id = Number(req.params.id);
        // 七处清理 + 删学生 + 撤销登记同事务（Q2-01）：登记失败连数据一起回滚，
        // 不再靠前端第二次 POST /api/undo 补登记（那道窗口崩溃后无栈可撤）。
        const { removed, undoId } = deleteStudentCascade(id);
        res.json({ message: '已删除学生及其关联记录', removed, undoId });
      } catch (err) {
        if (err.code === 'NOT_FOUND') return res.status(404).json({ error: '学生不存在' });
        res.status(400).json({ error: err.message });
      }
    });
  }
}));

// 前端静态资源由 Electron 的 app:// 协议提供（见 electron/main/main.protocol.js）。
// B1 不再让后端托管 dist：页面 origin 保持 app://local，只有 /api 经主进程代理到本进程，
// 避免把 UI 暴露成 127.0.0.1 上任何本机程序都能打开的源。

// ---- 延后路由的「按需注册」门卫 ----
// lateLoaders 要等 LATE_LOAD_DELAY_MS 才挂（让出首屏），但界面可见在 ~479ms，用户完全
// 可能在这 800ms 里就点进「数据管理 / 班费明细」。少了这个门卫，这两个前缀会直接落到
// Express 默认 404。命中就同步 flush 一次再 next()，本次请求可继续走到刚追加的 layer
// （实测：请求处理期间 app.use 追加的路由，同一次请求就能命中）。
// 定时到点与按需走同一个 flushLateLoaders，靠 lateLoaded 保证不重复 app.use。
//
// ② 让路链（deferredLoaders）同理：后端 listen 完就广播「就绪」，而这条链是一个 tick 挂一个；
// 后端重启时页面还停在 /seats、/undo 这些页面上，会立刻重拉数据 —— 撞上还没挂上的前缀，
// 拿到的是 Express 默认 404，而 404 在客户端表示「接口不存在」，不会重试，
// 于是那块数据一直空着，直到用户手动刷新（实测：重启后座位表的撤销状态连续 404）。
// 这个窗口一直都在，任何一次后端重启都会踩到，只是平时不容易注意到。
const pendingDeferred = new Map();   // 前缀 -> 挂载函数（挂上即从表里摘掉）
function deferredStep(prefix, mount) {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    pendingDeferred.delete(prefix);
    mount();
  };
  pendingDeferred.set(prefix, run);
  return run;
}
const LATE_PATH_PREFIXES = ['/api/data', '/api/fee-records'];
let flushLateLoaders = null;
app.use((req, res, next) => {
  const p = req.path;
  if (flushLateLoaders && LATE_PATH_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) {
    try { flushLateLoaders(); } catch (err) { console.error('[defer] 延后路由按需注册失败:', err); }
  }
  // 让路链里的前缀：命中就同步挂上再放行，同一次请求即可命中（express 会继续往后走新 layer）
  for (const [prefix, mount] of pendingDeferred) {
    if (p === prefix || p.startsWith(`${prefix}/`)) {
      try { mount(); } catch (err) { console.error('[defer] 让路链按需注册失败:', err); }
      break;
    }
  }
  next();
});

// ===================== 启动服务器 =====================
// 统一错误出口只装一次：startServer 在端口被占用时会递归重入，
// 若每次都 app.use 会在栈里堆叠多个错误中间件（第一个处理完就结束，不会出错，但没必要）。
let errorHandlerInstalled = false;
// 让路链同理：重入时不能把 warmup / 20 个 loader 再排一遍（会重复 app.use）。
let deferredStarted = false;

// 端口冲突策略：首选用 ports.json 的固定端口（文档、MCP 客户端配置、手工排障都依赖它可预期），
// 被占用时**向后顺延**找第一个空闲端口，最多 MAX_PORT_TRIES 次。
//
// 为什么不再「等 1s 重试同一端口」：EADDRINUSE 意味着有人正在 LISTEN，不是 TIME_WAIT ——
// 进程退出时监听是立刻释放的。死等同一端口只会把「端口被占」变成永久重试，用户看到的是
// 无限白屏且没有任何提示（3000 是 Node 生态最容易被别的项目占用的端口）。
// 顺延后实际端口由 backend-ready 的 port 字段回报主进程，主进程据此更新运行时 origin。
const MAX_PORT_TRIES = 10;
// 顺延重试会创建新的 http.Server；退出钩子需要关掉「当前真正在听」的那个。
let currentServer = null;

function startServer(port, attempt = 0) {
  _boot(`开始监听端口 ${port}${attempt ? `（顺延第 ${attempt} 次）` : ''}`);
  // 只监听本机回环地址（127.0.0.1）：若像原先那样不指定 host，Node 会监听 0.0.0.0/::，
  // 首次启动即触发 Windows 防火墙“允许访问”弹窗。本服务只供本机前端/主进程访问，
  // 绑定回环即可满足需求，且不会触发防火墙提示（检查更新是出站请求，本就不会弹窗）。
  // 用 let 而不是 const：Express 的 listening 回调可能在 listen 返回前就被调用（见下），
  // const 会命中 TDZ。
  let server = null;
  server = app.listen(port, '127.0.0.1', () => {
    // ⚠️ 端口被占时 Express **也会调用这个回调**：实测（Windows / Node 22）回调先到、
    // EADDRINUSE 后到，此时 server.listening 仍是 false。不校验就会在根本没监听成功时
    // 打印「服务器已启动」并上报 backend-ready，主进程据此认为已就绪，前端请求全部打空
    // —— 用户看到的就是永久白屏，而且日志里还写着「已启动」，极难归因。
    // 所有副作用（上报端口、暖机链）一律以 server.listening 为准。
    if (!server || !server.listening) return;
    currentServer = server;
    console.log(`✅ 服务器已启动：http://127.0.0.1:${port}`);
    _boot('监听成功 = 就绪');

    // 回收上一轮崩溃遗留的临时文件（超过 24h 视为孤儿）。与首屏可见后的清扫同一节奏，
    // 延迟到监听成功 8 秒后再做；函数内部全部走 fs.promises，逐条让出事件循环，
    // 临时目录条目多也不会把后端请求卡住。失败静默，绝不影响启动（P2-08）。
    setTimeout(() => {
      require('./services/tmpSweep').sweepTempOrphans({ dataDir: dbManager.dataDir })
        .then((n) => { if (n) console.log(`[tmp] 已清理 ${n} 个过期临时条目`); })
        .catch(() => { /* best-effort: 临时文件清理失败不影响启动 */ });
    }, 8000).unref?.();

    // MCP 令牌跨库两写崩溃会留下「DB 有明文、core 索引无」的孤儿（B-006）。
    // 延迟 4 秒异步清理：首屏加载完成后再做，不拖慢启动；每次库写入 only 读索引，
    // 不碰鉴权路径。失败静默（用户拍板 2026-12-01）。
    setTimeout(() => {
      try {
        const n = require('./services/mcpTokenStore').sweepOrphanPlain();
        if (n) console.log(`[mcp] 已清理 ${n} 个孤儿令牌明文`);
      } catch (_) { /* best-effort: 清理失败不影响运行 */ }
    }, 4000).unref?.();

    // 上次撤销/重做里「文件补偿失败」的收尾（V9-I-30）：照片搬回收站后索引没写回，
    // 只留了一句 400 文案，进程一重启就再没人知道。这里在启动空窗（首屏之后）扫一遍
    // 上次用过的班级库并重试；隐私库此刻没有钥匙，跳过 —— 登录后打开更改审查面板时
    // 的 GET /api/undo 还会再收敛一次。全程静默，绝不影响启动。
    setTimeout(() => {
      require('./routes/undo/undo.recovery').sweepRememberedDb()
        .catch(() => { /* best-effort: 收敛失败留给面板入口，不影响启动 */ });
    }, 6000).unref?.();

    // 2-17 归因：区分「TCP 连接到达」与「请求进入 Express」。
    // 若连接到达早、请求日志晚，说明后端事件循环被占；若连接本身晚，说明在 OS/客户端建连段。
    if (process.env.PERF_STARTUP === '1') {
      const { monitorEventLoopDelay } = require('perf_hooks');
      const loop = monitorEventLoopDelay({ resolution: 10 });
      loop.enable();
      server.on('connection', () => {
        try { console.log(`[boot] 连接到达 ${Date.now()}`); } catch (_) { /* best-effort: 连接打点失败不影响连接 */ }
      });
      setTimeout(() => {
        try {
          console.log(`[boot] 后端事件循环 p50=${(loop.percentile(50) / 1e6).toFixed(1)}ms p95=${(loop.percentile(95) / 1e6).toFixed(1)}ms max=${(loop.max / 1e6).toFixed(1)}ms`);
          loop.disable();
        } catch (_) { /* best-effort: 事件循环采样失败不影响运行 */ }
      }, 1500);
      // 阻塞窗口定位：5ms 心跳，凡是「本该 5ms 却隔了 ≥20ms」就说明事件循环被同步工作占住。
      // 与链步骤打点对照，可以判断 110ms 空档是落在某个 require 步骤内，还是在两次步骤之间。
      let _hbLast = Date.now();
      let _hbCpu = process.cpuUsage();
      const _hb = setInterval(() => {
        const now = Date.now();
        const dt = now - _hbLast;
        const cpu = process.cpuUsage(_hbCpu);
        _hbLast = now;
        _hbCpu = process.cpuUsage();
        if (dt >= 20) {
          // cpu：这段停顿里本进程实际用掉的 CPU。接近 0 = 被系统挂起/抢不到 CPU；
          // 接近 dt = 一直在跑（耗时在未被计时的原生/驱动层，如 DLL 加载、文件扫描）。
          try {
            console.log(`[boot] 循环停顿 ${dt}ms cpu=${((cpu.user + cpu.system) / 1000).toFixed(1)}ms 结束于 ${now}`);
          } catch (_) { /* best-effort: 停顿打点失败不影响心跳 */ }
        }
      }, 5);
      setTimeout(() => clearInterval(_hb), 3000);
    }

    // 就绪上报：通过 fork 的 IPC 通道告知主进程「端口已监听」，由主进程转发给各渲染窗口。
    // 前端据此在就绪瞬间发起首个请求，不再靠固定退避重试去「撞」端口。
    try { if (process.send) process.send({ type: 'backend-ready', port }) } catch (_) { /* best-effort: 非 fork 场景无 IPC 通道，忽略 */ }

    // 就绪信号后立即后台暖机：把「require sqlite 原生模块 + 打开 index/default 库并 initSchema」
    // 的一次性冷启动成本放到首个用户请求到达前悄悄完成，避免登录/首屏请求干等 cold start 而转圈。
    // 暖机失败静默，后续请求照常懒加载兜底，不影响功能。
    // 这里只**定义**步骤、不排队：下面统一由 runStep 串成一条每次只跑一步的链，
    // 每步之间事件循环能回到 poll 阶段处理网络请求（见文件末尾「让路链」说明）。
    const warmupStep = () => {
      // 安装器预热（--warmup，CLASSNEST_INSTALL_WARMUP=1）只暖模块/文件缓存：
      // warmupMostRecent() 会开账号库，那会让首次真启动把新装机器判成"非首启"，
      // 跳过引导向导（#47）；索引库那边同样有守卫（见文件末尾的启动前置段）。
      // 因此安装预热跳过这一步；鉴权模块预热是纯内存加载，保留。
      const installWarmup = process.env.CLASSNEST_INSTALL_WARMUP === '1';
      // 索引库（含迁移）已经在 listen 之前打开过（见本文件末尾的启动前置段），这里不再开第二次：
      // 那一段是「必须成功」，本段是「能省就省」，混在同一个 try 里会把两者的性质搞混。
      // 暖机只剩两件可选的事：鉴权模块预热、上次用过的班级库预热。
      const _warmT0 = Date.now();
      // 鉴权模块预热：jsonwebtoken 首次 require 实测 79ms，原先落在首个请求的
      // verifyToken 里 —— 那次同步加载会把同时到达的首屏请求一起挡住（87~133ms 停顿）。
      // 放在这里：listen 已就绪（就绪信号不受影响）、首屏请求还没到，正好错开。
      try { warmupAuth(); } catch (_) { /* best-effort: 鉴权预热失败走懒加载兜底 */ }
      try { console.log(`[boot] +${Date.now() - _bootT0}ms 鉴权预热完成（本段 ${Date.now() - _warmT0}ms）`); } catch (_) { /* best-effort: 打点失败不影响启动 */ }
      // 首屏第一笔同步开销提前（2026-11-14 打包版归因）：第一个请求进 auth 的 withDb 时
      // 才第一次开账号库，「KDF + openFile」实测 41~58ms；better-sqlite3 是同步的，这一笔
      // 会把同时到达的另外 4 个首屏请求一起挡在「连接到达」之后（dashboard 因此白等约 50ms）。
      // 这里趁「就绪已完成、首个请求还没到」的空窗先打开上次真正用过的那个库
      // （后端自己在 withDb 里把 slug 记在 data/.last-db，不靠会话猜）。
      // 与上面分开计时：上面那条日志的「本段」口径（只含鉴权模块预热）与本段互不影响。
      // 索引库的成本不在这里 —— 它已经在 listen 之前付过了。
      const _wuT0 = Date.now();
      if (!installWarmup) {
        try { dbManager.warmupMostRecent(); } catch (_) { /* best-effort: 账号库预热失败，首屏请求照旧冷开 */ }
      }
      try { console.log(`[boot] +${Date.now() - _bootT0}ms 账号库预热完成（本段 ${Date.now() - _wuT0}ms）`); } catch (_) { /* best-effort: 打点失败不影响启动 */ }
    };

    // 非关键路由懒加载：服务器就绪后再逐个注册，不阻塞就绪信号。
    // 原先这里用 for 循环把 20 个 loader 一次性塞进 setImmediate 队列 —— Node 会在
    // **同一轮 check 阶段把整个队列清空**，于是连续同步执行约 100~160ms，期间到达的
    // HTTP 请求连 accept 都进不去（实测启动期 OPTIONS 预检等了整整一个队列）。
    // 现在改成「一次只跑一步、跑完再排下一步」的让路链：每步之间事件循环会经过
    // poll 阶段，握手这类不依赖路由模块的请求可以立刻被处理，不必陪着 require 干等。
    // 大量 JS 与 .node 原生模块（album 的 sharp、ai 的 pdf-parse 等）总量不变，
    // 只是不再独占事件循环；路由仍会在用户登录后导航过去之前注册完毕。
    const deferredLoaders = [
      // ---- 首屏关键路径：/api/dashboard 的 7 个读函数会 require 这些模块 ----
      // 让路链按数组顺序逐步执行，排前面 = 首屏请求到达时它们已加载完。
      // 分 tick 让路后首屏可能提前到达；若模块还没轮到，dashboard 的 handler
      // 会自己同步 require（功能不坏，但那笔成本就落进首屏等待里）。
      // 所以把首屏依赖集中在链首，把完全用不到的重模块挤到链尾。
      deferredStep('/api/schedule', () => { app.use('/api/schedule', auth(['teacher']), require('./routes/schedule')); }),
      deferredStep('/api/leaves', () => { app.use('/api/leaves', auth(['teacher']), require('./routes/leaves')); }),
      deferredStep('/api/album', () => { app.use('/api/album', auth(['teacher']), require('./routes/album')); }),
      deferredStep('/api/scores', () => { app.use('/api/scores', auth(['teacher']), require('./routes/scores')); }),
      deferredStep('/api/duty', () => { app.use('/api/duty', auth(['teacher']), require('./routes/duty')); }),
      deferredStep('/api/activities', () => { app.use('/api/activities', auth(['teacher']), require('./routes/activities')); }),
      deferredStep('/api/countdowns', () => { app.use('/api/countdowns', auth(['teacher']), require('./routes/countdowns')); }),
      // ---- 首屏不需要：用户导航到对应页面之前注册完即可 ----
      deferredStep('/api/seats', () => { app.use('/api/seats', auth(['teacher']), require('./routes/seats')); }),
      deferredStep('/api/group-manage', () => { app.use('/api/group-manage', auth(['teacher']), require('./routes/groupManage')); }),
      deferredStep('/api/widget-settings', () => { app.use('/api/widget-settings', auth(['teacher']), require('./routes/widgetSettings')); }),
      deferredStep('/api/undo', () => { app.use('/api/undo', auth(['teacher']), require('./routes/undo/undo')); }),
      deferredStep('/api/search', () => { app.use('/api/search', auth(['teacher']), require('./routes/search')); }),
      deferredStep('/api/cadres', () => { app.use('/api/cadres', auth(['teacher']), require('./routes/cadres')); }),
      // 账号数据管理（设置页弹窗）：默认永久保留，清除只由用户显式触发
      deferredStep('/api/retention', () => { app.use('/api/retention', auth(['teacher']), require('./routes/retention')); }),
      // ⚠️ /api/ai 是首屏依赖（App.vue 挂载后立刻拉 /api/ai/config）。它不许进
      // lateLoaders（那要等 800ms），但配置部分的路由已在「关键路由」区提前挂好，
      // 所以这里只负责完整 ai router 的注册与重模块预热，首屏不会等它。
      deferredStep('/api/ai', () => { app.use('/api/ai', auth(['teacher']), require('./routes/ai/ai')); }),
    ];

    // ---- 首屏用不到的重模块（延后注册）----
    // 判据是「首屏会不会用到」，不是「重不重」：/api/dashboard 的 7 个读函数覆盖了上面
    // 那一整组（连 album 的封面都在内），/api/ai 的完整 router 也首屏期间要用到 ——
    // 配置部分已在关键路由区提前挂好，这一组仍不许挪进 lateLoaders。
    // 真正能挪的只有这两个：数据管理（设置页）与班费明细，它们只在用户点进对应页面时用到，
    // 却各自带着 xlsx / multer 这类依赖。实测两者各 <10ms，所以这一组是**收尾级**收益，
    // 真正贵的那两步（album 20ms、ai 24ms）都是首屏依赖，挪不动。
    // 排到首屏之后（见 LATE_LOAD_DELAY_MS）。这两个前缀若被提前点到，由文件上方的
    // 按需门卫立刻 flush 注册，不会再出现 800ms 的固定 404 空窗。
    const lateLoaders = [
      // 数据管理：设置页的「表清单 / 取表数据 / 打 zip」，只读业务表，无写路径
      () => { app.use('/api/data', auth(['teacher']), require('./routes/dataExport')); },
      // 首屏聚合接口已提前到 listen 之前注册（见「关键路由」区），不再排进让路链：
      // 让路链下它可能在其余 loader 跑完之前就收到请求，路由必须先存在，否则 404。
      // 它的 9 个读函数在 handler 内 require，模块尚未加载时会自行同步加载，
      // Node 模块缓存保证不会和链里的 require 重复加载。
      // fee-records 含 multer（文件上传处理），一起延迟加载
      () => {
        const multer = require('multer');
        const { ALLOWED_EXT_RE, checkUpload, KINDS, decodeFileName, receiptKind } = require('./services/uploadSignatures');
        const { moveReceiptsToTrash } = require('./services/receiptTrash');
        // multer 的 limits 只能设一个总上限，按「最大的一类」给；分类上限在 handler 里判
        const MAX_UPLOAD_BYTES = Math.max(...Object.values(KINDS).map((k) => k.maxBytes));
        const storage = multer.diskStorage({
          // 收据按班落盘：写进当前请求班级的 uploads 子目录（auth 已把 dbSlug 放进 req.user）。
          destination: (req, file, cb) => {
            try {
              cb(null, dbManager.uploadsDirFor((req.user && req.user.dbSlug) || 'default'));
            } catch (err) { cb(err); }
          },
          filename: (req, file, cb) => {
            const ext = (path.extname(file.originalname) || '.bin').toLowerCase();
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
            cb(null, uniqueSuffix + ext);
          }
        });
        const upload = multer({
          storage,
          limits: { fileSize: MAX_UPLOAD_BYTES },
          fileFilter: (req, file, cb) => {
            // 只按扩展名初筛：Windows 上 mimetype 对 docx/xlsx 常常不可靠，
            // 真正的类型判断在 handler 里用魔数做（见 services/uploadSignatures.js）
            const ok = ALLOWED_EXT_RE.test(file.originalname || '');
            cb(ok ? null : new Error('不支持的文件类型'), ok);
          }
        });
        app.use('/api/fee-records', auth(['teacher']), createDynamicTableRouter('fee_records', {
          minCount: 1,
          // 核心列：删掉 table_meta 登记后 UI 不再展示，而首页汇总/导出/校验仍硬编码读这些列，
          // 会出现「统计有数、表格填不了」的分裂。与前端 FeeManagement 的 PROTECTED_COLUMNS 同口径。
          protectedColumns: ['收据', '收支编码', '收支类型', '收支金额', '收支时间'],
          fieldTypeOverrides: { '收支金额': '小数', '收支时间': '日期' },
          extraRoutes: (router) => {
            router.post('/upload-receipt', upload.array('receipts', 20), (req, res) => {
              if (!req.files || req.files.length === 0) {
                return res.status(400).json({ error: '没有上传文件' });
              }
              // 逐个校验扩展名 + 真实字节。任一个不合格就整批回滚 —— 部分成功会让
              // 前端拿到半份结果，用户还得自己比对哪几个传上去了。
              const files = [];
              const errors = [];
              for (const f of req.files) {
                // multer 给的 originalname 是 latin1 解码的，中文名会乱码，先转回 UTF-8
                const originalName = decodeFileName(f.originalname);
                const check = checkUpload(f.path, originalName, f.size);
                if (!check.ok) { errors.push(check.error); continue; }
                files.push({
                  // 收据字段存的是新结构（对象数组），旧数据可能是纯字符串数组，
                  // 前端读取时统一归一化（见 FeeManagement.vue 的 normalizeReceipts）
                  // 路径带班级号：静态服务据此选目录并校验令牌归属（老数据无班级号的走兼容分支）。
                  path: `/uploads/${(req.user && req.user.dbSlug) || 'default'}/${f.filename}`,
                  name: originalName || f.filename,
                  size: f.size,
                  kind: receiptKind(check.kind),
                });
              }
              if (errors.length > 0) {
                req.files.forEach(f => { try { fs.unlinkSync(f.path); } catch (_) { /* best-effort: 上传校验失败后清理临时文件，已被清理则忽略 */ } });
                return res.status(400).json({ error: errors.join('；') });
              }
              res.json({ files });
            }, (err, req, res, next) => {
              // 处理文件类型/大小被 multer 拒绝的情况（fileFilter/limits）
              res.status(400).json({ error: err && err.message ? err.message : '文件上传失败' });
            });

            // 收据文件移进回收站：只在「保存」时调用（前端点取消不该删磁盘文件）。
            // 收据从图片扩到视频后，删除只改数组会让 uploads 悄悄涨到几个 G。
            router.post('/receipt-trash', (req, res) => {
              const list = Array.isArray(req.body && req.body.paths) ? req.body.paths : [];
              const slug = (req.user && req.user.dbSlug) || 'default';
              const moved = moveReceiptsToTrash(
                list,
                dbManager.uploadsDirFor(slug),
                dbManager.receiptTrashDirFor(slug)
              );
              res.json({ moved });
            });

            // 班费汇总：分页后前端只拿到当前页行，不能再对 feeRecords reduce 出余额/月收支。
            // 复用 dashboard 的同口径 SQL 聚合（支出记负、月份按 YYYY-MM 前缀），全表在库里算。
            router.get('/stats', (req, res) => {
              try {
                const { feeSummary } = require('./services/dashboardAgg');
                const now = new Date();
                const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
                res.json(feeSummary(monthPrefix));
              } catch (err) {
                res.status(500).json({ error: '班费汇总失败' });
              }
            });
          }
        }));
      },
    ];

    // 逐个注册 —— 改为「让路链」，统一在下方（所有步骤定义完之后）启动。
    // ⚠️ 旧写法是 for 循环一次性把 20 个 loader 全塞进 setImmediate 队列：
    // Node 会在**同一轮 check 阶段把整个队列清空**，这些 require 紧挨着连续跑完，
    // 期间到达的网络请求要排队等到队列结束（首个请求往往就是其中之一）。
    // 新写法每次只排一个回调、在回调里再排下一个：check 阶段只清空「进入该阶段时」
    // 的 immediate 队列，回调内部新排的会留到下一轮，于是链跨越多个事件循环迭代，
    // 中间必经 poll 阶段，网络请求有机会被 accept / 处理。
    // ⚠️ 代价：链运行期间部分路由尚未注册。启动期只有 handshake / dashboard 会被访问，
    // 两者都已在 listen 之前挂好；其余路由在用户登录后导航过去之前早已注册完毕。
    // 队列总耗时仍由下方「懒加载路由全部注册完成」打点记录，输出格式与口径不变。

    // 统一错误出口。**必须是最后一个注册的中间件** —— Express 按注册顺序匹配，
    // 错误中间件只能接住「在它之后注册」的路由抛出的错误。
    // 现在它作为让路链的最后一步之一执行：链跑完时全部路由已注册，顺序约束仍成立。
    // 链中途到达的请求若命中已注册路由并抛错，会落到 Express 默认错误处理器（500）；
    // 启动期只会访问 handshake / dashboard，前者自带 try/catch，后者每个读函数都有 safe() 兜底，
    // 所以不存在「先来的请求没有兜底」的实际窗口。
    //
    // 有了它，路由里不再需要
    //    ... 
    // 这种样板：Express 5 会自动捕获 async handler 的 rejected promise，
    // 同步 throw 本来就会被捕获，两者最终都落到这里。
    // 这里也只**定义**步骤，由下方 runStep 排进让路链。
    //
    // ⚠️ 会注册**两次**（见下方 flushLateLoaders）：lateLoaders 里那两个路由是在第一次注册之后才入栈的，
    // Express 只把错误交给「它之后注册的路由」抛出的错误，所以延后注册的路由需要末尾再兜一次。
    // 两次注册都是同一个 handler，同一个错误只会被第一个命中的处理，不会重复响应。
    const errorHandlerStep = (force) => {
      if (errorHandlerInstalled && !force) return;
      errorHandlerInstalled = true;
      // 错误处理抽到 services/errorResponse.js（N1-31：判据真跑函数，不读内联源码正则）。
      app.use(errorResponse);
    };

    // 队列完成打点：排在链的最后一环，执行时「懒加载路由已全部注册、兜底已装好」。
    // 输出格式与旧版完全一致；「队列 Xms」仍从第一个 loader 起算（不含 warmup）。
    // 旧口径下它≈首个请求最早能被完整处理的时刻；现在请求可以提前插队，
    // 这个数字只表示「后台 require 链自己跑完要多久」，不再是请求的等待上限。
    const finishStep = () => {
      try { console.log(`[boot] +${Date.now() - _bootT0}ms 懒加载路由全部注册完成（队列 ${Date.now() - _deferT0 - _delayAcc}ms）`); } catch (_) { /* best-effort: 打点失败不影响路由注册完成 */ }
    };

    // ===== 让路链启动 =====
    // 端口冲突时 startServer 会递归重入，这里保证链只排一次（否则路由会被重复 app.use）。
    if (deferredStarted) return;
    deferredStarted = true;

    // 延后加载的等待时长。取值依据（打包版实测）：首屏请求在 listen 后 40~170ms 到达、
    // 250ms 内返回；800ms 让出这一整段窗口。这两个前缀若被提前访问，由按需门卫立刻注册，
    // 不依赖这段等待走完。
    // 置 0 = 立即注册：冒烟测试的隔离后端走这条 —— 用例常在就绪后 100ms 内就打到
    // /api/data、/api/fee-records，虽然有按需门卫兜底，置 0 可让用例不依赖门卫时序。
    const LATE_LOAD_DELAY_MS = Number(process.env.CLASSNEST_LATE_LOAD_DELAY_MS ?? 800) || 0;
    // 链里夹着一个「只等待」的步骤，队列耗时要把这段等待扣掉 —— 否则「队列 Xms」
    // 这个口径会被 800ms 污染，看不出 require 本身到底花多久。
    let _delayAcc = 0;

    // 按需（门卫）与定时（让路链）共用同一个注册入口，幂等。
    // 顺序要求：先补 ①「延后窗口内已注册路由」的错误兜底（链还没跑到就在这里补，
    // 已装过则空转）；再挂 lateLoaders 的路由；末尾再兜一次 ② —— Express 只把错误
    // 交给「在出错路由之后注册」的错误中间件，① 早于这些路由，接不住它们的错误。
    let lateLoaded = false;
    flushLateLoaders = () => {
      if (lateLoaded) return;
      lateLoaded = true;
      errorHandlerStep();
      for (const mount of lateLoaders) mount();
      errorHandlerStep(true);
    };

    const steps = [
      warmupStep,
      ...deferredLoaders,
      errorHandlerStep,                       // ① 先兜住「延后窗口」内已注册路由的错误
      { delay: LATE_LOAD_DELAY_MS },          // 让出首屏，之后再注册那两个重模块
      flushLateLoaders,                      // ② 到点也走同一入口（按需已注册过则空转）
      finishStep,
    ];
    let stepIdx = 0;
    let _deferT0 = 0;
    const runStep = () => {
      // 旧口径：_deferT0 记在「deferredLoaders 全部入队」那一刻，不含 warmup。
      // 链里第 0 步是 warmup，第 1 步起才是 loader，故在跑第 1 步前记时。
      if (stepIdx === 1) _deferT0 = Date.now();
      const step = steps[stepIdx++];
      // 只等待的步骤：不执行任何 require，到点后接着跑下一跳。
      // 等待时长为 0（冒烟测试）时直接跳过这一跳，不额外排一次 timer。
      if (step && typeof step === 'object') {
        const delayMs = Number(step.delay) || 0;
        if (delayMs <= 0) return runStep();
        _delayAcc += delayMs;
        if (process.env.PERF_STARTUP === '1') {
          try { console.log(`[boot] 让路链延后 ${delayMs}ms（首屏优先，之后注册 data / fee-records）`); } catch (_) { /* best-effort: 让路链打点失败不影响注册 */ }
        }
        setTimeout(runStep, delayMs);
        return;
      }
      const _stepT0 = Date.now();
      if (process.env.PERF_STARTUP === '1') {
        try { console.log(`[boot] 链步骤 ${stepIdx - 1} 开始 @${_stepT0}`); } catch (_) { /* best-effort: 让路链打点失败不影响注册 */ }
      }
      try { step(); } catch (err) { console.error('[defer] 让路链某步失败:', err); }
      if (process.env.PERF_STARTUP === '1') {
        const dt = Date.now() - _stepT0;
        if (dt >= 10) {
          try { console.log(`[boot] 链步骤 ${stepIdx - 1} ${dt}ms @${Date.now()}`); } catch (_) { /* best-effort: 链步骤打点失败不影响注册 */ }
        }
      }
      if (stepIdx < steps.length) setImmediate(runStep);
    };
    setImmediate(runStep);
  });

  // 1-6：本地回环 + 单客户端（主进程代理），把空闲保活从 Node 默认 5s 拉长到 60s。
  // 好处：间隔超过 5s 的请求不必每次重开 TCP（省一次建连与端口分配）。
  // headersTimeout 必须大于 keepAliveTimeout —— 否则 Node 会先按「请求头超时」把连接掐掉，
  // 保活等于没生效。本服务只供本机前端/主进程访问，拉长不增加外部暴露面。
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 61_000;

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < MAX_PORT_TRIES) {
      // 关掉这次失败的 server 再顺延：不 close 会残留一个带 error 监听器的实例。
      console.log(`端口 ${port} 被占用，顺延到 ${port + 1} 重试（${attempt + 1}/${MAX_PORT_TRIES}）`);
      try { server.close(); } catch (_) { /* best-effort: 未进入 listening 时 close 会抛 ERR_SERVER_NOT_RUNNING，忽略 */ }
      startServer(port + 1, attempt + 1);
      return;
    }
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${port} 起的连续 ${MAX_PORT_TRIES + 1} 个端口都被占用，后端无法启动。`);
      process.exit(1);
    }
    console.error('服务器启动失败:', err);
    process.exit(1);
  });
}

// 退出钩子只装一次：startServer 顺延时会在同一个进程里重复执行，
// 写在函数体内会让 SIGTERM / exit 监听器随重试次数累积。
function installExitHooks() {
  // 优雅退出：收到 SIGTERM 时先通知扫描子进程收工，再关闭服务器退出。
  // exit 事件是同步的，挂在那里的 shutdown 只是把 IPC 排进管道，进程退出后不保证送达（K01-01）。
  process.on('SIGTERM', () => {
    // 必须 await shutdown：它返回 Promise，等扫描子进程真退出（或 2s 兜底强杀）才 resolve。
    // 原来调完就 exit(0)，worker 收不到 IPC 就成了孤儿继续扫库写库（V9-K01-05）。
    const finish = async () => {
      try { await require('./scanWorker').shutdown(); } catch (_) { /* best-effort: scanWorker 模块未加载过就无需 shutdown */ }
      process.exit(0);
    };
    if (!currentServer) return finish();
    currentServer.close(() => finish());
  });

  // 退出前先叫醒扫描子进程。
  // 为什么必须主动做：worker 是 fork 出来的子进程，父进程 exit() 后它会**继续活着**
  //（Windows 上更是彻底没人管），变成一个孤儿进程继续扫库写库 —— 磁盘 IO 与 CPU 全被它占着，
  // 而前端已经显示「后端已关闭」。所以退出前发一条 shutdown 让它自己收工退出。
  process.on('exit', () => {
    try { require('./scanWorker').shutdown(); } catch (_) { /* best-effort: scanWorker 模块未加载过就无需 shutdown */ }
  });
}

// 心跳应答：主进程周期性发 ping，这里的回调只有在事件循环空闲时才会被执行。
// 若后端「假死」（进程尚在但事件循环被同步操作卡住，如 better-sqlite3 慢查询/锁等待），
// pong 会随之延迟或不来，主进程据此判定异常并重连。纯内存操作，不碰数据库、不写日志。
process.on('message', (msg) => {
  if (!msg) return;
  // 性能面板：内存自报（process.memoryUsage()，单位字节，由主进程换算）
  if (msg.type === 'mem-query') {
    try { if (process.send) process.send({ type: 'mem-report', mem: process.memoryUsage() }) } catch (_) { /* best-effort: IPC 通道已断开时无法上报，忽略 */ }
    return;
  }
  // 性能面板：手动 GC（需以 --expose-gc 启动才有 global.gc）
  if (msg.type === 'gc-request') {
    let ok = false;
    try {
      if (typeof global.gc === 'function') { global.gc(); ok = true; }
    } catch (_) { ok = false; }
    try { if (process.send) process.send({ type: 'gc-report', ok }) } catch (_) { /* best-effort: IPC 通道断开时无法上报，忽略 */ }
    return;
  }
  if (msg.type !== 'ping') return;
  try { if (process.send) process.send({ type: 'pong', t: msg.t, pid: process.pid }) } catch (_) { /* best-effort: IPC 通道断开时无法上报，忽略 */ }
});

installExitHooks();

// 安全等级切换的启动自愈（用户拍板 2026-12-07）：上次切到一半被强杀时，
// 磁盘上会留「意图快照 + 无完成标记」。必须在监听之前同步整笔回滚——
// 否则首屏登录撞上半截状态，老师用新凭证登不进去，也看不出为什么。
// 回滚本身幂等；失败只记日志、不阻断启动（下次启动再试）。
try {
  const sweep = require('./services/securityRecovery').sweep();
  if (sweep.action === 'rollback') {
    console.log(sweep.rolledBack
      ? '[security-transition] 已回滚未完成的安全等级切换，请用原来的密码登录'
      : '[security-transition] 未完成切换的回滚部分失败，下次启动会重试');
  } else if (sweep.action === 'cleanup' && sweep.cleaned) {
    console.log(`[security-transition] 已清理 ${sweep.cleaned} 份切换备份`);
  }
} catch (err) {
  console.error('[security-transition] 启动自愈异常：', err.message);
}

// 索引库是**启动前置**，不是暖机：没有它就没有账号名册，任何登录都会失败。
// 为什么必须在 listen 之前（2026-12-10 定，见发版清单 1.1 ⑥）：
//   · 失败页（splash 的 fail-box）只挂在启动占位页上，首屏一就绪就被移除；
//     若失败发生在就绪之后，广播过去也只会 `if (!splashEl.isConnected) return` —— 静默。
//   · 所以只有「还没发出 backend-ready 就失败」才看得见，用户才能拿到「重启后端 / 退出应用」。
// 代价是端口就绪最多晚 40~60ms（冷启动时被渲染窗口加载掩盖，热启动最坏接近 50ms）。
// **安装器预热（--warmup）必须跳过**：它会创建 index.db，让新装机器被判成「非首启」
// 而跳过引导向导（#47）。
// 抽成具名函数是为了能被单测真跑（install-warmup-no-db.test.js 注入假 dbManager/process）。
function openIndexBeforeListen() {
  if (process.env.CLASSNEST_INSTALL_WARMUP === '1') return;
  try {
    dbManager.ensureIndex();
  } catch (err) {
    // 这行是主进程唯一能认出「升级失败」的线索（classifyFatalBackendOutput 只认 [fatal] 前缀），
    // 改文案前先看 electron/main/main.backend-fail.js。
    // 用 fs.writeSync(2) 而不是 console.error：主进程用 pipe 收 stderr，pipe 上的 console
    // 是异步写，紧跟的 process.exit(1) 会把还没 flush 的那行一起带走 —— 那样失败页只能退到
    // 「启动后立即退出」，丢掉真正的原因。
    const line = `[fatal] 索引库打开或升级失败：${err && err.message}\n`;
    try { fs.writeSync(2, line); } catch (_) { try { console.error(line); } catch (_) { /* best-effort: 连 stderr 都写不了，只能静默退出 */ } }
    process.exit(1);
  }
}

openIndexBeforeListen();

startServer(PORT);