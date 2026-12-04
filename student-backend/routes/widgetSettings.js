const express = require('express');
const { sendError, userError } = require('../utils/sendError')
const router = express.Router();
const { cleanPath, normBool } = require('../services/sanitize');
const widgetSettingsStore = require('../services/widgetSettingsStore');
const { packJson } = require('../utils/json');
const dbManager = require('../dbManager/dbManager');

// 桌面小组件「常用软件」最多 8 个（4 列 × 2 行）。
// 渲染层会隐藏多余的添加入口，这里再兜一层：即使直接调接口也写不进第 9 个。
const MAX_DESKTOP_APPS = 8;
// 图标是主进程 getFileIcon 生成的 256px PNG dataURL，正常 5～30KB。
// 不设上限等于允许一个请求往库里塞任意大的字符串（还会被每次读设置时下发到渲染层）。
const MAX_ICON_LEN = 512 * 1024;

// 读取并裁剪已存列表：历史数据若超过 8 个，也按上限返回，避免界面被撑出第三行
function parseStoredApps(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.slice(0, MAX_DESKTOP_APPS) : [];
  } catch (_) {
    return [];
  }
}

// 写入前的统一清洗：字段类型收敛 + 丢弃空路径 + 截断到 8 个槽位。
// 下标即桌面槽位：空槽写成 null 并保留，不能压缩数组 —— 前端「点哪个空槽放哪个、
// 拖到空位交换」都靠下标定位，一压缩保存后位置就错位。
function normalizeApps(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (let index = 0; index < Math.min(list.length, MAX_DESKTOP_APPS); index++) {
    const it = list[index];
    // path 最终会被主进程拿去启动程序：必须与其它路径字段同一套清洗
    // （拒「..」上跳与非法字符），不能只 trim。单个条目非法时留成空槽，
    // 不因为一个坏条目把整张常用软件表都拒掉。
    let p;
    try {
      p = cleanPath(it?.path, '软件路径');
    } catch (_) {
      out.push(null);
      continue;
    }
    if (!p) { out.push(null); continue; }
    // icon 超长时**整条丢弃图标**而不是截断：dataURL 截一半是非法 base64，
    // <img> 加载必然失败，界面会显示成灰框；清空则退回「名字首字」占位。
    const rawIcon = typeof it?.icon === 'string' ? it.icon : '';
    out.push({
      id: String(it?.id || `app-${Date.now()}-${index}`),
      name: String(it?.name ?? '').slice(0, 30),
      path: p,
      icon: rawIcon.length > MAX_ICON_LEN ? '' : rawIcon,
    });
  }
  return out;
}

// 获取小组件设置
router.get('/', (req, res) => {
    const settings = widgetSettingsStore.readSettings();
  const desktopApps = parseStoredApps(settings.desktop_apps);
  res.json({
    success: true,
    data: {
      toolboxEnabled: !!settings.toolbox_enabled,
      rollcallExcludeAbsent: !!settings.rollcall_exclude_absent,
      rollcallIncludeProvisional: !!settings.rollcall_include_provisional,
      noteSavePath: settings.note_save_path || '',
      screenshotSavePath: settings.screenshot_save_path || '',
      desktopApps
    }
  });
});

// 更新小组件设置
// 部分是「补丁式」更新：只写请求里真的出现的字段。
// 原实现无条件整行覆盖，于是前端任何一处「只改一项」的保存都会误伤其余设置
// （只改截屏目录 → 工具箱开关被写成 0、笔记目录被清空）。
router.put('/', (req, res) => {
  try {
    const { toolboxEnabled, rollcallExcludeAbsent, rollcallIncludeProvisional, noteSavePath, screenshotSavePath, desktopApps } = req.body || {};

    const sets = [];
    const vals = [];

    // bool 统一归一：truthy 判据会把字符串 "0" 当成开启（用户关掉又被弹回），
    // 与 AI 写入路径用的 normBool 保持一致；非法值（如 "yes"/2）直接 400 而不是静默改写。
    // 只写请求里真的出现的字段：点名器单独开关时不能顺带改掉工具箱启用状态。
    if (toolboxEnabled !== undefined) {
      sets.push('toolbox_enabled = ?');
      vals.push(normBool(toolboxEnabled, '工具箱开关'));
    }
    if (rollcallExcludeAbsent !== undefined) {
      sets.push('rollcall_exclude_absent = ?');
      vals.push(normBool(rollcallExcludeAbsent, '点名排除不在校'));
    }
    // 点名器是否包含临时学生：默认关（只点正式学生），与排除不在校同为补丁式写入
    if (rollcallIncludeProvisional !== undefined) {
      sets.push('rollcall_include_provisional = ?');
      vals.push(normBool(rollcallIncludeProvisional, '点名包含临时学生'));
    }

    // 保存目录同样禁止「..」上跳与非法字符，避免桌面挂件把文件写到预期之外的位置
    try {
      if (noteSavePath !== undefined) {
        sets.push('note_save_path = ?');
        vals.push(cleanPath(noteSavePath, '笔记保存路径') || '');
      }
      if (screenshotSavePath !== undefined) {
        sets.push('screenshot_save_path = ?');
        vals.push(cleanPath(screenshotSavePath, '截屏保存路径') || '');
      }
    } catch (err) {
      return res.status(400).json({ error: userError(err, '设置保存失败，请检查输入') });
    }

    // 只传了其他字段（如工具箱开关）时保持原列表不动；传了合法数组才按上限重写
    if (desktopApps !== undefined) {
      const normalized = normalizeApps(desktopApps);
      if (normalized) {
        sets.push('desktop_apps = ?');
        vals.push(JSON.stringify(normalized));
      }
    }

    if (sets.length === 0) return res.json({ success: true, message: '没有需要保存的设置' });

    widgetSettingsStore.updateSettings(sets, vals);
    res.json({ success: true, message: '小组件设置已保存' });
  } catch (err) {
    sendError(res, err);
  }
});

