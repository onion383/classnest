// =========================================================================
// _paths.cjs —— 测试代码的路径服务（唯一定位真源）
//
// 为什么有它：
//   之前 253 个测试文件各自写 `path.resolve(__dirname, '../..')`，写法有 6 种；
//   还有 101 个文件各抄一遍 `const read = (p) => fs.readFileSync(p, 'utf8')`。
//   测试文件一旦分目录（units/seat/…），所有 `'../..'` 都会静默错位一层。
//
// 怎么做到「位置无关」：
//   ROOT 不按层级推算，而是**从本文件所在目录向上找**「同时含
//   student-frontend 与 student-backend 的那一层」。所以本文件自己挪窝、
//   引用它的测试文件挪窝，ROOT 都不会变。
//
// 用法（参数一律是**相对项目根**的路径，因此不受调用方位置影响）：
//   const { ROOT, FE, BE, read, abs } = require('#testjs/paths')
//   const src = read('student-frontend/src/views/SeatView.vue')   // 读文本
//   const p   = abs('student-backend/routes/seat.js')             // 绝对路径
//   backendRequire(abs('student-backend/services/aiStore.js'))    // 交给 require
//
// 关于 `#testjs/paths`：根 package.json 里有
//   "imports": { "#testjs/paths": "./testjs/_paths.cjs" }
// 所以测试文件**在任何子目录**都用同一行 require，不会因为分目录而崩。
// 这是 Node 官方的包内别名，CJS 的 require() 直接可用。
//
// ⚠️ 不要再用 `path.join(__dirname, '../..')`：那正是本文件要消灭的写法。
// =========================================================================
const fs = require('node:fs')
const path = require('node:path')

function findRoot(start) {
  // 先把起点解析成真实路径：本文件可能被符号链接引入（或仓库本身在 symlink 下），
  // 不归一化的话同一份代码会算出两种 ROOT，`abs()` 拼出来的路径与磁盘上的不是同一个串，
  // 大小写也会跟着链接名走（Windows 上的 realpath 返回磁盘真实大小写）。
  let d = start
  try { d = fs.realpathSync(start) } catch (_) { /* 连自己所在目录都解析不了，就按传入值原样向上找 */ }
  const tried = []
  for (;;) {
    tried.push(d)
    if (fs.existsSync(path.join(d, 'student-frontend')) && fs.existsSync(path.join(d, 'student-backend'))) {
      return d
    }
    const up = path.dirname(d)
    if (up === d) {
      // 诊断信息是这条路径唯一的自救手段：把爬过的每一层都列出来，
      // 才能一眼看出是「在错误的盘/目录下跑」还是「目录名大小写不一致」（Linux/macOS 区分大小写，
      // `Student-Frontend` 不等于 `student-frontend`，两者在 Windows 上却可能是同一个目录）。
      throw new Error(
        '_paths.cjs：向上找不到项目根（需要同时含 student-frontend 与 student-backend 的目录）。\n'
        + '已检查（自下而上）：\n'
        + tried.map((p) => `  ${p}`).join('\n')
        + '\n提示：目录名区分大小写（Windows 除外），从符号链接进入时已按真实路径判定。',
      )
    }
    d = up
  }
}

const ROOT = findRoot(__dirname)
const FE = path.join(ROOT, 'student-frontend')
const FE_SRC = path.join(FE, 'src')
const BE = path.join(ROOT, 'student-backend')
const EL = path.join(ROOT, 'electron')
const TESTJS = path.join(ROOT, 'testjs')

/** 读源码文本。rel 是相对项目根的路径。 */
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** 拼绝对路径，参数相对项目根，可多段。取名 abs 而非 at：`at` 常被局部用作索引变量。 */
const abs = (...parts) => path.join(ROOT, ...parts)

/** 相对项目根的路径存在吗。 */
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))

module.exports = { ROOT, FE, FE_SRC, BE, EL, TESTJS, read, abs, exists }
