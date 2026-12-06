const express = require('express');
const { sendError } = require('../utils/sendError')
const router = express.Router();
const { db } = require('../db');
const store = require('../services/slotStore');
const seatIndex = require('../services/seatIndex');
const { validateRow, seatCapacityOf, assertSeatCapacityForOverride } = require('../services/businessRules');
const { normalizeSeats, normalizeCellTypes } = require('../services/sanitize');
// 单格写入的唯一入口（坐标 / 值形状 / 可坐性 / 引用关系都在它里面）
// resolveNameCells：座位格子里的姓名字符串 → 学生 id（名册外姓名建档），见该模块说明
const { writeSeatCell, resolveNameCells, SeatWriteError } = require('../services/seatWrite');
const { takeUndoSpec, writeWithUndo } = require('../services/writeWithUndo');
const { readDocJson } = require('../utils/json');
const { studentsBrief } = require('../services/dashboardAgg');
// 历史快照 payload 的唯一构造点（补存 / 补录 / AI 写入前快照共用一套字段表）
const { seatSnapshotPayload, validateSeatSize, fitSeatsToGrid, parseTypesForWrite } = require('../services/seatSnapshot');
const { isDateStr } = require('../utils/sql');
// 日期口径统一走 utils/date（本地时区）。此前本文件自己复制了一份
// localDateStr/parseDateStr/shiftDateStr/mondayOf，与 duty.js 逐字重复。
const { localDateStr, localDateTimeStr, shiftDateStr, mondayOf } = require('../utils/date');

// 这里的 cols 是**网格列数**（含走廊列）：走廊变成真实列之后，前端 PUT 上来的
// rows/cols 描述的是整个矩阵，不是「座位列数」。座位列数上限（SEAT_MAX_COLS=30）
// 是设置界面上的另一件事，不能用同一个常量卡这里。
// 读取座位：库中若被历史/AI 写成了「扁平对象数组」，这里规范化为二维数组返回，
// 保证前端（按 seats[行][列] 渲染）拿到的一直是可用形态；畸形数据不原样回传，按空座位处理。
function readSeats(raw) {
  let parsed;
  try { parsed = raw ? JSON.parse(raw) : []; } catch (_) { return []; }
  if (!Array.isArray(parsed)) {
    console.error('[seats] 座位数据不是数组，按空座位处理');
    return [];
  }
  try {
    return normalizeSeats(parsed, 'seats');
  } catch (err) {
    // 不能把未通过 normalizeSeats 的原始数据回给前端：那样会绕过 50×30 上限，
    // 前端还按二维数组渲染，等于把畸形数据伪装成正常座位表。
    console.error('[seats] 座位数据畸形，按空座位处理:', err.message);
    return [];
  }
}

// 读取格子类型矩阵（types）：与 seats 同尺寸，0 座位 / 1 走廊 / 2 空位。
// 读路径与 readSeats 同策略：畸形数据降级成空数组（等价于「全部是座位」），
// 不把未通过校验的数据回给前端 —— 否则前端会拿一个长度不对的矩阵去渲染。
// 空数组**不**在这里补成全 0 矩阵：库里没存就是没存，补出来会让人误以为数据已落库。
function readTypes(raw, rows, cols) {
  let parsed;
  try { parsed = raw ? JSON.parse(raw) : []; } catch (_) { return []; }
  if (!Array.isArray(parsed) || !parsed.length) return [];
  try {
    return normalizeCellTypes(parsed, rows, cols);
  } catch (err) {
    console.error('[seats] 格子类型矩阵畸形，按全座位处理:', err.message);
    return [];
  }
}

// 把规范化后的 seats 裁剪/补齐到 rows×cols。
// PUT / 与 POST /snapshot 共用：快照写进历史后会被座位指数与历史回看消费，
// 尺寸与 rows/cols 写脱节就会错位，而且事后没有自动修正的机会。
// 桌型序列：每张桌坐几人（1 或 2），对应**座位列**而不是网格列。
// 只做元素级校验，不校验长度：长度由前端按座位列数派生（deskPatternOf 会兜底），
// 后端再算一遍座位列数就等于维护第二份几何口径 —— 改一处忘另一处就开始拒合法数据。
function parseDeskPattern(v) {
  if (v == null) return [];
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const raw of v) {
    const n = Number(raw);
    if (n !== 1 && n !== 2) return null;
    out.push(n);
  }
  return out;
}

