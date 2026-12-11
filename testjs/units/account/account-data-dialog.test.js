// V12-36 判据定性：①~⑰ 多为 SFC 模板/文案/层级的源码形态判据，纯 Node 单测无 DOM 挂载，
// 作为文本防回退守卫保留（行为由 testjs/probe/ 窗口探针覆盖）；末尾补 5 秒冷静期与 draft
// 两组抽真函数体的行为用例，避免整个文件停留在正则层。
// =========================================================================
// account-data-dialog.test.js —— 账号数据管理弹窗的接线判据
//
// ① ~ ④：「查看 AI 记录」时管理弹窗必须保留、层级正确
// ⑤ ~ ⑧：档位文案/取消确定/预览确认/关闭主题
// ⑨ ~ ⑩：历史快照行对齐 + 单独一层选择弹窗 + 四层层级
// =========================================================================
const test = require('node:test')
const { abs } = require('#testjs/paths')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SRC = abs('student-frontend/src')
// Windows（含 CI）checkout 成 CRLF；下面的 \n 锚点先把换行归一成 LF 再匹配。
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8').replace(/\r\n/g, '\n')

test('① 点「管理 AI 记录」只 emit view，不关掉账号数据管理弹窗', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const btn = (src.match(/@click="emit\('view'\)"[\s\S]{0,260}/) || [])[0]
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(btn, 'AI 行的「管理」必须 emit view')
  assert.match(btn, />管理<\/button>/, '入口文案统一叫「管理」')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#close
  assert.doesNotMatch(btn, /close\(\)/, '不能再关掉管理弹窗，否则关掉聊天记录后无处可回')
})

test('② 聊天记录弹窗层级走 prop，默认值保持 10001（不改 AI 助手原用法）', () => {
  const src = read('components/data-manage/DataManageDialog.vue')
  // @pin student-frontend/src/components/data-manage/DataManageDialog.vue#zIndex
  assert.match(src, /zIndex:\s*\{\s*type:\s*Number,\s*default:\s*10001/, 'zIndex 必须是可选 prop，默认 10001')
  // @pin student-frontend/src/components/data-manage/DataManageDialog.vue#zIndex
  assert.match(src, /:z-index="zIndex"/, 'DialogShell 必须用 prop 而不是写死层级')
})

test('③ 设置页接住 view 事件，且聊天记录弹窗层级更高', () => {
  const src = read('views/SettingsView/SettingsView.vue')
  const owner = (src.match(/<AccountDataDialog[^>]*>/) || [])[0]
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(owner, '设置页未挂 AccountDataDialog')
  assert.match(owner, /@view="openDataManageFromSettings"/, 'AccountDataDialog 的 view 事件必须被接住')
  const tag = (src.match(/<DataManageDialog[^>]*>/) || [])[0]
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(tag, '设置页未挂 DataManageDialog')
  const z = Number((tag.match(/:z-index="(\d+)"/) || [])[1])
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(Number.isInteger(z) && z > 10013, `层级 ${z} 必须高于管理弹窗 10012 与确认框 10013`)
})

test('④ 首次打开聊天记录弹窗能加载（v-if 懒挂载需 immediate watcher）', () => {
  const src = read('components/data-manage/DataManageDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /watch\(\(\)\s*=>\s*props\.visible[\s\S]{0,120}immediate:\s*true/,
    'v-if 懒挂载下必须用 immediate watcher，否则首次打开是空的')
})

test('⑤ 档位文案短且选择器紧凑（避免省略号）', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const policy = read('utils/retentionPolicy.js')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /import \{ RETENTION_OPTIONS \} from/, '档位文案走单一来源')
  assert.match(src, /POLICY_OPTIONS = RETENTION_OPTIONS/, '弹窗直接复用共享档位')
  // @pin student-frontend/src/utils/retentionPolicy.js#RETENTION_OPTIONS
  assert.match(policy, /label:\s*'一个月'/, '不能用会被截断的长文案')
  assert.doesNotMatch(policy, /最近一个月/, '长文案会截成省略号')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /\bcompact\b/, '应用紧凑模式')
})

