// 团队 Agent 工作台面板 · Electron 主进程
// 两个桥：① CodexBridge——拉起本机 codex app-server 子进程（JSON-RPC/stdio，继承本机 ChatGPT 登录，凭证不出本机）；
//        ② MCP 桥——用个人 token 调工作台服务器（主进程 fetch，绕开渲染层 CORS）。
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// ---------- 配置 ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
const os = require('node:os');
// 默认工作目录：方案库存在就用它（黄的机器），否则用户主目录（同事/Mac 通用）
const HCS = 'C:\\Users\\13915\\Desktop\\Health Cabin Solution';
const DEFAULTS = {
  serverUrl: 'http://100.127.252.28:8080',
  token: process.env.WORKBENCH_TOKEN || '',
  cwd: fs.existsSync(HCS) ? HCS : os.homedir(),
  engine: 'codex', // 每台机器可改：'codex' | 'claude' | 'kimi'
};
function loadConfig() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf8');
}
let config = null;

// ---------- Codex app-server 桥 ----------
class CodexBridge {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.ready = false;
  }
  start() {
    if (this.child) return;
    this.child = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], shell: true });
    this.child.stdout.on('data', (d) => this._feed(d.toString('utf8')));
    this.child.stderr.on('data', (d) => console.error('[codex]', d.toString().slice(0, 300)));
    this.child.on('exit', (code) => {
      this.child = null;
      this.ready = false;
      this.onEvent({ kind: 'bridge', method: 'codex/exited', params: { code } });
      for (const p of this.pending.values()) p.reject(new Error('codex app-server 已退出'));
      this.pending.clear();
    });
  }
  _feed(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          msg.error ? p.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : p.resolve(msg.result);
        }
      } else if (msg.id !== undefined && msg.method) {
        // 服务端请求（审批等）：转发渲染层，等它回 respond
        this.onEvent({ kind: 'serverRequest', id: msg.id, method: msg.method, params: msg.params });
      } else if (msg.method) {
        this.onEvent({ kind: 'notification', method: msg.method, params: msg.params });
      }
    }
  }
  request(method, params, timeoutMs = 120000) {
    if (!this.child) throw new Error('codex app-server 未运行');
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  notify(method, params) {
    if (this.child) this.child.stdin.write(JSON.stringify({ method, params }) + '\n');
  }
  respond(id, result, error) {
    if (!this.child) return;
    this.child.stdin.write(JSON.stringify(error ? { id, error } : { id, result }) + '\n');
  }
  async handshake() {
    const info = await this.request('initialize', {
      clientInfo: { name: 'workbench-panel', title: '团队Agent工作台面板', version: '0.2.0' },
    });
    this.notify('initialized', {});
    this.ready = true;
    return info;
  }
  stop() {
    if (this.child) { this.child.kill(); this.child = null; }
  }
}

// 数据纪律（注入两个引擎的系统层）：供应链查询一律走库，不翻本地旧表
const DATA_RULE = '数据纪律：凡涉及健康小屋产品、设备、厂商、报价、配置组合的查询，一律先调用 workbench MCP 的 query_bizdata 工具' +
  '（查厂商用 supplier 参数、查配置组合用 kit 参数），不要翻本地文件、旧表格或凭记忆回答——工作台数据库是唯一真源。' +
  '引用结果时保留其出处标注原文。工具返回的是对外报价（含税）口径，可直接用于对客材料；采购成本、合作价严禁写入任何对客材料。';

// ---------- Claude 审批：本地 MCP 服务承接 --permission-prompt-tool，询问转成面板审批卡片 ----------
let approvalPort = 0; // 0 = 服务没起来，Claude 退回旧行为（命令类直接拒绝）
const pendingApprovals = new Map();
let approvalSeq = 1;
function askApproval(toolName, input) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve(false);
    const id = approvalSeq++;
    pendingApprovals.set(id, resolve);
    win.webContents.send('claude:approval', { id, toolName, input });
  });
}
function flushApprovals() { // claude 进程退出时把悬着的询问全部作废
  for (const r of pendingApprovals.values()) r(false);
  pendingApprovals.clear();
}
async function startApprovalServer() {
  try {
    const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
    const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const { z } = require('zod');
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
      let buf = '';
      req.on('data', (d) => { buf += d; });
      req.on('end', async () => {
        let body;
        try { body = JSON.parse(buf || '{}'); } catch { res.statusCode = 400; res.end(); return; }
        try {
          // 无状态模式：每个请求独立建 server + transport（与工作台 server.js 同款写法）
          const server = new McpServer({ name: 'panel', version: '0.1.0' });
          server.registerTool('approve', {
            title: '面板审批',
            description: '把权限询问转发到面板的审批卡片，由用户批准或拒绝',
            inputSchema: { tool_name: z.string(), input: z.any().optional(), tool_use_id: z.string().optional() },
          }, async ({ tool_name, input }) => {
            const allowed = await askApproval(tool_name, input);
            const payload = allowed
              ? { behavior: 'allow', updatedInput: input ?? {} }
              : { behavior: 'deny', message: '用户在面板里拒绝了本次操作' };
            return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
          });
          const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
          res.on('close', () => { transport.close(); server.close(); });
          await server.connect(transport);
          await transport.handleRequest(req, res, body);
        } catch (e) {
          console.error('[approval]', e);
          if (!res.headersSent) { res.statusCode = 500; res.end(); }
        }
      });
    });
    await new Promise((ok, bad) => { srv.on('error', bad); srv.listen(0, '127.0.0.1', ok); });
    approvalPort = srv.address().port;
    console.log('[approval] 本地审批服务 127.0.0.1:' + approvalPort);
  } catch (e) {
    console.error('[approval] 启动失败，Claude 侧退回旧行为：', e.message);
    approvalPort = 0;
  }
}