// 形状一致性守卫：库里已经有 types（满矩阵）时，**rows/cols 不能单独改**。
// types 的形状（行数 × 宽度）就是这份布局的真实几何；两者一旦写脱节，
// 下次读取 normalizeCellTypes 会按新的 rows×cols 去裁它（多了截掉、行数对不上直接降级成 []），
// 走廊信息连同它代表的几何一起消失 —— 而且不报错。更糟的是降级成 [] 之后，
// 下次启动的一次性迁移会把「已经是网格」的矩阵再展开一遍（走廊翻倍）。
// 要改尺寸必须同时提交新 types（PUT 带上 types 即可，会走严格尺寸校验）。
function gridShapeMismatch(view, rows, cols, typesSupplied) {
  if (typesSupplied) return null;
  // 单例槽位表的读取统一走 slotStore（列清单在它的 SPEC 里，路由不再抄一份）
  const rec = store.getDoc(view);
  if (!rec || !rec.types) return null;
  let stored;
  try { stored = JSON.parse(rec.types); } catch (_) { return null; }
  if (!Array.isArray(stored) || !stored.length) return null;
  const width = Array.isArray(stored[0]) ? stored[0].length : 0;
  if (!width) return null;
  if (stored.length !== rows || width !== cols) {
    return `尺寸与已保存的格子类型矩阵不一致（现有 ${stored.length} 行 × ${width} 列，提交 ${rows} 行 × ${cols} 列）：改尺寸时必须同时提交 types`;
  }
  return null;
}

// ======================== 当前座位 ========================
// 读取一张座位类表的完整响应（当前座位 / 模板共用）：seats 单独走 readSeats，
// 其余三列统一走 readDocJson —— 四条 JSON 列只要有一条畸形，裸解析就会让整个响应 500、页面白板。
function readLayoutDoc(table) {
  const row = store.getDoc(table)
  if (!row) return { mode: 'single', rows: 6, cols: 7, seats: [], types: [], aisleCols: [], groupsConfig: [], settings: {} }
  const extra = readDocJson(row, {
    aisleCols: ['aisle_cols', []],
    deskPattern: ['desk_pattern', []],
    groupsConfig: ['groups_config', []],
    settings: ['settings', {}],
  })
  return {
    mode: row.mode,
    rows: row.rows,
    cols: row.cols,
    seats: readSeats(row.seats),
    types: readTypes(row.types, Number(row.rows), Number(row.cols)),
    ...extra,
  }
}

// 权重表读取：与 GET /weight 同口径（几何 types 只作为矩阵副本返回，界面不采信）。
function readWeightDoc() {
  const row = store.getDoc('seat_weight')
  if (!row) return { mode: 'single', rows: 6, cols: 13, weights: [], types: [], settings: {} }
  const extra = readDocJson(row, { weights: [], settings: {} })
  return {
    mode: row.mode,
    rows: row.rows,
    cols: row.cols,
    ...extra,
    types: readTypes(row.types, Number(row.rows), Number(row.cols)),
  }
}

// GET /overview —— 座位页首屏一次拿齐（v8 · P3-15）：
// 原先 mount 并发拉 /seats + /seats/master + /seats/weight + /students 四条，
// 这里合成一条；名册只带 id/姓名/学号（页面只需要这三个字段）。
router.get('/overview', (req, res) => {
  res.json({
    active: readLayoutDoc('seat_layout'),
    master: readLayoutDoc('seat_template'),
    weight: readWeightDoc(),
    students: studentsBrief(),
  })
})

// 容量现算：通知中心「座位不足」待办、设置确认弹窗、从模板导入确认共用这一份口径，
// 与 PUT 里的 assertSeatCapacity 同源（countUsableSeats + 学生表人数）。
// target=master 现算模板容量：模板存的时候不绑人数，只有落到实行表那一刻才要判。
router.get('/capacity', (req, res) => {
  const table = req.query.target === 'master' ? 'seat_template' : 'seat_layout';
  const layout = readLayoutDoc(table);
  res.json(seatCapacityOf(layout.types));
})