// 常用软件列表（独立读写，不触碰其他小组件设置）
router.get('/apps', (req, res) => {
    const settings = widgetSettingsStore.readDesktopApps();
  res.json({ success: true, data: parseStoredApps(settings.desktop_apps) });
});

router.put('/apps', (req, res) => {
    // 非法/缺失请求体不能当成「清空」（K03-08）：前端某个调用少传字段就会把用户的
    // 常用软件列表整份抹掉。显式数组才写；空数组仍表示用户主动清空。
  const raw = req.body && req.body.desktopApps;
  if (!Array.isArray(raw)) return res.status(400).json({ success: false, error: 'desktopApps 必须是数组' });
    // 超出 8 个的部分直接丢弃：前端已阻止继续添加，这里保证接口层同样不可突破
  const clean = normalizeApps(raw) || [];
  widgetSettingsStore.writeDesktopApps(JSON.stringify(clean));
  res.json({ success: true, data: clean });
});

// 首页班级信息（班名/口号/班风/学风）
router.get('/class-info', (req, res) => {
  try {
    const row = widgetSettingsStore.readClassInfo();
    let ci = {};
    try { ci = JSON.parse(row.class_info || '{}'); } catch (_) { ci = {}; }
    res.json({ success: true, data: {
      name: ci.name || '',
      motto: ci.motto || '',
      mottoStyle: ci.mottoStyle || '',
      xuefeng: ci.xuefeng || '',
    }});
  } catch (err) {
    sendError(res, err);
  }
});

router.put('/class-info', (req, res) => {
    const { name, motto, mottoStyle, xuefeng } = req.body || {};
  const clean = {
    name: String(name ?? '').trim().slice(0, 50),
    motto: String(motto ?? '').trim().slice(0, 500),
    mottoStyle: String(mottoStyle ?? '').trim().slice(0, 500),
    xuefeng: String(xuefeng ?? '').trim().slice(0, 500),
  };
  // 班名在同一账号内唯一，与「新增班级」同一条规则 —— 只在新增时拦是不够的，
  // 改个名照样能造出两个同名班。改自己不算重名，所以排除当前这个库。
  if (clean.name && req.user && req.user.username) {
    const clash = dbManager.listClasses(req.user.username)
      .some((c) => c.slug !== req.user.dbSlug && (c.className || '').trim() === clean.name);
    if (clash) {
      return res.status(409).json({ error: `已有同名班级「${clean.name}」，请换个名字` });
    }
  }
  widgetSettingsStore.writeClassInfo(packJson(clean, 'class_info'));
  // 多班级：班名要同步一份到 index.db —— 登录时要列班级，而那时还没开库，读不到
  // widget_settings.class_info。库内这份仍是真相（进库后显示的永远是它），
  // registry.class_name 只是「目录索引」，所以同步失败不影响保存结果。
  try {
    if (req.user && req.user.dbSlug && clean.name) {
      dbManager.registrySetClassName(req.user.dbSlug, clean.name);
    }
  } catch (err) {
    console.warn('[widget-settings] 同步班名到登记表失败:', err.message);
  }
  res.json({ success: true, data: clean });
});

// 点名候选名单：后端一次算好「全班 - 今天不在校」，前端一次请求即可（省掉读设置 → 拉学生+请假的往返）。
// 口径与前端 leaveState.js 严格一致；读不到设置/请假时明确报错，绝不静默全员点名。
router.get('/rollcall-candidates', (req, res) => {
  try {
    const { pickCandidates } = require('../services/rollcallCandidates');
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const out = pickCandidates({ date });
    res.json({ success: true, data: out });
  } catch (err) {
    return sendError(res, err, req);
  }
});

module.exports = router;