// ---------- Claude Code 桥（claude -p 无头模式，走订阅额度，凭证不出本机） ----------
class ClaudeBridge {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.child = null;
    this.sessionId = null;
  }
  _mcpConfigFile() {
    const p = path.join(app.getPath('userData'), 'claude-panel-mcp.json');
    fs.writeFileSync(p, JSON.stringify({
      mcpServers: { panel: { type: 'http', url: `http://127.0.0.1:${approvalPort}/mcp` } },
    }), 'utf8');
    return p;
  }
  send(text, { model, cwd }) {
    if (this.child) throw new Error('Claude 正在回复中，请先中断');
    // 实测教训（2026-08-28）：acceptEdits 会把 Bash 写盘命令也自动放行，审批询问永远不触发；
    // 改 default 模式让命令走审批，文件编辑类工具用 allowedTools 预放行以维持"文件读写不打扰"的原拍板
    const args = ['-p', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'default',
      '--allowedTools', 'mcp__workbench__*,Edit,Write,MultiEdit,NotebookEdit',
      '--append-system-prompt', DATA_RULE];
    if (approvalPort) { // 命令等未预放行的操作 → 本地审批服务 → 面板审批卡片
      args.push('--mcp-config', this._mcpConfigFile(), '--permission-prompt-tool', 'mcp__panel__approve');
    }
    if (this.sessionId) args.push('--resume', this.sessionId);
    if (model) args.push('--model', model);
    this.child = spawn('claude', args, {
      stdio: ['pipe', 'pipe', 'pipe'], shell: true, cwd: cwd || undefined,
      env: { ...process.env, MCP_TOOL_TIMEOUT: '600000' }, // 审批卡片给用户留 10 分钟，别让 MCP 默认超时抢先拒绝
    });
    let buf = '';
    this.child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'system' && m.subtype === 'init' && m.session_id) this.sessionId = m.session_id;
        this.onEvent(m);
      }
    });
    this.child.stderr.on('data', (d) => console.error('[claude]', d.toString().slice(0, 300)));
    this.child.on('exit', (code) => { this.child = null; flushApprovals(); this.onEvent({ type: 'exit', code }); });
    this.child.stdin.write(text, 'utf8');
    this.child.stdin.end();
  }
  interrupt() { if (this.child) this.child.kill(); }
  reset() { this.interrupt(); this.sessionId = null; }
}
ipcMain.on('claude:approval:respond', (_e, { id, allow }) => {
  const r = pendingApprovals.get(id);
  if (r) { pendingApprovals.delete(id); r(!!allow); }
});

// ---------- Kimi Code 桥（kimi --print 无头模式，走同事自己的 Kimi 账号） ----------
class KimiBridge {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.child = null;
    this.hasSession = false; // 面板内连续对话用 --continue 接续（同一工作目录的最近会话）
  }
  _mcpConfigFile() {
    const p = path.join(app.getPath('userData'), 'kimi-mcp.json');
    fs.writeFileSync(p, JSON.stringify({
      mcpServers: {
        workbench: {
          type: 'http',
          url: config.serverUrl.replace(/\/$/, '') + '/mcp',
          headers: { Authorization: `Bearer ${config.token}` },
        },
      },
    }), 'utf8');
    return p;
  }
  send(text, { model, cwd }) {
    if (this.child) throw new Error('Kimi 正在回复中，请先中断');
    const args = ['--print', '--output-format=stream-json', '--work-dir', cwd,
      '--mcp-config-file', this._mcpConfigFile(),
      '--yolo']; // print 模式下工具调用自动批准（含命令执行）——切引擎时的提示里有明示
    if (this.hasSession) args.push('--continue');
    if (model) args.push('--model', model);
    this.child = spawn('kimi', args, { stdio: ['pipe', 'pipe', 'pipe'], shell: true });
    let buf = '';
    this.child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        this.onEvent(m);
      }
    });
    this.child.stderr.on('data', (d) => console.error('[kimi]', d.toString().slice(0, 300)));
    this.child.on('exit', (code) => {
      this.child = null;
      if (code === 0) this.hasSession = true;
      this.onEvent({ role: '_exit', code });
    });
    this.child.on('error', (err) => {
      this.child = null;
      this.onEvent({ role: '_exit', code: -1, error: String(err.message || err) });
    });
    this.child.stdin.write(text, 'utf8');
    this.child.stdin.end();
  }
  interrupt() { if (this.child) this.child.kill(); }
  reset() { this.interrupt(); this.hasSession = false; }
}