router.get('/', (req, res) => {
  res.json(readLayoutDoc('seat_layout'))
})

router.put('/', (req, res) => {
  try {
    const { mode, rows, cols, seats, types, deskPattern, aisleCols, groupsConfig, settings, _capacityAck } = req.body;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || !Array.isArray(seats)) {
      return res.status(400).json({ error: '参数格式错误' });
    }
    const sizeError = validateSeatSize(rows, cols);
    if (sizeError) {
      return res.status(400).json({ error: sizeError });
    }
    // 规范化座位结构（兼容「二维数组」与「扁平对象数组」），并做元素级校验
    let normSeats;
    try { normSeats = normalizeSeats(seats, 'seats'); } catch (e) { return sendError(res, e, req); }
    // 确保 seats 尺寸与 rows/cols 匹配
    const trimmed = fitSeatsToGrid(normSeats, rows, cols);

    const parsedTypes = parseTypesForWrite(types, rows, cols);
    if (parsedTypes.error) return res.status(400).json({ error: parsedTypes.error });
    const shapeError = gridShapeMismatch('seat_layout', rows, cols, !parsedTypes.skip);
    if (shapeError) return res.status(400).json({ error: shapeError });

    // 解析 + 校验 + 写库同一个事务：resolveNameCells 会给名册外姓名建临时学生（写库），
    // 若校验失败而座位没保存，名册里就凭空多出一个人（值日路径踩过同样的坑 v6 · N2-06）。
    const save = db.transaction(() => {
      const finalSeats = resolveNameCells(trimmed);
      // 依赖既有数据的一致性校验：座位里的学生 id 必须真实存在（尺寸越界也在此拦下）。
      // _capacityAck 只让「老师明确确认过会有 N 人没座位」的这次保存跳过容量守卫，
      // 其余校验（形状 / 走廊与空位不许有人 / id 真实）照旧。
      validateRow('seat_layout', { seats: finalSeats, rows, cols, types: parsedTypes.value }, null,
        { seatCapacityAck: _capacityAck });

      const patch = {
        mode: mode || 'single',
        rows,
        cols,
        seats: JSON.stringify(finalSeats),
        aisle_cols: JSON.stringify(aisleCols || []),
        // 桌型序列（每张桌 1/2 人，对应座位列）：元素非法就落空数组 = 按 mode 推。
        // 不因此拒绝整次保存 —— 座位数据比桌型重要，不该被一个附属字段拖垮。
        desk_pattern: JSON.stringify(parseDeskPattern(deskPattern) || []),
        groups_config: JSON.stringify(groupsConfig || []),
        settings: JSON.stringify(settings || {}),
      };
      if (!parsedTypes.skip) patch.types = JSON.stringify(parsedTypes.value);
      store.setDoc('seat_layout', patch);
    });
    save();
    res.json({ message: '保存成功' });
  } catch (err) {
    // 业务校验失败带 status=400（businessRules 的 ValidationError），只有真异常才是 500。
    // 以前这里一律 500，与单格 PATCH 的 400 不一致 —— 「学生 id 不存在 / 空位里还有人」
    // 是用户填错了，报「服务器错误」会让老师和排查都以为后端崩了。
    return sendError(res, err, req);
  }
});

