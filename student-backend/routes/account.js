const express = require('express');
const router = express.Router();
// jsonwebtoken 只在改用户名/改密码等「重新签发 Token」时用到，不需要在后端就绪前加载：
// 改为首次调用时才 require，避免把它（连带 semver / side-channel 等）的冷加载成本
// 压在启动关键路径上（行为完全不变）。
let _jwt = null;
const useJwt = () => (_jwt || (_jwt = require('jsonwebtoken')));
const { db } = require('../db');
const userStore = require('../services/userStore');
const dbManager = require('../dbManager/dbManager');
const { resolveSecurityLevel, securityLevelForBundle, bundleNeedsNewPassword, restoreLevelOf } = require('../utils/securityLevel');
// bcryptjs 只在改用户名/改密码/删除账号等「用户操作」里用到，不需要在后端就绪前加载：
// 改为首次调用时才 require，避免把它的冷加载成本压在启动关键路径上（行为完全不变）。
// 惰性加载逻辑已下沉到 services/bcryptAsync.js，本文件只引用它的异步接口。
const { hash: bcryptHash, compare: bcryptCompare } = require('../services/bcryptAsync');
const { SECRET, auth, TOKEN_COOKIE_MAX_AGE, signMediaToken } = require('../middleware/auth');
// 登录保持天数按账号配置：签发点一律现取，不再共享模块级常量
const authPolicy = require('../services/authPolicy');
// 随账号备份走的偏好白名单（主题 / 设备级设置刻意不进包）
const { pickPrefs } = require('../services/accountPrefs');
const secureChannel = require('../services/secureChannel');
const { pickPhrase, formatPhrase, deriveRestoreHash, normalizePhrase, verifyRestoreHash } = require('../services/recoveryKey');
// 恢复隐私班时的新恢复词草稿：与注册同一套 TTL/容量治理，抄写确认后一次性取用（INCR-10）
const pendingRegs = require('../services/pendingRegs');
const { sendError, userError } = require('../utils/sendError');
const loginThrottle = require('../services/loginThrottle');
const { normalizeUsername, usernameError } = require('../services/usernameRules');
const sessions = require('../services/sessions');
// 凭证变更（改密 / 删账号）后「全账号会话失效」的唯一动作层，规则不在路由里各写一遍
const { revokeAccountSessions, rotateAccountSessions } = require('../services/credentialChange');
// 安全等级切换的整笔事务：prepare 先加密落盘老状态快照，commit 成功后写完成标记；
// 强杀后下次启动读快照整笔回滚（用户用老凭证登录）。见 services/securityTransition.js。
const securityTransition = require('../services/securityTransition');
const { rollback: rollbackSecurityTransition } = require('../services/securityRollback');
const { renameUsernameWithCompensation } = require('../services/accountRename');
// 账号备份包（ZIP，格式版本见 backupArchive.BUNDLE_VERSION）：库 + 用户文件 + 清单，流式写 / 解包校验
const { writeBundle, ZIP64_LIMITS, BUNDLE_VERSION, APP_VERSION } = require('../services/backupArchive');
const { createFilesContainer, createBundleContainer } = require('../services/filesContainer');
// 导出转正闸：写完的临时包按恢复端同一套判据回读，过了才推给浏览器
const { verifyExportedBundle } = require('../services/exportVerify');
// 导出 / 恢复互斥：两条链路都在换文件和逐班取快照，并发会让快照时点交错（INCR-06 / INCR-13）
const backupMutex = require('../services/backupMutex');
const { finished, pipeline } = require('node:stream/promises');
const { localDateStr } = require('../utils/date');
// 账号包的落盘（写库 + 替换目录 + 清列缓存）只有一份，两个恢复入口共用
const { receiveAndVerify, applyVerifiedAccountBundle, dropTmp, checkRestoreOwnership, pickRestoreUserId } = require('../services/bundleRestore');

// 账号备份包上传：multer 惰性加载（只在「还原」时用，不压在启动路径上）
let _backupUpload = null;
function backupUploadMw() {
  if (!_backupUpload) {
    const multer = require('multer');
    const os = require('os');
    const path = require('path');
    const dir = path.join(os.tmpdir(), 'classnest-restore');
    require('fs').mkdirSync(dir, { recursive: true });
    // 写侧已支持 ZIP64（>4GB 的备份包很常见）。上限与解包侧闸值统一从 ZIP64_LIMITS 派生，
    // 避免写侧放宽、上传/解包还卡在 4GB 造成「导出成功、恢复失败」（N2-06 的防护机制保留）。
    _backupUpload = multer({ dest: dir, limits: { fileSize: ZIP64_LIMITS.uploadBytes } });
  }
  return _backupUpload.single('file');
}

// 导出密码强度（X-04）：与登录密码无关的一道口令。规则抽到 utils/exportPassword.js ——
// 前端有一份镜像（先拦一次，弱口令不发请求），两侧由 export-password-rule.test.js 锁一致。
const { exportPasswordError } = require('../utils/exportPassword');

// 导出密码校验 + 「库钥匙怎么随包带回」的唯一实现（旧 JSON 包与现在的 ZIP 包共用）。
// 安全相关的东西不能有两个版本：任何一处放宽，另一处就是漏洞。
// 返回 { error, status?, bundle, wantEncrypt, keyFields }
async function resolveExportKeying({ slug, user, password, encrypt, dbPassword }) {
  const hasPassword = !!user.password;
  // 有密码账号：必须提供并校验正确的登录密码（只有本人能导出）
  if (hasPassword) {
    if (!password) return { error: '请输入登录密码以导出数据库', status: 400 };
    if (!await bcryptCompare(password, user.password)) {
      return { error: '密码错误，只有本人能导出数据库', status: 401 };
    }
  }

  // 隐私库未解锁时 exportBundle 会抛「数据库已锁定」：归一成 401（与 middleware/auth 的
  // DB_LOCKED 口径一致），否则 async 兜底会把它变成通用 500，前端无法提示重新登录（K01-14）。
  let bundle;
  try {
    bundle = dbManager.exportBundle(slug);
  } catch (err) {
    if (err && (err.code === 'DB_LOCKED' || /已锁定/.test(String(err.message || '')))) {
      return { error: '数据库已锁定，请重新登录', status: 401, code: 'DB_LOCKED' };
    }
    throw err;
  }
  const wantEncrypt = encrypt === '1';

  // 解析用于包裹库钥匙的「导出密码」（X-04）：一律单独填写，不回退到登录密码；
  // 有登录密码时还必须与登录密码不同，避免「加密强度 = 6 位登录密码」。
  // 不勾选加密、或源库是明文库：库钥匙明文随包带回（明文库无钥匙，无需任何口令）。
  let wrapPwd = null;
  if (bundle.encrypted && wantEncrypt) {
    const pwdErr = exportPasswordError(dbPassword);
    if (pwdErr) return { error: pwdErr, status: 400 };
    if (hasPassword && await bcryptCompare(dbPassword, user.password)) {
      return { error: '导出密码不能与登录密码相同', status: 400 };
    }
    wrapPwd = dbPassword;
  }

  const keyFields = {};
  if (!bundle.encrypted) {
    // 明文库数据本身不加密，「用导出密码加密」对该库无意义，包内不携带库钥匙
    keyFields.key = null;
  } else if (wantEncrypt) {
    // 库钥匙用导出密码经 scrypt 派生的钥匙包裹（与隐私库同一套 KDF）：
    // salt 与参数随包携带，恢复端按包里的参数派生，不再用单次 SHA-256。
    const salt = dbManager.newPrivacySalt();
    const params = dbManager.SCRYPT_PARAMS;
    keyFields.passwordSalt = salt;
    keyFields.kdfParamsPassword = dbManager.serializeScryptParams(params);
    keyFields.wrappedByPassword = dbManager.wrapKeyByPrivacySecret(bundle.key, wrapPwd, salt, params);
  } else {
    // 未加密：库钥匙明文随包带回，换机免密恢复
    keyFields.key = bundle.key;
  }
  // wrapPwd 只给「加密导出」的用户文件容器用：与库钥匙共用同一独立导出密码。
  return { bundle, wantEncrypt, keyFields, wrapPwd };
}