// ---------- MCP 桥（工作台服务器） ----------
let mcpId = 1;
async function mcpCall(tool, args) {
  const res = await fetch(config.serverUrl.replace(/\/$/, '') + '/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Authorization': `Bearer ${config.token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: mcpId++, method: 'tools/call', params: { name: tool, arguments: args || {} } }),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401) throw new Error('token 无效或未配置（右上角设置里填）');
  if (!res.ok) throw new Error(`服务器 HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'MCP 错误');
  return (data.result?.content || []).map((c) => c.text || '').join('');
}

// ---------- 窗口与 IPC ----------
let win = null;
let bridge = null;
let claude = null;
let kimi = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    title: '团队 Agent 工作台',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  app.setAppUserModelId('com.zhijianyun.workbench-panel'); // Windows 上不设这个开发模式弹不出 toast
  config = loadConfig();
  startApprovalServer(); // 异步起本地审批服务；失败不阻塞，Claude 退回旧行为（命令类直接拒绝）
  bridge = new CodexBridge((evt) => { if (win && !win.isDestroyed()) win.webContents.send('codex:event', evt); });
  claude = new ClaudeBridge((msg) => { if (win && !win.isDestroyed()) win.webContents.send('claude:event', msg); });
  kimi = new KimiBridge((msg) => { if (win && !win.isDestroyed()) win.webContents.send('kimi:event', msg); });
  createWindow();
});
app.on('window-all-closed', () => { bridge?.stop(); claude?.interrupt(); kimi?.interrupt(); app.quit(); });

ipcMain.handle('kimi:send', (_e, { text, model }) => {
  try { kimi.send(text, { model, cwd: config.cwd }); return { ok: true }; }
  catch (err) { return { ok: false, text: String(err.message || err) }; }
});
ipcMain.on('kimi:interrupt', () => kimi.interrupt());
ipcMain.on('kimi:new', () => kimi.reset());

ipcMain.handle('claude:send', (_e, { text, model }) => {
  try { claude.send(text, { model, cwd: config.cwd }); return { ok: true }; }
  catch (err) { return { ok: false, text: String(err.message || err) }; }
});
ipcMain.on('claude:interrupt', () => claude.interrupt());
ipcMain.on('claude:new', () => claude.reset());

// ---------- Claude 会话历史（读本机 ~/.claude/projects/<项目槽>/*.jsonl） ----------
const projectSlug = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const claudeSessionsDir = () => path.join(os.homedir(), '.claude', 'projects', projectSlug(config.cwd));

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('');
  }
  return '';
}

ipcMain.handle('claude:listSessions', () => {
  try {
    const dir = claudeSessionsDir();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    const list = files.map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { id: f.slice(0, -6), mtime: st.mtimeMs, size: st.size };
    }).sort((a, b) => b.mtime - a.mtime).slice(0, 30);
    // 标题质量：优先会话摘要（Claude 自动生成），否则第一条"像人话"的用户消息
    const meaningful = (t) => {
      const s = (t || '').replace(/\s+/g, ' ').trim();
      if (!s || s.startsWith('<') || s.startsWith('Caveat:') || s.startsWith('[Image')) return null;
      if (/^[A-Za-z]:\\/.test(s) || s.startsWith('file://') || (s.startsWith('/') && s.length < 30)) return null;
      return s;
    };
    for (const s of list) {
      try {
        const fd = fs.openSync(path.join(dir, s.id + '.jsonl'), 'r');
        const buf = Buffer.alloc(131072);
        const n = fs.readSync(fd, buf, 0, 131072, 0);
        fs.closeSync(fd);
        let summary = null, firstUser = null;
        for (const line of buf.toString('utf8', 0, n).split('\n')) {
          let m;
          try { m = JSON.parse(line); } catch { continue; }
          if (!summary && m.type === 'summary' && m.summary) summary = m.summary;
          if (!firstUser && m.type === 'user' && !m.isMeta) {
            firstUser = meaningful(extractText(m.message?.content));
          }
          if (summary && firstUser) break;
        }
        s.preview = (summary || firstUser || '').slice(0, 60) || null;
      } catch { /* 预览失败不致命 */ }
    }
    return { ok: true, data: list };
  } catch {
    return { ok: true, data: [] }; // 目录不存在 = 该工作目录还没有 Claude 会话
  }
});

