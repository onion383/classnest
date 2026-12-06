// =========================================================================
// mcp-live-full-test.cjs —— 对**运行中的**班集 MCP 服务做端到端全量体检
//
// 与 mcp-live-connect-probe.cjs 的分工：那边只验握手 + 工具清单 + 一次只读；
// 这边覆盖七个工具、鉴权、stdio 转发器，以及提案的增/改/删/批量闭环。
//
// 为什么不在 run-probes.cjs 白名单里：本脚本需要外部已启动的后端和有效令牌，
// CI 里没有。它输出 PASS/FAIL 并给退出码，但属于「要手动传参、连真环境」的探针。
//
// 前置：
//   1. 班集正在运行，且已生成 MCP 令牌（设置 → MCP 服务管理）
//   2. 令牌对应的班级库已开启 MCP 服务
// 跑法（只读）：
//   CLASSNEST_MCP_URL=http://127.0.0.1:38120/mcp CLASSNEST_MCP_TOKEN=<令牌> \
//     node testjs/probe/mcp-live-full-test.cjs
// 跑法（含写测试，会真的改库，测完自动删除测试数据）：
//   上面的命令再加 MCP_TEST_ALLOW_WRITES=1
//
// 安全：写测试默认关闭。只有显式 MCP_TEST_ALLOW_WRITES=1 才提交写提案；
// 写操作只用 countdowns 里带 MCP-SELFTEST- 前缀的临时记录，结束前全部删掉。
// 令牌只走环境变量，不写文件、不打印。
//
// 来历：2026-12-07 从 testjs/tmp 转正，tmp 里的原文件已删除，以本文件为准。
// =========================================================================
const path = require('node:path');
const { createRequire } = require('node:module');
const backendRequire = createRequire(path.resolve(__dirname, '../../student-backend/package.json'));
const { Client, StreamableHTTPClientTransport } = backendRequire('@modelcontextprotocol/client');
const { StdioClientTransport } = backendRequire('@modelcontextprotocol/client/stdio');

const URL_ = process.env.CLASSNEST_MCP_URL || 'http://127.0.0.1:3000/mcp';
const TOKEN = process.env.CLASSNEST_MCP_TOKEN || '';
const RUNTIME_FILE = process.env.CLASSNEST_RUNTIME_FILE || '';
const ALLOW_WRITES = process.env.MCP_TEST_ALLOW_WRITES === '1';
const FORWARDER = path.resolve(__dirname, '../../student-backend/mcp-forwarder.cjs');
const TAG = `MCP-SELFTEST-${Date.now()}`;

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`[PASS] ${name}${detail ? ' :: ' + detail : ''}`); }
  else { fail += 1; console.log(`[FAIL] ${name}${detail ? ' :: ' + detail : ''}`); }
}
function brief(o, n = 220) {
  const s = typeof o === 'string' ? o : JSON.stringify(o);
  return s && s.length > n ? `${s.slice(0, n)}…` : s;
}
function rejected(x) {
  return !!(x && (x.isError || (x.data && x.data.ok === false)));
}
async function call(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res && res.content && res.content[0] && res.content[0].text;
  let data = null;
  try { data = JSON.parse(text); } catch (_) { data = { raw: text }; }
  return { isError: !!(res && res.isError), data };
}