// 账号备份导出（ZIP）：一个账号一个包，带上它名下**所有班级**的库与文件、
// accounts/registry 元信息和账号偏好。登录按账号走，备份也按账号走 —— 不再有「单班包」。
// 流式写、不驻留内存；密码校验与库钥匙逐班包裹沿用 resolveExportKeying。
router.post('/export-zip', auth(), async (req, res) => {
  const username = String(req.user.username || '');
  // 导出与「另一个导出 / 恢复」互斥（V11-INCR-13 / INCR-06）：逐班 checkpoint 与逐班读文件
  // 之间没有事务，两次导出交错就会拼出「主库来自 A、WAL 来自 B」的包；恢复正在换文件时
  // 导出更是会读到半新半旧。拿不到就当场拒绝，不让用户在后台排一小时。
  const lock = backupMutex.tryAcquire('export', username);
  if (!lock.ok) return res.status(409).json({ error: lock.reason, code: 'BACKUP_BUSY' });
  // 响应结束（正常/中断/错误）都释放：路由里有十来个提前 return，逐个包 try/finally 会漏。
  // finish 与 close 都挂上（release 幂等）：keep-alive 连接下两者触发时机不完全一致。
  res.on('close', () => lock.release());
  res.on('finish', () => lock.release());
  const classes = dbManager.listClasses(username);
  if (!classes.length) return res.status(400).json({ error: '账号下没有可导出的班级' });
  const { password, encrypt = '1', dbPassword } = req.body || {};
  const user = userStore.findById(req.user.userId);
  if (!user) return res.status(401).json({ error: '账号不存在' });
  const acc = dbManager.accountFindByUsername(username);

  const files = [];
  const dirs = [];
  const texts = [];
  const classMetas = [];
  const tempContainers = [];
  // 只留在内存：回读自检要用库钥匙开临时库跑 integrity_check，绝不写进 bundle.json
  const verifyKeys = [];
  let filesMode = 'plain';
  let allPlain = true; // 明文库没有库钥匙可包裹：勾选加密时改为整包加密，而不是 files.bin
  // 提前返回 / 客户端断开 / 写包失败都要清临时内层包，别在 os.tmpdir() 留几百 MB 垃圾。
  res.on('close', () => { for (const cleanup of tempContainers) { try { cleanup() } catch (_) { /* best-effort */ } } });
  for (const cls of classes) {
    const slug = cls.slug;
    const keying = await resolveExportKeying({ slug, user, password, encrypt, dbPassword });
    if (keying.error) return res.status(keying.status || 400).json({ error: keying.error });
    const bundle = keying.bundle;
    verifyKeys.push({ slug, key: bundle.key || null });
    if (bundle.encrypted) allPlain = false;

    // checkpoint 后仍把 -wal/-shm 一起收进包：窗口内的新提交靠恢复侧重放，不靠猜。
    dbManager.checkpointForBackup(slug, bundle.key, bundle.encrypted);
    const base = `classes/${slug}`;
    for (const suffix of ['', '-wal', '-shm']) {
      const p = bundle.filePath + suffix;
      if (!require('fs').existsSync(p)) continue;
      files.push({ name: `${base}/db/${require('path').basename(p)}`, path: p });
    }

    const rec = dbManager.registryFindBySlug(slug) || {};
    classMetas.push({
      slug,
      className: String(rec.class_name || cls.className || ''),
      encrypted: !!bundle.encrypted,
      // 文件模式按班记录（V11-INCR-32）：混合等级账号里加密班产 files.bin、
      // 明文库班只产明文目录；包级 filesMode 保留给旧版恢复端，恢复端优先读这一项。
      filesMode: keying.wrapPwd ? 'encrypted' : 'plain',
      // 隐私包裹原样带：恢复侧据此保住 protect 档，不再用主密钥重新包裹而降级。
      registry: {
        wrapped_key: String(rec.wrapped_key || ''),
        protect: rec.protect === 1,
        wrapped_by_password: String(rec.wrapped_by_password || ''),
        wrapped_by_mnemonic: String(rec.wrapped_by_mnemonic || ''),
        kdf_salt: String(rec.kdf_salt || ''),
        mnemonic_salt: String(rec.mnemonic_salt || ''),
        kdf_params_password: String(rec.kdf_params_password || ''),
        kdf_params_mnemonic: String(rec.kdf_params_mnemonic || ''),
        account_id: Number(rec.account_id) || 0,
        class_name: String(rec.class_name || cls.className || ''),
      },
      ...keying.keyFields,
    });

    const memory = dbManager.readMemory(slug) || '';
    const userDirs = [
      { prefix: `${base}/uploads`, dir: dbManager.uploadsDirFor(slug) },
      { prefix: `${base}/ai-skills`, dir: dbManager.skillsDir(slug) },
      { prefix: `${base}/album-trash`, dir: dbManager.trashDirFor(slug) },
      { prefix: `${base}/receipt-trash`, dir: dbManager.receiptTrashDirFor(slug) },
      { prefix: `${base}/snapshots`, dir: dbManager.snapshotsDir(slug) },
    ];
    if (keying.wrapPwd) {
      // X-07 B：加密导出时用户文件不裸奔。先打内层 zip 再用导出密码加密，
      // 外层清单里只出现 classes/<slug>/files.bin 一个条目。
      filesMode = 'encrypted';
      // AI 长期记忆也进容器（V11-Q-07）：它不是目录，原先作为文本条目明文入包，
      // 里面却有学生姓名与班级要点。只加密 ai-skills 目录、把 memory.md 落在外层，
      // 等于给「加密覆盖…技能文件」这句承诺留了个后门。
      const containerFiles = memory
        ? [{ name: `${base}/memory.md`, data: memory }]
        : [];
      const container = await createFilesContainer(userDirs, keying.wrapPwd, containerFiles);
      files.push({ name: `${base}/files.bin`, path: container.file });
      tempContainers.push(container.cleanup);
    } else {
      // 明文导出：保持原样逐目录（含 memory.md 文本条目）入包，用户已明确选择不加密。
      if (memory) texts.push({ name: `${base}/memory.md`, data: memory });
      dirs.push(...userDirs);
    }
  }

  // 明文库勾了加密：库没有钥匙可包裹，改为用独立口令把整个包加密。
  // 强度 / 不得与登录密码相同的规则与加密库导出完全一致，不能在这里放宽。
  const wantEncrypt = encrypt === '1';
  let packagePwd = null;
  if (allPlain && wantEncrypt) {
    const pwdErr = exportPasswordError(dbPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });
    if (user.password && await bcryptCompare(dbPassword, user.password)) {
      return res.status(400).json({ error: '导出密码不能与登录密码相同' });
    }
    packagePwd = dbPassword;
  }

  const meta = {
    // 包格式版本：写包与读包共用 backupArchive.BUNDLE_VERSION 这一个数，别在这里另写一份
    version: BUNDLE_VERSION,
    // 排查用：这个包是哪个版本的程序导出的。旧程序读到多一个键会忽略，恢复不看它。
    appVersion: APP_VERSION,
    filesMode,
    packageEncrypted: !!packagePwd,
    exportedAt: new Date().toISOString(),
    username,
    // 默认班只用于展示/日志，恢复一律按 classes[] 的 slug 走。
    slug: classes[0].slug,
    account: {
      username,
      // X-01：登录哈希是极便宜的离线验证靶子，明文 JSON 里不带。
      // 显式标记让恢复侧区分「新版省略」与「老包里本来就是空的免密账号」。
      passwordHashOmitted: true,
      // 档位随包走：明文/免密账号恢复后仍免密，不能被恢复流程偷偷升级成密码模式。
      level: securityLevelForBundle(classMetas, !!((acc && acc.password_hash) || user.password)),
      role: String((acc && acc.role) || 'teacher'),
    },
    classes: classMetas,
    prefs: { ...pickPrefs(req.body && req.body.prefs), days: authPolicy.daysFor(username) },
  };

  // 文件名日期取本地日历日：toISOString 是 UTC，东八区清晨导出会被标成前一天。
  const stamp = localDateStr();
  const safeName = String(username).replace(/[\\/:*?"<>|]/g, '_');
  const plan = { meta, files, dirs, texts, omitted: ['album-thumbs'] };
  const os = require('os');
  const path = require('path');
  const fsx = require('fs');
  const crypto = require('node:crypto');
  const tmpZip = path.join(os.tmpdir(), `classnest-export-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.zip`);
  let container = null;
  let deliverPath = tmpZip;
  let verified = false;
  const cleanupTmp = () => {
    try { fsx.rmSync(tmpZip, { force: true }) } catch (_) { /* best-effort */ }
    if (container) { try { container.cleanup() } catch (_) { /* best-effort */ } }
  };
  // 客户端中途断开也要清临时文件；finish / close 都挂，release 幂等。
  res.on('close', cleanupTmp);
  try {
    // 先写临时文件，**不直接推响应流**：坏包绝不能先落到用户手上。
    const ws = fsx.createWriteStream(tmpZip);
    await writeBundle(plan, ws);
    ws.end();
    await finished(ws);
    if (packagePwd) {
      // 整包加密：再用独立口令包成 CNFC 容器。后缀仍是 .zip（登录页只收 .zip），
      // 但内容是加密容器，普通解压软件打不开。
      container = await createBundleContainer(tmpZip, packagePwd, { username, level: meta.account.level });
      deliverPath = container.file;
    }
    // 转正闸：回读刚写出的包，按恢复端同一套判据验过才放行。
    await verifyExportedBundle({
      bundlePath: tmpZip,
      containerPath: packagePwd ? container.file : null,
      exportPwd: dbPassword || null,
      classes: verifyKeys,
      tmpRoot: os.tmpdir(),
    });
    verified = true;
    res.setHeader('Content-Type', 'application/zip');
    // filename 必须是 ASCII：Node 的 setHeader 只收 Latin-1，中文用户名会让这里抛
    // ERR_INVALID_CHAR → 整个导出变成 500（bbcdf81 把 slug 换成 username 时引入）。
    // 中文名只放 RFC 5987 的 filename*，与 dataExport.js 的口径一致。
    res.setHeader('Content-Disposition', `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(`账号备份-${safeName}-${stamp}.zip`)}`);
    res.setHeader('Cache-Control', 'no-store');
    await pipeline(fsx.createReadStream(deliverPath), res);
  } catch (err) {
    console.error('[backup] 账号备份导出失败:', err && err.message);
    if (!verified && !res.headersSent) {
      // 校验没过：此时还没写过响应体，回 JSON 让前端把原因显示出来。
      // 绝不能推一个自己都不信的包，更不能让用户以为下载成功。
      return res.status(400).json({
        // 统一走 userError：原生异常里的路径 / SQL 细节不能漏给用户
        error: `备份导出校验未通过，已中止：${userError(err, '请重新导出后再试')}`,
        code: 'EXPORT_VERIFY_FAILED',
      });
    }
    // 校验已过但推送中断：只能断连接，让客户端看到「下载不完整」。
    try { res.destroy(); } catch (_) { /* best-effort */ }
  } finally {
    cleanupTmp();
    for (const cleanup of tempContainers) { try { cleanup() } catch (_) { /* best-effort */ } }
  }
});

// 恢复第一步的口令预检：只解包校验，不碰任何现有数据、不写账号、不签登录态。
// 前端没有（也不该有）scrypt/AES-GCM 的第二套实现，真校验必须走后端同一份 receiveAndVerify；
// 放在「下一步」而不是最终恢复，填错口令就能当场改，不必输完新密码再退回来。
router.post('/restore-zip-offline/precheck', (req, res, next) => backupUploadMw()(req, res, next), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有收到备份文件' });
  let recv;
  try {
    recv = await receiveAndVerify(req.file, req.body);
  } catch (err) {
    dropTmp(null, req.file.path);
    return res.status(400).json({ error: userError(err, '备份包无法读取，请确认文件完整') });
  }
  // 只验库钥匙：它与 files.bin 用同一导出口令派生，钥匙解开就说明口令对。
  // files.bin 的解密是大库最重的一步，留到真正恢复时只跑一遍；这里不解、不开库、不落盘。
  try {
    const checked = await applyVerifiedAccountBundle({
      tmpDir: recv.tmpDir, meta: recv.meta, manifest: recv.manifest,
      body: req.body, verifyKeysOnly: true,
    });
    dropTmp(recv.tmpDir, req.file.path);
    const account = recv.meta.account || {};
    const classes = Array.isArray(recv.meta.classes) ? recv.meta.classes : [];
    const level = restoreLevelOf(account, classes);
    // V11-INCR-10：隐私档恢复要换一套新恢复词（旧词随包流转，换机后必须失效）。
    // 先验包、再展示新词给用户抄写，抄写确认后才带 draftId 落盘。草稿只存哈希，
    // 明文只在这一次响应里给前端展示；draftId 一次性取用，杜绝复用旧词绕过抄写。
    let phrase = '', draftId = '';
    if (level === 'privacy') {
      phrase = pickPhrase();
      draftId = pendingRegs.put({
        username: String(checked.username || account.username || recv.meta.username || ''),
        restoreHash: deriveRestoreHash(normalizePhrase(phrase)),
        privacy: true,
      });
    }
    return res.json({
      ok: true,
      account: {
        username: String(checked.username || account.username || recv.meta.username || ''),
        level: String(account.level || ''),
      },
      ...(phrase ? { recovery: { phrase, formatted: formatPhrase(phrase), draftId } } : {}),
    });
  } catch (err) {
    dropTmp(recv.tmpDir, req.file.path);
    return res.status(400).json({ error: userError(err, '备份包校验失败，请重新导出后再试') });
  }
});