// ======================== 单格更新（供撤销/重做前的单格提交） ========================
// 全部校验与写库都收敛到 services/seatWrite.js 的 writeSeatCell —— 这里只做 HTTP 形状。
// 曾经的 updateSingleCell + validateCellValue 是本文件的旁路：只校坐标与值形状，
// 洞里/走廊里能塞人、id 不存在的也能写、一人两座不拦（见该模块头部说明）。
function cellPatchHandler(table) {
  return (req, res) => {
    const { row, col, value } = req.body || {};
    try {
      // 撤销登记与单格写入同事务（V9-I-13）。writeSeatCell 内部已有事务，外层
      // writeWithUndo 会退化为 SAVEPOINT（见 writeWithUndo 头注释），单格写与登记共存亡。
      // payload 的 oldValue/newValue 由前端随 spec 带来（写前才知道旧值），这里原样透传。
      const spec = takeUndoSpec(req.body);
      const result = writeWithUndo(spec,
        () => { writeSeatCell(table, row, col, value); return {}; },
        (r, hint) => hint || { table, row, col, oldValue: null, newValue: value });
      res.json({ message: '已更新', undoId: result.undoId });
    } catch (err) {
      if (err instanceof SeatWriteError) return res.status(err.status).json({ error: err.message });
      // 解析/数据库异常：带上原始信息，别把它伪装成「参数错误」
      console.error(`[seats] 单格写入失败（${table} ${row},${col}）:`, err);
      sendError(res, err);
    }
  };
}

router.patch('/cell', cellPatchHandler('seat_layout'));
router.patch('/master/cell', cellPatchHandler('seat_template'));

// ======================== 座位模板 ========================
router.get('/master', (req, res) => {
  res.json(readLayoutDoc('seat_template'))
});

router.put('/master', (req, res) => {
  try {
    const { mode, rows, cols, seats, types, deskPattern, aisleCols, groupsConfig, settings } = req.body;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || !Array.isArray(seats)) {
      return res.status(400).json({ error: '参数格式错误' });
    }
    const sizeError = validateSeatSize(rows, cols);
    if (sizeError) {
      return res.status(400).json({ error: sizeError });
    }
    // 规范化座位结构（兼容「二维数组」与「扁平对象数组」），并做元素级校验
    let normSeats;
    try { normSeats = normalizeSeats(seats, 'seats'); } catch (e) { return sendError(res, e, req); }
    const trimmed = normSeats.slice(0, rows).map(r => {
      const row = Array.isArray(r) ? r.slice(0, cols) : [];
      while (row.length < cols) row.push(null);
      return row;
    });
    while (trimmed.length < rows) trimmed.push(Array(cols).fill(null));

    const parsedTypes = parseTypesForWrite(types, rows, cols);
    if (parsedTypes.error) return res.status(400).json({ error: parsedTypes.error });
    const shapeError = gridShapeMismatch('seat_template', rows, cols, !parsedTypes.skip);
    if (shapeError) return res.status(400).json({ error: shapeError });

    // 与当前座位表 PUT 同口径：解析姓名 + 校验 + 写库同事务
    const save = db.transaction(() => {
      const finalSeats = resolveNameCells(trimmed);
      // 依赖既有数据的一致性校验：座位里的学生 id 必须真实存在
      validateRow('seat_template', { seats: finalSeats, rows, cols, types: parsedTypes.value });

      const patch = {
        mode: mode || 'single',
        rows,
        cols,
        seats: JSON.stringify(finalSeats),
        aisle_cols: JSON.stringify(aisleCols || []),
        // 桌型序列（每张桌 1/2 人，对应座位列）：元素非法就落空数组 = 按 mode 推。
        // 不因此拒绝整次保存 —— 座位数据比桌型重要，不该被一个附属字段拖垮。
        desk_pattern: JSON.stringify(parseDeskPattern(deskPattern) || []),
        groups_config: JSON.stringify(groupsConfig || []),
        settings: JSON.stringify(settings || {}),
      };
      if (!parsedTypes.skip) patch.types = JSON.stringify(parsedTypes.value);
      store.setDoc('seat_template', patch);
    });
    save();
    res.json({ message: '模板保存成功' });
  } catch (err) {
    // 业务校验失败带 status=400（businessRules 的 ValidationError），只有真异常才是 500。
    // 以前这里一律 500，与单格 PATCH 的 400 不一致 —— 「学生 id 不存在 / 空位里还有人」
    // 是用户填错了，报「服务器错误」会让老师和排查都以为后端崩了。
    return sendError(res, err, req);
  }
});