async function main() {
  if (!TOKEN) throw new Error('缺少 CLASSNEST_MCP_TOKEN');
  const client = new Client({ name: 'classnest-fulltest', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  }));
  check('HTTP initialize 握手', true, URL_);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  const expected = ['list_tables', 'read_table', 'read_doc', 'search', 'propose_write', 'propose_batch', 'get_proposal_result'];
  check('工具清单 7 个且齐全', names.length === 7 && expected.every((n) => names.includes(n)), names.join(','));

  // 1. list_tables
  let r = await call(client, 'list_tables');
  const tables = (r.data && r.data.tables) || [];
  check('list_tables 返回表清单', !!(r.data && r.data.ok && tables.length > 10), `${tables.length} 张表，可写 ${tables.filter((t) => t.writable).length} 张`);

  // 2. read_table 正常 / 分页 / 非法表
  r = await call(client, 'read_table', { table: 'students', limit: 2, offset: 0 });
  check('read_table 读取 students', !!(r.data && r.data.ok && Array.isArray(r.data.rows)), `total=${r.data && r.data.total} rows=${r.data && r.data.rows && r.data.rows.length}`);
  const r2 = await call(client, 'read_table', { table: 'students', limit: 1, offset: 1 });
  check('read_table offset 分页生效', !!(r2.data && r2.data.ok && r2.data.offset === 1 && r2.data.limit === 1), brief(r2.data, 100));
  r = await call(client, 'read_table', { table: '__not_exist__' });
  check('read_table 拒绝未知表', rejected(r), brief(r.data, 120));

  // 3. read_doc 整块表 / 拒绝行式表
  let docOk = false;
  const docDetail = [];
  for (const t of ['schedule', 'seat_layout', 'duty_settings', 'widget_settings', 'seat_weight']) {
    const x = await call(client, 'read_doc', { table: t });
    docDetail.push(`${t}:${x.data && x.data.ok ? 'OK' : (x.data && x.data.error) || 'ERR'}`);
    if (x.data && x.data.ok && x.data.doc) { docOk = true; break; }
  }
  check('read_doc 读取整块文档', docOk, docDetail.join(' | '));
  r = await call(client, 'read_doc', { table: 'students' });
  check('read_doc 拒绝行式表', rejected(r), brief(r.data, 120));

  // 4. search
  r = await call(client, 'search', { q: '测试' });
  check('search 关键词搜索', !!(r.data && r.data.ok && Array.isArray(r.data.groups)), `${(r.data && r.data.groups || []).length} 组`);
  r = await call(client, 'search', { q: '' });
  check('search 拒绝空词', rejected(r), brief(r.data, 120));

  // 5. write 参数校验（只会拒绝，不建提案，只读模式下也跑）
  r = await call(client, 'propose_write', { table: '__not_exist__', operation: 'add', data: { name: TAG } });
  check('propose_write 拒绝未知表', rejected(r), brief(r.data, 140));
  r = await call(client, 'propose_write', { table: 'countdowns', operation: 'update', id: 0, data: { name: TAG } });
  check('propose_write 拒绝非法 id', rejected(r), brief(r.data, 140));
  r = await call(client, 'propose_write', { table: 'countdowns', operation: 'add' });
  check('propose_write 拒绝空 data', rejected(r), brief(r.data, 140));
  r = await call(client, 'propose_write', { table: 'countdowns', operation: 'add', data: { '名称': 'S-deadbeef' } });
  check('propose_write 拒绝未识别代号', rejected(r), brief(r.data, 140));
  r = await call(client, 'get_proposal_result', { proposal_id: 'not-exist-id' });
  check('get_proposal_result 拒绝未知提案', rejected(r), brief(r.data, 120));

  if (ALLOW_WRITES) {
    // 6. propose_write 新增 + get_proposal_result
    r = await call(client, 'propose_write', {
      table: 'countdowns', operation: 'add',
      data: { '名称': TAG, '截止日': '2026-12-07', '包含这一天': 1 },
      label: 'MCP 自测新增倒计时',
    });
    const addOk = !!(r.data && r.data.ok && r.data.proposal_id);
    check('propose_write 新增提案', addOk, brief(r.data, 200));
    const pid = r.data && r.data.proposal_id;
    // 回归判据：返回的 proposal_id 必须能被原样查询（曾被脱敏误伤）
    if (pid) {
      const q = await call(client, 'get_proposal_result', { proposal_id: pid });
      check('get_proposal_result 用原样 id 查得到', !!(q.data && q.data.ok && q.data.proposal_id === pid), `status=${q.data && q.data.status}`);
    }
    const autoOn = !!(r.data && r.data.status === 'confirmed');

    // 7. 自动执行开启时做真实增改删闭环，并清理测试数据
    if (autoOn) {
      const rows = await call(client, 'read_table', { table: 'countdowns', limit: 200 });
      const hit = ((rows.data && rows.data.rows) || []).find((x) => String(x['名称']) === TAG);
      const createdId = hit && hit.id;
      check('新增已落库并可读回', !!createdId, createdId ? `id=${createdId}` : brief(rows.data, 140));
      if (createdId) {
        r = await call(client, 'propose_write', { table: 'countdowns', operation: 'update', id: createdId, data: { '名称': `${TAG}-UPDATED` }, label: 'MCP 自测修改' });
        check('propose_write 修改并自动执行', !!(r.data && r.data.ok && r.data.status === 'confirmed'), brief(r.data, 160));
        const after = await call(client, 'read_table', { table: 'countdowns', limit: 200 });
        check('修改已落库', ((after.data && after.data.rows) || []).some((x) => x.id === createdId && x['名称'] === `${TAG}-UPDATED`));
        r = await call(client, 'propose_write', { table: 'countdowns', operation: 'delete', id: createdId, data: {}, label: 'MCP 自测删除（清理）' });
        check('propose_write 删除并自动执行', !!(r.data && r.data.ok && r.data.status === 'confirmed'), brief(r.data, 160));
        const gone = await call(client, 'read_table', { table: 'countdowns', limit: 200 });
        check('删除已落库（测试数据已清理）', !((gone.data && gone.data.rows) || []).some((x) => x.id === createdId));
      }
    } else {
      console.log('[INFO] 自动执行未开启：写操作停留在 pending 提案阶段，未实际改库。');
    }

    // 8. propose_batch
    r = await call(client, 'propose_batch', {
      ops: [
        { table: 'countdowns', operation: 'add', data: { '名称': `${TAG}-B1` } },
        { table: 'countdowns', operation: 'add', data: { '名称': `${TAG}-B2` } },
      ],
      label: 'MCP 自测批量',
    });
    check('propose_batch 批量提案', !!(r.data && r.data.ok && r.data.op_count === 2 && r.data.proposal_id), brief(r.data, 200));
    const batchPid = r.data && r.data.proposal_id;
    if (batchPid) {
      const q = await call(client, 'get_proposal_result', { proposal_id: batchPid });
      check('批量提案 id 原样可查', !!(q.data && q.data.ok && q.data.proposal_id === batchPid), `status=${q.data && q.data.status}`);
    }
    r = await call(client, 'propose_batch', { ops: [{ table: '__not_exist__', operation: 'add', data: { name: TAG } }] });
    check('propose_batch 整批拒绝非法表', rejected(r), brief(r.data, 140));
    r = await call(client, 'propose_batch', { ops: [] });
    check('propose_batch 拒绝空 ops', rejected(r), brief(r.data && r.data.raw || r.data, 140));

    if (autoOn && batchPid) {
      const rows = await call(client, 'read_table', { table: 'countdowns', limit: 200 });
      const hits = ((rows.data && rows.data.rows) || []).filter((x) => String(x['名称']).indexOf(`${TAG}-B`) === 0);
      for (const h of hits) {
        await call(client, 'propose_write', { table: 'countdowns', operation: 'delete', id: h.id, data: {}, label: 'MCP 自测批量清理' });
      }
      check('批量测试数据已清理', hits.length === 2, `${hits.length} 条`);
    }
  } else {
    console.log('[INFO] 未设 MCP_TEST_ALLOW_WRITES=1：跳过全部会提交提案的用例（只读体检）。');
  }

  await client.close();

  // 9. 鉴权与端点（HTTP 层）
  const initBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  const statusOf = async (url, opts) => {
    try { const res = await fetch(url, opts); return res.status; } catch (e) { return `ERR:${e.message}`; }
  };
  let st = await statusOf(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: initBody });
  check('无 token 请求被拒 401', st === 401, `HTTP ${st}`);
  st = await statusOf(URL_, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer invalid-token' }, body: initBody });
  check('错误 token 被拒 401', st === 401, `HTTP ${st}`);
  st = await statusOf(URL_, { method: 'GET' });
  check('GET /mcp 返回 405', st === 405, `HTTP ${st}`);

  // 10. stdio 转发器（外部 AI 客户端实际使用的路径）
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, { CLASSNEST_MCP_URL: URL_, CLASSNEST_MCP_TOKEN: TOKEN });
  if (RUNTIME_FILE) env.CLASSNEST_RUNTIME_FILE = RUNTIME_FILE;
  const sClient = new Client({ name: 'classnest-forwarder-test', version: '1.0.0' });
  try {
    await sClient.connect(new StdioClientTransport({ command: 'node', args: [FORWARDER], env }));
    const sTools = await sClient.listTools();
    check('stdio 转发器启动并镜像工具', sTools.tools.length === 7, sTools.tools.map((t) => t.name).join(','));
    const sr = await call(sClient, 'list_tables');
    check('stdio 转发器工具调用可用', !!(sr.data && sr.data.ok), brief(sr.data, 120));
  } catch (e) {
    check('stdio 转发器启动并镜像工具', false, brief(e.message, 200));
  } finally {
    try { await sClient.close(); } catch (_) { /* best-effort */ }
  }

  console.log(`\n==== 结果: PASS ${pass} / FAIL ${fail} ====`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error('[FATAL]', e); process.exit(1); });