// 账号备份恢复（ZIP · 离线引导，无需登录）：
// 新电脑一个账号都没有时唯一能走的路径 —— 没有 JWT 可依，账号身份只能取自包内 bundle.json。
// 一次恢复这个账号名下的全部班级；v3/v4 单班包在 extractAndVerify 就被拒绝（不做兼容债）。
router.post('/restore-zip-offline', (req, res, next) => backupUploadMw()(req, res, next), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有收到备份文件' });

  // 恢复与「另一个恢复 / 导出」互斥（V11-INCR-06）：两个恢复会互相 rename 对方的 .bak，
  // 导出正在读的目录也会被 replaceDir 换掉。离线恢复是急救路径 —— 必须立刻给出确定答复，
  // 所以是拒绝而不是排队（排队会让用户在登录页干等到超时）。
  const lock = backupMutex.tryAcquire('restore', '');
  if (!lock.ok) return res.status(409).json({ error: lock.reason, code: 'BACKUP_BUSY' });
  res.on('close', () => lock.release());
  res.on('finish', () => lock.release());

  let recv;
  try {
    recv = await receiveAndVerify(req.file, req.body);
  } catch (err) {
    dropTmp(null, req.file.path);
    return res.status(400).json({ error: userError(err, '备份包无法读取，请确认文件完整') });
  }

  const { tmpDir, meta, manifest } = recv;
  const finish = (status, body) => { dropTmp(tmpDir, req.file.path); return res.status(status).json(body) };
  const username = normalizeUsername(String((meta.account && meta.account.username) || meta.username || ''));
  const nameErr = usernameError(username);
  if (nameErr) return finish(400, { error: `备份包里的账号名无效：${nameErr}` });

  const classes = Array.isArray(meta.classes) ? meta.classes : [];
  if (!classes.length) return finish(400, { error: '备份包里没有班级数据，请用新版导出账号备份' });
  // slug 会被拼进 classes/<slug>/ 路径：先按内部格式卡死，不能等落盘时再兜。
  const slugs = classes.map((c) => String((c && c.slug) || ''));
  if (slugs.some((s) => !/^@[0-9a-f]{12}$/.test(s))) {
    return finish(400, { error: '备份包里的班级标识无效，无法恢复' });
  }

  // V11-Q-01：slug 命中还要核对归属。别人名下的班级不能靠「确认覆盖」拿走 ——
  // 原确认文案只报包内账号名，用户根本看不出要覆盖的是另一个账号的数据。
  const { existing, foreign } = checkRestoreOwnership({
    slugs, username, findBySlug: (s) => dbManager.registryFindBySlug(s),
  });
  if (foreign.length) {
    const owners = [...new Set(foreign.map((r) => r.username))].join('、');
    return finish(409, { error: `备份包里的班级已属于本机其他账号「${owners}」，不能覆盖；请用原账号恢复或先改名` });
  }
  // 本机已有这些 slug 中的任意一个 → 整次恢复需要确认一次；不是逐班问。
  if (existing.length && !(req.body && req.body.confirm)) {
    return finish(409, {
      needConfirm: true,
      message: `本机已存在账号「${username}」的部分班级（${existing.length} 个），恢复将覆盖这些班级，是否确认？`,
    });
  }

  // 新密码是这次恢复的一部分：先在临时目录用它把库和钥匙写好、验证通过，
  // 全部成功才替换旧数据 —— 中途退出/失败，旧账号照常可用。
  // 明文/免密档包里本来就没有登录密码，恢复后仍保持免密；只有 password/privacy 才设新密码。
  // 档位只往严里纠：level 走白名单（未知按 password），classes 证明是隐私班时不认 level（V11-Q-03）。
  const needsNewPassword = bundleNeedsNewPassword(restoreLevelOf(meta.account, classes));
  const newPassword = needsNewPassword ? String((req.body && req.body.newPassword) || '') : '';
  if (needsNewPassword && newPassword.length < 6) {
    return finish(400, { error: '请设置新登录密码（至少 6 位）' });
  }

  // V11-INCR-10：隐私档必须先过预检、抄写新恢复词，再凭 draftId 落盘。
  // 没有 draftId 就拒绝恢复 —— 否则用户跳过抄写、旧词继续有效，而新词再也看不到。
  // 草稿绑定账号名，防止拿别的账号的 draftId 混进本次恢复。
  const isPrivacyRestore = restoreLevelOf(meta.account, classes) === 'privacy';
  let newMnemonic = '';
  let restoreDraftId = '';
  if (isPrivacyRestore) {
    restoreDraftId = String((req.body && req.body.draftId) || '');
    const draft = restoreDraftId && pendingRegs.get(restoreDraftId);
    if (!draft || !draft.privacy || String(draft.username || '').toLowerCase() !== username.toLowerCase()) {
      return finish(400, { error: '恢复词草稿已失效，请重新选择备份包并抄写新恢复词' });
    }
    // 草稿只存哈希、不存词明文；前端回传的词先用哈希核对抄写，通过后才作为重包输入。
    // 核对通过 = 词就是预检时生成那套，攻击者没有原词只能靠碰撞（91.5 bit 熵）伪造。
    newMnemonic = normalizePhrase(String((req.body && req.body.phrase) || ''));
    if (!newMnemonic || !verifyRestoreHash(newMnemonic, draft.restoreHash)) {
      return finish(400, { error: '恢复词抄写校验未通过，请重新抄写' });
    }
  }
  // 恢复前查不到这个账号时**不能先假设 id=1**：新机器上 accounts 表里可能已经有
  // 别的账号行，恢复后 linkAccount 新建的那一行未必是 1，拿 1 签 token 就把会话
  // 绑到别人身上（V11-INCR-09）。这里只留恢复前的 id 作兜底，落库后再回查。
  const acc0 = dbManager.accountFindByUsername(username);

  let out;
  try {
    const newHash = needsNewPassword ? await bcryptHash(newPassword, 10) : '';
    out = await applyVerifiedAccountBundle({ tmpDir, meta, manifest, body: req.body, newPassword, newHash, newMnemonic });
  } catch (err) {
    // 部分结果明细（V11-Q-06）：多班恢复中途失败时要说清「卡在哪个班、哪几个班已撤回」。
    // 前端目前只读 error（Login.vue），partial 先随响应体给出去，展示留前端批次接。
    // ENOSPC 与「包坏了」分开：前者用户腾空间就能重试，后者只能重新导出（INCR-11）。
    const body = { error: userError(err, '恢复失败，请检查备份文件或磁盘空间') };
    if (err.partial) body.partial = err.partial;
    if (err.code === 'ENOSPC_PREFLIGHT') { body.code = err.code; return finish(507, body); }
    return finish(400, body);
  }

  // 恢复 + 设密一次完成，直接签发登录态进首页。默认班取包内第一个班。
  // 账号 id 以落库后的行为准（INCR-09）：恢复前那个 id 只在「账号本来就存在」时有意义。
  const userId = pickRestoreUserId(dbManager.accountFindByUsername(out.username || username), acc0);
  if (!userId) return finish(500, { error: '恢复后没有找到账号记录，请重试或导出诊断信息' });
  const defaultSlug = out.classes[0].slug;
  const sid = sessions.create(userId, defaultSlug);
  const payload = { userId, username: out.username, role: 'teacher', dbSlug: defaultSlug, sid };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(out.username));
  secureChannel.bindAuth(req.sessionId, token);
  const mediaToken = signMediaToken(payload);
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE });
  finish(200, {
    message: '恢复成功',
    ...out,
    token,
    mediaToken,
    user: { id: userId, username: out.username, role: 'teacher', dbSlug: defaultSlug },
  });
  // 草稿一次性取用：成功后立刻作废，杜绝同一 draftId 重放恢复（INCR-10）
  if (restoreDraftId) pendingRegs.remove(restoreDraftId);
});

