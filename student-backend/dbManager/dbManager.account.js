// =========================================================================
// dbManager.account.js —— 多库加密核心·班主任账号
// （原 dbManager.js 按职责拆分而来，纯代码搬运，行为不变）
//   新建/删除账号、按账号或库文件定位、登录列表有效性过滤
// =========================================================================

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { initSchema } = require('../schema/schema');
const { normalizePhrase } = require('../services/recoveryKey');
const {
  dbFilePath, thumbsDir, uploadsDirFor, trashDirFor, receiptTrashDirFor, skillsDir, snapshotsDir,
  openFile, wrapKey, unwrapKey, newPrivacySalt,
  SCRYPT_PARAMS, serializeScryptParams,
  wrapKeyByPrivacySecret, unwrapKeyByPrivacySecret,
  setUnlockedKey, getUnlockedKey,
  registryFindByUsername, registryFindBySlug, registryUpsert, registryDelete, registryList,
  registryFindAllByUsername, registrySetAccount, registrySetClassName,
  accountFindByUsername, accountFindById, accountCreate, accountSetPassword, accountDelete,
  registrySetPrivacy, registryClearPrivacy, registrySetPasswordWrap,
} = require('./dbManager.base');
const { getConn, evictConn } = require('./dbManager.conn');

// 用「密码 / 恢复词」解出受保护库的库钥匙。密码优先，失败再试恢复词；
// 两者都对不上返回 null（由调用方转成「密码错误 / 恢复词不正确」）。
// 两份包裹各自记录 KDF 参数，解锁按登记行的参数派生（缺省回退当前默认参数）。
function unlockPrivacy(rec, { password, mnemonic } = {}) {
  if (rec.wrapped_by_password && password) {
    try {
      return {
        key: unwrapKeyByPrivacySecret(rec.wrapped_by_password, password, rec.kdf_salt, rec.kdf_params_password),
        by: 'password',
      };
    } catch (_) { /* best-effort: 密码不对，继续尝试恢复词 */ }
  }
  if (rec.wrapped_by_mnemonic && mnemonic) {
    try {
      return {
        key: unwrapKeyByPrivacySecret(rec.wrapped_by_mnemonic, normalizePhrase(mnemonic), rec.mnemonic_salt, rec.kdf_params_mnemonic),
        by: 'mnemonic',
      };
    } catch (_) { /* best-effort: 恢复词不对 */ }
  }
  return null;
}

function privacyError(message) {
  const err = new Error(message);
  err.code = 'PRIVACY_UNLOCK';
  return err;
}

// 类似 registryList，但只返回「数据库有效」的账号：需满足
//   1) 库钥匙能用当前主密钥解包（unwrapKey 不抛错）
//   2) 对应库文件能正常打开
//   3) 库内 users 表确实存在该账号行
// 任一不满足（如主密钥变更后旧库打不开、登记残留的幽灵账号）即视为无效，从登录列表隐藏。
function registryListValid() {
  const valid = [];
  for (const rec of registryList()) {
    // 超级隐私模式的库没有口令打不开，不能做「打开验证」；
    // 只要库文件还在就列出来，登录时再用密码/恢复词解锁。
    if (rec.protect === 1) {
      if (fs.existsSync(dbFilePath(rec.slug))) {
        valid.push({
          slug: rec.slug, username: rec.username, protect: true,
          account_id: rec.account_id, class_name: rec.class_name,
        });
      }
      continue;
    }
    try {
      const resolved = resolveByUsername(rec.username);
      if (!resolved) continue; // 登记表有账号但缺 slug 映射
      // 校验「库内确实有账号行」防幽灵账号即可。这里不能按 registry.username 匹配：
      // 多班改名只同步 registry 与 accounts，其它班库内 users.username 故意留旧名
      // （挨个开库改名要 N 次 KDF）。按新名精确匹配会把那些班从登录列表里抹掉。
      // resolveByUsername 已按 registry 名定位到正确库并打开，库内单班主任账号，
      // 有任意用户行就说明这个班有效（登录路径同样用 findFirstUser 兜底）。
      const row = resolved.conn.prepare('SELECT 1 FROM users LIMIT 1').get();
      // 登录页按账号合并同名班级时要靠 account_id / class_name 分组与展示，
      // 只回 slug + username 会让一个账号的两个班看起来像两个同名账号。
      if (row) valid.push({
        slug: rec.slug, username: rec.username, protect: false,
        account_id: rec.account_id, class_name: rec.class_name,
      });
    } catch (err) {
      // 主密钥不匹配 / 库文件损坏 / 打开失败 → 该数据库无效，跳过
      console.warn('[registry] 账号无效，已过滤:', rec.username, '-', err.message);
    }
  }
  return valid;
}