// ======================== 从模板应用到当前座位 ========================
// 模板是布局样板、存的时候不绑本班人数；一旦整表覆盖到实行表，就必须按实行表的
// 判据过一遍（引用 / 占用 / 容量）。以前这里直接 setDoc 绕过 validateRow，等于给
// 容量守卫留了一个旁路：模板 20 座套到 45 人班，界面只有「已应用模板」一句成功提示。
router.post('/apply-master', (req, res) => {
  const template = store.getDoc('seat_template');
  if (!template) return res.status(400).json({ error: '模板为空' });
  const { _capacityAck } = req.body || {};
  try {
    const run = db.transaction(() => {
      // 模板里如果还留着「姓名字符串」格子（老数据），搬过来时顺便认人换成 id。
      // 模板数据畸形（解析失败）就**原样搬运**，保持既有行为 —— 不能因为解析失败写一个空表进去。
      let seats = template.seats;
      try {
        const parsed = JSON.parse(template.seats || '[]');
        if (Array.isArray(parsed)) seats = JSON.stringify(resolveNameCells(parsed));
      } catch (_) { /* best-effort: 畸形模板：原样搬 */ }
      const patch = {
        mode: template.mode,
        rows: template.rows,
        cols: template.cols,
        seats,
        // 格子类型必须跟着一起搬：只抄 seats 不抄 types，抄过来的走廊会变成座位格
        types: template.types,
        aisle_cols: template.aisle_cols,
        groups_config: template.groups_config,
        settings: template.settings,
      };
      // 覆盖是整表替换，旧实行表的容量不参与判断（见 assertSeatCapacityForOverride）。
      // 老师明确确认过「会有 N 人没座位」才放行；其余校验照旧，凭证不豁免。
      assertSeatCapacityForOverride(patch.types, _capacityAck);
      validateRow('seat_layout', patch, null, { seatCapacityAck: _capacityAck });
      store.setDoc('seat_layout', patch);
    });
    run();
    res.json({ message: '已应用模板' });
  } catch (err) {
    // 业务校验失败带 status=400（businessRules 的 ValidationError），与 PUT / 同口径。
    return sendError(res, err, req);
  }
});

// ======================== 座位位置权重表 ========================
// 与座位布局共用同一套几何：weights 与 seats 同形（同一次迁移展开、同一次尺寸调整），
// 走廊格的权重恒为 null。types 也一并存取 —— 它是这份权重矩阵的几何依据，
// 权重写入一旦与它脱节，座位指数就会按错的列取权重（界面上看不出来，只觉得排得不公平）。
router.get('/weight', (req, res) => {
  res.json(readWeightDoc())
});

router.put('/weight', (req, res) => {
  try {
    const { mode, rows, cols, weights, types, settings } = req.body;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || !Array.isArray(weights)) {
      return res.status(400).json({ error: '参数格式错误' });
    }
    const sizeError = validateSeatSize(rows, cols);
    if (sizeError) return res.status(400).json({ error: sizeError });
    const parsedTypes = parseTypesForWrite(types, rows, cols);
    if (parsedTypes.error) return res.status(400).json({ error: parsedTypes.error });
    const shapeError = gridShapeMismatch('seat_weight', rows, cols, !parsedTypes.skip);
    if (shapeError) return res.status(400).json({ error: shapeError });
    // 权重尺寸与 rows/cols 对齐：超出截断、不足补 null
    const trimmed = weights.slice(0, rows).map(r => {
      const row = Array.isArray(r) ? r.slice(0, cols) : [];
      while (row.length < cols) row.push(null);
      return row;
    });
    while (trimmed.length < rows) trimmed.push(Array(cols).fill(null));

    const patch = {
      mode: mode || 'single',
      rows,
      cols,
      weights: JSON.stringify(trimmed),
      settings: JSON.stringify(settings || {}),
    };
    if (!parsedTypes.skip) patch.types = JSON.stringify(parsedTypes.value);
    store.setDoc('seat_weight', patch);
    res.json({ message: '权重保存成功' });
  } catch (err) {
    sendError(res, err, req);
  }
});