// 就地切换当前登录账号数据库的加密方式（加密 <-> 明文）。
// 安全约束：slug 只从 JWT 取，绝不接受客户端传入的 slug，保证只改本人库、绝不波及其它账号。
// 以 NDJSON 流逐步上报进度（校验文件 / 转换数据库 / 校验文件），最后一行为最终结果。
router.post('/db-encryption', auth(), async (req, res) => {
  const slug = req.user && req.user.dbSlug ? req.user.dbSlug : 'default';
  const e = (req.body || {}).encrypt;
  const targetEncrypted = e === true || e === 1 || e === '1';
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  const write = (obj) => { try { res.write(JSON.stringify(obj) + '\n'); } catch (_) { /* best-effort: 连接已断，忽略 */ } };
  try {
    // 超级隐私模式：明文/加密转换会重写 wrapped_key（主密钥包裹），等于关闭保护
    if (dbManager.isProtected(req.user.username)) {
      write({ type: 'done', ok: false, message: '超级隐私模式下不支持切换落盘加密，请先关闭超级隐私模式' });
      return res.end();
    }
    const result = await dbManager.convertDbEncryption(slug, targetEncrypted, (p) => {
      write({ type: 'progress', phase: p.phase, detail: p.detail, percent: p.percent });
    });
    write({ type: 'done', ok: true, changed: result.changed, encrypted: result.encrypted });
  } catch (err) {
    // 与 :853/:1133 同一口径：原始错误（SQL / 路径 / 堆栈）只进日志，
    // NDJSON done 帧回业务文案或通用兜底，不把内部细节回给前端。
    console.error('[db-encryption] 切换加密方式失败', slug, err);
    write({ type: 'done', ok: false, message: userError(err, '加密方式切换失败，详情见应用日志') });
  } finally {
    res.end();
  }
});