// 新建一个班主任库：生成 slug + 建库 + 建账号 + 登记 index。
// encrypted=true（默认）：生成随机库密钥并以主密钥包裹登记；encrypted=false 为宽松明文库，
// 不下发 PRAGMA key，登记 wrapped_key 占位为空串且 encrypted=0（明文库不允许密码）。
// className：多班级下这个库的班名，登录时列班级要用（那时还没开库，读不到库内的 class_info）。
// 返回 { slug, accountId }
function createTeacher(username, passwordHash, role, encrypted = true, className = '') {
  const slug = '@' + crypto.randomBytes(6).toString('hex');
  const passphrase = encrypted ? crypto.randomBytes(32).toString('hex') : null;
  const db = openFile(dbFilePath(slug), passphrase, encrypted);
  initSchema(db);
  db.prepare('INSERT INTO users (id, username, password, role, db_slug) VALUES (1, ?, ?, ?, ?)')
    .run(username, passwordHash, role, slug);
  db.close();

  registryUpsert(slug, username, encrypted ? wrapKey(passphrase) : '', encrypted ? 1 : 0);
  // 归属到账号并写班名。linkAccount 会把同用户名的所有 registry 行一起回填，
  // 所以「给已有账号加班级」和「注册时建第一个班」走的是同一条路。
  const accountId = linkAccount(username, passwordHash);
  registrySetClassName(slug, className || '我的班级');
  return { slug, accountId };
}

// 彻底删除一个班主任账号：关闭其库连接 → 删除库文件及 WAL 边车 → 清除 index 登记。
// 顺序刻意如此：只有库文件确实删掉后才摘登记，避免出现「登记已摘、库文件仍在」的割裂；
// 若删除文件失败会抛出，此时登记与账号保持原样，用户可重试。
// 注意：uploads / 相册缩略图等为多账号共享资源，不属于单个账号，不在此清理。
function deleteTeacher(slug) {
  if (!slug || slug === 'default') throw new Error('无效的账号标识');
  // 先记下归属用户名：删登记之后就查不到了，而后面判断「是否还有别的班」要用
  const before = registryFindBySlug(slug);
  const username = before ? before.username : '';
  // 要删文件，必须强制关连接（守卫会跳过在用的连接，文件就删不掉）
  evictConn(slug, { force: true });
  const base = dbFilePath(slug);
  fs.rmSync(base, { force: true });
  fs.rmSync(`${base}-wal`, { force: true });
  fs.rmSync(`${base}-shm`, { force: true });
  registryDelete(slug);
  // 多班级：删掉的是「一个班」。该账号若还有别的班就只删这一个；一个都不剩了才连账号一起删，
  // 否则会留下一个没有任何班级的空账号，登录进去无从下手。
  try {
    const remain = registryFindAllByUsername(username);
    if (remain.length === 0) {
      const acc = accountFindByUsername(username);
      if (acc) accountDelete(acc.id);
    }
  } catch (_) { /* best-effort: 清理残留账号失败不影响删班结果 */ }
  // 账号都没了，{THUMB_DIR}/{slug}/ 整个目录也不可能再被引用：
  // album_photos.id 是 AUTOINCREMENT，别的新账号不会重用这些 id，孤儿只会越积越多。
  // 异步删（几万文件的同步 rm 会卡住事件循环），失败也不影响删账号结果 ——
  // 剩下的由「空间管理 → 回收」按库对账兜住（登记与库文件都没了 = 整个目录是孤儿）。
  if (/^[A-Za-z0-9_@-]{1,64}$/.test(slug)) {
    // 内容目录已按班分桶：删班后这些目录再无人引用，一并异步清理（不再有「全局共享」的顾虑）。
    // 背景图是全局的，不在其中。best-effort：删失败由空间管理按库对账兜底。
    for (const dir of [path.join(thumbsDir, slug), uploadsDirFor(slug), trashDirFor(slug),
      receiptTrashDirFor(slug), skillsDir(slug), snapshotsDir(slug)]) {
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); // best-effort: 孤儿目录清理失败由空间管理对账兜底
    }
  }
}