// ======================== 草稿表（智能排表的临时草稿） ========================
// 草稿只在「智能排表」弹窗里恢复：保存本次排表的预览结果与条件。
// 临时表 / 模板表几何各自独立，草稿也分成两份：默认临时表，?target=master 走模板表。
// 混用会让恢复时按几何对齐草稿座位整体错位。
// saved_at 为空串即视为没有草稿（不额外存标记位，避免多一个状态字段）。
function draftTableOf(req) {
  return req.query.target === 'master' ? 'seat_draft_master' : 'seat_draft';
}
router.get('/draft', (req, res) => {
    const row = store.getDoc(draftTableOf(req));
  if (!row || !row.saved_at) return res.json({ exists: false });
  // 草稿的 seats 同样要按矩阵规范化：AI / 历史写入的草稿可能是扁平对象数组，
  // 原样回传会让前端按 seats[行][列] 读到 undefined。
  const extra = readDocJson(row, {
    aisleCols: ['aisle_cols', []],
    deskPattern: ['desk_pattern', []],
    settings: {},
    conditions: [],
  });
  res.json({
    exists: true,
    mode: row.mode,
    rows: row.rows,
    cols: row.cols,
    seats: readSeats(row.seats),
    types: readTypes(row.types, Number(row.rows), Number(row.cols)),
    ...extra,
    savedAt: row.saved_at
  });
});

router.put('/draft', (req, res) => {
  try {
    const draftTable = draftTableOf(req);
    const { mode, rows, cols, seats, types, aisleCols, settings, conditions } = req.body;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || !Array.isArray(seats)) {
      return res.status(400).json({ error: '参数格式错误' });
    }
    const sizeError = validateSeatSize(rows, cols);
    if (sizeError) {
      return res.status(400).json({ error: sizeError });
    }
    // 尺寸对齐（超出截断、不足补齐），与正式座位表同一套规则
    const trimmed = seats.slice(0, rows).map(r => {
      const row = Array.isArray(r) ? r.slice(0, cols) : [];
      while (row.length < cols) row.push(null);
      return row;
    });
    while (trimmed.length < rows) trimmed.push(Array(cols).fill(null));
    // 全空的草稿视为没有内容，直接拒绝，避免启动时弹一个空草稿提示
    if (!trimmed.some(r => r.some(v => v !== null && v !== ''))) {
      return res.status(400).json({ error: '草稿内容为空' });
    }

    // 草稿的格子类型同样保留：恢复草稿后走廊/空位要和排表时看到的一致
    const parsedTypes = parseTypesForWrite(types, rows, cols);
    if (parsedTypes.error) return res.status(400).json({ error: parsedTypes.error });
    const shapeError = gridShapeMismatch(draftTable, rows, cols, !parsedTypes.skip);
    if (shapeError) return res.status(400).json({ error: shapeError });

    // 本地时间口径（与全库一致）。原来用 toISOString() 是 UTC，
    // 东八区 00:00–08:00 之间存进去的时间戳「日期部分」是昨天。
    const savedAt = localDateTimeStr();
    const patch = {
      mode: mode || 'single',
      rows,
      cols,
      seats: JSON.stringify(trimmed),
      aisle_cols: JSON.stringify(aisleCols || []),
      groups_config: JSON.stringify([]),
      settings: JSON.stringify(settings || {}),
      conditions: JSON.stringify(conditions || []),
      saved_at: savedAt,
    };
    if (!parsedTypes.skip) patch.types = JSON.stringify(parsedTypes.value);
    store.setDoc(draftTable, patch);
    res.json({ message: '草稿已保存', savedAt });
  } catch (err) {
    sendError(res, err, req);
  }
});

// 清除草稿：清空内容与 saved_at，下次启动不再提示
router.delete('/draft', (req, res) => {
    store.setDoc(draftTableOf(req), { seats: '[]', conditions: '[]', saved_at: '' });
  res.json({ message: '草稿已清除' });
});

// ======================== 历史快照（按天） ========================
// 快照按天保存：每行代表某一天（snap_date）的座位；week_start 为由该天推导的周一，
// 历史下拉按 week_start 聚合，回看时取该周最后一天的快照。
// localDateStr / shiftDateStr / mondayOf 见 utils/date.js（全库唯一实现）。

// 历史列表：按周聚合（代表日期 = 该周最后一天），供下拉框使用
router.get('/history', (req, res) => {
    res.json(store.histWeeks('seat'));
});