// 修改用户名
//
// 账号名存在**两处**：业务库（<班主任>.db）的 users 表、以及 index.db 的 registry 登记表。
// registry.username 才是登录的唯一定位依据（见 dbManager.resolveByUsername），
// 两处必须同步改，否则会出现「改完名字登不进去 / 旧名字仍能登」的错乱。
router.put('/username', auth(), async (req, res) => {
    const { newUsername, password } = req.body || {};
  if (!newUsername) {
    return res.status(400).json({ error: '请输入新用户名' });
  }
  // 与注册共用同一套账号名规则：原实现只 trim，空白/超长/带路径分隔符的名字都能改成，
  // registry 与 users 表会一起变脏；这里补上长度与字符白名单校验。
  const newName = normalizeUsername(newUsername);
  const nameErr = usernameError(newName);
  if (nameErr) {
    return res.status(400).json({ error: nameErr });
  }

  const user = userStore.findById(req.user.userId);
  if (!user) return res.status(401).json({ error: '账号不存在' });
  // 免密账号（user.password 为空）没有密码可比对：与 PUT /password 保持同一短路语义，
  // 否则 nopass 用户改名时 bcryptCompare('', null) 恒为 false，永远卡在「密码错误」。
  // 有密码的账号（含隐私库）仍然必须校验，不能因为「没传 password」就跳过。
  if (user.password) {
    if (!password) return res.status(400).json({ error: '请输入当前密码' });
    if (!await bcryptCompare(password, user.password)) {
      return res.status(400).json({ error: '密码错误' });
    }
  }

  // 重名检查要跨全部账号：registry 是跨库的账号登记表，只查本库 users 会漏掉别的库。
  // 按「账号维度」判断（K01-10）：同一账号名下可能有多个班，registryFindByUsername
  // 只取 ORDER BY 首行，首行落在自己的另一个班时会误报「已被占用」。
  // 改名目标与当前账号名相同 → 这些行都属于自己，放行；否则同名行必然是别的账号。
  const sameAsCurrent = String(req.user.username || '').toLowerCase() === String(newName).toLowerCase();
  const occupied = sameAsCurrent
    ? dbManager.registryFindAllByUsername(newName).some(
      (r) => String(r.username || '').toLowerCase() !== String(req.user.username || '').toLowerCase()
    )
    : dbManager.registryFindAllByUsername(newName).length > 0;
  if (occupied) {
    return res.status(400).json({ error: '该用户名已被占用' });
  }
  // 同库内另有同名用户（registry 与业务库不同步的兜底）
  const existing = userStore.findIdByUsername(newName);
  if (existing && existing.id !== req.user.userId) {
    return res.status(400).json({ error: '该用户名已被占用' });
  }

  // 先更新 registry（登录定位的真源），再更新业务库 users。
  // 顺序理由：registry 决定「能不能用这个名字登录」，是权威侧；
  // 万一业务库更新失败，registry 已改而 users 未改的状态下一致性由下次改名修正，
  // 反过来（先改 users）则会出现「库里是新名、登记表是旧名」→ 新名永远登不进去。
  //
  // ⚠️ 但「由下次改名修正」并不成立：registry 已改而 users 未改时，
  // **新旧两个名字都登不进去**（registry 里的新名对不上 users 的旧名，
  // registry 里的旧名又已被覆盖）→ 用户被锁在门外，只能靠恢复密钥重置。
  // 所以这里显式做补偿：业务库写失败就把 registry 改回旧名，让「旧名仍可登录」重新成立。
  // 补偿实现见 services/accountRename.js（跨库无法用事务，只能显式回滚）。
  const renameResult = renameUsernameWithCompensation({
    registry: {
      findBySlug: (s) => dbManager.registryFindBySlug(s),
      rename: (s, name) => dbManager.registryRename(s, name),
    },
    slug: req.user.dbSlug,
    newName,
    fallbackOldName: user.username,
    applyUsersUpdate: () => userStore.updateUsername(req.user.userId, newName),
  });
  if (!renameResult.ok) {
    if (renameResult.reason === 'registry-update-failed') {
      return res.status(500).json({ error: '账号登记表更新失败，请重试' });
    }
    // 业务库写失败：已尽力把 registry 改回旧名（补偿成功与否见 compensated）。
    const msg = renameResult.compensated
      ? '用户名修改失败，已还原为原用户名，请重试'
      : '用户名修改失败且未能还原，请用恢复密钥重置用户名';
    console.error('[account] 改用户名失败:', renameResult.error && renameResult.error.message);
    return res.status(500).json({ error: msg });
  }

  // 多班级：账号名是**账号维度**的属性，不止当前这个库。
  // 上面只改名了「当前 slug 的 registry 行 + 当前库 users 表」，同账号的其它班还留着旧名；
  // 不同步的话，切到另一个班后按新名在登记表里一条都对不上，等于把自己锁在门外。
  // 这一步放在主流程成功之后，失败只记日志：改名已经生效，回滚反而会造成更割裂的状态。
  try {
    const oldName = user.username;
    for (const rec of dbManager.registryFindAllByUsername(oldName)) {
      if (rec.slug !== req.user.dbSlug) dbManager.registryRename(rec.slug, newName);
    }
    const acc = dbManager.accountFindByUsername(oldName);
    if (acc) dbManager.accountRename(acc.id, newName);
  } catch (err) {
    console.warn('[account] 同步账号名到其它班级失败:', err.message);
  }

  // 登录态里带的是旧用户名：重新签发一份含新用户名的 token，并同步换发媒体凭据。
  // （sid 沿用原会话，登出/会话名单机制不受影响）
  //
  // 登录保持天数按**账号名**存，改名后必须把配置搬到新名下 ——
  // 否则用户改一次用户名，「180 天」会在没有任何提示的情况下退回 30 天。
  // 返回值必须上抛：目标名下若残留着已删账号的登录保持设置，这次改名把它覆盖了。
  // 覆盖是显式决策（见 authPolicy.renameKey），但用户有权知道「旧设置被清掉了」（V11-Q-04）。
  const policyMove = authPolicy.renameKey(user.username, newName);
  const payload = {
    userId: req.user.userId, username: newName, role: req.user.role,
    dbSlug: req.user.dbSlug, sid: req.user.sid,
  };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(newName));
  if (req.sessionId) secureChannel.bindAuth(req.sessionId, token);
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE,
  });
  res.json({
    message: '用户名修改成功', username: newName, token, mediaToken: signMediaToken(payload),
    overwrittenPolicyReset: !!(policyMove && policyMove.overwrittenResidual),
  });
});

// 多班级：吊销范围要覆盖该账号名下**所有**班级，而不只是当前这个。
// 一个账号多个班时，各班窗口签发的 token 带着各自的 dbSlug；只吊销当前班那一个，
// 另一个班窗口的旧 token 在改密后照样能用 —— 等于密码没改。
// 返回数组，当前班排首位（rotateAccountSessions 用第一个作为新会话的归属）。
function accountSlugsForRevoke(user) {
  const cur = user && user.dbSlug;
  let list = [];
  try {
    list = dbManager.listClasses(user.username).map((c) => c.slug);
  } catch (_) { /* best-effort: 登记表读不到就退回单班，不影响改密本身 */ }
  const rest = list.filter((s) => s !== cur);
  const all = [cur, ...rest].filter(Boolean);
  return all.length ? all : cur;
}

// 凭证变更后「全量吊销旧会话 + 换发当前窗口登录态」的唯一实现。
// 改密（PUT /password）与切换安全等级（POST /security-level，会写入或清空密码）
// 都是凭证变更：既不能留着其它窗口的旧 token，也不能把当前窗口踢回登录页。
// 返回新 payload / token，供需要显式回传 token 的分支（本机恢复）使用。
function rotateLoginAfterCredentialChange(req, res) {
  const u = req.user;
  // 旧 token 的 core 索引写失败时会话已吊销、MCP 凭据却还有效；收集受影响的班，
  // 由各调用方在响应里带一条 partial 警告（V12-01）。原始错误只在服务端日志里。
  const mcpFailures = [];
  const { sid } = rotateAccountSessions(u.userId, accountSlugsForRevoke(u), mcpFailures);
  const payload = {
    userId: u.userId, username: u.username, role: u.role, dbSlug: u.dbSlug, sid,
  };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(u.username));
  if (req.sessionId) secureChannel.bindAuth(req.sessionId, token);
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE,
  });
  // 全量吊销顺带作废了媒体凭据（<img> 的 token 绑同一个 sid）。沿用滑动续期的
  // 响应头协议下发新凭据：前端成功拦截器统一走 absorbRenewalTokens 落盘，
  // 改密 / 切安全等级的所有调用点一行都不用改，也不会出现「改完密码图片全裂」。
  res.set('X-Renewed-Token', token);
  res.set('X-Renewed-Media', signMediaToken(payload));
  return { payload, token, mcpFailures };
}

// 当前账号名下的班级列表（设置弹窗打开时拉一次）
router.get('/classes', auth(), (req, res) => {
  const u = req.user;
  let classes = [];
  try {
    classes = dbManager.listClasses(u.username);
  } catch (err) {
    return sendError(res, err, req);
  }
  res.json({ classes, current: u.dbSlug || '' });
});

// 新增班级：给当前账号再建一个独立的班（新建一个库，不是复制 —— 复制会把学生、
// 班费记录一起带过去，两个班共用同一批人会立刻产生脏数据）。
// 加密方式跟随当前班：明文账号建的还是明文库，避免同一账号下混着两种保存方式。
//
// 超级隐私模式暂不支持：隐私库的钥匙由「登录密码 + 恢复词」各包裹一份，每个班都是
// 一把独立的新钥匙 + 一套新恢复词。要做对得让用户当场抄写新恢复词，这一轮先明确拒绝，
// 不做半吊子（否则新班建出来却没有口令包裹，等于绕过隐私模式）。
router.post('/class', auth(), async (req, res) => {
  const u = req.user;
  const raw = req.body && typeof req.body.className === 'string' ? req.body.className : '';
  const className = raw.trim().slice(0, 50);

  if (dbManager.isProtected(u.username)) {
    return res.status(400).json({ error: '超级隐私模式下暂不支持新增班级' });
  }

  // 班名在同一账号内唯一。为什么必须有：
  //   · 班级切换器里两个同名项只差 slug（用户看不见），根本没法区分点哪个
  //   · 创建后会自动切进新班，重名会让用户以为「没切过去」，回头再点一次又建一个
  // 空名会落成默认的「我的班级」（见 createTeacher），所以比较的是最终写入的名字。
  const wanted = className || '我的班级';
  const dup = dbManager.listClasses(u.username)
    .some((c) => (c.className || '').trim() === wanted);
  if (dup) {
    return res.status(409).json({ error: `已有同名班级「${wanted}」，请换个名字` });
  }

  const cur = u.dbSlug ? dbManager.registryFindBySlug(u.dbSlug) : null;
  const encrypted = cur ? cur.encrypted !== 0 : true;
  const acc = dbManager.accountFindByUsername(u.username);
  // 新库的 users 表要写一份密码哈希（保持库内自洽）；登录校验走 accounts，两者此时一致
  const passwordHash = acc ? acc.password_hash : '';

  try {
    const { slug } = dbManager.createTeacher(u.username, passwordHash, u.role, encrypted, className);
    console.log('[account] 新增班级:', u.username, 'slug:', slug, 'name:', className || '(默认)');
    res.json({
      message: '班级已创建',
      slug,
      classes: dbManager.listClasses(u.username),
    });
  } catch (err) {
    console.warn('[account] 新增班级失败:', err.message);
    sendError(res, err, req);
  }
});

