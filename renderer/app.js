// 面板渲染层：左 Codex 会话流，右 数据库/任务/成果 标签页
const $ = (id) => document.getElementById(id);
const messages = $('messages');

let cfg = null;
let threadId = null;
let currentTurnId = null;
let agentBubble = null; // 当前流式回复气泡
let chipGroup = null; // 当前工具过程折叠组（addChip 建、任意气泡断）

// ---------- 消息渲染 ----------
// 复制按钮：全用 DOM API 建，绝不把内容拼进 innerHTML
function mkCopyBtn(cls, label, ch = '⧉') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = ch;
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
// agent 气泡走 Markdown 渲染（marked + DOMPurify），其余纯文本
// withTools=false：只渲染不挂复制/出 Word 按钮（卡片里的摘要/详情用）
function mdRender(el, withTools = true) {
  const raw = el.dataset.raw || '';
  if (window.marked && window.DOMPurify) {
    el.innerHTML = DOMPurify.sanitize(marked.parse(raw, { gfm: true, breaks: true, async: false }));
  } else {
    el.textContent = raw;
  }
  if (!withTools) return;
  // 每次重渲染都重新注入（流式期间反复调用，按钮不会丢也不会重复）
  el.appendChild(mkCopyBtn('copy-btn', '复制回复（Markdown 原文）'));
  el.appendChild(mkCopyBtn('word-btn', '出 Word（生成并打开，存入方案库 outputs）', 'W'));
  for (const pre of el.querySelectorAll('pre')) pre.appendChild(mkCopyBtn('copy-code', '复制代码'));
}
// 智能滚动：只有本来就贴着底部才跟随流式滚动，用户往上翻历史时不打扰
const nearBottom = () => messages.scrollTop + messages.clientHeight >= messages.scrollHeight - 80;
// 「思考中」指示：发出请求到第一个输出之间的空窗
let pendingEl = null;
function showPending() {
  if (pendingEl && pendingEl.isConnected) return;
  pendingEl = document.createElement('div');
  pendingEl.className = 'msg pending';
  pendingEl.textContent = '思考中';
  messages.appendChild(pendingEl);
  messages.scrollTop = messages.scrollHeight;
}
function hidePending() { if (pendingEl) { pendingEl.remove(); pendingEl = null; } }
function addMsg(cls, text) {
  chipGroup = null; // 任意气泡出现即断开工具过程组，保持时间线顺序
  if (cls !== 'user') hidePending(); // 第一个输出到达即撤下指示
  const stick = nearBottom();
  const div = document.createElement('div');
  div.className = 'msg ' + cls;
  if (cls === 'agent') {
    div.dataset.raw = text || '';
    mdRender(div);
  } else {
    div.textContent = text;
    if (cls === 'user') { // 纯文本、不重渲染，注入一次即可；sys 不加
      div.dataset.raw = text || '';
      div.appendChild(mkCopyBtn('copy-btn', '复制'));
    }
  }
  messages.appendChild(div);
  if (stick) messages.scrollTop = messages.scrollHeight;
  return div;
}
function appendAgent(text) {
  if (!agentBubble) agentBubble = addMsg('agent', '');
  const stick = nearBottom();
  agentBubble.dataset.raw = (agentBubble.dataset.raw || '') + text;
  mdRender(agentBubble);
  if (stick) messages.scrollTop = messages.scrollHeight;
}
// 工具名去前缀：mcp__workbench__query_bizdata → workbench / query_bizdata（与 Codex 侧格式一致）
const prettyTool = (s) => String(s).replace(/^mcp__(\S+)/, (_, n) => n.replace(/__/g, ' / '));
// 工具过程折叠组：连续的过程 chip 收进一行「▸ 过程 N 步 · 最近一步」，点击展开；出现任意气泡即断组
function syncChipHead(g) {
  const n = g.querySelectorAll('.chip').length;
  const open = !g.querySelector('.cg-body').classList.contains('hidden');
  g.querySelector('.cg-head').textContent =
    (open ? '▾ ' : '▸ ') + `过程 ${n} 步` + (!open && g.dataset.last ? ' · ' + g.dataset.last : '');
}
function addChip(title, detail) {
  hidePending();
  const stick = nearBottom();
  const div = document.createElement('div');
  div.className = 'chip';
  const t = document.createElement('span');
  t.className = 't';
  t.textContent = title;
  div.appendChild(t);
  const full = String(detail || '');
  if (full) {
    const shown = full.length > 120 ? full.slice(0, 120) + '…' : full;
    const dspan = document.createElement('span');
    dspan.textContent = ' ' + shown;
    div.appendChild(dspan);
    if (full.length > 120) { // 长内容点击展开全文，再点收回
      div.classList.add('expandable');
      div.title = '点击展开全文';
      let open = false;
      div.onclick = () => {
        open = !open;
        dspan.textContent = ' ' + (open ? full : shown);
        div.classList.toggle('open', open);
      };
    }
  }
  if (!chipGroup || !chipGroup.isConnected) { // isConnected：messages 被清空后别往游离节点里塞
    const g = document.createElement('div');
    g.className = 'chip-group';
    const head = document.createElement('div');
    head.className = 'cg-head';
    const body = document.createElement('div');
    body.className = 'cg-body hidden';
    head.onclick = () => { body.classList.toggle('hidden'); syncChipHead(g); };
    g.append(head, body);
    messages.appendChild(g);
    chipGroup = g;
  }
  chipGroup.querySelector('.cg-body').appendChild(div);
  // 折叠行只报步骤名，JSON 参数等展开了再看
  chipGroup.dataset.last = (title + ' ' + full.split('{')[0]).trim().slice(0, 48);
  syncChipHead(chipGroup);
  if (stick) messages.scrollTop = messages.scrollHeight;
  return div;
}
// 复制：事件委托挂在 messages 上（气泡重渲染后依然有效）
function flashBtn(btn, msg, idle = '⧉') {
  clearTimeout(btn._copyTimer);
  btn.classList.add('copied');
  btn.textContent = msg;
  btn._copyTimer = setTimeout(() => { btn.classList.remove('copied'); btn.textContent = idle; }, 1200);
}
async function onCopyClick(e) {
  const btn = e.target.closest('.copy-btn, .copy-code');
  if (!btn) return;
  let text;
  if (btn.classList.contains('copy-code')) {
    // 克隆后删掉按钮再取文本，避免把按钮自身的字符复制进去
    const clone = btn.closest('pre').cloneNode(true);
    clone.querySelectorAll('.copy-code').forEach((x) => x.remove());
    text = clone.textContent;
  } else {
    // 原文挂在带 data-raw 的容器上（聊天气泡 .msg 或成果正文 .rc-body）
    text = btn.closest('[data-raw]')?.dataset.raw || '';
  }
  try {
    await navigator.clipboard.writeText(text);
    flashBtn(btn, '已复制');
  } catch {
    flashBtn(btn, '复制失败');
  }
}
messages.addEventListener('click', onCopyClick);
// 一键出 Word：主进程调方案库 _tools\md2docx.py，生成即打开
async function onWordClick(e) {
  const btn = e.target.closest('.word-btn');
  if (!btn || btn._busy) return;
  const raw = btn.closest('[data-raw]')?.dataset.raw || '';
  if (!raw.trim()) return;
  btn._busy = true;
  btn.textContent = '…';
  const hint = raw.split('\n').find((l) => l.trim()) || '';
  const r = await window.panel.export.word(raw, hint);
  btn._busy = false;
  if (r.ok) {
    flashBtn(btn, '已生成', 'W');
    setStatus('Word 已生成并打开：' + r.text);
    addFileCard(btn.closest('[data-raw]'), r.text);
  } else {
    flashBtn(btn, '失败', 'W');
    setStatus('出 Word 失败：' + r.text);
  }
}
// 导出成功后在气泡下挂一张文件卡片：点卡片打开 Word，副按钮定位所在文件夹
function addFileCard(anchor, file) {
  const card = document.createElement('div');
  card.className = 'file-card';
  card.title = '点击打开 Word';
  const name = document.createElement('span');
  name.className = 'fc-name';
  name.textContent = '📄 ' + file.split(/[\\/]/).pop();
  const dir = document.createElement('button');
  dir.type = 'button';
  dir.className = 'fc-dir';
  dir.textContent = '所在文件夹';
  dir.onclick = async (e) => { e.stopPropagation(); await window.panel.export.open(file, true); };
  card.append(name, dir);
  card.onclick = async () => {
    const r = await window.panel.export.open(file);
    if (!r.ok) setStatus(r.text);
  };
  anchor.insertAdjacentElement('afterend', card);
  card.scrollIntoView({ block: 'nearest' });
}
messages.addEventListener('click', onWordClick);