// 单周快照：返回该周最后一天（最新一天）的座位
router.get('/history/:weekStart', (req, res) => {
    const rec = store.histLatest('seat', req.params.weekStart, null);
  if (!rec) return res.json(null);
  const p = rec.payload || {};
  res.json({
    week_start: rec.week_start,
    snap_date: rec.snap_date,
    mode: rec.mode,
    origin: rec.origin || 'real',
    rows: p.rows,
    cols: p.cols,
    seats: p.seats || [],
    // 格子类型矩阵：cols 已是网格列数，没有它前端就不知道哪几列是走廊，
    // 只能把走廊列当空座位显示（老快照没有这个字段 → 空数组，前端降级成全座位）
    types: p.types || [],
    aisleCols: p.aisleCols || [],
    groupsConfig: p.groupsConfig || [],
    settings: p.settings || {},
    created_at: rec.created_at,
  });
});

// 按天取快照区间（座位指数结算用）：返回区间内每日快照，按天升序；from/to 可只给其一
router.get('/daily', (req, res) => {
    const { from, to } = req.query;
  res.json(store.histDaily('seat', { from, to }).map((rec) => {
    const p = rec.payload || {};
    return {
      snap_date: rec.snap_date,
      week_start: rec.week_start,
      mode: rec.mode,
      origin: rec.origin || 'real',
      rows: p.rows,
      cols: p.cols,
      seats: p.seats || [],
      types: p.types || [],
      settings: p.settings || {},
    };
  }));
});

// 补存历史快照：仅学期范围内。过去日期缺失才补（沿用最近一天座位），
// includeToday=true 时今天总是用当前临时表覆盖（启动时静默补全用）。
// POST /api/seats/index —— 座位指数 / 位置公平账本的服务端结算。
// 前端上传「当前几何 + 权重 + 两个截止日」这份运行时快照；历史快照从库里取。
router.post('/index', (req, res) => {
  const b = req.body || {};
  if (!Array.isArray(b.types) || !Array.isArray(b.weights)) {
    return res.status(400).json({ error: '座位指数结算需要 types 与 weights 矩阵' });
  }
  res.json(seatIndex.calculate(b));
});

router.post('/snapshot/backfill', (req, res) => {
  try {
    const includeToday = !!(req.body && req.body.includeToday);
    const today = localDateStr(new Date());
    const { start, end } = store.semesterRange();
    // 未设置学期开始日期时无法界定结算范围，直接跳过
    if (!start) return res.json({ message: '未设置学期开始日期', inserted: 0 });

    let upper = includeToday ? today : shiftDateStr(today, -1);
    if (end && upper > end) upper = end;
    if (upper < start) return res.json({ message: '学期范围外', inserted: 0 });

    const layout = store.getDoc('seat_layout');
    // 快照 payload 的字段表只有一份（services/seatSnapshot.js）：语义是「从布局复制一份」，
    // 读路径降级成空座位/空设置 —— 补录的是「快照」，不影响源数据，一条脏记录不会让整批 500。
    // types 必须带：补存/补录出的快照要参与座位指数累加，
    // 少了它走廊列会在回看时显示成空座位、结算时权重也会挪位。
    const layoutPayload = layout ? seatSnapshotPayload(layout) : null;

    // 写循环整体放进一个事务（与 routes/duty.js 的同名接口同款改法）：
    // 逐日 INSERT 各自提交时，中途失败会留下半截快照（前几天已落库、后几天没有），
    // 用户看到的是「补了 37 天」这种半吊子结果。整批要么全成、要么全不成。
    // 循环体全是同步调用（没有 await），可以安全地放进 better-sqlite3 的同步事务。
    let inserted = 0;
    const tx = db.transaction(() => {
      let cur = start;
      while (cur <= upper) {
        const isToday = cur === today;
        const exists = store.histFind('seat', cur, null);
        if (isToday && includeToday && layoutPayload) {
          // 今天：总是覆盖为当前临时表
          if (exists) store.histUpdateByDate('seat', cur, null, layoutPayload, 'real');
          else store.histInsert('seat', {
            weekStart: mondayOf(cur), snapDate: cur, mode: layoutPayload.mode,
            payload: { ...layoutPayload, aisleCols: [], groupsConfig: [] }, origin: 'real',
          });
          inserted++;
        } else if (!exists) {
          // 过去日期：缺失才补，沿用最近一天座位；没有更早快照则用当前座位
          const prev = store.histPrev('seat', cur, null);
          const payload = prev ? prev.payload : layoutPayload;
          if (payload) {
            store.histInsert('seat', {
              weekStart: mondayOf(cur), snapDate: cur, mode: payload.mode || 'single',
              payload: { ...payload, aisleCols: [], groupsConfig: [] }, origin: 'backfill',
            });
            inserted++;
          }
        }
        cur = shiftDateStr(cur, 1);
      }
    });
    tx();
    res.json({ message: `已补存 ${inserted} 天`, inserted });
  } catch (err) {
    // 业务校验失败带 status=400（businessRules 的 ValidationError），只有真异常才是 500。
    // 以前这里一律 500，与单格 PATCH 的 400 不一致 —— 「学生 id 不存在 / 空位里还有人」
    // 是用户填错了，报「服务器错误」会让老师和排查都以为后端崩了。
    return sendError(res, err, req);
  }
});