// 切换班级：把当前会话的 dbSlug 换到该账号名下的另一个班，并重签 token。
// 为什么必须重签：middleware/auth.js 直接用 JWT 里的 dbSlug 去 withDb(slug) 选库，
// 会话名单只是旁路校验 ——「换了班」这件事只能通过新 token 表达，改服务端状态不够。
// 为什么不吊销会话：切班不是凭证变更，吊销会连带作废媒体凭据（<img> 的 token 绑同一个 sid），
// 表现就是切完班图片全裂。
router.post('/switch-class', auth(), (req, res) => {
  const target = req.body && typeof req.body.slug === 'string' ? req.body.slug.trim() : '';
  if (!target) return res.status(400).json({ error: '缺少班级标识' });
  const u = req.user;
  // 隐私班要就地解锁时前端会带来密码。只认 string，绝不接 mnemonic ——
  // 恢复词是长期凭证，只走登录页的 /recover-password，不散到切班这条链上。
  const password = req.body && typeof req.body.password === 'string' ? req.body.password : null;

  const rec = dbManager.registryFindBySlug(target);
  // 不区分「不存在」与「不是你的」：否则可以拿这个接口探测别人的 slug 是否存在
  if (!rec || rec.username !== u.username) {
    return res.status(404).json({ error: '班级不存在' });
  }

  // 带密码 = 一次凭证校验，与登录同口径节流（按 账号+IP 合并计数，防止这里成为农机旁路）。
  // 不带密码 = 普通切班（明文班或未锁的隐私班），不进节流。
  if (password) {
    const gate = loginThrottle.checkLogin(u.username, req.ip);
    if (!gate.ok) {
      res.set('Retry-After', String(gate.retryAfter));
      return res.status(429).json({ error: gate.error, retry_after: gate.retryAfter });
    }
  }

  // 目标库必须真的能打开才换 token，否则切过去之后每个请求都会 500。
  // 隐私模式的班若本次会话还没解锁过库钥匙，这里会抛 PRIVACY_UNLOCK → 让前端要密码。
  let unlockedWithPassword = false;
  try {
    // migrate:true：切班就是「要从这个班读写」，先校验再升级；失败走下面的 MIGRATION_FAILED 分支。
    // 切班是原子的（resolveClass 失败 → 不换 token），所以不会出现「进了一个半升级的库」。
    // 带 password 时交给 resolveClass 就地解包（unlockPrivacy → setUnlockedKey，
    // 钥匙只进内存）；不带时行为与原来完全一致。
    dbManager.resolveClass(u.username, target, password ? { password, migrate: true } : { migrate: true });
    unlockedWithPassword = !!password;
  } catch (err) {
    if (err.code === 'PRIVACY_UNLOCK') {
      // 同一个 code 两种语义：带了密码还解不开 = 密码错；没带 = 本就需要密码。
      if (password) {
        loginThrottle.failLogin(u.username, req.ip);
        return res.status(401).json({ error: '密码错误', code: 'BAD_CLASS_PASSWORD' });
      }
      return res.status(403).json({
        error: '该班级已开启超级隐私模式，请重新输入密码后切换',
        code: 'CLASS_NEEDS_PASSWORD',
      });
    }
    if (err.code === 'MIGRATION_FAILED') {
      // 升级失败不是「暂时打不开」：用户要知道是数据升级的问题，且不能误以为可以重试绕过。
      // 切班是原子的（resolveClass 失败 → 不换 token），所以「强行进入一个迁移失败的库」
      // 这条路径不存在 —— 前端收到这个 code 用弹窗停住，不要用一闪而过的通知条。
      console.warn('[account] 目标班级升级失败:', err.message);
      return res.status(409).json({
        error: '该班级数据升级失败，暂时无法进入',
        code: 'MIGRATION_FAILED',
      });
    }
    // 409 是业务校验分支，但 err.message 可能带文件路径/errno，对外用固定文案（V10-K01-01）。
    console.warn('[account] 切换班级打开失败:', err && err.message);
    return res.status(409).json({ error: '该班级暂时无法打开，请稍后重试' });
  }

  // 会话里的 dbSlug 同步改掉：改密吊销是按 (userId, dbSlug) 匹配的，
  // 两边不一致会让这个 sid 在吊销时被漏掉（改完密码旧 token 还能用）。
  if (!sessions.setSlug(u.sid, target)) {
    return res.status(401).json({ error: '登录状态已失效，请重新登录' });
  }
  // 密码解包成功 = 一次成功凭证校验，清零节流计数（与登录成功同一口径）。
  // 只在真带了密码且解包成功时清零，不因普通切班把别人的失败计数洗掉。
  if (unlockedWithPassword) loginThrottle.resetLogin(u.username, req.ip);

  const payload = { userId: u.userId, username: u.username, role: u.role, dbSlug: target, sid: u.sid };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(u.username));
  if (req.sessionId) secureChannel.bindAuth(req.sessionId, token);
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE,
  });
  // 沿用滑动续期的响应头协议：前端成功拦截器统一走 absorbRenewalTokens 落盘，
  // 调用点不用自己处理 token 替换，也不会出现「切完班图片全裂」。
  res.set('X-Renewed-Token', token);
  res.set('X-Renewed-Media', signMediaToken(payload));

  res.json({
    message: '已切换班级',
    token,
    mediaToken: signMediaToken(payload),
    classes: dbManager.listClasses(u.username),
    user: { id: u.userId, username: u.username, role: u.role, dbSlug: target },
  });
});

// 修改密码
router.put('/password', auth(), async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    if (!newPassword) {
      return res.status(400).json({ error: '请输入新密码' });
    }
    // 与注册（auth.js）、切换安全等级（account.js 下方）、本机恢复改密保持一致：
    // 少于 6 位直接拒。原先这条路径漏了这一句，等于从这里可以设一个 1 位密码。
    if (String(newPassword).length < 6) {
      return res.status(400).json({ error: '新密码长度至少 6 位' });
    }

    const user = userStore.findById(req.user.userId);
    if (!user) return res.status(401).json({ error: '账号不存在' });

    // 本次是用恢复词登录的隐私库：旧密码已忘记，内存里的库钥匙就是所有者证明，免输旧密码
    const isPrivacy = dbManager.isProtected(req.user.username);
    const byMnemonic = isPrivacy && dbManager.getUnlockSource(req.user.dbSlug) === 'mnemonic';
    // 「本机信息恢复」签发的 token 带 recover 标记：本机文件即凭证，允许免旧密码直接设置新密码
    const byLocalRecover = req.user.recover === true && !isPrivacy;
    // 只有「既不是恢复词解锁、也不是本机恢复」时才需要校验旧密码。
    // 保持原短路语义：这两种情况下完全不比对密码（既省一次 bcrypt 计算，行为也与原来一致）。
    if (!byMnemonic && !byLocalRecover) {
      // 免密账号（user.password 为空）没有旧密码可比对，直接允许设置首个密码；
      // 隐私库即使 password 为空也必须校验，避免绕过库钥匙包裹。
      if (isPrivacy || user.password) {
        const oldOk = oldPassword ? await bcryptCompare(oldPassword, user.password) : false;
        if (!oldOk) {
          return res.status(400).json({ error: '原密码错误' });
        }
      }
    }

    // 先换密码包裹：包裹更新失败就不改 users 里的密码，避免新旧密码都解不开库
    if (isPrivacy) {
      dbManager.rewrapPassword(req.user.username, {
        oldPassword,
        newPassword,
        useMemoryKey: byMnemonic,
      });
    }

    const hashed = await bcryptHash(newPassword, 10);
    userStore.updatePassword(req.user.userId, hashed);
    // 多班级：登录校验以 accounts.password_hash 为权威，改密必须同步写过去。
    // 否则切到同账号的另一个班时，登录用的还是旧密码哈希 —— 改密看起来「没生效」。
    // 各库 users.password 仍写当前这个（保持库内自洽），其余班下次登录不受影响。
    try {
      const acc = dbManager.accountFindByUsername(req.user.username);
      if (acc) dbManager.accountSetPassword(acc.id, hashed);
    } catch (err) {
      console.warn('[account] 同步账号密码失败:', err.message);
    }
    // 密码已变 → 该账号在**所有窗口**签发的旧 token 立即失效（含本机恢复 token）。
    // 以前只有「本机恢复」分支 revoke 当前 sid + create 新 sid：普通改密不吊销任何会话，
    // 兄弟窗口的 token 还能用满 30 天；而只吊销兄弟会话、放过当前 token 也不行 ——
    // 当前 token 若已泄露，改密码就失去意义。统一走动作层：全量吊销后换发新 sid，
    // 让当前窗口继续在线（沿用旧 sid 会把自己也一起吊销）。
    const { payload, token, mcpFailures } = rotateLoginAfterCredentialChange(req, res);
    // 「本机信息恢复」的 recover token 只授权这一次改密：换发的新 token 不带 recover，
    // 旧 recover token 已被全量吊销，无法再免旧密码反复改密。
    if (byLocalRecover) {
      return res.json({ message: '密码修改成功', token, mediaToken: signMediaToken(payload), ...(mcpFailures.length ? { warning: '部分班级的 MCP 令牌吊销失败，旧令牌可能仍可用，请手动清理', mcpRevokeFailures: mcpFailures } : {}) });
    }
    res.json({ message: '密码修改成功', ...(mcpFailures.length ? { warning: '部分班级的 MCP 令牌吊销失败，旧令牌可能仍可用，请手动清理', mcpRevokeFailures: mcpFailures } : {}) });
  } catch (err) {
    if (err && err.code === 'PRIVACY_UNLOCK') {
      return res.status(400).json({ error: userError(err, '操作失败，详情见应用日志') });
    }
    return sendError(res, err, req);
  }
});