// 用一条 registry 登记打开对应的库。所有「按账号 / 按班 / 按库文件」的入口最终都走这里，
// 保证隐私模式的解锁语义只有一份（密码优先、失败再试恢复词、解出的钥匙只进内存）。
function openRec(rec, { password, mnemonic, migrate = false } = {}) {
  const encrypted = rec.encrypted !== 0;
  if (rec.protect === 1) {
    const unlocked = unlockPrivacy(rec, { password, mnemonic });
    if (!unlocked) throw privacyError(mnemonic && !password ? '恢复词不正确' : '账号或密码错误');
    setUnlockedKey(rec.slug, unlocked.key, unlocked.by);
    return {
      slug: rec.slug,
      conn: getConn(rec.slug, unlocked.key, encrypted, { migrate }),
      protect: true,
      unlockedBy: unlocked.by,
    };
  }
  const passphrase = encrypted ? unwrapKey(rec.wrapped_key) : null;
  return {
    slug: rec.slug,
    conn: getConn(rec.slug, passphrase, encrypted, { migrate }),
    protect: false,
  };
}

// 通过账号定位并打开其对应的班主任库（供登录 / 忘记密码使用）。
// 超级隐私模式：必须带 password 或 mnemonic，从两份口令包裹里解出库钥匙；
// 解出的钥匙只进内存表（unlockedKeys），不落盘，登出即丢。
// 返回 { slug, conn, protect, unlockedBy }；账号不存在返回 null。
function resolveByUsername(username, opts = {}) {
  const rec = registryFindByUsername(username);
  if (!rec) return null;
  return openRec(rec, opts);
}

// 多班级：打开某账号下的指定班级；slug 为空时打开默认班（最早创建的那个）。
// 显式传 slug 时必须校验归属 —— 否则拿到别人的 slug 就能读到别人的库。
function resolveClass(username, slug, opts = {}) {
  if (!slug) return resolveByUsername(username, opts);
  const rec = registryFindBySlug(slug);
  if (!rec) return null;
  if (rec.username !== username) {
    const err = new Error('该班级不属于当前账号');
    err.code = 'CLASS_NOT_OWNED';
    throw err;
  }
  return openRec(rec, opts);
}

// 多班级：某账号名下的全部班级（登录后给前端列选择用）。
// 只返回登录所需的元信息，不含任何钥匙材料。
function listClasses(username) {
  return registryFindAllByUsername(username).map((rec) => ({
    slug: rec.slug,
    className: rec.class_name || '',
    protect: rec.protect === 1,
    // 逐班加密态（V11.2-08）：账号级聚合判 plain 时，界面要能列出「哪几个班明文」。
    // 用 encrypted 与 protect 分列，前端才不会把「加密但未开隐私」误说成只能恢复词找回（V11.2-09）。
    encrypted: rec.encrypted !== 0,
  }));
}

// 多班级：把「用户名 → 账号」这条关系补上（懒迁移 + 注册共用）。
// 老数据里账号凭证存在各库自己的 users 表，accounts 表是后加的，所以历史账号第一次登录时
// 在这里补一行，并把同用户名的所有 registry 行归属到它 —— 只跑一次，不动任何库文件。
// 返回 accountId。已存在则直接复用（幂等）。
function linkAccount(username, passwordHash = '') {
  let acc = accountFindByUsername(username);
  if (!acc) {
    let id;
    try {
      id = accountCreate(username, passwordHash, 'teacher');
    } catch (err) {
      // 并发登录/注册时可能撞上唯一约束：重查一次即可，不当作失败
      acc = accountFindByUsername(username);
      if (!acc) throw err;
      id = acc.id;
    }
    acc = accountFindById(id);
  }
  // 回填归属：同用户名的每条 registry 都指向这个账号（只补还没归属的）
  for (const rec of registryFindAllByUsername(username)) {
    if (rec.account_id !== acc.id) registrySetAccount(rec.slug, acc.id);
  }
  return acc.id;
}

// 给老账号补密码哈希（懒迁移时从库内 users 表抄过来，不改变任何现有行为）
function backfillPasswordHash(accountId, passwordHash) {
  if (!accountId || !passwordHash) return;
  const acc = accountFindById(accountId);
  if (acc && !acc.password_hash) accountSetPassword(accountId, passwordHash);
}