ipcMain.handle('claude:openSession', (_e, { id }) => {
  try {
    claude.reset();
    claude.sessionId = id;
    const raw = fs.readFileSync(path.join(claudeSessionsDir(), id + '.jsonl'), 'utf8');
    const items = [];
    for (const line of raw.split('\n')) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.type === 'user' && !m.isMeta) {
        const t = extractText(m.message?.content).trim();
        if (t) items.push({ role: 'user', text: t });
      } else if (m.type === 'assistant') {
        const t = extractText(m.message?.content);
        if (t) items.push({ role: 'assistant', text: t });
        for (const b of m.message?.content || []) {
          if (b.type === 'tool_use') items.push({ role: 'tool', text: `${b.name} ${JSON.stringify(b.input || {}).slice(0, 120)}` });
        }
      }
    }
    return { ok: true, items: items.slice(-400) };
  } catch (err) {
    return { ok: false, text: String(err.message || err) };
  }
});

// 点系统通知回到面板前台
ipcMain.on('win:focus', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

ipcMain.handle('config:get', () => config);
ipcMain.handle('config:set', (_e, patch) => { config = { ...config, ...patch }; saveConfig(config); return config; });

ipcMain.handle('codex:start', async () => {
  bridge.start();
  if (!bridge.ready) await bridge.handshake();
  const ts = await bridge.request('thread/start', { cwd: config.cwd, developerInstructions: DATA_RULE });
  return { threadId: ts.thread?.id, model: ts.model, cwd: ts.cwd };
});
ipcMain.handle('codex:request', (_e, { method, params }) => {
  if (method === 'thread/resume') params = { developerInstructions: DATA_RULE, ...params };
  return bridge.request(method, params);
});
ipcMain.on('codex:respond', (_e, { id, result, error }) => bridge.respond(id, result, error));

ipcMain.handle('mcp:call', async (_e, { tool, args }) => {
  try { return { ok: true, text: await mcpCall(tool, args) }; }
  catch (err) { return { ok: false, text: String(err.message || err) }; }
});

// 打开已导出的文件 / 定位所在文件夹（聊天里的文件卡片用）
ipcMain.handle('export:open', (_e, { file, reveal }) => {
  if (!file || !fs.existsSync(file)) return { ok: false, text: '文件不存在（可能已移动或删除）' };
  if (reveal) shell.showItemInFolder(file);
  else shell.openPath(file);
  return { ok: true };
});

// ---------- 一键出 Word：调方案库 _tools\md2docx.py（草稿级），产物进 outputs\，生成即打开 ----------
ipcMain.handle('export:word', (_e, { markdown, hint }) => {
  const cwd = config.cwd;
  const script = path.join(cwd, '_tools', 'md2docx.py');
  if (!fs.existsSync(script)) {
    return { ok: false, text: `工作目录里没有 _tools\\md2docx.py——在「设置」把工作目录指向方案库后重试（当前：${cwd}）` };
  }
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const outDir = path.join(cwd, 'outputs', `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-面板导出`);
  fs.mkdirSync(outDir, { recursive: true });
  const title = (hint || '').replace(/^[#*>`\s]+/, '').replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 20) || '片段';
  const mdPath = path.join(outDir, `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${title}.md`);
  // 工作台库的出处标注是内部溯源信息，聊天里显示、对客 Word 里剥掉（不碰其它正常出处引用）
  const clean = markdown.replace(/[（(]来源：工作台[^）)]*[）)]/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  fs.writeFileSync(mdPath, clean, 'utf8'); // Node 不写 BOM
  return new Promise((resolve) => {
    // 不走 shell：路径含空格（方案库目录名），shell:true 不会自动加引号
    const child = spawn('python', [script, mdPath], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let errBuf = '';
    child.stdout.on('data', () => {});
    child.stderr.on('data', (x) => { errBuf += x.toString(); });
    const timer = setTimeout(() => child.kill(), 120000);
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, text: '启动 python 失败：' + err.message + '（确认本机已装 Python 并在 PATH）' }); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const docx = mdPath.replace(/\.md$/, '.docx');
      if (code === 0 && fs.existsSync(docx)) {
        shell.openPath(docx);
        resolve({ ok: true, text: docx });
      } else {
        resolve({ ok: false, text: `导出失败（exit ${code}）：${errBuf.trim().slice(-300) || '无错误输出'}——确认本机有 python、pandoc、python-docx` });
      }
    });
  });
});