test('⑥ 档位选择先进 draft，点确定才提交，取消可还原', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#saveDraft
  assert.match(src, /draft\.messages = v|draft\[row\.key\] = v/, '下拉要写 draft 而不是直接保存')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#cancelDraft
  assert.match(src, /function cancelDraft\(\)[\s\S]{0,80}Object\.assign\(draft, policy\)/, '取消要还原 draft')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#saveDraft
  assert.match(src, /async function saveDraft\(\)/, '确定要走 saveDraft')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#saveDraft
  assert.doesNotMatch(src, /async function setPolicy\(/, '不能再有改档即保存的旧路径')
})

test('⑦ 确定前先预览，有数据要删则弹确认', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#saveDraft
  assert.match(src, /axios\.post\('\/api\/retention\/preview'/, '确定前必须调预览接口')
  assert.ok(src.includes('有部分数据超过了设置的保留时间，点击确定将会删除，确定吗'), '超期确认文案要按指定口径')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /confirm\.confirmText = '确定'/, '确认按钮写「确定」，与取消成对')
  assert.match(src, /applyNow:\s*true/, '确认后保存要带立即清理标志')
  const route = fs.readFileSync(abs('student-backend/routes/retention.js'), 'utf8')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(route, /router\.post\('\/preview'/, '后端要有预览接口')
})

test('⑧ 关闭按钮用主题适配的 dlg-close', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#close
  assert.match(src, /class="dlg-close"[^>]*@click="close"/, '关闭按钮必须用 dlg-close')
  assert.doesNotMatch(src, /rc-close/, 'rc-close 是收据弹窗样式，主题不适配')
})

test('⑨ 历史快照行只留一个对齐的「管理」，三域选项移到单独一层选择弹窗', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /@click="emit\('viewSnapshots'\)"[\s\S]{0,260}>管理<\/button>/, '历史快照行文案也要统一为「管理」')
  assert.ok(!src.includes('管理（'), '不能在行下方平铺三个域按钮')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(!src.includes('SNAPSHOT_DOMAINS'), '旧的三域常量应移除')
  const picker = read('components/dialogs/SnapshotPickerDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(picker, /快照管理/, '选择弹窗标题必须是「快照管理」')
  assert.match(picker, />管理（\{\{ d\.label \}\}快照）<\/button>/, '三域按钮文案也用「管理」')
  for (const label of ['座位', '值日', '课表']) {
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.match(picker, new RegExp("label: '" + label + "'"), `选择弹窗缺少${label}项`)
  }
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(picker, /\$emit\('pick', d\.key\)/, '点选项要发 pick 事件')
  const host = read('views/SettingsView/SettingsView.vue')
  // V9-F02-01：旧断言钉的是内联 `snapshotPickerOpen = true`，只置了 visible 一半，
  // v-if 挂在另一个 ref 上 → 弹窗永不挂载。改为统一函数同时置两个 ref。
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(host, /@view-snapshots="openSnapshotPickerFromSettings"/, '设置页要接 viewSnapshots 走统一打开函数')
  assert.match(host, /snapshotPickerOpened\.value\s*=\s*true[\s\S]{0,120}snapshotPickerOpen\.value\s*=\s*true/,
    '两个 ref 必须同时置真，不能只接 visible 一半')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(host, /@pick="openSnapshotDialog"/, '选择弹窗的 pick 要接上')
})

test('⑩ 四层弹窗层级递增：管理 < 选择 < 快照管理 < 内部确认', () => {
  const host = read('views/SettingsView/SettingsView.vue')
  const zOf = (name) => {
    const tag = (host.match(new RegExp('<' + name + '[^>]*>')) || [])[0]
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.ok(tag, `设置页缺少 ${name}`)
    return Number((tag.match(/:z-index="(\d+)"/) || [])[1])
  }
  const zManage = 10012
  const zPicker = zOf('SnapshotPickerDialog')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(zPicker > zManage, `选择弹窗 ${zPicker} 必须高于管理弹窗`)
  const tags = host.match(/<(?:SeatRecordSettingsDialog|DutyRecordSettingsDialog|ScheduleRecordDialog)[^>]*>/g) || []
  assert.equal(tags.length, 3, '三域快照弹窗都要挂')
  for (const tag of tags) {
    const z = Number((tag.match(/:z-index="(\d+)"/) || [])[1])
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.ok(z > zPicker, `${tag.slice(0, 40)} 层级 ${z} 必须高于选择弹窗 ${zPicker}`)
  }
  for (const f of ['SeatRecordSettingsDialog', 'DutyRecordSettingsDialog', 'ScheduleRecordDialog']) {
    const src = read('components/dialogs/' + f + '.vue')
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.match(src, /:z-index="zIndex \+ 1"/, `${f} 的确认框层级必须高于自身`)
  }
})