// 当前账号是否开启超级隐私模式（账号级聚合，V11-INCR-31/33）。
// 多班账号可能出现首班与其余班 protect 不一致（备份恢复/历史数据），
// 只看最早那一行会让 /db-encryption 闸门、新增班拦截、改密分支和等级显示
// 各自按不同班判定。任一班开了隐私就按隐私处理：宁可多要一次密码/恢复词，
// 也不能让一个隐私班被当成明文班去切档或改密。单班账号行为完全不变。
function isProtected(username) {
  return registryFindAllByUsername(username).some((rec) => rec && rec.protect === 1);
}

// 开启超级隐私模式：把现有库钥匙改用「登录密码 + 恢复词」各包裹一份，抹掉主密钥包裹。
// 调用方（路由）负责校验登录密码、生成恢复词；这里只做密钥层。
function enablePrivacy(username, { password, mnemonic }) {
  const recs = registryFindAllByUsername(username);
  if (!recs.length) throw new Error('账号不存在');
  if (!password) throw new Error('该账号未设置登录密码，无法开启超级隐私模式');
  if (!mnemonic) throw new Error('缺少恢复词');

  // 账号级逐班开启（V11-INCR-33）：此前只包首班，其余班仍在用主密钥/旧包裹，
  // 界面却按当前班显示「已加密」。明文库没有库钥匙可包裹，跳过（显示侧按 plain 警示）。
  const slugs = [];
  for (const rec of recs) {
    if (rec.encrypted === 0 || rec.protect === 1) continue;
    const key = unwrapKey(rec.wrapped_key);
    const passwordSalt = newPrivacySalt();
    const mnemonicSalt = newPrivacySalt();
    const kdfParams = serializeScryptParams(SCRYPT_PARAMS);
    registrySetPrivacy(rec.slug, {
      passwordSalt,
      mnemonicSalt,
      kdfParamsPassword: kdfParams,
      kdfParamsMnemonic: kdfParams,
      wrappedByPassword: wrapKeyByPrivacySecret(key, password, passwordSalt, SCRYPT_PARAMS),
      wrappedByMnemonic: wrapKeyByPrivacySecret(key, normalizePhrase(mnemonic), mnemonicSalt, SCRYPT_PARAMS),
    });
    setUnlockedKey(rec.slug, key);
    slugs.push(rec.slug);
  }
  if (!slugs.length) return { enabled: true, already: true };
  return { enabled: true, slugs };
}

// 关闭超级隐私模式：用密码解出库钥匙，改回主密钥包裹（恢复自动解锁）。
function disablePrivacy(username, { password }) {
  const recs = registryFindAllByUsername(username).filter((rec) => rec && rec.protect === 1);
  if (!recs.length) return { enabled: false };
  // 先全部解锁验密码，再统一写入：任何一个班密码不对都不留下半开半关的隐私态。
  const opened = [];
  for (const rec of recs) {
    const unlocked = unlockPrivacy(rec, { password });
    if (!unlocked) throw privacyError('密码错误');
    opened.push({ slug: rec.slug, key: unlocked.key });
  }
  for (const { slug: s, key } of opened) {
    registryClearPrivacy(s, wrapKey(key));
    setUnlockedKey(s, key);
  }
  return { enabled: false, slugs: opened.map((o) => o.slug) };
}

// 改登录密码时同步换掉「密码包裹」（恢复词包裹不受影响）。
// useMemoryKey：本次会话就是用恢复词解锁的（用户已忘记旧密码），直接用内存里的库钥匙重包裹，
// 不再要求旧密码；否则必须用旧密码解包验证。
function rewrapPassword(username, { oldPassword, newPassword, mnemonic, useMemoryKey = false, slug = '' }) {
  // 多班级：显式 slug 时只重包该班（恢复链路逐班调用）；默认按账号遍历全部隐私班。
  // 此前只包首班 → 改密后其余班的钥匙仍用旧密码包裹，新密码打不开、旧密码已失效，
  // 整班被锁死（V11-INCR-03）。单班账号仍是一次循环，行为不变。
  const recs = slug
    ? [registryFindBySlug(slug)].filter(Boolean)
    : registryFindAllByUsername(username).filter((rec) => rec && rec.protect === 1);
  if (!recs.length) return { changed: false };

  // 先把所有班都解开、再统一写：中途某班密码错误时不留下「首班已换、其余未换」的半状态。
  // 解锁来源按「旧密码 → 恢复词 → 内存钥匙」兜底：恢复词路径（忘记旧密码）此前只带了
  // useMemoryKey，但登录/定位只解锁首班（registryFindByUsername LIMIT 1），非首班内存无钥匙
  // → 抛「密码错误」。恢复词本就能解每个班的 wrapped_by_mnemonic（enablePrivacy 逐班用同一词
  // 包裹），传进来逐班兜底即可。写入仍留在第二个循环，不跨「两阶段写」的 P1 门槛（V11.2-01）。
  const opened = [];
  for (const rec of recs) {
    if (rec.protect !== 1) continue;
    let unlocked = unlockPrivacy(rec, { password: oldPassword, mnemonic });
    if (!unlocked && useMemoryKey) {
      const memKey = getUnlockedKey(rec.slug);
      if (memKey) unlocked = { key: memKey };
    }
    if (!unlocked) throw privacyError('密码错误');
    opened.push({ slug: rec.slug, key: unlocked.key });
  }
  const slugs = [];
  for (const { slug: s, key } of opened) {
    const salt = newPrivacySalt();
    // 改密码时把这份包裹升级到当前 KDF 参数；恢复词包裹仍按它自己的参数解锁
    registrySetPasswordWrap(
      s, salt,
      wrapKeyByPrivacySecret(key, newPassword, salt, SCRYPT_PARAMS),
      serializeScryptParams(SCRYPT_PARAMS)
    );
    setUnlockedKey(s, key);
    slugs.push(s);
  }
  return { changed: slugs.length > 0, slugs };
}