// 删除当前班级：只删这一个库，不动账号本身、也不碰其它班级。
// 与「删除账号」（下面的 DELETE /）是两件事，语义必须分清：
//   · 删班级：销毁一套数据，账号还在，会自动切到剩下的某个班
//   · 删账号：销毁全部班级 + 凭证，回到登录页
router.delete('/class', auth(), (req, res) => {
  const u = req.user;
  const current = u.dbSlug;
  const rec = current ? dbManager.registryFindBySlug(current) : null;
  if (!rec) return res.status(404).json({ error: '班级不存在或已被删除' });

  const classes = dbManager.listClasses(u.username);
  // 唯一一个班不能删：删完这个账号就没有任何库可用，而那件事的入口叫「删除账号」。
  // 这里拒绝而不是顺手把账号也删掉 —— 用户点的是「删除该班级」，不该产生更大的后果。
  if (classes.length <= 1) {
    return res.status(400).json({ error: '这是唯一的班级。如需销毁全部数据，请使用「删除账号」' });
  }
  const target = classes.find((c) => c.slug !== current);
  if (!target) return res.status(400).json({ error: '找不到可切换的班级' });

  try {
    dbManager.deleteTeacher(current);
  } catch (err) {
    console.warn('[account] 删除班级失败:', err.message);
    return sendError(res, err, req);
  }

  // 会话跟着挪到剩下的班。不挪的话当前窗口的 token 还指着已删的库，下一个请求就是 500。
  // 顺序必须是「先 setSlug 再吊销旧 slug」：setSlug 之后这个 sid 的 dbSlug 已经是 target，
  // 才不会在下面那步被自己的吊销逻辑顺手删掉。
  if (!sessions.setSlug(u.sid, target.slug)) {
    revokeAccountSessions(u.userId, current);
    return res.status(401).json({ error: '登录状态已失效，请重新登录' });
  }
  // 同一个已删班上的其它窗口：token 必须立即作废，否则它们会持续请求一个不存在的库
  revokeAccountSessions(u.userId, current);

  const payload = { userId: u.userId, username: u.username, role: u.role, dbSlug: target.slug, sid: u.sid };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(u.username));
  if (req.sessionId) secureChannel.bindAuth(req.sessionId, token);
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE,
  });
  // 与 switch-class 同一套续期协议：前端拦截器统一落盘，调用点不用自己换 token
  res.set('X-Renewed-Token', token);
  res.set('X-Renewed-Media', signMediaToken(payload));

  console.log('[account] 删除班级:', u.username, 'slug:', current, '→ 已切到:', target.slug);
  res.json({
    message: '班级已删除',
    token,
    mediaToken: signMediaToken(payload),
    current: target.slug,
    classes: dbManager.listClasses(u.username),
  });
});

// 删除当前登录账号：关闭并删除该账号的库文件、清除 index 登记，不可恢复。
// 仅删本账号自身的数据；uploads 等为多账号共享资源，不做清理。
router.delete('/', auth(), (req, res) => {
  const u = req.user;
  // 「删除账号」= 销毁该账号名下的**全部**班级 + 凭证，不是只删当前班（#4）。
  // 先在删库前收集全部 slug —— deleteTeacher 会摘登记，删完再查就少了。
  // token 里的 username 是账号维度的名字（改名后已同步 accounts/registry），据此归属最稳。
  const allClasses = dbManager.registryFindAllByUsername(u.username);
  let slugs = allClasses.map((c) => c.slug).filter(Boolean);
  const current = u.dbSlug;
  if (!slugs.includes(current) && current) slugs = [current, ...slugs];
  if (!slugs.length) return res.status(404).json({ error: '账号不存在或已被删除' });

  try {
    for (const slug of slugs) dbManager.deleteTeacher(slug);
  } catch (err) {
    console.warn('[account] 删除账号失败:', err.message);
    return sendError(res, err, req);
  }
  // 账号销毁成功后清登录保持策略：账号都没了，这条设置是无主残留。
  // 只在全部班级删除成功后清 —— 上面 for 循环中途失败会走 catch 提前返回，
  // 账号其实还在（部分班没删掉），那种情况绝不能清键。
  // 与改名的 renameKey 分工：改名「搬」，删号「清」（V9-I-47 源头治理）。
  authPolicy.deleteKey(u.username);
  // 账号都没了，其它窗口残留的 token 不能继续按旧 sid 通过鉴权 ——
  // 按全部班级吊销（只吊销当前班会让别的班窗口的 token 继续可用）。
  const mcpFailures = [];
  revokeAccountSessions(u.userId, slugs, mcpFailures);
  res.clearCookie('token');
  res.json({ message: '账号已删除', deletedClasses: slugs.length, ...(mcpFailures.length ? { warning: '部分班级的 MCP 令牌吊销失败，旧令牌可能仍可用，请手动清理', mcpRevokeFailures: mcpFailures } : {}) });
});

// 当前账号的安全等级：plain 明文 / nopass 免密加密 / password 普通密码 / privacy 超级隐私
// 判定口径在 utils/securityLevel.js 单源维护 —— 本机恢复（routes/auth.js）也用同一份，
// 两处各写一遍会分叉成「设置页显示免密、登录却要密码」这类矛盾。
// —— 登录保持天数（按账号） ——
// 读：设置页打开时拉一次，界面显示当前值 + 可选档位。
const LOGIN_DAYS_OPTIONS = [1, 7, 15, 30, 90, 180];

router.get('/login-policy', auth(), (req, res) => {
  res.json({
    days: authPolicy.daysFor(req.user.username),
    defaultDays: authPolicy.DEFAULT_DAYS,
    min: authPolicy.MIN_DAYS,
    max: authPolicy.MAX_DAYS,
    options: LOGIN_DAYS_OPTIONS,
  });
});

