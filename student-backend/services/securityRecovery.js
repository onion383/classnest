// =========================================================================
// securityRecovery.js —— 启动时的安全等级切换自愈
//
// 强杀发生在 prepare 之后、markDone 之前：磁盘上有意图快照、没有完成标记。
// 此时状态是半截的，必须由启动自愈整笔回滚（用户用老凭证登录）。
//
// 判定只认两个标记的组合，不猜库状态：
//   没有意图          → 没有在途切换，什么都不做。
//   有意图 + 有完成   → 切换已提交，只清理遗留的备份文件（标记保留到下次 begin 覆盖）。
//   有意图 + 无完成   → 切换未完成，整笔回滚。
//
// 挂在 app.js 的启动序列里（listen 后、首屏空窗），与 tmpSweep / undo.recovery 同节奏。
// 全程静默：失败只记日志，绝不影响启动。
// =========================================================================

const fs = require('fs');
const txn = require('./securityTransition');
const { rollback } = require('./securityRollback');

function sweep() {
  if (!txn.hasIntent()) return { action: 'none' };
  if (txn.isDone()) {
    // 切换已完成：只需清理备份文件，避免数据目录里长期躺着整库副本。
    let cleaned = 0;
    try {
      const intent = txn.load() || { classes: [] };
      for (const cls of intent.classes || []) {
        const p = cls.backupPath || txn.backupPathFor(cls.slug);
        if (fs.existsSync(p)) { fs.rmSync(p, { force: true }); cleaned++; }
      }
    } catch (err) {
      console.error('[security-transition] 清理已完成切换的备份失败：', err.message);
    }
    return { action: 'cleanup', cleaned };
  }
  // 有意图、无完成标记 = 在途切换被中断 → 整笔回滚。
  const result = rollback(null);
  if (!result.rolledBack) {
    console.error('[security-transition] 启动自愈回滚未完成，下次启动会重试：', result.errors.join('; '));
  }
  return { action: 'rollback', ...result };
}

module.exports = { sweep };