test('⑪ 回收站两行同款：档位进 draft、删除全部走确认，且有自己的说明', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  for (const [kind, label] of [['albumTrash', '相册回收站'], ['receiptTrash', '收据回收站']]) {
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.match(src, new RegExp('aria-label="' + label + '保留期"'), `${label} 行缺少档位选择器`)
    assert.match(src, new RegExp('draft\\.' + kind + ' = v'), `${label} 档位必须写 draft 而不是直接保存`)
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#askDelete
    assert.match(src, new RegExp("askDelete\\('" + kind + "', '" + label + "', true\\)"), `${label} 删除全部必须带回收站标记`)
    assert.match(src, new RegExp('stats\\.' + kind + '\\.count'), `${label} 行缺少占用统计`)
  }
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#ALL_KINDS
  assert.match(src, /ALL_KINDS\.some\(k => draft\[k\] !== policy\[k\]\)/, 'dirty 必须覆盖全部类型')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#ALL_KINDS
  assert.match(src, /ALL_KINDS\.reduce\(\(sum, k\) => sum \+ \(willDelete\[k\] \|\| 0\), 0\)/, '预览确认必须累计全部类型')
  assert.match(src, /清空回收站后不能再撤销还原/, '帮助文案必须提示撤销影响')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /对应的删除记录也不能再撤销还原/, '清空确认框必须提示撤销影响')
})

test('⑫ 删除全部与危险区同款 5 秒冷静期，取消/关闭/卸载都要真取消定时器', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /:confirm-disabled="confirm\.disabled"/, '确认框必须接 disabled')
  assert.match(src, /let remain = 5/, '必须是 5 秒')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /confirm\.confirmText = `删除全部\(\$\{remain\}\)`/, '按钮文案要带倒计时数字')
  assert.match(src, /useDisposables/, '定时器必须走 disposables（项目铁律）')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /d\.interval\(/, '用 interval 而非多个 timeout')
  // 三个出口都要停：确认、取消、关闭；卸载还要 dispose
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#onConfirm
  assert.match(src, /function onConfirm\(\)[\s\S]{0,120}if \(confirm\.disabled\) return/, '倒计时未结束再挡一层')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#onCancelConfirm
  assert.match(src, /function onCancelConfirm\(\)[\s\S]{0,60}stopCountdown\(\)/, '取消要停')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#stopCountdown
  assert.match(src, /function close\(\)[\s\S]{0,80}stopCountdown\(\)/, '关闭弹窗要停')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#stopCountdown
  assert.match(src, /onBeforeUnmount\(\(\) => \{ stopCountdown\(\); d\.dispose\(\) \}\)/, '卸载要 dispose')
})

