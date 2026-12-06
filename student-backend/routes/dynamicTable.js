const express = require('express');
const { sendError } = require('../utils/sendError');
const {
  queryAll, insertRow, deleteRow, deleteRows, moveRow,
  addColumn, deleteColumn, reorderRows, moveColumn, importRows, renameColumn,
  updateRowWithRename
} = require('../services/tableService');
const { clearTableColumnsCache } = require('./ai/ai.helpers');
const { takeUndoSpec, writeWithUndo } = require('../services/writeWithUndo');

function createDynamicTableRouter(tableName, options = {}) {
  const router = express.Router();
  const {
    minCount = 0,
    protectedColumns = [],
    fieldTypeOverrides = {},
    extraRoutes = null,
    // 列表过滤：返回 WHERE 片段（只放服务端常量，别拼用户输入）。给「同一张表在不同
    // 使用方需要不同子集」的场景用，比如学生表在学生管理只列正式学生、在候选源则全量。
    listWhere = null
  } = options;

  // GET / —— 传 ?limit=&offset= 时走分页（多回 total），不传则整表返回（行为不变）
  router.get('/', (req, res) => {
    const where = typeof listWhere === 'function' ? listWhere(req) || '' : '';
    const paging = req.query.limit != null ? { limit: req.query.limit, offset: req.query.offset } : null;
    let result;
    try {
      result = queryAll(tableName, where, paging);
    } catch (err) {
      return sendError(res, err, req);
    }
    if (fieldTypeOverrides && result.fields) {
      result.fields.forEach(f => {
        if (fieldTypeOverrides[f.name]) {
          f.type = fieldTypeOverrides[f.name];
        }
      });
    }
    // 不再设短时 HTTP 缓存：动态表响应在安全模式下是会话绑定的密文，
    // 浏览器缓存跨会话无法解密；明文模式下这点查询也不值得引入陈旧数据。
    res.json(result);
  });

  // POST /
  router.post('/', (req, res) => {
    try {
      // 撤销登记与写入同事务：spec 随请求体来，登记失败连插入一起回滚。
      const spec = takeUndoSpec(req.body);
      // AI 单条写入在写入前拿不到新行 id，随 _undoSpec 传的是「裸行数据」（没有 table/row 包装）。
      // 若原样落库，撤销记录 payload 缺 table → 用户点「回退」时才报「表无效」。
      // 同事务里用写入结果补 id、用 s.key 补 table，让 payload 落成执行器认识的格式。
      const result = writeWithUndo(spec, () => insertRow(tableName, req.body), (writeResult, hint, s) => {
        if (s.type !== 'row_insert') return hint
        // 兼容正常路径已传 {table,row} 的 spec（不重复包装）
        if (hint && hint.table && hint.row) return hint
        // 用真正落库的 req.body 构造 row，避免 hint 与写入内容不一致。
        // position 由服务端在插入时分配（tableService.insertRow 回传），req.body 里没有；
        // 撤销快照必须记下它，回放插回时才能落回原槽位（报告 §3.4）。
        return { table: tableName, row: { ...req.body, id: writeResult.id, position: writeResult.position } }
      });
      res.json({ ...result, message: '添加成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // PUT /:id
  router.put('/:id', (req, res) => {
    try {
      // 学生改名要顺手把「只存姓名」的关联一起改掉（值日/座位/成绩/请假/小组/班干部），
      // 否则值日指数会按旧名归集、新名字从 0 开始。事务边界与级联规则都在
      // tableService.updateRowWithRename 里，路由不再直接持有 db。
      // 撤销登记与这次写入（含改名级联）同事务，失败一起回滚。
      const spec = takeUndoSpec(req.body);
      const result = writeWithUndo(spec, () => ({
        renamed: updateRowWithRename(tableName, req.params.id, req.body),
      }));
      res.json({ ...result, message: '修改成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // DELETE /:id
  router.delete('/:id', (req, res) => {
    try {
      // 撤销登记与删除同事务；DELETE 的 spec 走 query 参数（body 常被忽略）。
      const spec = takeUndoSpec(req.body) || takeUndoSpec(req.query);
      const result = writeWithUndo(spec, () => {
        deleteRow(tableName, req.params.id, { minCount });
        return {};
      });
      res.json({ ...result, message: '删除成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /batch-delete —— 批量删除：一次请求删 N 条（原来是前端逐条 DELETE，来回 N 次）。
  // 整批在 tableService.deleteRows 的一个事务里，任一 id 失败整批回滚。
  // minCount 行数下限保护与单条 DELETE 同源（同一份 options），批量路径绕不过去。
  router.post('/batch-delete', (req, res) => {
    try {
      const spec = takeUndoSpec(req.body);
      const { ids } = req.body || {};
      const result = writeWithUndo(spec, () => deleteRows(tableName, ids, { minCount }));
      res.json({ ...result, message: '删除成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /move-row
  router.post('/move-row', (req, res) => {
    try {
      moveRow(tableName, req.body.id, req.body.direction);
      res.json({ message: '移动成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /add-column
  router.post('/add-column', (req, res) => {
    try {
      const { columnName, dataType, after } = req.body;
      addColumn(tableName, columnName, dataType, after);
      clearTableColumnsCache(tableName);
      res.json({ message: `字段 ${columnName} 添加成功` });
    } catch (err) {
      if (err.message.includes('duplicate column name')) {
        return res.status(400).json({ error: '该字段已存在' });
      }
      sendError(res, err, req);
    }
  });

  // DELETE /columns/:columnName
  router.delete('/columns/:columnName', (req, res) => {
    try {
      deleteColumn(tableName, req.params.columnName, { protectedColumns });
      clearTableColumnsCache(tableName);
      res.json({ message: `字段 ${req.params.columnName} 已删除` });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /reorder
  router.post('/reorder', (req, res) => {
    try {
      reorderRows(tableName, req.body.ids);
      res.json({ message: '顺序更新成功' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /move-column
  router.post('/move-column', (req, res) => {
    try {
      const { columnName, targetColumnName, position } = req.body;
      moveColumn(tableName, columnName, targetColumnName, position);
      res.json({ message: '列顺序已更新' });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /import
  router.post('/import', (req, res) => {
    try {
      const { fields, rows } = req.body;
      // 撤销与导入同事务（V10-K03-01）：useTableCRUD 通用导入会带 _undoSpec，
      // payload 由后端用 importRows 返回的 created 生成，跳过前端第二次 POST。
      const spec = takeUndoSpec(req.body);
      const result = writeWithUndo(
        spec,
        () => importRows(tableName, fields, rows),
        (writeResult) => ({ table: tableName, rows: writeResult.created })
      );
      res.json({ message: `成功导入 ${result.count} 条记录`, created: result.created, undoId: result.undoId });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // POST /rename-column
  router.post('/rename-column', (req, res) => {
    try {
      const { oldName, newName } = req.body;
      renameColumn(tableName, oldName, newName, { protectedColumns });
      clearTableColumnsCache(tableName);
      res.json({ message: `列名已从"${oldName}"改为"${newName}"` });
    } catch (err) {
      sendError(res, err, req);
    }
  });

  // 挂载额外路由（如上传收据等）
  if (extraRoutes) {
    extraRoutes(router);
  }

  return router;
}

module.exports = { createDynamicTableRouter };
