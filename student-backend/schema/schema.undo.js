// schema 拆分子文件：撤销历史（持久化 undo）+ 分组索引。
function migrateUndo(conn) {
  // ======================== 撤销历史（持久化 undo） ========================
  // 按资源 key 分组记录编辑动作，支持跨重启后继续撤销。
  // dir：1=可撤销（undo侧），0=已撤销（redo侧）。
  conn.exec(`
    CREATE TABLE IF NOT EXISTS undo_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL,
      type TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      dir INTEGER NOT NULL DEFAULT 1,
      ts TEXT NOT NULL DEFAULT '',
      -- 来源标记：空字符串=老师手动编辑产生；非空=AI 助手一次更改的批次标识，同一批次整批回退。
      origin TEXT NOT NULL DEFAULT '',
      -- 统一来源分类：manual（手改）/ ai_assistant（助手）/ mcp（外部工具）。
      -- 与 origin 正交：origin 保留批次语义（整批回退靠它），source 只用于面板筛选/展示，
      -- 不能只看 origin<>'' 分类——那会把 AI 助手和 MCP 混在一起。
      source TEXT NOT NULL DEFAULT 'manual'
    );
  `);
  // 优化：按资源分组查询/删最旧记录
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_undo_key ON undo_history (key, id);`);  // 优化：按 (dir, origin) 查询 —— AI 批次的整批回退/撤销列表都走这个条件
  //   （见 routes/undo/undo.records.js：`WHERE dir = 1 AND origin = ?`、
  //    `WHERE dir = 1 AND origin <> ''`）。
  //   原来的 idx_undo_key 是 (key, id)，**不覆盖**这两个条件 → 每次查批次都全表扫。
  //   undo_history 的写入不频繁（只在用户编辑/AI 改动时插），多这一个索引很划算。
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_undo_dir_origin ON undo_history (dir, origin);`);

  // ======================== 文件补偿待办 ========================
  // 带文件操作的撤销/重做（照片搬回收站）跨 async，补偿失败时只留一句 400 文案，
  // 进程一重启就再没人知道 → 磁盘与索引的不一致永久留着（V9-I-30）。
  // 一行 = 「还差哪一步才收敛」，启动时扫描重试，成功即删。
  // record_id 指向 undo_history.id（原记录仍在，本表只描述未完成的收尾）；
  // op + payload 是收敛动作本身，与执行器解耦，重启后不依赖任何内存状态。
  conn.exec(`
    CREATE TABLE IF NOT EXISTS undo_file_pending (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id INTEGER NOT NULL DEFAULT 0,
      type TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT '',
      op TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      -- pending=等下一次启动重试；dead=重试到顶，等界面提示人工处理
      state TEXT NOT NULL DEFAULT 'pending',
      ts TEXT NOT NULL DEFAULT ''
    );
  `);
  // 同一条记录的同一种补偿只排一条（入队用 ON CONFLICT 落在这条唯一索引上）：
  // 用户反复点撤销会反复失败，要收敛的仍是同一件事。
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_undo_file_pending_uniq ON undo_file_pending (record_id, op);`);
  // 启动扫描只按 state 取 pending，走这条索引免得全表扫。
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_undo_file_pending_state ON undo_file_pending (state, id);`);
}

module.exports = { migrateUndo };