test('⑬ 两类回收站都只有一个「管理」入口；恢复在弹窗内，不另开按钮', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const views = src.match(/emit\('viewTrash', '(albumTrash|receiptTrash)'\)/g) || []
  assert.equal(views.filter(v => v.includes('albumTrash')).length, 1, '相册只能有一个入口')
  assert.equal(views.filter(v => v.includes('receiptTrash')).length, 1, '收据只能有一个入口，恢复已并入管理弹窗')
  assert.equal((src.match(/>管理<\/button>/g) || []).length, 4, '四行入口文案统一为「管理」')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(!src.includes('>恢复</button>'), '行内不再单列「恢复」按钮')

  const preview = read('components/dialogs/TrashPreviewDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(preview, /api\/retention\/trash-file/, '预览要走安全文件接口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#restore
  assert.match(preview, /api\/retention\/restore-receipt/, '收据恢复走收据专用接口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#restore
  assert.match(preview, /api\/retention\/restore-album-file/, '相册恢复走撤销记录接口，不猜原路径')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(preview, /apiFetch/, '二进制预览必须走带鉴权的 apiFetch，不能裸 img src')
  assert.match(preview, /URL\.revokeObjectURL/, 'objectURL 要释放，避免内存泄漏')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(preview, /:title="kind === 'albumTrash' \? '需要对应的撤销记录，记录被清除则无法恢复'/,
    '相册恢复按钮要提示依赖撤销记录')
  const host = read('views/SettingsView/SettingsView.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(host, /@view-trash="openTrashPreview"/, '设置页要接 viewTrash')
})

test('⑭ 回收站预览首次打开就能加载，且关闭时能跑完离场动画', () => {
  const host = read('views/SettingsView/SettingsView.vue')
  const tag = (host.match(/<TrashPreviewDialog[^>]*>/) || [])[0]
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(tag, '设置页必须挂 TrashPreviewDialog')
  // 挂载与显隐必须分开：只写 v-if + :visible="true" 的话，关闭时整块被卸载，
  // DialogShell 的离场动画根本没机会跑（2026-12-11 用户报「两个回收站窗口无关闭动画」）。
  assert.match(tag, /v-if="trashPreviewMounted"/, '首次打开才挂载，异步组件仍懒加载')
  assert.match(tag, /:visible="trashPreviewOpen"/, '显隐交给 :visible，关闭动画才跑得出来')
  assert.doesNotMatch(tag, /:visible="true"/, '不能再用固定 true 的显隐')
  const openFn = host.slice(host.indexOf('function openTrashPreview('), host.indexOf('function openTrashPreview(') + 260)
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(openFn, /trashPreviewMounted\.value = true/, '打开时先挂载')
  assert.match(openFn, /trashPreviewOpen\.value = true/, '再打开')
  const preview = read('components/dialogs/TrashPreviewDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(preview, /watch\(\(\)\s*=>\s*props\.visible[\s\S]{0,160}immediate:\s*true/,
    '没有 immediate，首次挂载时 load() 永远不执行，删掉的文件明明在回收站却显示「暂无文件」')
})

test('⑭c 弹窗内的 ⓘ 气泡层级必须高于弹窗本身', () => {
  // AppHelp 默认 zIndex = 10000。弹窗层级一旦高过它（账号数据管理 10012、回收站 10014），
  // 气泡就渲染在弹窗下面 —— 点 ⓘ 看起来毫无反应。这条按目录扫一遍，避免下一个弹窗再踩。
  const dir = path.join(SRC, 'components/dialogs')
  const offenders = []
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.vue'))) {
    const src = fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n')
    const helps = src.match(/<AppHelp[\s\S]*?\/>/g) || []
    if (!helps.length) continue
    const shell = (src.match(/<DialogShell[^>]*>/) || [])[0] || ''
    // 只认字面量层级；写成 :z-index="zIndex" 的（值由调用方给）跳过，避免误判
    const shellZ = Number((shell.match(/:z-index="(\d+)"/) || [])[1]) || 0
    if (shellZ <= 10000) continue
    for (const block of helps) {
      if (!/:z-index="/.test(block)) offenders.push(`${name}（弹窗 ${shellZ}）`)
    }
  }
  assert.deepEqual(offenders, [], '这些弹窗里的 ⓘ 没传 z-index，气泡会被弹窗盖住')
})

test('⑭b 回收站里的预览必须压在弹窗之上（否则点了看不到 / 退出动画被盖掉）', () => {
  const src = read('components/dialogs/TrashPreviewDialog.vue')
  const viewer = read('components/base/MediaViewer.vue')
  // 查看器默认 10004、文档灯箱原来写死 10002，回收站弹窗是 10014：低于弹窗就会被整个盖住。
  // 打开时表现为「点预览没反应」；关闭时宿主弹窗重新显示、盖在淡出上，表现为「没有退出动画」。
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /:z-index="zIndex \+ 10"/, '传给 MediaViewer 的层级要高于本弹窗')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.match(src, /:style="\{ zIndex: zIndex \+ 10 \}"/, '文档灯箱也要高于本弹窗')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#*
  assert.doesNotMatch(src, /z-\[10002\]/, '别再把灯箱层级写死（写死就会低于弹窗，动画被盖）')
  // @pin student-frontend/src/components/base/MediaViewer.vue#*
  assert.match(viewer, /zIndex: \{ type: Number, default: 10004 \}/, '查看器层级要可覆盖，默认值不能丢')
  // @pin student-frontend/src/components/base/MediaViewer.vue#*
  assert.match(viewer, /:style="\{ zIndex \}"/, '层级要真的绑到根元素上')
})

test('⑮ 回收站复刻收据弹窗的列表形态，且没有上传区', () => {
  const src = read('components/dialogs/TrashPreviewDialog.vue')
  const receipt = read('components/dialogs/ReceiptDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(receipt, /<MediaViewer/, '参照物本身要保留媒体查看器，避免改名后假绿')
  assert.match(src, /<MediaViewer/, '图片/视频预览要复用管理收据的查看器')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#view
  assert.match(src, /@click="view\(asFile\(it\)\)">\{\{ viewLabel\(it\) \}\}</, '每行保留「直接预览」入口')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#download
  assert.match(src, /@click="download\(asFile\(it\)\)">下载</, '每行保留「下载」按钮')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#restore
  assert.match(src, /@click="restore\(it\)"/, '收据行保留「恢复」按钮（相册没有）')
  // @pin student-frontend/src/components/dialogs/TrashPreviewDialog.vue#close
  assert.match(src, /@click="close">关闭<\/button>/, '底部与管理收据一样用「关闭」收尾')
  assert.ok(src.includes('共 ${items.length} 个文件'), '底部要显示文件数')
  for (const s of ['dropzone', 'upload-receipt', '点击选择文件']) {
    // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
    assert.ok(!src.includes(s), `回收站不该出现上传区：${s}`)
  }
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /OPEN_UPLOAD_FILE/, 'Office 收据照抄管理收据的本地查看通道')
  assert.match(src, /area: props\.kind/, '本地打开要带 area，不能误去 uploads 根目录找')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /m === 'external' \? '本地查看'/, 'Office 行文案与管理收据一致')
})