function setStatus(text) { $('status').textContent = text; }
// 长任务跑完弹系统通知：人正看着面板就别打扰
function notifyDone(text) {
  if (document.hasFocus()) return;
  try {
    const n = new Notification('团队 Agent 工作台', { body: text });
    n.onclick = () => window.panel.win.focus();
  } catch (e) {
    console.warn('系统通知不可用', e);
  }
}
let turnActive = false;
function setTurnActive(active) {
  turnActive = active;
  $('btn-send').disabled = active;
  $('btn-interrupt').classList.toggle('hidden', !active);
  if (active) showPending(); else hidePending();
}
// 回合进行中切走会丢输出，先确认
function confirmSwitch() {
  return !turnActive || confirm('当前回合仍在进行，切换后它的输出将不再显示。仍要切换吗？');
}

// ---------- 会话历史 ----------
function fmtTime(s) {
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d)) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// 统一的会话列表渲染：清洗标题 + 按 今天/昨天/近7天/更早 分组
function cleanTitle(s) {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  if (!t || t.startsWith('<') || t.startsWith('Caveat:') || t.startsWith('[Image')
    || /^[A-Za-z]:\\/.test(t) || t.startsWith('file://') || t.startsWith('http')) return null;
  return t.slice(0, 60);
}
function renderSessionList(entries, onClick, activeId) {
  const list = $('thread-list');
  list.innerHTML = '';
  const now = new Date();
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groupOf = (ms) => ms >= day0 ? '今天' : ms >= day0 - 86400000 ? '昨天' : ms >= day0 - 6 * 86400000 ? '近 7 天' : '更早';
  let lastGroup = null;
  for (const e of entries) {
    const g = groupOf(e.time);
    if (g !== lastGroup) {
      lastGroup = g;
      const gh = document.createElement('div');
      gh.className = 'thread-group';
      gh.textContent = g;
      list.appendChild(gh);
    }
    const div = document.createElement('div');
    div.className = 'thread-item' + (e.id === activeId ? ' on' : '');
    div.dataset.id = e.id;
    const n = document.createElement('div');
    n.className = 'n';
    n.textContent = e.title || '（未命名会话）';
    const d = document.createElement('div');
    d.className = 'd';
    const dt = new Date(e.time);
    const p = (x) => String(x).padStart(2, '0');
    d.textContent = (g === '今天' || g === '昨天')
      ? `${p(dt.getHours())}:${p(dt.getMinutes())}`
      : `${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
    div.append(n, d);
    div.onclick = () => onClick(e.id);
    list.appendChild(div);
  }
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'thread-item';
    empty.innerHTML = '<div class="d">暂无历史会话</div>';
    list.appendChild(empty);
  }
  applyThreadFilter(); // 重渲染后重新套用当前关键词（两个引擎共用这套渲染）
}
// 会话搜索：纯本地过滤，组内无可见项则组头一并隐藏
function applyThreadFilter() {
  const q = $('thread-search').value.trim().toLowerCase();
  let group = null;
  let groupHit = false;
  for (const el of $('thread-list').children) {
    if (el.classList.contains('thread-group')) {
      if (group) group.classList.toggle('hidden', !groupHit);
      group = el;
      groupHit = false;
    } else {
      const title = el.querySelector('.n')?.textContent || '';
      const hit = !q || title.toLowerCase().includes(q);
      el.classList.toggle('hidden', !hit);
      if (hit) groupHit = true;
    }
  }
  if (group) group.classList.toggle('hidden', !groupHit);
}
$('thread-search').addEventListener('input', applyThreadFilter);

async function loadThreads() {
  if (engine !== 'codex') return;
  try {
    const r = await window.panel.codex.request('thread/list', { limit: 40 });
    if (engine !== 'codex') return; // 等待期间用户切走了，别覆盖对方的列表
    const entries = (r?.data || []).map((t) => ({
      id: t.id,
      title: cleanTitle(t.name) || cleanTitle(t.preview),
      time: Date.parse(t.recencyAt || t.updatedAt || t.createdAt) || 0,
    }));
    renderSessionList(entries, openThread, threadId);
  } catch (e) {
    console.warn('thread/list 失败', e);
  }
}
function markActiveThread() {
  document.querySelectorAll('.thread-item').forEach((x) => x.classList.toggle('on', x.dataset.id === threadId));
}
function renderHistoryItem(item) {
  const t = item?.type;
  if (t === 'userMessage') addMsg('user', item.text || '');
  else if (t === 'agentMessage') addMsg('agent', item.text || '');
  else if (t && t !== 'reasoning') {
    const { label, detail } = itemLabel(item);
    if (label) addChip(label, detail);
  }
}
async function openThread(id) {
  if (!id || id === threadId) return;
  if (!confirmSwitch()) return;
  try {
    setStatus('正在恢复会话…');
    const read = await window.panel.codex.request('thread/read', { threadId: id, includeTurns: true });
    const r = await window.panel.codex.request('thread/resume', { threadId: id });
    threadId = id;
    currentTurnId = null;
    agentBubble = null;
    setTurnActive(false);
    messages.innerHTML = '';
    const th = read?.thread;
    for (const turn of th?.turns || []) {
      for (const item of turn?.items || []) renderHistoryItem(item);
    }
    addMsg('sys', '已恢复会话');
    $('chat-model').textContent = `Codex · ${r?.model || '?'} · ${r?.cwd || ''}`;
    if (modelCatalog.length && r?.model) {
      const opt = [...$('sel-model').options].find((o) => o.value === r.model);
      if (opt) { $('sel-model').value = r.model; fillEfforts(); }
    }
    setStatus(`会话已恢复 · thread ${String(id).slice(0, 8)}…`);
    markActiveThread();
  } catch (e) {
    addMsg('sys', '恢复会话失败：' + e.message);
    setStatus('恢复会话失败');
  }
}

// ---------- Codex 会话 ----------
async function startThread() {
  try {
    setStatus('正在启动 Codex 会话…');
    const r = await window.panel.codex.start();
    threadId = r.threadId;
    currentTurnId = null;
    agentBubble = null;
    messages.innerHTML = '';
    $('chat-model').textContent = `Codex · ${r.model || '?'} · ${cfg.cwd}`;
    setStatus(`会话就绪 · thread ${String(threadId).slice(0, 8)}…`);
    addMsg('sys', '新会话已建立');
    loadModels(r.model);
    loadThreads();
  } catch (e) {
    setStatus('Codex 启动失败：' + e.message);
    addMsg('sys', 'Codex 启动失败：' + e.message + '（确认本机已装 codex CLI 且已登录）');
  }
}

// 模型目录与切换：model/list 拉目录，turn/start 按回合传 model/effort
let modelCatalog = [];
async function loadModels(currentModel) {
  try {
    const r = await window.panel.codex.request('model/list', {});
    modelCatalog = (r?.data || []).filter((m) => !m.hidden);
    const sel = $('sel-model');
    sel.innerHTML = '';
    for (const m of modelCatalog) {
      const o = document.createElement('option');
      o.value = m.model || m.id;
      o.textContent = (m.displayName || m.model) + (m.isDefault ? '（默认）' : '');
      sel.appendChild(o);
    }
    // 预选当前会话模型（否则选官方默认），并联动填充力度档
    const cur = modelCatalog.find((m) => (m.model || m.id) === currentModel)
      || modelCatalog.find((m) => m.isDefault) || modelCatalog[0];
    if (cur) sel.value = cur.model || cur.id;
    fillEfforts();
  } catch (e) {
    console.warn('model/list 失败', e);
  }
}
function fillEfforts() {
  const chosen = modelCatalog.find((m) => (m.model || m.id) === $('sel-model').value);
  const sel = $('sel-effort');
  sel.innerHTML = '<option value="">力度：默认</option>';
  for (const ef of chosen?.supportedReasoningEfforts || []) {
    const val = typeof ef === 'string' ? ef : (ef.reasoningEffort || '');
    if (!val) continue;
    const o = document.createElement('option');
    o.value = val;
    o.textContent = '力度：' + val + ((chosen.defaultReasoningEffort === val) ? '（默认）' : '');
    if (ef.description) o.title = ef.description;
    sel.appendChild(o);
  }
}
$('sel-model').onchange = fillEfforts;

// ---------- 引擎切换（Codex / Claude Code） ----------
let engine = 'codex';
let claudeSessionId = null;
const CLAUDE_MODELS = [
  ['', '模型：默认'],
  ['claude-fable-5', 'Fable 5'],
  ['claude-opus-5', 'Opus 5'],
  ['claude-sonnet-5', 'Sonnet 5'],
  ['haiku', 'Haiku 4.5'],
];
function applyEngine(val, { silent } = {}) {
  engine = val;
  $('sel-engine').value = val;
  const selM = $('sel-model');
  if (val === 'kimi') {
    selM.innerHTML = '<option value="">模型：默认</option>';
    $('sel-effort').classList.add('hidden');
    $('chat-model').textContent = `Kimi Code · ${cfg.cwd}`;
    if (!silent) addMsg('sys', '已切到 Kimi Code。注意：自动批准模式，文件与命令均自动执行。');
    const list = $('thread-list');
    list.innerHTML = '<div class="thread-item"><div class="d">Kimi 会话历史列表暂不支持——连续对话自动接续最近会话，「新会话」重开</div></div>';
    return;
  }
  if (val === 'claude') {
    selM.innerHTML = '';
    for (const [v, label] of CLAUDE_MODELS) {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      selM.appendChild(o);
    }
    $('sel-effort').classList.add('hidden');
    $('chat-model').textContent = `Claude Code · ${cfg.cwd}`;
    if (!silent) addMsg('sys', '已切到 Claude Code');
    loadClaudeSessions();
  } else {
    $('sel-effort').classList.remove('hidden');
    $('chat-model').textContent = 'Codex';
    if (!silent) addMsg('sys', '已切回 Codex');
    if (!threadId) startThread(); // 冷启动到 Codex 时才拉起会话
    else { loadModels(); loadThreads(); }
  }
}
$('sel-engine').onchange = () => {
  // 取消时把下拉值改回原引擎，别让它停在没生效的选项上
  if (!confirmSwitch()) { $('sel-engine').value = engine; return; }
  applyEngine($('sel-engine').value);
};

// Claude 会话历史（与终端 claude 同池：~/.claude/projects/<当前工作目录>/）
async function loadClaudeSessions() {
  if (engine !== 'claude') return;
  const r = await window.panel.claude.listSessions();
  if (engine !== 'claude') return; // 等待期间用户切走了，别覆盖对方的列表
  const entries = (r?.data || []).map((s) => ({
    id: s.id,
    title: cleanTitle(s.preview),
    time: s.mtime || 0,
  }));
  renderSessionList(entries, openClaudeSession, claudeSessionId);
}
async function openClaudeSession(id) {
  if (!confirmSwitch()) return;
  const r = await window.panel.claude.openSession(id);
  if (!r.ok) { addMsg('sys', '打开会话失败: ' + r.text); return; }
  claudeSessionId = id;
  messages.innerHTML = '';
  agentBubble = null;
  setTurnActive(false);
  for (const it of r.items) {
    if (it.role === 'user') addMsg('user', it.text);
    else if (it.role === 'assistant') addMsg('agent', it.text);
    else addChip('调用工具', prettyTool(it.text));
  }
  addMsg('sys', '已恢复会话');
  document.querySelectorAll('.thread-item').forEach((x) => x.classList.toggle('on', x.dataset.id === id));
}

// 输入框自动长高（上限 180px），清空时回落
function autoGrow() {
  const el = $('input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 180) + 'px';
}
function clearInput() {
  $('input').value = '';
  autoGrow();
}
async function send() {
  const text = $('input').value.trim();
  if (!text) return;
  clearDraft();
  if (engine === 'kimi') {
    clearInput();
    addMsg('user', text);
    agentBubble = null;
    setTurnActive(true);
    const r = await window.panel.kimi.send(text, $('sel-model').value || undefined);
    if (!r.ok) { addMsg('sys', 'Kimi 发送失败：' + r.text); setTurnActive(false); }
    return;
  }
  if (engine === 'claude') {
    clearInput();
    addMsg('user', text);
    agentBubble = null;
    setTurnActive(true);
    const r = await window.panel.claude.send(text, $('sel-model').value || undefined);
    if (!r.ok) { addMsg('sys', 'Claude 发送失败：' + r.text); setTurnActive(false); }
    return;
  }
  if (!threadId) return;
  clearInput();
  addMsg('user', text);
  agentBubble = null;
  setTurnActive(true);
  try {
    const params = { threadId, input: [{ type: 'text', text }] };
    if ($('sel-model').value) params.model = $('sel-model').value;
    if ($('sel-effort').value) params.effort = $('sel-effort').value;
    const r = await window.panel.codex.request('turn/start', params);
    currentTurnId = r.turn?.id ?? currentTurnId;
  } catch (e) {
    addMsg('sys', '发送失败：' + e.message);
    setTurnActive(false);
  }
}

// Kimi stream-json 事件渲染（消息级：user/assistant/tool 三类 + 退出事件）
window.panel.kimi.onEvent((m) => {
  if (engine !== 'kimi') return;
  if (m.role === 'assistant') {
    const t = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? m.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '';
    if (t) appendAgent(t);
    for (const tc of m.tool_calls || []) {
      const name = tc.function?.name || tc.name || '工具';
      const args = tc.function?.arguments || JSON.stringify(tc.arguments || tc.input || '');
      addChip('调用工具', prettyTool(`${name} ${String(args).slice(0, 2000)}`));
      agentBubble = null;
    }
  } else if (m.role === '_exit') {
    setTurnActive(false);
    agentBubble = null;
    if (m.error) {
      addMsg('sys', 'Kimi 启动失败：' + m.error + '（确认本机已装 kimi CLI 且已登录：pip install kimi-cli 后 kimi login）');
      notifyDone('Kimi 异常：启动失败（' + m.error + '）');
    } else if (m.code === 0) {
      setStatus('Kimi 回合完成');
      notifyDone('Kimi 回合完成');
    } else if (m.code === 75) {
      addMsg('sys', 'Kimi 临时性失败（限流/超时），稍后重试');
      notifyDone('Kimi 异常：临时性失败（限流/超时），稍后重试');
    } else {
      addMsg('sys', `kimi 进程退出（code ${m.code}）——确认已登录（终端跑 kimi login）`);
      notifyDone(`Kimi 异常：进程退出（code ${m.code}）`);
    }
  }
  // role === 'user' / 'tool' 的回显不重复渲染
});

// Claude stream-json 事件渲染
window.panel.claude.onEvent((m) => {
  if (engine !== 'claude') return;
  if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
    claudeSessionId = m.session_id;
  } else if (m.type === 'assistant') {
    for (const block of m.message?.content || []) {
      if (block.type === 'text' && block.text) {
        appendAgent(block.text);
      } else if (block.type === 'tool_use') {
        const input = JSON.stringify(block.input || {});
        addChip('调用工具', prettyTool(`${block.name} ${input.slice(0, 2000)}`));
        agentBubble = null;
      }
    }
  } else if (m.type === 'result') {
    setTurnActive(false);
    agentBubble = null;
    setStatus(`Claude 回合完成 · ${m.num_turns ?? '?'} 步 · ${((m.duration_ms ?? 0) / 1000).toFixed(1)}s`);
    notifyDone('Claude 回合完成');
    loadClaudeSessions();
  } else if (m.type === 'exit') {
    setTurnActive(false);
    if (m.code) {
      addMsg('sys', `claude 进程退出（code ${m.code}）——确认本机 claude 已登录`);
      notifyDone(`Claude 异常：进程退出（code ${m.code}）`);
    }
  }
});

function itemLabel(item) {
  const t = item?.type || item?.itemType || '';
  const MAP = {
    commandExecution: '执行命令',
    fileChange: '改动文件',
    mcpToolCall: '调用工具',
    webSearch: '联网搜索',
    reasoning: '思考',
    agentMessage: '',
    userMessage: '',
    plan: '计划',
  };
  const label = MAP[t] !== undefined ? MAP[t] : t;
  let detail = '';
  if (t === 'commandExecution') detail = (item.command || '').slice(0, 2000);
  else if (t === 'mcpToolCall') detail = [item.server, item.tool].filter(Boolean).join(' / ');
  else if (t === 'fileChange') detail = (item.changes || []).map((c) => c.path).join(', ').slice(0, 2000);
  return { label, detail };
}

window.panel.codex.onEvent((evt) => {
  if (evt.kind === 'bridge') {
    addMsg('sys', 'codex app-server 已退出（exit ' + (evt.params?.code ?? '?') + '），点「新会话」重启');
    notifyDone(`Codex 异常：app-server 已退出（exit ${evt.params?.code ?? '?'}），点「新会话」重启`);
    setTurnActive(false);
    return;
  }
  if (evt.kind === 'serverRequest') { handleServerRequest(evt); return; }
  const { method, params } = evt;
  // 切换会话后忽略旧会话的迟到事件
  if (params?.threadId && threadId && params.threadId !== threadId) {
    if (method === 'thread/name/updated') loadThreads();
    return;
  }
  if (method === 'thread/name/updated') { loadThreads(); return; }
  if (method === 'turn/started') {
    currentTurnId = params?.turn?.id ?? currentTurnId;
  } else if (method === 'item/agentMessage/delta') {
    appendAgent(params?.delta ?? '');
  } else if (method === 'item/started') {
    const { label, detail } = itemLabel(params?.item);
    if (label) addChip(label, detail);
    if (params?.item?.type === 'agentMessage') agentBubble = null;
  } else if (method === 'item/completed') {
    // agentMessage 完整文本以 completed 为准（无 delta 场景兜底）
    const item = params?.item;
    if (item?.type === 'agentMessage' && item.text && (!agentBubble || !agentBubble.dataset.raw)) {
      if (!agentBubble) agentBubble = addMsg('agent', '');
      agentBubble.dataset.raw = item.text;
      mdRender(agentBubble);
    }
  } else if (method === 'turn/completed') {
    setTurnActive(false);
    agentBubble = null;
    const u = params?.turn?.usage;
    if (u) setStatus(`回合完成 · tokens in ${u.inputTokens ?? u.input_tokens ?? '?'} / out ${u.outputTokens ?? u.output_tokens ?? '?'}`);
    notifyDone('Codex 回合完成');
    loadThreads();
  } else if (method === 'error') {
    addMsg('sys', '错误：' + (params?.message || JSON.stringify(params)));
    setTurnActive(false);
  } else if (method === 'thread/tokenUsage/updated') {
    const t = params?.tokenUsage?.total ?? params?.total;
    const i = t?.inputTokens ?? t?.input_tokens ?? t?.input;
    const o = t?.outputTokens ?? t?.output_tokens ?? t?.output;
    // 字段认不出来就不刷状态栏，别把 JSON 原文糊上去
    if (i != null || o != null) setStatus(`累计 tokens 入 ${i ?? '?'} / 出 ${o ?? '?'}`);
  }
});

// ---------- Claude 审批卡片（--permission-prompt-tool 经主进程本地 MCP 服务转来） ----------
const claudeSessionAllowed = new Set(); // 「本会话均批准」按工具名放行，claude 新会话时清空
function claudeApprovalText(toolName, input) {
  if (toolName === 'Bash') return input?.command || '';
  if (input?.file_path) return input.file_path;
  const s = JSON.stringify(input || {});
  return s === '{}' ? '' : s.slice(0, 400);
}
window.panel.claude.onApproval(({ id, toolName, input }) => {
  if (claudeSessionAllowed.has(toolName)) {
    window.panel.claude.respondApproval(id, true);
    addChip('审批', `自动批准（本会话已放行 ${toolName}）`);
    return;
  }
  hidePending();
  const div = document.createElement('div');
  div.className = 'approval';
  const title = document.createElement('div');
  title.textContent = '⚠️ Claude 请求批准：' + (toolName === 'Bash' ? '执行命令' : toolName);
  div.appendChild(title);
  const detail = claudeApprovalText(toolName, input);
  if (detail) {
    const pre = document.createElement('pre');
    pre.textContent = detail;
    div.appendChild(pre);
  }
  const btns = document.createElement('div');
  btns.className = 'btns';
  const mk = (label, allow, forSession, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => {
      if (forSession) claudeSessionAllowed.add(toolName);
      window.panel.claude.respondApproval(id, allow);
      div.remove();
      addChip('审批', `${label}（${toolName}）`);
    };
    return b;
  };
  btns.append(mk('批准', true, false), mk('本会话均批准', true, true, 'ghost'), mk('拒绝', false, false, 'warn'));
  div.appendChild(btns);
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
});

// ---------- 审批（M2 提前量：批准/拒绝按钮） ----------
function handleServerRequest(evt) {
  const { id, method, params } = evt;
  const isApproval = /requestApproval|Approval/i.test(method);
  if (!isApproval) {
    window.panel.codex.respond(id, undefined, { code: -32601, message: '面板暂不支持该请求：' + method });
    addMsg('sys', `Codex 发来暂不支持的请求 ${method}，已自动拒绝`);
    return;
  }
  const isV1 = method === 'execCommandApproval' || method === 'applyPatchApproval';
  const div = document.createElement('div');
  div.className = 'approval';
  const title = document.createElement('div');
  title.textContent = '⚠️ Codex 请求批准：' + (method.includes('command') || method.includes('exec') ? '执行命令' : method.includes('ile') ? '改动文件' : method);
  div.appendChild(title);
  const pre = document.createElement('pre');
  const p = params || {};
  pre.textContent = (p.command || (Array.isArray(p.changes) && p.changes.map((c) => c.path).join('\n')) || JSON.stringify(p).slice(0, 400));
  div.appendChild(pre);
  const btns = document.createElement('div');
  btns.className = 'btns';
  const mk = (label, decision, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => {
      const d = isV1 ? { accept: 'approved', acceptForSession: 'approved_for_session', decline: 'denied' }[decision] : decision;
      window.panel.codex.respond(id, { decision: d });
      div.remove();
      addChip('审批', `${label}（${method}）`);
    };
    return b;
  };
  btns.append(mk('批准', 'accept'), mk('本会话均批准', 'acceptForSession', 'ghost'), mk('拒绝', 'decline', 'warn'));
  div.appendChild(btns);
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
}

// ---------- 右侧标签页 ----------
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    // 已在数据库页签时再点一次 = 刷新浏览页
    if (b.dataset.tab === 'db' && b.classList.contains('on') && cfg?.serverUrl) setDbviewSrc(cfg.serverUrl);
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('on', p.id === 'tab-' + b.dataset.tab));
  };
});

async function mcpText(tool, args) {
  const r = await window.panel.mcp.call(tool, args);
  return r.text || '（空）';
}
// ---------- 任务卡片（解析 list_tasks 文本，零手抄编号） ----------
// 服务器格式（tools/tasks.js 33–36 行）：
//   #12【待领取】标题 · 创建 2026-08-28
//   #13【进行中】标题 · 认领人：黄煜炜 · 创建 2026-08-27
//     可选的 detail 行（可能多行）
function parseTasks(text) {
  const t = (text || '').trim();
  const blocks = [];
  for (const line of t.split('\n')) {
    if (/^#\d+【/.test(line)) blocks.push([line]);
    else if (blocks.length) blocks[blocks.length - 1].push(line); // 块内首行之外全算 detail
  }
  if (!blocks.length) {
    // 两个空态原文都以「任务。」收尾，其余认不出的一律回落原文
    return /任务。$/.test(t) ? { empty: t } : null;
  }
  const tasks = [];
  for (const b of blocks) {
    const m = /^#(\d+)【(待领取|进行中|已完成)】(.+) · 创建 (\d{4}-\d{2}-\d{2})$/.exec(b[0]);
    if (!m) return null; // 任何块不匹配 → 整段回落原文，别糊脸
    let title = m[3];
    let claimant = null;
    // 标题本身可能含 ` · `，所以用贪婪 .* 从右往左剥认领人后缀
    const c = /^(.*) · 认领人：(.+)$/.exec(title);
    if (c) { title = c[1]; claimant = c[2]; }
    tasks.push({ id: m[1], status: m[2], title, claimant, date: m[4], detail: b.slice(1).join('\n').trim() });
  }
  return { tasks };
}

const STATUS_CLS = { 待领取: 'todo', 进行中: 'doing', 已完成: 'done' };
function renderTaskCards(text) {
  const box = $('task-cards');
  box.innerHTML = '';
  const parsed = parseTasks(text);
  if (!parsed) { // 保底：服务器格式一变就展示原文
    const pre = document.createElement('pre');
    pre.className = 'raw-fallback';
    pre.textContent = text;
    box.appendChild(pre);
    return;
  }
  if (parsed.empty) {
    const d = document.createElement('div');
    d.className = 'cards-empty';
    d.textContent = parsed.empty;
    box.appendChild(d);
    return;
  }
  for (const t of parsed.tasks) {
    const card = document.createElement('div');
    card.className = 'task-card';
    const head = document.createElement('div');
    head.className = 'tc-head';
    const id = document.createElement('span');
    id.className = 'tc-id';
    id.textContent = '#' + t.id;
    const st = document.createElement('span');
    st.className = 'tc-st s-' + (STATUS_CLS[t.status] || 'todo');
    st.textContent = t.status;
    const ti = document.createElement('span');
    ti.className = 'tc-title';
    ti.textContent = t.title;
    head.append(id, st, ti);
    card.appendChild(head);
    const meta = document.createElement('div');
    meta.className = 'tc-meta';
    meta.textContent = (t.claimant ? `认领人：${t.claimant} · ` : '') + '创建 ' + t.date;
    card.appendChild(meta);
    if (t.detail) {
      const de = document.createElement('div');
      de.className = 'tc-detail';
      de.dataset.raw = t.detail;
      mdRender(de, false); // 详情按 Markdown 渲染，不挂气泡按钮
      card.appendChild(de);
    }
    if (t.status === '待领取' || t.status === '进行中') {
      const btns = document.createElement('div');
      btns.className = 'tc-btns';
      const b = document.createElement('button');
      if (t.status === '待领取') {
        b.textContent = '认领';
        b.onclick = () => taskAction('claim_task', { task_id: Number(t.id) });
      } else {
        b.textContent = '交成果';
        b.className = 'ghost';
        b.onclick = () => submitForTask(Number(t.id));
      }
      btns.appendChild(b);
      card.appendChild(btns);
    }
    box.appendChild(card);
  }
}

// 任务操作：操作反馈进一行操作条，操作完自动刷新卡片
async function refreshTasks() {
  renderTaskCards(await mcpText('list_tasks', {}));
}
async function taskAction(tool, args) {
  const out = $('tasks-out');
  out.textContent = '请求中…';
  out.textContent = await mcpText(tool, args);
  await refreshTasks();
}
function submitForTask(id) {
  const summary = $('task-summary').value.trim();
  if (!summary) {
    $('tasks-out').textContent = '⚠ 先在上面「成果摘要」填一句成果说明，再点交成果';
    $('task-summary').focus();
    return;
  }
  $('task-summary').value = '';
  taskAction('submit_result', { task_id: id, summary });
}
$('tasks-refresh').onclick = async () => {
  $('tasks-out').textContent = '请求中…';
  await refreshTasks();
  $('tasks-out').textContent = '任务列表已刷新';
};
$('task-submit').onclick = () => { // 独立成果：不带任务号，只带摘要
  const summary = $('task-summary').value.trim();
  if (!summary) {
    $('tasks-out').textContent = '⚠ 先在「成果摘要」填一句成果说明，再点提交独立成果';
    $('task-summary').focus();
    return;
  }
  $('task-summary').value = '';
  taskAction('submit_result', { summary });
};
$('task-create').onclick = () => {
  const title = $('task-title').value.trim();
  if (!title) { $('tasks-out').textContent = '⚠ 先在「新任务标题」输入框填标题，再点建任务'; return; }
  $('task-title').value = '';
  taskAction('create_task', { title });
};
// ---------- 成果卡片（list_results，点开读 Markdown 正文） ----------
// 服务器格式：每条首行 `№<id> <日期> · <提交人> · <关联> · <有正文|无正文>`，随后缩进的摘要行
function parseResults(text) {
  const t = (text || '').trim();
  const blocks = [];
  for (const line of t.split('\n')) {
    if (/^№\d+ /.test(line)) blocks.push([line]);
    else if (blocks.length) blocks[blocks.length - 1].push(line);
  }
  if (!blocks.length) return /成果记录。$/.test(t) ? { empty: t } : null;
  const items = [];
  for (const b of blocks) {
    const m = /^№(\d+) (\d{4}-\d{2}-\d{2}) · (.+) · (有正文|无正文)$/.exec(b[0]);
    if (!m) return null; // 格式一变整段回落原文
    // m[3] 是「提交人 · 关联任务」，提交人在最左，按第一个 " · " 切
    const rest = m[3];
    const i = rest.indexOf(' · ');
    items.push({
      id: m[1],
      date: m[2],
      submitter: i >= 0 ? rest.slice(0, i) : rest,
      relation: i >= 0 ? rest.slice(i + 3) : '',
      hasBody: m[4] === '有正文',
      summary: b.slice(1).join('\n').trim(),
    });
  }
  return { items };
}

async function toggleResultBody(card, id) {
  const body = card.querySelector('.rc-body');
  if (body) { body.classList.toggle('hidden'); return; }
  const div = document.createElement('div');
  div.className = 'rc-body';
  div.textContent = '读取正文中…';
  card.appendChild(div);
  const raw = await mcpText('list_results', { id: Number(id) });
  // 正文在分隔线之后；分隔线不在就整段回落原文
  const i = raw.indexOf('────── 正文 ──────');
  if (i < 0) {
    div.textContent = '';
    const pre = document.createElement('pre');
    pre.className = 'raw-fallback';
    pre.textContent = raw;
    div.appendChild(pre);
    return;
  }
  div.dataset.raw = raw.slice(i + '────── 正文 ──────'.length).trim();
  mdRender(div); // 复用现有 Markdown 渲染管道（含 DOMPurify）
}

function renderResultCards(text) {
  const box = $('results-cards');
  box.innerHTML = '';
  const parsed = parseResults(text);
  if (!parsed) {
    const pre = document.createElement('pre');
    pre.className = 'raw-fallback';
    pre.textContent = text;
    box.appendChild(pre);
    return;
  }
  if (parsed.empty) {
    const d = document.createElement('div');
    d.className = 'cards-empty';
    d.textContent = parsed.empty;
    box.appendChild(d);
    return;
  }
  for (const r of parsed.items) {
    const card = document.createElement('div');
    card.className = 'task-card result-card';
    const head = document.createElement('div');
    head.className = 'tc-head';
    const id = document.createElement('span');
    id.className = 'tc-id';
    id.textContent = '№' + r.id;
    const who = document.createElement('span');
    who.className = 'tc-title';
    who.textContent = r.submitter;
    const st = document.createElement('span');
    st.className = 'tc-st ' + (r.hasBody ? 's-todo' : 's-done');
    st.textContent = r.hasBody ? '有正文' : '无正文';
    head.append(id, who, st);
    card.appendChild(head);
    const meta = document.createElement('div');
    meta.className = 'tc-meta';
    meta.textContent = r.relation + ' · ' + r.date;
    card.appendChild(meta);
    if (r.summary) {
      const s = document.createElement('div');
      s.className = 'tc-detail';
      s.dataset.raw = r.summary;
      mdRender(s, false); // 摘要常被写成 Markdown，按 Markdown 渲染
      card.appendChild(s);
    }
    head.onclick = () => toggleResultBody(card, r.id);
    meta.onclick = () => toggleResultBody(card, r.id);
    box.appendChild(card);
  }
}
$('results-cards').addEventListener('click', onCopyClick); // 正文里的复制按钮也生效
$('results-cards').addEventListener('click', onWordClick); // 成果正文也能一键出 Word
$('results-refresh').onclick = async () => {
  $('results-out').textContent = '请求中…';
  renderResultCards(await mcpText('list_results', {}));
  $('results-out').textContent = '成果列表已刷新，点卡片展开正文';
};

// ---------- 数据库页签（内嵌浏览页，普通 iframe） ----------
const dbview = $('dbview');
let dbviewTimer = null;
function setDbviewSrc(url) {
  $('dbview-err').classList.add('hidden');
  dbview.src = url;
  clearTimeout(dbviewTimer);
  dbviewTimer = setTimeout(() => {
    $('dbview-err-msg').textContent = `浏览页 8 秒内未加载出来\n确认 Tailscale 在线、服务器地址正确：${cfg?.serverUrl || ''}`;
    $('dbview-err').classList.remove('hidden');
  }, 8000);
}
dbview.addEventListener('load', () => {
  if (dbview.src && dbview.src !== 'about:blank') {
    clearTimeout(dbviewTimer);
    $('dbview-err').classList.add('hidden');
  }
});
$('dbview-retry').onclick = () => setDbviewSrc(cfg.serverUrl);

// ---------- 设置 ----------
$('btn-settings').onclick = () => $('settings').classList.toggle('hidden');
$('cfg-save').onclick = async () => {
  cfg = await window.panel.config.set({
    serverUrl: $('cfg-url').value.trim(),
    token: $('cfg-token').value.trim(),
    cwd: $('cfg-cwd').value.trim(),
    engine: $('cfg-engine').value,
  });
  setDbviewSrc(cfg.serverUrl);
  $('settings').classList.add('hidden');
  addMsg('sys', '设置已保存；改了工作目录的话点「新会话」生效');
};
function newSession() {
  if (!confirmSwitch()) return;
  if (engine === 'kimi') {
    window.panel.kimi.newSession();
    messages.innerHTML = '';
    agentBubble = null;
    setTurnActive(false);
    addMsg('sys', 'Kimi 新会话已就绪');
    return;
  }
  if (engine === 'claude') {
    window.panel.claude.newSession();
    claudeSessionId = null;
    claudeSessionAllowed.clear(); // 「本会话均批准」随会话作废
    messages.innerHTML = '';
    agentBubble = null;
    setTurnActive(false);
    addMsg('sys', 'Claude 新会话已就绪');
    loadClaudeSessions();
  } else {
    startThread();
  }
}
$('btn-newthread').onclick = newSession;
$('btn-newthread2').onclick = newSession;
$('btn-send').onclick = send;
$('btn-interrupt').onclick = () => {
  if (engine === 'kimi') { window.panel.kimi.interrupt(); setTurnActive(false); return; }
  if (engine === 'claude') { window.panel.claude.interrupt(); setTurnActive(false); return; }
  if (threadId && currentTurnId) window.panel.codex.request('turn/interrupt', { threadId, turnId: currentTurnId });
};
// Enter 发送 / Shift+Enter 换行；输入法组字期间的回车（选词）绝不能触发发送
$('input').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});

// ---------- 草稿保留（关掉面板再开还在，发送后清空） ----------
function clearDraft() {
  try { localStorage.removeItem('draft'); } catch { /* 忽略 */ }
}
$('input').addEventListener('input', () => {
  autoGrow();
  try { localStorage.setItem('draft', $('input').value); } catch { /* 忽略 */ }
});
try {
  const d = localStorage.getItem('draft');
  if (d) { $('input').value = d; autoGrow(); }
} catch { /* 忽略 */ }

// ---------- 布局：三栏拖拽调宽 + 折叠（localStorage 记忆） ----------
const layout = (() => {
  let s = { leftW: 230, rightW: 520, leftC: false, rightC: false };
  try { s = { ...s, ...JSON.parse(localStorage.getItem('layout') || '{}') }; } catch { /* 忽略 */ }
  return s;
})();
const paneL = $('pane-threads');
const paneR = $('pane-side');
function applyLayout() {
  paneL.classList.toggle('collapsed', layout.leftC);
  paneR.classList.toggle('collapsed', layout.rightC);
  paneL.style.width = layout.leftC ? '' : layout.leftW + 'px';
  paneR.style.width = layout.rightC ? '' : layout.rightW + 'px';
  $('split-left').style.display = layout.leftC ? 'none' : '';
  $('split-right').style.display = layout.rightC ? 'none' : '';
  try { localStorage.setItem('layout', JSON.stringify(layout)); } catch { /* 忽略 */ }
}
function bindSplitter(el, getW, setW, dir) {
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = getW();
    el.classList.add('dragging');
    document.body.classList.add('resizing');
    const move = (ev) => setW(startW + dir * (ev.clientX - startX));
    const up = () => {
      el.classList.remove('dragging');
      document.body.classList.remove('resizing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      applyLayout();
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}
bindSplitter($('split-left'), () => layout.leftW, (w) => {
  layout.leftW = Math.min(420, Math.max(160, w));
  paneL.style.width = layout.leftW + 'px';
}, 1);
bindSplitter($('split-right'), () => layout.rightW, (w) => {
  layout.rightW = Math.min(Math.max(280, w), window.innerWidth - 480);
  paneR.style.width = layout.rightW + 'px';
}, -1);
$('threads-collapse').onclick = () => { layout.leftC = true; applyLayout(); };
$('threads-expand').onclick = () => { layout.leftC = false; applyLayout(); };
$('side-collapse').onclick = () => { layout.rightC = true; applyLayout(); };
$('side-expand').onclick = () => { layout.rightC = false; applyLayout(); };
applyLayout();

// ---------- 启动 ----------
(async () => {
  cfg = await window.panel.config.get();
  $('cfg-url').value = cfg.serverUrl;
  $('cfg-token').value = cfg.token;
  $('cfg-cwd').value = cfg.cwd;
  $('cfg-engine').value = cfg.engine || 'codex';
  setDbviewSrc(cfg.serverUrl);
  if (!cfg.token) {
    $('settings').classList.remove('hidden');
    addMsg('sys', '未配置个人 token：任务/成果页与浏览页需要它（右上角设置）。Agent 会话不受影响。');
  }
  if ((cfg.engine || 'codex') === 'claude') {
    applyEngine('claude', { silent: true });
    addMsg('sys', 'Claude Code 就绪，直接输入即开新会话');
    setStatus('Claude Code 就绪');
  } else {
    await startThread();
  }
})();