// 「从数据库文件登录」：根据用户选中的库文件名（@xxxx.db）定位本机
// 已登记库，解包钥匙并打开，返回该库内的账号。外来/无登记或本地解不开的库会抛错（
// 此时引导用户走备份恢复导入 .json 包）。仅传文件名作定位，不读取文件内容。
function resolveByDbFile(filename) {
  // 仅文件名作定位：班主任库名为 @xxxx（十二位十六进制）；去掉 .db 后缀即 slug。
  let slug = filename.endsWith('.db') ? filename.slice(0, -3) : filename;
  const rec = registryFindBySlug(slug);
  if (!rec) throw new Error('本机未找到该数据库登记，若为换机/外来库请使用“从备份恢复”导入');
  if (rec.protect === 1) {
    throw new Error('该账号已开启超级隐私模式，请直接输入账号与密码（或恢复词）登录');
  }
  const encrypted = rec.encrypted !== 0;
  const passphrase = encrypted ? unwrapKey(rec.wrapped_key) : null;
  // 本机恢复要马上读写这个库，按需升级必须一起做（v0 库直接进业务会因为缺列而 500）。
  const conn = getConn(slug, passphrase, encrypted, { migrate: true }); // 打开失败(钥匙不匹配)会在此抛错
  const row = conn.prepare('SELECT username FROM users ORDER BY id LIMIT 1').get();
  if (!row) throw new Error('该数据库内没有可用账号');
  return { slug, username: row.username };
}

// 恢复词登录：把该账号名下所有隐私班的库钥匙都解出来装进内存表。
// 背景（V11.2-01）：登录/定位只解当前班（registryFindByUsername LIMIT 1），但改密
// rewrapPassword 要按账号遍历全部隐私班。用恢复词登录的用户忘记密码，发生在设置页
// 的 byMnemonic 改密（PUT /password）又拿不到恢复词原文，只能靠内存钥匙——若只装了
// 首班，非首班 getUnlockedKey 为空 → 抛「密码错误」。恢复词本就能解每个班的
// wrapped_by_mnemonic（enablePrivacy 逐班用同一词包裹），故登录时逐班解好装内存。
// 只装钥匙不开连接：N 个班就是 N 次 KDF（与登录本身同量级），不额外占 sqlite 连接。
function unlockAllPrivacyWithMnemonic(username, mnemonic) {
  if (!mnemonic) return [];
  const slugs = [];
  for (const rec of registryFindAllByUsername(username)) {
    if (!rec || rec.protect !== 1) continue;
    if (getUnlockedKey(rec.slug)) { slugs.push(rec.slug); continue; }
    const unlocked = unlockPrivacy(rec, { mnemonic });
    if (unlocked) {
      setUnlockedKey(rec.slug, unlocked.key, 'mnemonic');
      slugs.push(rec.slug);
    }
  }
  return slugs;
}

module.exports = {
  registryListValid, createTeacher, deleteTeacher, resolveByUsername, resolveByDbFile,
  // 多班级
  resolveClass, listClasses, linkAccount, backfillPasswordHash,
  isProtected, enablePrivacy, disablePrivacy, rewrapPassword, unlockAllPrivacyWithMnemonic,
};