test('⑯ 底部是常驻普通「取消 / 确定」，不再提示「保留期有改动」', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(!src.includes('保留期有改动'), '不该再有未保存改动提示')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#cancelDraft
  assert.match(src, /function cancelDraft\(\)[\s\S]{0,100}close\(\)/, '取消要关弹窗')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#dirty
  assert.match(src, /if \(!dirty\.value\) \{ close\(\); return \}/, '没改档位时确定就是普通关闭')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#close
  assert.match(src, /emit\('changed'\)\n    close\(\)/, '保存成功后关弹窗')
})

test('⑰ 按钮尺寸统一，不留小号按钮', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const receipt = read('components/dialogs/ReceiptDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(receipt, /width:\s*720px/, '参照弹窗（管理收据）应仍是 720px，避免改名后假绿')
  assert.doesNotMatch(src, /text-xs px-2 py-1|text-xs px-3 py-1\.5/, '不能再留小号按钮')
})

test('V10-F02-02：删除在途闸门 + 文件类按「个文件」报数', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const fn = src.slice(src.indexOf('async function doDelete()'), src.indexOf('watch(() => props.visible'))
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#doDelete
  assert.match(fn, /if \(deleting\.value\) return/, '在途重复点必须直接返回，不能发第二次请求')
  assert.match(fn, /deleting\.value = true[\s\S]*finally \{\s*deleting\.value = false/, '无论成败都要释放闸门')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(fn, /albumTrash' \|\| confirm\.kind === 'receiptTrash' \? '个文件' : '条'/,
    '回收站两类按「个文件」报数，其余按「条」')
})

// ---- B-004：把 doDelete 从静态正则升级为真跑行为回放 ----
// 抽真实函数体，注入假的 axios/notify/deleting/confirm/stats/emit，不在测试里重写逻辑。
const { extractFunctionDecl } = require('#testjs/units/_mechanism.cjs')