// 删除某一周的历史快照（该周下的全部天）
router.delete('/history/:weekStart', (req, res) => {
    const changes = store.histDeleteWeek('seat', req.params.weekStart, null);
  if (!changes) return res.status(404).json({ error: '该周快照不存在' });
  res.json({ message: '快照已删除' });
});

// 补录/生成一整周记录（周一起 7 天）：已存在的日期跳过，缺失的日期沿用最近一天的座位
// （没有更早快照时用当前座位表）。week_start 传任意日期都会先归一到该周周一。
router.post('/history/week', (req, res) => {
  try {
    const raw = (req.body && req.body.week_start) || '';
    // 用 isDateStr 而不是只看格式：'2026-02-30' 格式对但日期不存在，
    // mondayOf 会把它解析成 NaN，补录出一批 NaN-NaN-NaN 的幽灵记录。
    if (!isDateStr(raw)) return res.status(400).json({ error: '周起始日期格式不正确' });
    const weekStart = mondayOf(raw);
    const layout = store.getDoc('seat_layout');
    // 快照 payload 的字段表只有一份（services/seatSnapshot.js）：语义是「从布局复制一份」，
    // 读路径降级成空座位/空设置 —— 补录的是「快照」，不影响源数据，一条脏记录不会让整批 500。
    // types 必须带：补存/补录出的快照要参与座位指数累加，
    // 少了它走廊列会在回看时显示成空座位、结算时权重也会挪位。
    const layoutPayload = layout ? seatSnapshotPayload(layout) : null;

    let inserted = 0;
    // 整周 7 天要么全成、要么全不成：逐条 INSERT 各自提交时，中途某天失败会留下
    // 半截周快照，座位指数按天数累加就偏低（V9-K03-03，与 duty 侧同源的缺口）。
    // 事务体全是同步调用，安全放进 better-sqlite3 的同步事务。
    db.transaction(() => {
      for (let i = 0; i < 7; i++) {
        const date = shiftDateStr(weekStart, i);
        if (store.histFind('seat', date, null)) continue;
        const prev = store.histPrev('seat', date, null);
        const payload = prev ? prev.payload : layoutPayload;
        if (!payload) continue;
        store.histInsert('seat', {
          weekStart, snapDate: date, mode: payload.mode || 'single',
          payload: { ...payload, aisleCols: [], groupsConfig: [] }, origin: 'manual',
        });
        inserted++;
      }
    })();
    res.json({ message: inserted ? `已生成 ${inserted} 天记录` : '该周记录已完整，无需补录', inserted });
  } catch (err) {
    // 业务校验失败带 status=400（businessRules 的 ValidationError），只有真异常才是 500。
    // 以前这里一律 500，与单格 PATCH 的 400 不一致 —— 「学生 id 不存在 / 空位里还有人」
    // 是用户填错了，报「服务器错误」会让老师和排查都以为后端崩了。
    return sendError(res, err, req);
  }
});

module.exports = router;