// 写：改完**立刻**用新策略重签当前窗口的 token 并回给前端。
// 为什么必须当场重签，而不是「下次登录才生效」：
//   用户把 30 天改成 1 天，期望的是「马上就变严」。不重签的话，手里这份 token 还带着
//   原来的 30 天 exp，改完设置当天看上去毫无变化，用户会以为设置没生效。
// 为什么不是「吊销全部会话再把所有人踢下线」：
//   改个设置就把自己所有窗口踢回登录页，代价太大。其它窗口的旧 token 仍按原 exp 走完，
//   下次登录/续期时自然用上新天数。
router.post('/login-policy', auth(), (req, res) => {
  const raw = req.body ? req.body.days : undefined;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < authPolicy.MIN_DAYS || days > authPolicy.MAX_DAYS) {
    return res.status(400).json({
      error: `登录保持天数需为 ${authPolicy.MIN_DAYS}~${authPolicy.MAX_DAYS} 之间的整数`,
    });
  }

  const effective = authPolicy.setDays(req.user.username, days);

  // 重签：sid 不变，会话名单与媒体凭据照旧有效，只换 exp
  const u = req.user;
  const payload = { userId: u.userId, username: u.username, role: u.role, dbSlug: u.dbSlug, sid: u.sid };
  const token = useJwt().sign(payload, SECRET, authPolicy.signOptsFor(u.username));
  if (req.sessionId) secureChannel.bindAuth(req.sessionId, token);
  res.cookie('token', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: TOKEN_COOKIE_MAX_AGE,
  });
  res.json({ days: effective, token, mediaToken: signMediaToken(payload) });
});

function currentSecurityLevel(req) {
  return resolveSecurityLevel(db, {
    dbSlug: req.user.dbSlug, username: req.user.username, userId: req.user.userId,
  });
}

router.get('/security-level', auth(), (req, res) => {
    res.json({ level: currentSecurityLevel(req) });
});

// 切换安全等级：明文 / 免密 / 普通密码 / 超级隐私。
// 只动当前登录账号；明文可再升级为任意加密等级。
router.post('/security-level', auth(), async (req, res) => {
  try {
    const target = ['plain', 'nopass', 'password', 'privacy'].includes((req.body || {}).level)
      ? req.body.level
      : '';
    if (!target) return res.status(400).json({ error: '未知的安全等级' });

    const from = currentSecurityLevel(req);
    if (from === target) return res.json({ level: from, changed: false });

    const { password = '', newPassword = '' } = req.body || {};
    const username = req.user.username;
    // 账号级逐班切档（V11-INCR-33）：此前只转当前登录班，其余班保持原档位，
    // 界面却按当前班显示「已加密」。convertDbEncryption 自身按 slug 独占并带单库
    // 备份回滚，逐班调用互不干扰；已是目标档位的班内部直接 no-op。
    const classSlugs = dbManager.registryFindAllByUsername(username).map((r) => r.slug);
    const user = userStore.findCredentials(req.user.userId);
    if (!user) return res.status(401).json({ error: '账号不存在' });

    // 当前有登录密码（含隐私模式）时，任何变更都要先验证当前密码
    const needsCurrent = from === 'password' || from === 'privacy';
    if (needsCurrent) {
      if (!password) return res.status(400).json({ error: '请输入当前登录密码' });
      if (!await bcryptCompare(password, user.password)) return res.status(400).json({ error: '密码错误' });
    }

    // 目标需要登录密码但当前没有：先算出新哈希（异步）。
    // 注意：算好先不写库——必须等 prepare 快照落盘后才允许动第一样东西。
    let effectivePwd = password;
    let newHash = '';
    if (!needsCurrent && (target === 'password' || target === 'privacy')) {
      if (String(newPassword).length < 6) return res.status(400).json({ error: '新密码长度至少 6 位' });
      effectivePwd = String(newPassword);
      newHash = await bcryptHash(effectivePwd, 10);
    }

    // ===== prepare：落盘老状态快照 + 逐班备份原库。此刻还没改任何一处状态 =====
    // 快照含：每班原库路径与 registry 整行（含 protect / 两份包裹 / 参数）、
    // users.password 与 accounts.password_hash 的切换前值。全部用主密钥包密文，
    // 且不含恢复词（回滚等于没切过，新词作废，老凭证照旧可用）。
    // 强杀在 prepare 之后、commit 之前：下次启动读快照整笔回滚。
    let prevAcc = null;
    try { prevAcc = dbManager.accountFindByUsername(username); } catch (_) { /* best-effort: 账号表暂不可读 */ }
    const classRows = dbManager.registryFindAllByUsername(username);
    if (!classRows.length) return res.status(400).json({ error: '账号下没有可切换的班级' });
    try {
      securityTransition.begin({
        username, from, target,
        classes: classRows.map((r) => ({
          slug: r.slug,
          registryBefore: r,
          backupPath: securityTransition.backupDb(r.slug),
        })),
        accountBefore: {
          userId: user.id,
          username,
          password: user.password,
          accountId: prevAcc ? prevAcc.id : null,
          passwordHash: prevAcc ? (prevAcc.password_hash || '') : '',
        },
      });
    } catch (err) {
      return sendError(res, Object.assign(err, {
        expose: true, message: '切换前准备失败，未改动任何数据，请重试。',
      }), req);
    }

    // 以下三步是跨「库加密态 / 隐私开关 / 凭证」的状态机，任一步失败整笔回滚到快照。
    let phrase = '';
    try {
      // 凭证：目标需要密码则写入新哈希，否则清空（必须在库连接还可用时改）
      if (target === 'password' || target === 'privacy') {
        userStore.updatePassword(user.id, newHash || user.password);
        try {
          const acc = dbManager.accountFindByUsername(username);
          if (acc) dbManager.accountSetPassword(acc.id, newHash || user.password);
        } catch (err) {
          console.warn('[account] 切换安全等级同步账号密码失败:', err.message);
        }
      } else {
        userStore.updatePassword(user.id, '');
        try {
          const acc = dbManager.accountFindByUsername(username);
          if (acc) dbManager.accountSetPassword(acc.id, '');
        } catch (err) {
          console.warn('[account] 切换安全等级清空账号密码失败:', err.message);
        }
      }
      // 退出隐私：先把库钥匙改回主密钥包裹，再处理免密/明文
      if (from === 'privacy' && target !== 'privacy') {
        dbManager.disablePrivacy(username, { password });
      }

      // 加密 -> 明文：转换会驱逐本次请求的连接，必须放在所有库读写之后
      if (target === 'plain') {
        for (const s of classSlugs) await dbManager.convertDbEncryption(s, false);
      }
      // 明文 -> 加密：先转成加密库，下面开启隐私才有库钥匙可包裹
      if (from === 'plain') {
        for (const s of classSlugs) await dbManager.convertDbEncryption(s, true);
      }

      // 开启隐私：库钥匙只由登录密码 + 恢复词包裹
      if (target === 'privacy') {
        phrase = pickPhrase();
        dbManager.enablePrivacy(username, { password: effectivePwd, mnemonic: phrase });
      }
    } catch (err) {
      // 整笔回滚：库文件从备份拷回、registry 整行还原、两处密码哈希还原、
      // 会话与 MCP 令牌吊销。幂等——回滚失败时保留意图，下次启动再试。
      const rb = rollbackSecurityTransition();
      if (!rb.rolledBack) {
        console.error('[account] 切换安全等级回滚未完成：', rb.errors.join('; '));
      }
      // 原始错误只进日志，对外固定文案（V10-K01-01）。
      return sendError(res, Object.assign(err, {
        expose: true,
        message: rb.rolledBack
          ? '切换安全等级失败，已完整回滚到切换前的状态，请用原来的密码登录。'
          : '切换安全等级失败，部分步骤未能自动回滚，请查看应用日志或联系开发者。',
      }), req);
    }

    // 全部步骤成功：写完成标记。此后即便强杀，下次启动也不会回滚。
    // 标记写失败说明落盘出了问题——此时状态其实已切换成功，但不能保证重启后能识别，
    // 保守起见按失败处理并整笔回滚（宁可没切成功，不可留半截状态）。
    try { securityTransition.markDone(); }
    catch (err) {
      rollbackSecurityTransition();
      return sendError(res, Object.assign(err, {
        expose: true, message: '切换安全等级失败（完成标记写入失败），已回滚，请重试。',
      }), req);
    }

    // 上面写入或清空了登录密码 = 凭证变更：其它窗口的旧 token 立即失效，
    // 当前窗口换发新 sid 继续在线（前端切换完还留在设置页，不能被踢回登录页）。
    const { mcpFailures } = rotateLoginAfterCredentialChange(req, res);
    res.json({
      level: target,
      changed: true,
      phrase: phrase ? formatPhrase(phrase) : '',
      recoveryKey: phrase,
      ...(mcpFailures.length ? { warning: '部分班级的 MCP 令牌吊销失败，旧令牌可能仍可用，请手动清理', mcpRevokeFailures: mcpFailures } : {}),
    });
  } catch (err) {
    if (err && err.code === 'PRIVACY_UNLOCK') {
      return res.status(400).json({ error: userError(err, '操作失败，详情见应用日志') });
    }
    return sendError(res, err, req);
  }
});

module.exports = router;