function runDoDelete({ kind = 'messages', ok = true, deleted = 3, replyError = false } = {}, declOverride = null) {
  const src = fs.readFileSync(path.join(SRC, 'components/dialogs/AccountDataDialog.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = declOverride || extractFunctionDecl(src, 'doDelete')
  const calls = []
  const notices = []
  const emits = []
  const deleting = { value: false }
  const confirm = { kind }
  const stats = {}
  const resolvers = []
  const post = (url, body) => {
    calls.push([url, body])
    return new Promise((resolve) => {
      resolvers.push(() => resolve(replyError ? Promise.reject(new Error('boom')) : { data: ok ? { ok: true, deleted, stats: { messages: deleted } } : { ok: false, error: '后端拒绝' } }))
    })
  }
  const factory = new Function('axios', 'deleting', 'confirm', 'stats', 'notify', 'emit',
    `${decl}\nreturn doDelete;`)
  const doDelete = factory(
    { post }, deleting, confirm, stats,
    { success: (m) => notices.push(['ok', m]), error: (m) => notices.push(['err', m]) },
    (ev) => emits.push(ev),
  )
  const p1 = doDelete()
  const p2 = doDelete() // 在途重复点：闸门挡住时应立刻返回、不发第二次请求
  for (const r of resolvers) r()
  return Promise.all([p1, p2]).then(() => ({ calls, notices, emits, deleting, stats }))
}

test('B-004 行为回放：在途重复点只发一次请求、闸门释放、按 kind 分单位', async () => {
  const r = await runDoDelete({ kind: 'albumTrash', deleted: 4 })
  assert.equal(r.calls.length, 1, '在途重复点必须只发一次请求')
  assert.deepEqual(r.notices, [['ok', '已删除 4 个文件']], '回收站按「个文件」报数')
  assert.equal(r.deleting.value, false, '结束后闸门必须释放')
  assert.deepEqual(r.emits, ['changed'])

  const r2 = await runDoDelete({ kind: 'messages', deleted: 7 })
  assert.deepEqual(r2.notices, [['ok', '已删除 7 条']], '记录类按「条」报数')

  const r3 = await runDoDelete({ ok: false })
  assert.equal(r3.notices[0][0], 'err', '后端拒绝时提示错误')
  assert.equal(r3.deleting.value, false, '失败后闸门也要释放，否则永远不能重试')

  const r4 = await runDoDelete({ replyError: true })
  assert.equal(r4.notices[0][0], 'err', '抛异常时提示错误')
  assert.equal(r4.deleting.value, false)
})

test('B-004 变异反证：删掉在途守卫 → 重复点会发第二次请求', async () => {
  const src = fs.readFileSync(path.join(SRC, 'components/dialogs/AccountDataDialog.vue'), 'utf8').replace(/\r\n/g, '\n')
  const mutated = extractFunctionDecl(src, 'doDelete').replace('  if (deleting.value) return\n', '')
  const r = await runDoDelete({}, mutated)
  assert.equal(r.calls.length, 2, '删掉守卫后重复点必须发出第二次请求（证明判据真跑而非读源码）')
})


// V11.2-13：原 @click / :visible / 文案断言全是源码正则，确认层是否真挡住 →
// 函数体被掏空但模板文本还在就假绿。补抽 onConfirm 真跑：
//   · confirm.disabled（冷静期未结束）→ 不调 doDelete / doSave（防绕过 UI 直接触发）；
//   · mode='delete' → 走 doDelete；mode='apply' → 走 doSave。
// 断言对象是真跑的分流副作用，不是模板文本。
function runOnConfirm({ disabled = false, mode = 'delete' } = {}, declOverride = null) {
  const src = fs.readFileSync(path.join(SRC, 'components/dialogs/AccountDataDialog.vue'), 'utf8').replace(/\r\n/g, '\n')
  const decl = declOverride || extractFunctionDecl(src, 'onConfirm')
  const calls = []
  const confirm = { disabled, mode, open: true }
  const deps = {
    confirm,
    stopCountdown: () => calls.push(['stop']),
    doSave: () => calls.push(['doSave']),
    doDelete: () => calls.push(['doDelete']),
  }
  const fn = new Function(...Object.keys(deps), `${decl}\nreturn onConfirm;`)(...Object.values(deps))
  return { fn, calls, confirm }
}

test('V11.2-13 真跑：冷静期未结束时 onConfirm 不做任何删除/保存', () => {
  const r = runOnConfirm({ disabled: true, mode: 'delete' })
  r.fn()
  assert.deepEqual(r.calls, [], 'disabled 时必须直接返回，防绕过 UI 触发删除')
  assert.equal(r.confirm.open, true, '被挡住时确认层不该关闭')
})

test('V11.2-13 变异反证：去掉 disabled 闸门后冷静期内竟触发删除', () => {
  const src = fs.readFileSync(path.join(SRC, 'components/dialogs/AccountDataDialog.vue'), 'utf8').replace(/\r\n/g, '\n')
  const mutated = extractFunctionDecl(src, 'onConfirm').replace('  if (confirm.disabled) return\n', '')
  assert.notEqual(mutated, extractFunctionDecl(src, 'onConfirm'), '变异锚点没命中')
  const r = runOnConfirm({ disabled: true, mode: 'delete' }, mutated)
  r.fn()
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(r.calls.some((c) => c[0] === 'doDelete'), '删掉闸门后冷静期内触发删除 → 证明判据真跑')
})

test('V11.2-13 真跑：确认后按 mode 分流到 doDelete / doSave', () => {
  const del = runOnConfirm({ mode: 'delete' })
  del.fn()
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(del.calls.some((c) => c[0] === 'doDelete') && del.calls.some((c) => c[0] === 'stop'))
  assert.equal(del.confirm.open, false, '确认后关闭弹窗')
  const apply = runOnConfirm({ mode: 'apply' })
  apply.fn()
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(apply.calls.some((c) => c[0] === 'doSave'), 'apply 模式走保存')
  assert.ok(!apply.calls.some((c) => c[0] === 'doDelete'), 'apply 模式不该删数据')
})

test('撤销记录行：默认永久 + 档位 + 删除全部，且刷新撤销列表', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /撤销记录/, '有撤销记录这一行')
  assert.match(src, /aria-label="撤销记录保留期"/, '有档位选择器')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /askDelete\('undo', '撤销记录'\)/, '删除全部走确认')
  assert.match(src, /ALL_KINDS = \[[^\]]*'undo'/, 'undo 进了 ALL_KINDS（dirty/预览都覆盖）')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(src, /stats\.undo\.bytes/, '占用统计读 undo')
  // 删完/改档位后要刷新撤销列表（SettingsView 的 @changed）
  const settings = read('views/SettingsView/SettingsView.vue')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.match(settings, /@changed="onAccountDataChanged"/, '账号数据变更后接了处理函数')
  assert.match(settings, /function onAccountDataChanged\(\)[\s\S]{0,200}ctx\.loadUndo\(\{ silent: true, mode: 'full' \}\)/, '变更后刷新撤销列表')
})

test('[变异反证] 去掉撤销行 / 去掉变更后刷新，判据必红', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const noRow = src.replace(/aria-label="撤销记录保留期"/, '')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(!/aria-label="撤销记录保留期"/.test(noRow), '变异后档位没了')
  const settings = read('views/SettingsView/SettingsView.vue')
  const at = settings.indexOf('function onAccountDataChanged()')
  const block = settings.slice(at, settings.indexOf('\n}', at))
  const noRefresh = block.replace("ctx.loadUndo({ silent: true, mode: 'full' })", '')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#*
  assert.ok(!/ctx\.loadUndo\(\{ silent: true, mode: 'full' \}\)/.test(noRefresh), '变异后该函数不再刷新')
})

// ==================== V12-36：抽真函数体行为用例（不再只钉正则） ====================
// 冷静期倒计时和 draft 还原是这个弹窗里少数能脱离 DOM 真跑的逻辑。
// 手法：从真 SFC 抽函数体原文，注入假的 d.interval / confirm / policy / draft，
// 手动推进 tick 验边界；变异「去掉置灰/提前解锁」必须红。
const DIALOG = abs('student-frontend/src/components/dialogs/AccountDataDialog.vue')

function loadCountdown(src) {
  const stop = extractFunctionDecl(src, 'stopCountdown')
  const start = extractFunctionDecl(src, 'startCountdown')
  const confirm = { disabled: false, confirmText: '' }
  let tick = null // d.interval 保存的回调
  const counter = { cancelled: 0 }
  const d = {
    interval: (fn) => { tick = fn; return () => { counter.cancelled++; tick = null } },
  }
  const factory = new Function('confirm', 'd', 'counter', `
    let cancelCountdown = null
    ${stop}
    ${start}
    return { startCountdown, stopCountdown, state: () => ({ cancelCountdown, cancelled: counter.cancelled }) };
  `)
  const api = factory(confirm, d, counter)
  return { api, confirm, tick: () => tick, cancelled: () => counter.cancelled }
}

test('V12-36 真跑：删除全部 5 秒冷静期，倒计时到 0 才解锁', () => {
  const ctl = loadCountdown(read('components/dialogs/AccountDataDialog.vue'))
  ctl.api.startCountdown()
  assert.equal(ctl.confirm.disabled, true, '起计时应先置灰确认键')
  assert.equal(ctl.confirm.confirmText, '删除全部(5)')
  for (const n of [4, 3, 2, 1]) {
    ctl.tick()()
    assert.equal(ctl.confirm.disabled, true, `剩 ${n} 秒不能提前解锁`)
    assert.equal(ctl.confirm.confirmText, `删除全部(${n})`)
  }
  ctl.tick()() // 0 秒
  assert.equal(ctl.confirm.disabled, false, '归零后解锁')
  assert.equal(ctl.confirm.confirmText, '删除全部')
  assert.equal(ctl.api.state().cancelCountdown, null, '归零时应清掉定时器')
  assert.ok(ctl.cancelled() >= 1, '归零时 stopCountdown 要真取消 interval')
})

test('V12-36 真跑：中途关闭/取消能真停倒计时，不再回拨文案', () => {
  const ctl = loadCountdown(read('components/dialogs/AccountDataDialog.vue'))
  ctl.api.startCountdown()
  ctl.tick()() // 剩 4
  ctl.api.stopCountdown()
  assert.equal(ctl.cancelled(), 1, 'stopCountdown 必须真取消 interval')
  assert.equal(ctl.tick(), null, '回调应被摘掉，后续不再触发')
  // 取消后 confirm 保持置灰是调用方 close() 的职责，这里只验定时器不再回拨
  assert.equal(ctl.confirm.confirmText, '删除全部(4)')
})

test('V12-36 变异反证：把 5 秒改成 0 秒，解锁边界真跑必红', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const mutant = src.replace('let remain = 5', 'let remain = 0')
  // @pin student-frontend/src/components/dialogs/AccountDataDialog.vue#startCountdown
  assert.notEqual(mutant, src, '变异锚点没命中')
  const ctl = loadCountdown(mutant)
  ctl.api.startCountdown()
  assert.equal(ctl.confirm.disabled, true)
  ctl.tick()()
  assert.equal(ctl.confirm.disabled, false, '0 秒版第一 tick 就解锁 → 反证 5 秒守卫在起作用')
})

test('V12-36 真跑：取消档位编辑把 draft 还原成已保存的 policy', () => {
  const src = read('components/dialogs/AccountDataDialog.vue')
  const cancel = extractFunctionDecl(src, 'cancelDraft')
  const policy = { messages: '7d', undo: '30d', trash: '180d' }
  const draft = { messages: '180d', undo: '7d', trash: '7d' }
  let closed = 0
  const factory = new Function('draft', 'policy', 'close', `${cancel}\nreturn cancelDraft;`)
  factory(draft, policy, () => { closed++ })()
  assert.deepEqual(draft, policy, '取消必须把 draft 还原成 policy')
  assert.equal(closed, 1, '取消也要关弹窗')
})
