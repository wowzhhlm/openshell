/* OpenShell 渲染层：无 Node 权限，仅通过 window.openshell 白名单 API 与本地服务通信 */
const api = window.openshell;
const Fmt = window.SessionFormat;
const Terminal = window.Terminal;
const _FitAddonGlobal = window.FitAddon;
const FitAddon = (_FitAddonGlobal && _FitAddonGlobal.FitAddon) || _FitAddonGlobal;
const TTools = window.TerminalTools;   // 2.4：查找 / 高亮 / 快速命令纯逻辑工具

const SESSIONS_KEY = 'openshell.sessions.v1';
const PREFS_KEY = 'openshell.prefs.v1';
const FW_KEY = 'openshell.forwarding.v1';

const $ = (id) => document.getElementById(id);
const tabs = new Map();
let activeTabId = null;
/* 2.7 多栏分屏：panes 为窗格列表（每个窗格承载一个标签的终端），activePaneId 为当前聚焦窗格 */
const panes = [];
let activePaneId = null;
let paneSeq = 0;
const MAX_PANES = 3;
/* 2.10：侧栏收放需要同步收放原生窗口，过渡期间暂停自动 fit，避免中间尺寸触发终端重排 */
let fitSuppressedUntil = 0;
/* 2.8：标签拖拽分屏的拖拽源与当前落点提示 */
let dragTabId = null;
let dropHint = null;
let tabSeq = 0;
let editingSessionId = null;
let selectedSftpRow = null;
let scriptRunning = false;
let selectedSessionId = null;
let batchImportFiles = [];
let outputPaths = { root: 'D:\\openshell', exports: 'D:\\openshell\\导出', downloads: 'D:\\openshell\\下载', reports: 'D:\\openshell\\报告' };
/* 2.4 终端工具状态：查找栏 */
let findState = { query: '', caseSensitive: false, matches: [], index: -1, tabId: null };

function loadJSON(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}
function saveJSON(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
function status(text) { $('status-left').textContent = text; }
function posixDirname(p) {
  const parts = String(p || '').split('/');
  parts.pop();
  return parts.join('/') || '/';
}
function posixJoin(base, name) {
  return String(base || '').replace(/\/$/, '') + '/' + String(name);
}
function formatBytes(n) {
  if (!n && n !== 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + ' ' + units[i];
}

/* ---------------- 通用弹窗拖动（新建会话 / 设置 / 密码框等所有 modal） ----------------
   用 transform 偏移，不改动 .modal 的 grid 居中布局；限制在窗口内，双击标题栏复位。 */
function readTranslate(el) {
  const m = /translate(?:3d)?\(([^)]+)\)/.exec(el.style.transform || '');
  if (!m) return { x: 0, y: 0 };
  const p = m[1].split(',').map((s) => parseFloat(s.trim()) || 0);
  return { x: p[0] || 0, y: p[1] || 0 };
}
function makeDraggable(box, handle) {
  if (!box || !handle || box.dataset.draggable === '1') return;
  box.dataset.draggable = '1';
  let dragging = false, sx = 0, sy = 0, bx = 0, by = 0, bl = 0, bt = 0;
  const apply = (x, y) => { box.style.transform = `translate(${x}px, ${y}px)`; };
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea, a')) return;
    const o = readTranslate(box), r = box.getBoundingClientRect();
    bx = o.x; by = o.y; bl = r.left - o.x; bt = r.top - o.y;
    sx = e.clientX; sy = e.clientY; dragging = true;
    document.body.classList.add('dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const hh = handle.offsetHeight || 40;
    const minX = 8 - bl, maxX = window.innerWidth - 120 - bl;
    const minY = -bt, maxY = window.innerHeight - hh - 8 - bt;
    apply(Math.max(minX, Math.min(maxX, bx + e.clientX - sx)),
          Math.max(minY, Math.min(maxY, by + e.clientY - sy)));
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; document.body.classList.remove('dragging');
  });
  handle.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input, select, textarea, a')) return;
    apply(0, 0);
  });
}
function initModalDragging() {
  document.querySelectorAll('.modal .modal-box').forEach((box) => makeDraggable(box, box.querySelector('.modal-head')));
}

/* ---------------- 会话连接状态与断开连接 ---------------- */
function sessionTabsFor(sessionId) {
  const out = [];
  tabs.forEach((t) => {
    if (t.session && t.session.id === sessionId) out.push(t);
    else if (t.sessionKey === sessionId) out.push(t);
  });
  return out;
}
function isLive(tab) { return !!tab && (tab.connState === 'connected' || tab.connState === 'connecting'); }
function refreshSessionOps() {
  document.querySelectorAll('.session-item').forEach((row) => {
    const live = sessionTabsFor(row.dataset.id).some(isLive);
    row.classList.toggle('live', live);
    const btn = row.querySelector('.op-disconnect');
    if (btn) { btn.disabled = !live; btn.title = live ? '断开该会话的连接' : '当前没有活动连接'; }
  });
}
/* 断开该会话的所有活动连接：清理主进程资源，保留标签与历史，方便再次连接排查 */
function disconnectSession(s) {
  const list = sessionTabsFor(s.id).filter(isLive);
  if (!list.length) { status('该会话当前没有活动连接'); return; }
  list.forEach((t) => {
    try { api.sshDisconnect(t.id); } catch (_) {}
    if (t.serial) { t.serialReading = false; try { t.serial.close(); } catch (_) {} t.serial = null; }
    t.connState = 'closed';
    if (t.term) t.term.writeln('\x1b[33m[已断开] 已从会话列表手动断开连接；历史记录保留，可再次「连接」或右键「重新连接」。\x1b[0m');
  });
  refreshSessionOps();
  status(`已断开「${s.name || s.host}」的 ${list.length} 个连接`);
}

/* ---------------- 命令复制 / 发送到终端（调试时边查边用） ---------------- */
function copyText(text, label) {
  Promise.resolve(api.writeClipboard(text))
    .then(() => status('已复制' + (label || '内容') + '到剪贴板'))
    .catch(() => status('复制失败'));
}
function sendCommandToTerminal(text) {
  const t = currentTab();
  if (!t || !t.term) { copyText(text, '命令'); status('当前没有终端，命令已复制到剪贴板'); return; }
  if (t.type === 'local') api.localWrite(t.id, text);
  else if (t.ftp) { copyText(text, '命令'); status('FTP 标签不支持直接发送，命令已复制'); return; }
  else api.sshWrite(t.id, text);
  t.term.focus();
  status(`已把「${text}」送到终端光标处（未执行，确认后回车）`);
}

/* ---------------- Linux 命令查询：非模态浮动面板 ----------------
   没有全屏遮罩、不拦截终端点击；可拖动 / 缩放 / 收起 / 半透明，
   位置与尺寸写入 localStorage，下次启动保持，方便固定在一角随查随用。 */
const LINUX_PANEL_KEY = 'openshell.linuxpanel.v1';
function initLinuxPanel() {
  const panel = $('linux-modal'), handle = $('linux-drag-handle'), resizer = $('linux-resize');
  if (!panel || !handle) return;
  const saved = loadJSON(LINUX_PANEL_KEY, null);
  if (saved && typeof saved === 'object') {
    if (Number.isFinite(saved.w)) panel.style.width = Math.max(320, saved.w) + 'px';
    if (Number.isFinite(saved.h)) panel.style.height = Math.max(180, saved.h) + 'px';
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      panel.style.left = Math.max(0, Math.min(saved.x, window.innerWidth - 120)) + 'px';
      panel.style.top = Math.max(0, Math.min(saved.y, window.innerHeight - 40)) + 'px';
      panel.style.right = 'auto';
    }
    if (saved.peek) { panel.classList.add('peek'); $('linux-btn-peek').classList.add('on'); }
    if (saved.minimized) { panel.classList.add('minimized'); $('linux-btn-min').textContent = '▢'; }
  }
  const savePanel = () => {
    const r = panel.getBoundingClientRect();
    saveJSON(LINUX_PANEL_KEY, {
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      peek: panel.classList.contains('peek'), minimized: panel.classList.contains('minimized')
    });
  };
  window.__linuxPanel = { panel, handle, savePanel, reset: () => {
    ['left', 'top', 'right', 'width', 'height'].forEach((k) => { panel.style[k] = ''; });
    panel.classList.remove('minimized', 'peek');
    saveJSON(LINUX_PANEL_KEY, null);
  } };
  // 拖动
  let dragging = false, sx = 0, sy = 0, sl = 0, st = 0;
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea, a')) return;
    const r = panel.getBoundingClientRect();
    panel.style.left = r.left + 'px'; panel.style.top = r.top + 'px'; panel.style.right = 'auto';
    sx = e.clientX; sy = e.clientY; sl = r.left; st = r.top;
    dragging = true; document.body.classList.add('dragging'); e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const hh = handle.offsetHeight || 38;
    panel.style.left = Math.max(0, Math.min(window.innerWidth - 120, sl + e.clientX - sx)) + 'px';
    panel.style.top = Math.max(0, Math.min(window.innerHeight - hh, st + e.clientY - sy)) + 'px';
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false; document.body.classList.remove('dragging'); savePanel();
  });
  handle.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input, select, textarea, a')) return;
    window.__linuxPanel.reset();
  });
  // 缩放
  if (resizer) {
    let resizing = false, rx = 0, ry = 0, rw = 0, rh = 0;
    resizer.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const r = panel.getBoundingClientRect();
      panel.style.left = r.left + 'px'; panel.style.top = r.top + 'px'; panel.style.right = 'auto';
      rx = e.clientX; ry = e.clientY; rw = r.width; rh = r.height;
      resizing = true; document.body.classList.add('resizing');
      e.preventDefault(); e.stopPropagation();
    });
    window.addEventListener('mousemove', (e) => {
      if (!resizing) return;
      const left = parseFloat(panel.style.left) || 0, top = parseFloat(panel.style.top) || 0;
      panel.style.width = Math.max(320, Math.min(window.innerWidth - left - 8, rw + e.clientX - rx)) + 'px';
      panel.style.height = Math.max(180, Math.min(window.innerHeight - top - 8, rh + e.clientY - ry)) + 'px';
    });
    window.addEventListener('mouseup', () => {
      if (!resizing) return;
      resizing = false; document.body.classList.remove('resizing'); savePanel();
    });
  }
  // 工具按钮
  $('linux-btn-close').onclick = () => panel.classList.add('hidden');
  $('linux-btn-min').onclick = () => {
    const on = panel.classList.toggle('minimized');
    $('linux-btn-min').textContent = on ? '▢' : '—';
    $('linux-btn-min').title = on ? '展开面板' : '收起为标题栏（不遮挡终端）';
    savePanel();
  };
  $('linux-btn-peek').onclick = () => {
    const on = panel.classList.toggle('peek');
    $('linux-btn-peek').classList.toggle('on', on);
    $('linux-btn-peek').title = on ? '关闭半透明模式' : '半透明模式：鼠标移入恢复清晰，方便看下方终端';
    savePanel();
  };
}

/* ---------------- 会话管理 ---------------- */
function getSessions() { return loadJSON(SESSIONS_KEY, []); }
function saveSessions(list) { saveJSON(SESSIONS_KEY, list); renderSessions(); }
function renderSessions() {
  const tree = $('session-tree');
  tree.textContent = '';
  const query = $('session-filter').value.trim().toLowerCase();
  const groups = new Map();
  getSessions().forEach((s) => {
    if (query && !`${s.name} ${s.host} ${s.user} ${s.group}`.toLowerCase().includes(query)) return;
    const key = s.group || '默认分组';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  });
  if (groups.size === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '12px';
    empty.textContent = '暂无会话';
    tree.appendChild(empty);
    return;
  }
  groups.forEach((items, group) => {
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = group;
    tree.appendChild(title);
    items.forEach((s) => {
      const row = document.createElement('div');
      const live = sessionTabsFor(s.id).some(isLive);
      row.className = 'session-item' + (selectedSessionId === s.id ? ' active' : '') + (live ? ' live' : '');
      row.dataset.id = s.id;
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.dataset.protocol = s.protocol || 'ssh';
      const meta = document.createElement('span');
      meta.className = 'meta';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = (s.name || s.host) + ' ';
      const badge = document.createElement('span');
      badge.className = 'proto-badge';
      badge.textContent = String(s.protocol || 'ssh').toUpperCase();
      name.appendChild(badge);
      const host = document.createElement('span');
      host.className = 'host';
      host.textContent = `${s.user ? s.user + '@' : ''}${s.host}:${s.port}`;
      meta.append(name, host);
      const ops = document.createElement('span');
      ops.className = 'ops';
      const connectBtn = document.createElement('button');
      connectBtn.title = '连接';
      connectBtn.textContent = '连接';
      connectBtn.onclick = (e) => { e.stopPropagation(); connectSession(s); };
      const discBtn = document.createElement('button');
      discBtn.className = 'op-disconnect';
      discBtn.title = live ? '断开该会话的连接' : '当前没有活动连接';
      discBtn.textContent = '断开';
      discBtn.disabled = !live;
      discBtn.onclick = (e) => { e.stopPropagation(); disconnectSession(s); };
      const editBtn = document.createElement('button');
      editBtn.title = '编辑';
      editBtn.textContent = '改';
      editBtn.onclick = (e) => { e.stopPropagation(); openSessionModal(s.id); };
      ops.append(connectBtn, discBtn, editBtn);
      row.append(dot, meta, ops);
      row.onclick = () => { selectedSessionId = s.id; renderSessions(); };
      row.ondblclick = () => connectSession(s);
      tree.appendChild(row);
    });
  });
}
/* ---------------- 会话高级参数（串口 / RLOGIN / RDP / 保持活动 / 日志） ----------------
   与 session-format.js 的 optionDefaults() 共用同一套默认值与校验规则，
   UI 只负责读写表单；实际连接参数由主进程再次校验后使用。 */
function defaultLogging() {
  return { enabled: !!getPrefs().loggingDefault, mode: 'append', timestamp: true, logInput: false };
}
function setOpt(id, value) { const el = $(id); if (el) el.value = value; }
function setOptChecked(id, value) { const el = $(id); if (el) el.checked = !!value; }
function optNum(id, def) { const el = $(id); return el ? (Number(el.value) || def) : def; }
function optVal(id, def) { const el = $(id); return el ? el.value : def; }
function optChk(id, def) { const el = $(id); return el ? !!el.checked : !!def; }

/* 从主进程读取「系统真实存在的串口」填充下拉框。
   没有设备时下拉框不产生任何 COM 选项（仅一个占位项并禁用），
   不再让用户手填并不存在的 COM1..COM20。
   会话里保存过、但当前未检测到的端口号会保留显示并标注，避免丢数据。 */
async function loadSerialPorts(prefer) {
  const sel = $('f-serial-port');
  const hint = $('serial-port-hint');
  if (!sel) return;
  const keep = prefer != null ? String(prefer) : (sel.value || '');
  let ports = [];
  let err = '';
  try {
    const r = await api.listSerialPorts();
    ports = (r && Array.isArray(r.ports)) ? r.ports : [];
    if (r && r.ok === false && r.error) err = String(r.error);
  } catch (e) { err = e.message || String(e); }
  sel.innerHTML = '';
  if (!ports.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '（未检测到可用串口设备）';
    sel.appendChild(o);
    if (hint) hint.textContent = '未检测到本机串口设备：下拉框没有可选项。请插入 USB 转串口线/串口设备后点右侧「刷新」。' +
      (err ? '（检测提示：' + err + '）' : '');
  } else {
    ports.forEach((p) => {
      const o = document.createElement('option');
      o.value = p.id || '';
      o.textContent = p.label || p.id;
      sel.appendChild(o);
    });
    if (hint) hint.textContent = '已从系统检测到 ' + ports.length + ' 个串口：' +
      ports.map((p) => p.id).join('、') + '。插拔设备后可点「刷新」。';
  }
  if (keep) {
    const exists = [...sel.options].some((o) => o.value === keep);
    if (!exists) {
      const o = document.createElement('option');
      o.value = keep;
      o.textContent = keep + '（当前未检测到）';
      sel.insertBefore(o, sel.firstChild);
    }
    sel.value = keep;
  }
  if (!sel.value && sel.options.length) sel.selectedIndex = 0;
  // 没有设备且会话也没保存过端口时，下拉框彻底禁用，符合「无可选项」
  sel.disabled = ports.length === 0 && !keep;
}

function fillSessionOptions(s) {
  const o = Fmt.optionDefaults(s || {});
  const ser = o.params.serial, rl = o.params.rlogin, rdp = o.params.rdp;
  const ka = o.keepalive, lg = o.logging;
  // 端口号由 loadSerialPorts() 按系统实际设备填充，不再写死 COM1
  setOpt('f-serial-baud', ser.baudRate);
  setOpt('f-serial-databits', ser.dataBits);
  setOpt('f-serial-stopbits', ser.stopBits);
  setOpt('f-serial-parity', ser.parity);
  setOpt('f-serial-flow', ser.flowControl);
  setOpt('f-rlogin-speed', rl.terminalSpeed);
  setOpt('f-rdp-window', rdp.windowMode);
  setOpt('f-rdp-width', rdp.width);
  setOpt('f-rdp-height', rdp.height);
  setOpt('f-rdp-reconnect', rdp.smartReconnect ? 'smart' : 'keep');
  setOpt('f-rdp-scaling', rdp.scaling);
  setOpt('f-rdp-depth', rdp.colorDepth);
  setOptChecked('f-rdp-keys', rdp.applyKeyCombinations);
  setOptChecked('f-rdp-drives', rdp.shareDrives);
  setOpt('f-rdp-audio', rdp.audioMode);
  setOptChecked('f-rdp-record', rdp.recordAudio);
  setOptChecked('f-rdp-winauth', rdp.windowsAuth);
  setOptChecked('f-ka-enabled', ka.enabled);
  setOpt('f-ka-interval', ka.interval);
  setOptChecked('f-ka-idle', ka.sendStringOnIdle);
  setOpt('f-ka-idle-interval', ka.idleInterval);
  setOpt('f-ka-idle-string', ka.idleString);
  setOptChecked('f-ka-tcp', ka.tcpKeepAlive);
  setOpt('f-log-mode', lg.mode);
  setOptChecked('f-log-timestamp', lg.timestamp);
  setOptChecked('f-log-input', lg.logInput);
  // 新建会话取全局默认；编辑会话取会话自身配置
  setOptChecked('f-log-enabled', s && s.logging ? lg.enabled : !!getPrefs().loggingDefault);
  // 2.5：代理 / 跳板机
  const px = (s && s.proxy) || {};
  setOptChecked('f-proxy-enabled', !!px.enabled);
  setOpt('f-proxy-type', px.type === 'http' ? 'http' : 'socks5');
  setOpt('f-proxy-host', px.host || '');
  setOpt('f-proxy-port', px.port || 1080);
  setOpt('f-proxy-user', px.user || '');
  const pwp = $('f-proxy-pass');
  if (pwp) { pwp.value = px.pass || ''; pwp.type = 'password'; }
  const jp = (s && s.jump) || {};
  setOptChecked('f-jump-enabled', !!jp.enabled);
}
function readSessionOptions() {
  return {
    params: {
      serial: {
        port: (optVal('f-serial-port', 'COM1') || 'COM1').trim().slice(0, 32),
        baudRate: optNum('f-serial-baud', 115200),
        dataBits: optNum('f-serial-databits', 8),
        stopBits: optNum('f-serial-stopbits', 1),
        parity: optVal('f-serial-parity', 'none'),
        flowControl: optVal('f-serial-flow', 'none')
      },
      rlogin: { terminalSpeed: optNum('f-rlogin-speed', 38400) },
      rdp: {
        windowMode: optVal('f-rdp-window', 'workspace'),
        width: optNum('f-rdp-width', 3120),
        height: optNum('f-rdp-height', 2080),
        smartReconnect: optVal('f-rdp-reconnect', 'smart') === 'smart',
        scaling: optNum('f-rdp-scaling', 200),
        colorDepth: optNum('f-rdp-depth', 32),
        applyKeyCombinations: optChk('f-rdp-keys', true),
        shareDrives: optChk('f-rdp-drives', false),
        audioMode: optVal('f-rdp-audio', 'noplay'),
        recordAudio: optChk('f-rdp-record', true),
        windowsAuth: optChk('f-rdp-winauth', false)
      }
    },
    keepalive: {
      enabled: optChk('f-ka-enabled', true),
      interval: optNum('f-ka-interval', 60),
      sendStringOnIdle: optChk('f-ka-idle', false),
      idleInterval: optNum('f-ka-idle-interval', 0),
      idleString: optVal('f-ka-idle-string', ''),
      tcpKeepAlive: optChk('f-ka-tcp', false)
    },
    logging: {
      enabled: optChk('f-log-enabled', false),
      mode: optVal('f-log-mode', 'append'),
      timestamp: optChk('f-log-timestamp', true),
      logInput: optChk('f-log-input', false)
    },
    proxy: {
      enabled: optChk('f-proxy-enabled', false),
      type: optVal('f-proxy-type', 'socks5') === 'http' ? 'http' : 'socks5',
      host: optVal('f-proxy-host', '').trim(),
      port: Math.min(65535, Math.max(1, Number(optVal('f-proxy-port', '1080')) || 1080)),
      user: optVal('f-proxy-user', '').trim(),
      pass: $('f-proxy-pass') ? $('f-proxy-pass').value : ''
    },
    jump: {
      enabled: optChk('f-jump-enabled', false),
      sessionId: optVal('f-jump-session', '')
    }
  };
}
function initSessionTabs() {
  document.querySelectorAll('#session-tabs .form-tab').forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('#session-tabs .form-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('#session-modal .form-tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === target));
    };
  });
}
function switchSessionTab(name) {
  const btn = document.querySelector(`#session-tabs .form-tab[data-tab="${name}"]`);
  if (btn && !btn.classList.contains('hidden')) btn.click();
}

function openSessionModal(id = null) {
  editingSessionId = id;
  const s = id ? getSessions().find((x) => x.id === id) : null;
  $('session-modal-title').textContent = s ? '编辑会话' : '新建会话';
  $('f-name').value = s?.name || '';
  $('f-group').value = s?.group || '';
  $('f-host').value = s?.host || '';
  $('f-port').value = s?.port || 22;
  $('f-user').value = s?.user || '';
  $('f-protocol').value = Fmt.normalizeProtocol(s?.protocol);
  $('f-auth').value = s?.auth || 'password';
  $('f-password').value = '';
  $('f-keyfile').value = s?.keyfile || '';
  $('f-passphrase').value = '';
  // 打开弹窗时复位为隐藏，避免上次切换留下的明文显示
  ['f-password', 'f-passphrase'].forEach((id) => { const el = $(id); if (el) el.type = 'password'; });
  ['btn-toggle-password', 'btn-toggle-passphrase'].forEach((id) => {
    const b = $(id); if (b) { b.textContent = '显示'; b.title = '显示/隐藏密码'; b.classList.remove('on'); }
  });
  $('cred-hint').textContent = s ? '凭据已加密保存，留空表示不修改。' : '凭据将加密保存到本机，不写入会话文件。';
  $('btn-session-delete').classList.toggle('hidden', !s);
  fillSessionOptions(s);
  toggleProtocolFields();
  refreshAuthProfileSelect(s && s.authProfile ? s.authProfile : '');
  fillJumpSessionSelect(id, s && s.jump ? s.jump.sessionId : '');
  // 串口「端口号」下拉：先放检测中占位，再用系统实际 COM 口异步填充。
  // 只有编辑会话且确实保存过端口时才保留该值；新建会话不预设 COM1。
  const sp = $('f-serial-port');
  if (sp) {
    sp.innerHTML = '<option value="">正在检测系统串口…</option>';
    sp.disabled = true;
  }
  const savedSerialPort = (s && s.params && s.params.serial && s.params.serial.port)
    ? String(s.params.serial.port) : '';
  loadSerialPorts(savedSerialPort).catch(() => {});
  switchSessionTab('general');
  $('session-modal').classList.remove('hidden');
}
function toggleAuthFields() {
  const p = $('f-protocol') ? $('f-protocol').value : 'ssh';
  if (['telnet', 'rlogin', 'raw', 'local', 'serial', 'rdp'].includes(p)) return;
  const isKey = $('f-auth').value === 'privatekey';
  $('lbl-password').classList.toggle('hidden', isKey);
  $('lbl-key').classList.toggle('hidden', !isKey);
}
function toggleProtocolFields() {
  const p = $('f-protocol').value;
  const isTunnel = ['telnet', 'rlogin', 'raw'].includes(p);
  const noAuth = ['raw', 'local', 'serial', 'rdp'].includes(p);
  // Serial / Local 是本机连接，不需要主机地址与网络端口：输入框灰色禁用、不可填写
  const noHostPort = ['serial', 'local'].includes(p);
  ['f-host', 'f-port'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.disabled = noHostPort;
    const lbl = el.closest('label');
    if (lbl) lbl.classList.toggle('field-disabled', noHostPort);
  });
  // RDP 允许填写用户名（写入 .rdp），密码由系统「远程桌面连接」窗口提示输入
  const hideUser = ['raw', 'local', 'serial'].includes(p);
  $('lbl-user').classList.toggle('hidden', hideUser);
  $('lbl-auth').classList.toggle('hidden', isTunnel || noAuth);
  const apLbl = $('lbl-authprofile'); if (apLbl) apLbl.classList.toggle('hidden', noAuth);
  $('lbl-key').classList.toggle('hidden', isTunnel || noAuth || $('f-auth').value !== 'privatekey');
  $('lbl-passphrase').classList.toggle('hidden', isTunnel || noAuth);
  $('lbl-password').classList.toggle('hidden', p === 'raw' || noAuth || (!isTunnel && $('f-auth').value === 'privatekey'));
  const hints = {
    ssh: 'SSH：加密终端连接，支持密码与私钥认证。',
    telnet: 'Telnet：明文协议，请勿在不安全网络中传输敏感信息；填写用户名/密码可自动登录。',
    rlogin: 'RLOGIN：明文远程登录（RFC 1258），端口 513，安全性低，建议仅在可信网络使用。',
    sftp: 'SFTP：仅打开文件传输面板，不启动交互式 Shell。',
    ftp: 'FTP：传统文件传输协议（端口 21），明文传输，建议仅在可信网络使用。',
    rdp: 'RDP：Windows 远程桌面图形协议。可填写用户名，密码由系统「远程桌面连接」窗口提示；按「RDP」页参数生成 .rdp 后调用 mstsc 打开，画面不在终端内显示。',
    serial: 'Serial 串口：本机 COM 口连接，无需主机地址与端口（已置灰）。请在「串口」页从系统检测到的 COM 口中选择端口号并设置波特率等参数。',
    local: 'Local 本地终端：在本机启动系统 Shell（Windows 为 cmd），无需主机地址与端口（已置灰），命令直接在本机执行。',
    raw: '原始 TCP：建立裸连接并透传字符，不做 Telnet 选项协商。'
  };
  $('protocol-hint').textContent = hints[p] || hints.ssh;
  // 协议专属参数标签按需显示；若当前停留在被隐藏的标签则回到「常规」
  const protoTabs = { serial: 'ftab-serial', rlogin: 'ftab-rlogin', rdp: 'ftab-rdp' };
  Object.entries(protoTabs).forEach(([proto, elId]) => {
    const b = $(elId);
    if (b) b.classList.toggle('hidden', p !== proto);
  });
  const activeBtn = document.querySelector('#session-tabs .form-tab.active');
  if (activeBtn && activeBtn.classList.contains('hidden')) switchSessionTab('general');
  toggleAuthFields();
}

/* ---------------- 标签与终端 ---------------- */
function normalizeTheme(name) { return name === 'dark' || name === 'solarized' ? 'dark' : 'light'; }
/* 终端配色：纸白（白天）与石墨（夜间）分别对应界面的浅色 / 深色背景 */
function terminalTheme(name) {
  if (normalizeTheme(name) === 'dark') {
    return { background: '#121417', foreground: '#e6e8eb', cursor: '#5aa2ff', selectionBackground: '#2f4a6b' };
  }
  return { background: '#ffffff', foreground: '#1f2328', cursor: '#2563eb', selectionBackground: '#cfe0ff' };
}
/* 在 xterm 自绘滚动条上追加常驻的 ▲/▼ 按钮。
   ▲：向上翻看历史（一次一行，可按住连续）。
   ▼：向下翻屏——视口下方还有已有内容时先向下看；已到最新内容后，
      把当前屏幕内容整体上移一屏（写入空行推入 scrollback），从而无论
      工作区写了多少行，都能持续向下翻屏、保持屏幕干净，且旧内容仍可上翻。
      写入的空行只作用于本地终端渲染，不会发送给 SSH / 本地 Shell。 */
function addScrollArrows(tab) {
  const sb = tab.slot.querySelector('.xterm .scrollbar.vertical');
  if (!sb || sb.querySelector('.xterm-scroll-arrow')) return;
  const make = (dir) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xterm-scroll-arrow ' + dir;
    btn.textContent = dir === 'up' ? '▲' : '▼';
    btn.title = dir === 'up'
      ? '向上滚动一行（可按住连续滚动）'
      : '向下翻屏：把屏幕内容上移，旧内容可上翻查看（可按住连续翻屏）';
    let timer = null;
    const step = () => {
      try {
        const term = tab.term;
        if (dir === 'up') { term.scrollLines(-1); return; }
        const b = term.buffer.active;
        const remaining = b.baseY - b.viewportY;
        if (remaining > 0) {
          // 下方还有已有内容：一次向下翻一屏（最多到最新）
          term.scrollLines(Math.min(Math.max(1, term.rows), remaining));
        } else {
          // 已到最新内容：把当前屏幕内容整体上移一屏，旧内容进入 scrollback
          term.write('\r\n'.repeat(Math.max(1, term.rows)));
        }
      } catch {}
    };
    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      step();
      timer = setInterval(step, dir === 'up' ? 90 : 180);
    });
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    btn.addEventListener('mouseup', stop);
    btn.addEventListener('mouseleave', stop);
    btn.addEventListener('click', (e) => e.stopPropagation());
    return btn;
  };
  sb.appendChild(make('up'));
  sb.appendChild(make('down'));
}

function makeTerminal(tab) {
  const term = new Terminal({
    fontSize: getPrefs().fontSize || 14,
    fontFamily: 'Consolas, "Cascadia Mono", Menlo, monospace',
    scrollback: getPrefs().scrollback || 5000,
    cursorBlink: true,
    rightClickSelectsWord: false,
    theme: terminalTheme(getPrefs().theme),
    // 查找栏与关键字高亮使用 registerMarker / registerDecoration（xterm 标记为 proposed API）
    allowProposedApi: true
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(tab.slot);
  addScrollArrows(tab);
  setTimeout(() => { addScrollArrows(tab); try { fit.fit(); } catch {} }, 30);
  term.onResize(({ rows, cols }) => {
    if (tab.type === 'ssh') api.sshResize(tab.id, cols, rows);
    else if (tab.type === 'local') api.localResize(tab.id, cols, rows);
  });
  tab.term = term;
  tab.fit = fit;
  // 2.4：输出解析 / 滚动后刷新关键字高亮（防抖，仅当前可见标签），并初始化装饰集合
  tab.hlDecos = [];
  tab.findDecos = [];
  try { term.onWriteParsed(() => scheduleHighlights(tab)); } catch (_) {}
  try { term.onScroll(() => scheduleHighlights(tab)); } catch (_) {}
  // 2.9：输入回显后终端光标移动时，补全候选栏实时跟随光标位置
  try {
    term.onCursorMove(() => {
      if (tab.cmp && tab.cmp.active && tab.cmpEl && !tab.cmpEl.classList.contains('hidden')) positionCmdPopup(tab);
    });
  } catch (_) {}

  // 2.6 命令自动补全：菜单节点挂在 terminal-host 下，按光标位置绝对定位
  tab.cmpEl = document.createElement('div');
  tab.cmpEl.className = 'cmd-popup hidden';
  tab.cmpEl.setAttribute('role', 'listbox');
  tab.cmpEl.setAttribute('aria-label', '命令补全候选');
  tab.cmpEl.addEventListener('mousedown', (e) => {
    // 阻止抢焦点导致终端失焦；点击候选项直接补全
    e.preventDefault();
    const item = e.target && e.target.closest ? e.target.closest('.cmd-item') : null;
    if (item && tab.cmp && tab.cmp.candidates && tab.cmp.candidates.length) {
      tab.cmp.index = Math.max(0, Math.min(tab.cmp.candidates.length - 1, Number(item.dataset.idx) || 0));
      acceptCompletion(tab);
    }
  });
  $('terminal-host').appendChild(tab.cmpEl);

  // Tab / ↑ / ↓ / Esc 仅在补全菜单激活时由本应用接管，其余按键原样交给 xterm
  try {
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      if (e.isComposing) return true;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return true;
      const st = tab.cmp;
      if (!st || !st.active || !st.candidates || !st.candidates.length) return true;
      if (e.key === 'Tab') { e.preventDefault(); acceptCompletion(tab); return false; }
      if (e.key === 'ArrowUp') { e.preventDefault(); stepCompletion(tab, -1); return false; }
      if (e.key === 'ArrowDown') { e.preventDefault(); stepCompletion(tab, 1); return false; }
      if (e.key === 'Escape') { e.preventDefault(); cancelCompletion(tab); return false; }
      return true;
    });
  } catch (_) {}

  // 终端右键菜单：复制/粘贴/全选/清屏/重连
  term.element.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // 同步通知主进程本次右键在终端区域，抑制原生编辑菜单，避免弹出两个菜单
    api.setContextGuard(true);
    setTimeout(() => api.setContextGuard(false), 1000);
    activateTab(tab.id);
    const menu = $('term-context-menu');
    menu.dataset.tabId = tab.id;
    // 有选中内容时"复制选中"可用，否则禁用提示
    const hasSel = !!term.getSelection();
    const copyBtn = menu.querySelector('[data-action="copy"]');
    copyBtn.style.opacity = hasSel ? '1' : '0.5';
    showTermMenu(e.clientX, e.clientY);
  });

  // 键盘快捷键（在终端内生效）：
  // Ctrl+Shift+C 复制选中；Ctrl+Shift+V 粘贴；Ctrl+Shift+A 全选
  term.element.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && e.shiftKey)) return;
    const k = e.key.toLowerCase();
    if (k === 'c') { e.preventDefault(); e.stopPropagation(); copyTermSelection(tab); }
    else if (k === 'v') { e.preventDefault(); e.stopPropagation(); pasteToTerm(tab); }
    else if (k === 'a') { e.preventDefault(); e.stopPropagation(); term.selectAll(); }
  });

  // 选中即复制（可选习惯）：监听选择变化，有内容时自动写入剪贴板
  try {
    term.onSelectionChange(() => {
      if (!getPrefs().copyOnSelect) return;
      const sel = term.getSelection();
      if (sel) api.writeClipboard(sel).catch(() => {});
    });
  } catch (_) {}
}

/* 终端右键菜单显示/隐藏 */
function showTermMenu(x, y) {
  const menu = $('term-context-menu');
  menu.classList.remove('hidden');
  const w = menu.offsetWidth || 160, h = menu.offsetHeight || 200;
  const px = Math.min(x, window.innerWidth - w - 8);
  const py = Math.min(y, window.innerHeight - h - 8);
  menu.style.left = Math.max(4, px) + 'px';
  menu.style.top = Math.max(4, py) + 'px';
}
function hideTermMenu() { $('term-context-menu').classList.add('hidden'); }

/* 复制终端选中内容 */
async function copyTermSelection(tab) {
  const t = tab || currentTab();
  if (!t || !t.term) { status('当前没有终端'); return; }
  const sel = t.term.getSelection();
  if (!sel) { status('没有选中内容'); return; }
  try { await api.writeClipboard(sel); status(`已复制 ${sel.length} 个字符`); }
  catch (e) { status('复制失败：' + (e.message || e)); }
}

/* 粘贴到当前终端（按标签类型选择通道） */
async function pasteToTerm(tab) {
  const t = tab || currentTab();
  if (!t || !t.term) { alert('请先打开一个终端标签。'); return; }
  let text = '';
  try { text = await api.readClipboard(); } catch (_) {}
  if (!text) { status('剪贴板为空'); return; }
  if (t.ftp) { status('FTP 标签不支持命令粘贴'); return; }
  if (!isTextTerminal(t)) { status('当前标签不支持命令输入'); return; }
  writeToTab(t, text);
  t.term.focus();
  status(`已粘贴 ${text.length} 个字符`);
}
/* ---------------- 2.7 多栏分屏：窗格管理 ----------------
   每个窗格(.pane)由可选标题条(.pane-head)与终端容器(.pane-body)组成。
   标签的 .terminal-slot / .cmpEl 在分配到窗格时移入 pane-body（position:relative）；
   未显示的标签槽位留在 #terminal-host 下隐藏，xterm 缓冲区与连接保持更新。
   每个窗格可独立显示一个会话，最多 3 栏；标签、连接、SFTP/日志等均不因关闭分屏而丢失。 */
function paneById(id) { return panes.find((p) => p.id === id) || null; }
function activePane() { return paneById(activePaneId); }
function isSplit() { return panes.length > 1; }
function isTabVisible(tab) { return !!tab && !!tab.paneId && !!tab.slot && tab.slot.classList.contains('active'); }
function paneMeta(t) {
  if (!t) return '';
  const s = t.session;
  if (s && s.host) return `${s.user ? s.user + '@' : ''}${s.host}${s.port ? ':' + s.port : ''}`;
  return t.type === 'local' ? 'local' : (t.protocol || t.type || '');
}
function markActiveTabEl() {
  tabs.forEach((t) => t.el.classList.toggle('active', t.id === activeTabId));
}
function refreshEmptyState() {
  const empty = $('empty-state');
  if (empty) empty.classList.toggle('hidden', tabs.size > 0 || isSplit());
}
function updatePaneChrome() {
  const split = isSplit();
  const host = $('terminal-host');
  if (host) host.classList.toggle('split', split);
  panes.forEach((p) => {
    const t = p.tabId ? tabs.get(p.tabId) : null;
    p.el.classList.toggle('active', p.id === activePaneId);
    p.title.textContent = t ? (t.name || '终端') : '空窗格';
    p.title.title = t ? (t.name || '') : '空分屏';
    p.meta.textContent = paneMeta(t);
    p.body.classList.toggle('is-empty', !t);
    p.closeBtn.classList.toggle('hidden', !split);
    p.splitBtn.classList.toggle('hidden', panes.length >= MAX_PANES);
    p.dot.className = 'pane-dot' + (t && isLive(t) ? ' ok' : ' idle');
  });
  const btn = $('btn-tab-split');
  if (btn) {
    btn.textContent = split ? '退出分屏' : '分屏';
    btn.classList.toggle('on', split);
    btn.title = split
      ? '退出分屏（其它窗格的会话保留在标签栏，可再点标签切回）'
      : '左右分屏：同时显示多个会话，便于多机对照排障（也可右键标签或终端）';
  }
  refreshEmptyState();
}
/* 清除标签拖拽的所有落点提示（目标标签高亮 + 窗格左 / 右 / 中间提示） */
function clearDropHints() {
  document.querySelectorAll('#tabbar .tab.drop-target').forEach((el) => el.classList.remove('drop-target'));
  panes.forEach((p) => p.el.classList.remove('drop-left', 'drop-right', 'drop-swap'));
}
/* pos 可选：{ after: pane } 或 { before: pane }，把新窗格插到指定窗格旁边；默认追加到最右 */
function createPane(pos) {
  const id = 'pane-' + (++paneSeq);
  const el = document.createElement('section');
  el.className = 'pane';
  el.dataset.paneId = id;
  const head = document.createElement('div');
  head.className = 'pane-head';
  const dot = document.createElement('span');
  dot.className = 'pane-dot idle';
  const title = document.createElement('span');
  title.className = 'pane-title';
  const meta = document.createElement('span');
  meta.className = 'pane-meta';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const splitBtn = document.createElement('button');
  splitBtn.type = 'button';
  splitBtn.className = 'pane-btn pane-split';
  splitBtn.textContent = '＋';
  splitBtn.title = '在右侧增加分屏（最多 ' + MAX_PANES + ' 栏）';
  splitBtn.onclick = (e) => { e.stopPropagation(); addPane(); };
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'pane-btn pane-close';
  closeBtn.textContent = '×';
  closeBtn.title = '关闭此分屏（连接保留在标签栏）';
  closeBtn.onclick = (e) => { e.stopPropagation(); closePane(id); };
  head.append(dot, title, meta, spacer, splitBtn, closeBtn);
  const body = document.createElement('div');
  body.className = 'pane-body';
  const empty = document.createElement('div');
  empty.className = 'pane-empty';
  empty.textContent = '空分屏：双击左侧会话，或把标签拖到此窗格 / 点击标签页在此窗格打开终端';
  body.appendChild(empty);
  el.append(head, body);
  // 点哪个窗格就聚焦哪个窗格；空窗格也可成为下一次打开会话的落点
  el.addEventListener('mousedown', () => {
    if (activePaneId !== id) focusPane(id, true);
  });
  const host = $('terminal-host');
  const ref = (pos && (pos.after || pos.before)) || null;
  if (ref) {
    if (pos.before) host.insertBefore(el, ref.el);
    else host.insertBefore(el, ref.el.nextSibling);
  } else host.appendChild(el);
  const pane = { id, el, head, body, empty, title, meta, dot, splitBtn, closeBtn, tabId: null };
  if (ref) {
    const idx = panes.indexOf(ref);
    panes.splice(idx + (pos.after ? 1 : 0), 0, pane);
  } else panes.push(pane);
  if (activePaneId == null) activePaneId = id;
  // 2.8：标签拖到窗格上——左 / 右边缘在此侧分栏，中间在此窗格显示
  el.addEventListener('dragover', (e) => {
    if (!dragTabId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const r = el.getBoundingClientRect();
    const rel = (e.clientX - r.left) / Math.max(1, r.width);
    const zone = rel < 0.28 ? 'left' : (rel > 0.72 ? 'right' : 'swap');
    if (dropHint && dropHint.paneId === id && dropHint.zone === zone) return;
    clearDropHints();
    dropHint = { paneId: id, zone };
    el.classList.add('drop-' + zone);
  });
  el.addEventListener('dragleave', (e) => {
    if (!dragTabId) return;
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    el.classList.remove('drop-left', 'drop-right', 'drop-swap');
    if (dropHint && dropHint.paneId === id) dropHint = null;
  });
  el.addEventListener('drop', (e) => {
    if (!dragTabId) return;
    e.preventDefault();
    e.stopPropagation();
    const from = dragTabId;
    const hint = dropHint && dropHint.paneId === id ? dropHint : null;
    const zone = hint ? hint.zone : 'swap';
    clearDropHints();
    dropHint = null;
    placeTabOnPane(from, id, zone);
  });
  return pane;
}
function initPanes() {
  if (!panes.length) createPane();
  if (!activePaneId && panes[0]) activePaneId = panes[0].id;
  updatePaneChrome();
}
/* 把标签从窗格移出：标签与连接保留，槽位（含补全菜单节点）移回 terminal-host 隐藏 */
function detachTabFromPane(tab) {
  if (!tab || !tab.paneId) return;
  const pane = paneById(tab.paneId);
  if (pane) { pane.tabId = null; pane.body.classList.add('is-empty'); }
  tab.paneId = null;
  tab.slot.classList.remove('active');
  const host = $('terminal-host');
  if (host && tab.slot.parentElement !== host) host.appendChild(tab.slot);
  if (tab.cmpEl && host && tab.cmpEl.parentElement !== host) host.appendChild(tab.cmpEl);
  if (typeof hideCmdPopup === 'function') hideCmdPopup(tab);
  if (typeof clearHighlightDecos === 'function') clearHighlightDecos(tab);
}
/* 把标签的终端槽位放进窗格并标记为可见（一个窗格同一时间只显示一个标签） */
function assignTabToPane(tab, pane) {
  if (!tab || !pane) return;
  const prev = pane.tabId ? tabs.get(pane.tabId) : null;
  if (prev && prev.id !== tab.id) detachTabFromPane(prev);
  if (tab.paneId && tab.paneId !== pane.id) {
    const old = paneById(tab.paneId);
    if (old) { old.tabId = null; old.body.classList.add('is-empty'); }
    tab.paneId = null;
  }
  pane.tabId = tab.id;
  tab.paneId = pane.id;
  pane.body.appendChild(tab.slot);
  tab.slot.classList.add('active');
  if (tab.cmpEl) pane.body.appendChild(tab.cmpEl);
}
function refitAllVisible() {
  const list = panes.map((p) => (p.tabId ? tabs.get(p.tabId) : null)).filter(Boolean);
  setTimeout(() => { list.forEach((t) => { try { if (tabs.has(t.id)) t.fit.fit(); } catch (_) {} }); }, 20);
}
function focusPane(paneId, fromPointer) {
  const pane = paneById(paneId);
  if (!pane) return;
  if (pane.tabId) {
    if (activePaneId === paneId && activeTabId === pane.tabId) { updatePaneChrome(); return; }
    activateTab(pane.tabId, { focus: !fromPointer });
    return;
  }
  activePaneId = paneId;
  activeTabId = null;
  markActiveTabEl();
  updatePaneChrome();
  refitAllVisible();
}
/* 新增一个分屏窗格：优先放入尚未显示的标签；没有则显示空窗格等待选择会话 */
function addPane(opts) {
  const o = opts || {};
  if (panes.length >= MAX_PANES) {
    if (!o.silent) status('最多支持 ' + MAX_PANES + ' 栏分屏');
    return null;
  }
  const hidden = [...tabs.values()].filter((t) => !t.paneId);
  const fillTab = o.fill === false ? null : (hidden[hidden.length - 1] || null);
  const pane = createPane();
  if (fillTab) {
    assignTabToPane(fillTab, pane);
    activateTab(fillTab.id);
  } else {
    activePaneId = pane.id;
    activeTabId = null;
    markActiveTabEl();
    updatePaneChrome();
    refitAllVisible();
  }
  return pane;
}
/* 关闭一个分屏窗格：其中的标签与连接保留在标签栏（隐藏），可随时点标签切回 */
function closePane(paneId) {
  if (panes.length <= 1) return;
  const idx = panes.findIndex((p) => p.id === paneId);
  if (idx < 0) return;
  const pane = panes[idx];
  const t = pane.tabId ? tabs.get(pane.tabId) : null;
  if (t) detachTabFromPane(t);
  pane.el.remove();
  panes.splice(idx, 1);
  const wasActive = activePaneId === paneId;
  if (wasActive) {
    const next = panes[Math.min(idx, panes.length - 1)];
    activePaneId = next.id;
    activeTabId = next.tabId || null;
  }
  updatePaneChrome();
  if (wasActive) {
    if (activeTabId) activateTab(activeTabId);
    else {
      // 当前窗格为空但仍有隐藏标签：回填最近一个，避免整片空白
      const rest = [...tabs.values()].filter((x) => !x.paneId);
      if (rest.length) activateTab(rest[rest.length - 1].id);
      else { markActiveTabEl(); updatePaneChrome(); refitAllVisible(); }
    }
  } else refitAllVisible();
  if (t) status('已关闭分屏「' + (t.name || '') + '」，连接保留在标签栏');
}
function toggleSplit() {
  if (!isSplit()) {
    const p = addPane();
    if (!p) return;
    if (p.tabId) status('已开始分屏：每个窗格显示不同会话，点击窗格即可切换输入焦点');
    else status('已新增空分屏：双击左侧会话或在标签栏选择标签，即可在此窗格打开');
    return;
  }
  // 退出分屏：保留第一个窗格，其余窗格关闭（标签全部保留在标签栏）
  for (let i = panes.length - 1; i >= 1; i--) {
    const p = panes[i];
    const t = p.tabId ? tabs.get(p.tabId) : null;
    if (t) detachTabFromPane(t);
    p.el.remove();
    panes.splice(i, 1);
  }
  activePaneId = panes[0].id;
  activeTabId = panes[0].tabId || null;
  updatePaneChrome();
  if (activeTabId) activateTab(activeTabId);
  else {
    const rest = [...tabs.values()].filter((x) => !x.paneId);
    if (rest.length) activateTab(rest[rest.length - 1].id);
    else { markActiveTabEl(); refitAllVisible(); }
  }
  status('已退出分屏（其它会话保留在标签栏，点击标签即可切回）');
}
/* 在分屏中打开指定标签：优先复用空窗格，其次新建窗格（最多 3 栏），否则替换非当前窗格 */
function openTabInSplit(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  if (tab.paneId) { focusPane(tab.paneId); status('该标签已在分屏中显示'); return; }
  let pane = panes.find((p) => p.id !== activePaneId && !p.tabId) || null;
  if (!pane && panes.length < MAX_PANES) pane = addPane({ fill: false, silent: true });
  if (!pane) pane = panes.find((p) => p.id !== activePaneId) || activePane();
  if (!pane) return;
  activateTab(tabId, { paneId: pane.id });
  status('已在分屏中打开：' + (tab.name || tabId));
}

/* ---------------- 2.8 拖动会话标签自由分栏 ----------------
   拖动标签的落点规则：
   - 拖到另一个标签上        → 两个会话并排分栏；
   - 拖到窗格左 / 右边缘     → 在该窗格左 / 右侧分栏（标签已显示则把其所在窗格移到该侧）；
   - 拖到窗格中间（标题条）  → 在该窗格显示（两个已分屏窗格互拖则交换会话）。
   已达 3 栏上限时，落在边缘会替换该方向上相邻窗格的会话，原标签与连接仍保留在标签栏。 */
function placePaneBeside(pane, refPane, side) {
  if (!pane || !refPane || pane === refPane) return false;
  const from = panes.indexOf(pane);
  if (from < 0) return false;
  panes.splice(from, 1);
  const at = panes.indexOf(refPane) + (side === 'right' ? 1 : 0);
  panes.splice(at, 0, pane);
  const host = $('terminal-host');
  if (side === 'right') host.insertBefore(pane.el, refPane.el.nextSibling);
  else host.insertBefore(pane.el, refPane.el);
  return true;
}
function swapPaneTabs(p1, p2) {
  if (!p1 || !p2 || p1 === p2) return;
  const t1 = p1.tabId ? tabs.get(p1.tabId) : null;
  const t2 = p2.tabId ? tabs.get(p2.tabId) : null;
  if (t1) detachTabFromPane(t1);
  if (t2) detachTabFromPane(t2);
  if (t2) assignTabToPane(t2, p1);
  if (t1) assignTabToPane(t1, p2);
}
function placeTabOnPane(tabId, refPaneId, side) {
  const tab = tabs.get(tabId);
  const refPane = paneById(refPaneId);
  if (!tab || !refPane) return false;
  const srcPane = tab.paneId ? paneById(tab.paneId) : null;
  if (side === 'swap') {
    if (srcPane === refPane) { focusPane(refPane.id, false); return false; }
    if (srcPane) swapPaneTabs(srcPane, refPane);
    else assignTabToPane(tab, refPane);
    activateTab(tabId, { focus: false });
    status((srcPane ? '已交换两个窗格的会话：' : '已在窗格中显示：') + (tab.name || '标签'));
    return true;
  }
  if (srcPane === refPane) return false; // 已在该窗格中，无需分栏
  if (srcPane) {
    // 拖的是已在某窗格显示的标签：把该窗格整体挪到目标窗格左 / 右侧
    placePaneBeside(srcPane, refPane, side);
    activateTab(tabId);
    status((tab.name || '标签') + ' 已移到' + (side === 'left' ? '左' : '右') + '侧');
    return true;
  }
  if (panes.length >= MAX_PANES) {
    const idx = panes.indexOf(refPane);
    const neighbor = side === 'right' ? (panes[idx + 1] || panes[idx - 1]) : (panes[idx - 1] || panes[idx + 1]);
    if (!neighbor) { status('最多支持 ' + MAX_PANES + ' 栏分屏'); return false; }
    activateTab(tabId, { paneId: neighbor.id });
    status('已满 ' + MAX_PANES + ' 栏：' + (tab.name || '标签') + ' 替换了相邻窗格的会话（原会话保留在标签栏）');
    return true;
  }
  const pane = createPane(side === 'left' ? { before: refPane } : { after: refPane });
  assignTabToPane(tab, pane);
  activateTab(tabId, { paneId: pane.id });
  status('已分栏：' + (tab.name || '标签') + ' 放在' + (side === 'left' ? '左' : '右') + '侧（共 ' + panes.length + ' 栏）');
  return true;
}
/* 把标签拖到另一个标签上：两个标签并排分栏 */
function mergeTabsToSplit(dragId, targetId) {
  if (!dragId || !targetId || dragId === targetId) return false;
  const drag = tabs.get(dragId), target = tabs.get(targetId);
  if (!drag || !target) return false;
  const dragPane = drag.paneId ? paneById(drag.paneId) : null;
  const targetPane = target.paneId ? paneById(target.paneId) : null;
  if (dragPane && targetPane) {
    if (dragPane === targetPane) return false;
    activateTab(targetId);
    status('这两个会话已在分屏中显示');
    return true;
  }
  // 锚点窗格：保留一个已显示的标签，把另一个尚未显示的标签放到它右侧的新窗格
  let anchor = null, hiddenTab = null;
  if (dragPane) { anchor = dragPane; hiddenTab = target; }
  else if (targetPane) { anchor = targetPane; hiddenTab = drag; }
  else {
    anchor = activePane() || panes[0];
    if (!anchor) return false;
    assignTabToPane(target, anchor);
    hiddenTab = drag;
  }
  let dest = null;
  if (panes.length >= MAX_PANES) {
    const idx = panes.indexOf(anchor);
    dest = panes[idx + 1] || panes[idx - 1] || null;
    if (!dest) { status('最多支持 ' + MAX_PANES + ' 栏分屏'); return false; }
  } else {
    dest = createPane({ after: anchor });
  }
  assignTabToPane(hiddenTab, dest);
  activateTab(hiddenTab.id, { paneId: dest.id });
  status('已分栏：' + (drag.name || '标签') + ' 与 ' + (target.name || '标签') + '（共 ' + panes.length + ' 栏）');
  return true;
}

function createTab(name, type = 'ssh', opts) {
  const id = `tab-${++tabSeq}`;
  // 2.6：命令自动补全状态。cmdLine 为用户在当前命令行输入的内容（按按键回放，不读取屏幕）；
  // cmp 为弹出菜单状态 { active, base, candidates, index, total }；cmpEl 为菜单节点。
  const tab = { id, name, type, term: null, fit: null, cwd: '.', serial: null, serialWriter: null, serialReading: false, onDataDisposable: null,
    cmdLine: '', cmdSuppressed: false, cmp: null, cmpEl: null, paneId: null };
  tab.slot = document.createElement('div');
  tab.slot.className = 'terminal-slot';
  $('terminal-host').appendChild(tab.slot);

  const tabEl = document.createElement('div');
  tabEl.className = 'tab';
  const label = document.createElement('span');
  label.className = 'tab-name';
  label.textContent = name;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'tab-close';
  closeBtn.textContent = '×';
  closeBtn.onclick = (e) => { e.stopPropagation(); closeTab(id); };
  tabEl.append(label, closeBtn);
  tabEl.onclick = () => activateTab(id);
  // 标签页本身也支持右键：连接失败后提示“在本标签右键重新连接”，
  // 此前只给 term.element 绑定了右键，点到标签栏没有任何反应。
  tabEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    api.setContextGuard(true);
    setTimeout(() => api.setContextGuard(false), 1000);
    activateTab(id);
    const menu = $('term-context-menu');
    menu.dataset.tabId = id;
    menu.dataset.source = 'tab';
    const hasSel = !!(tab.term && tab.term.getSelection());
    const copyBtn = menu.querySelector('[data-action="copy"]');
    if (copyBtn) copyBtn.style.opacity = hasSel ? '1' : '0.5';
    showTermMenu(e.clientX, e.clientY);
  });
  // 2.8：标签可拖动——拖到另一个标签上并排分栏，拖到窗格左 / 右边缘在对应侧分栏
  tabEl.draggable = true;
  tabEl.addEventListener('dragstart', (e) => {
    dragTabId = id;
    clearDropHints();
    dropHint = null;
    if (e.dataTransfer) {
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); } catch (_) {}
    }
    // 延后加拖拽态，避免拖动时生成的半透明缩略图跟着变淡
    setTimeout(() => { if (dragTabId === id) tabEl.classList.add('dragging'); }, 0);
  });
  tabEl.addEventListener('dragend', () => {
    dragTabId = null;
    tabEl.classList.remove('dragging');
    clearDropHints();
    dropHint = null;
  });
  tabEl.addEventListener('dragover', (e) => {
    const from = dragTabId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
    if (!from || from === id || !tabs.has(from)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    tabEl.classList.add('drop-target');
  });
  tabEl.addEventListener('dragleave', () => tabEl.classList.remove('drop-target'));
  tabEl.addEventListener('drop', (e) => {
    const from = dragTabId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
    if (!from || from === id || !tabs.has(from)) return;
    e.preventDefault();
    e.stopPropagation();
    tabEl.classList.remove('drop-target');
    dragTabId = null;
    mergeTabsToSplit(from, id);
  });
  $('tabbar').appendChild(tabEl);
  tab.el = tabEl;

  tabs.set(id, tab);
  makeTerminal(tab);
  $('empty-state').classList.add('hidden');
  // 2.7：「在分屏中打开会话」或右键标签「在右侧分屏打开」时，为新标签准备独立窗格
  if (opts && opts.split) {
    const ap = activePane();
    if (ap && !ap.tabId) activateTab(id, { paneId: ap.id });
    else {
      const p = panes.length < MAX_PANES ? addPane({ fill: false, silent: true }) : null;
      activateTab(id, p ? { paneId: p.id } : undefined);
    }
  } else activateTab(id);
  return tab;
}
function activateTab(id, opts) {
  const cur = tabs.get(id);
  if (!cur) return;
  // 查找结果属于发起查找时的标签；切到其它标签时收起查找栏，避免"查找 A 标签、跳转 B 标签"
  if (findState.tabId && findState.tabId !== id && typeof resetFind === 'function') resetFind();
  const o = opts || {};
  // 2.7 分屏：标签已在某窗格中则聚焦该窗格；否则放入指定窗格或当前窗格（替换原标签）
  let pane = o.paneId ? paneById(o.paneId) : (cur.paneId ? paneById(cur.paneId) : (activePane() || panes[0]));
  if (!pane) pane = createPane();
  if (cur.paneId !== pane.id) assignTabToPane(cur, pane);
  activePaneId = pane.id;
  activeTabId = id;
  tabs.forEach((t) => {
    const on = t.id === id;
    t.el.classList.toggle('active', on);
    if (!isTabVisible(t)) {
      if (typeof hideCmdPopup === 'function') hideCmdPopup(t);
      if (typeof clearHighlightDecos === 'function') clearHighlightDecos(t);
    } else if (!on) {
      // 其它窗格中的可见终端：保留关键字高亮（便于多机对照），只隐藏补全菜单
      if (typeof hideCmdPopup === 'function') hideCmdPopup(t);
    }
  });
  updatePaneChrome();
  setTimeout(() => {
    try { cur.fit.fit(); } catch (_) {}
    if (o.focus !== false) { try { cur.term.focus(); } catch (_) {} }
    scheduleHighlights(cur);
  }, 10);
  // 窗格宽度/高度变化后其它可见窗格也重新 fit
  refitAllVisible();
  // 切回标签时若补全菜单仍处于激活状态，重新显示并定位
  if (cur.cmp && cur.cmp.active && typeof renderCmdPopup === 'function') renderCmdPopup(cur);
}
async function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  if (t.type === 'ssh') api.sshDisconnect(t.id);
  // 本地终端跑在 ConPTY 中，关闭标签必须一并结束子进程，否则会残留 cmd.exe
  if (t.type === 'local') api.localDisconnect(t.id);
  try { api.logEnd(t.id); } catch {}
  if (t.onDataDisposable) { try { t.onDataDisposable.dispose(); } catch {} }
  // 串口：先 cancel 读循环（唤醒永久 pending 的 read()），释放锁后再 close，
  // 否则设备静默时 read 不会返回、releaseLock/close 抛错，COM 口被锁死无法再次打开。
  if (t.type === 'serial') {
    t.serialReading = false;
    if (t.serialWriter) { try { await t.serialWriter.close(); } catch { try { t.serialWriter.releaseLock(); } catch {} } }
    if (t.serialReader) { try { await t.serialReader.cancel(); } catch {} }
    // 给读循环 finally 一个微任务窗口完成 releaseLock
    await new Promise((r) => setTimeout(r, 0));
    if (t.serial) { try { await t.serial.close(); } catch {} }
  } else if (t.serial) { t.serialReading = false; try { t.serial.close(); } catch {} }
  if (t.term) { try { t.term.dispose(); } catch {} }
  if (t.cmpEl) { try { t.cmpEl.remove(); } catch {} }
  const pane = t.paneId ? paneById(t.paneId) : null;
  if (pane) { pane.tabId = null; pane.body.classList.add('is-empty'); }
  t.paneId = null;
  t.slot.remove();
  t.el.remove();
  tabs.delete(id);
  refreshSessionOps();
  if (activeTabId === id) {
    activeTabId = null;
    // 分屏时优先聚焦其它窗格中的会话；否则切到标签栏最近一个标签（自动放入当前窗格）
    const otherPane = isSplit() ? panes.find((p) => p.id !== activePaneId && p.tabId && tabs.has(p.tabId)) : null;
    let nextId = otherPane ? otherPane.tabId : null;
    if (!nextId) {
      const rest = [...tabs.keys()];
      if (rest.length) nextId = rest[rest.length - 1];
    }
    if (nextId) activateTab(nextId);
    else {
      markActiveTabEl();
      updatePaneChrome();
      $('sftp-panel').classList.add('hidden');
    }
  } else updatePaneChrome();
}

/* ---------------- 全局事件（主进程 → 渲染） ---------------- */
api.on('ssh:data', (tabId, data) => {
  const tab = tabs.get(tabId);
  if (tab && tab.term) tab.term.write(String(data));
  if (tab) feedTriggers(tab, data);
});
api.on('ssh:close', (tabId) => {
  const tab = tabId ? tabs.get(tabId) : currentTab();
  // 握手/认证失败后紧随而来的 close 不应把 failed 覆盖成 closed，保留失败原因便于排查
  if (tab && tab.connState !== 'failed') tab.connState = 'closed';
  status('连接已关闭');
  refreshSessionOps();
});
api.on('ssh:error', (tabId, message) => {
  const tab = tabs.get(tabId);
  if (tab) tab.connState = 'failed';
  if (tab && tab.term) tab.term.writeln('\x1b[31m[ERROR] ' + String(message) + '\x1b[0m');
  status('连接失败');
  refreshSessionOps();
});
api.on('ssh:status', (_tabId, text) => { status(String(text)); refreshSessionOps(); });
api.on('ssh:progress', (tabId, text) => {
  const tab = tabs.get(tabId);
  if (tab && tab.term) tab.term.writeln(String(text));
});
api.on('ssh:forwardLog', (tabId, text) => {
  const tab = tabs.get(tabId);
  if (tab && tab.term) tab.term.writeln('\x1b[36m' + String(text) + '\x1b[0m');
});
api.on('sftp:progress', (tabId, name, transferred) => {
  status(`传输中 ${name}：${formatBytes(transferred)}`);
});

/* ---------------- 首次连接凭据 ----------------
   导入的会话不含密码：连接前先弹输入框，再询问「是否保存」，最后才开始握手。
   临时凭据只放在内存副本中随 IPC 传递一次，不写入 localStorage / tab.session。 */
function stripInlineCreds(s) {
  const c = { ...(s || {}) };
  delete c.password;
  delete c.passphrase;
  return c;
}

/* 弹「输入连接密码 / 私钥口令」框，返回字符串；取消返回 null */
function askConnectCredential(session, field) {
  return new Promise((resolve) => {
    const modal = $('connect-cred-modal');
    const input = $('cc-password');
    const toggle = $('cc-toggle');
    if (!modal || !input) { resolve(''); return; }
    const isKey = field === 'passphrase';
    const label = isKey ? '私钥口令' : '密码';
    $('cc-title').textContent = '输入连接' + label;
    $('cc-label-text').textContent = label;
    $('cc-desc').textContent = `会话「${session.name || session.host || ''}」尚未保存${label}，请输入后继续连接。`;
    input.value = '';
    input.placeholder = `请输入${label}` + (isKey ? '（可留空）' : '');
    input.type = 'password';
    toggle.textContent = '显示';
    modal.classList.remove('hidden');
    setTimeout(() => { try { input.focus(); } catch {} }, 30);

    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      modal.classList.add('hidden');
      $('cc-ok').onclick = null;
      $('cc-cancel').onclick = null;
      const cb = modal.querySelector('.modal-close');
      if (cb) cb.onclick = null;
      input.onkeydown = null;
      toggle.onclick = null;
      resolve(val);
    };
    $('cc-ok').onclick = () => finish(input.value);
    $('cc-cancel').onclick = () => finish(null);
    const closeBtn = modal.querySelector('.modal-close');
    if (closeBtn) closeBtn.onclick = () => finish(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(input.value); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    };
    toggle.onclick = (e) => {
      e.preventDefault();
      const visible = input.type === 'text';
      input.type = visible ? 'password' : 'text';
      toggle.textContent = visible ? '显示' : '隐藏';
      input.focus();
    };
  });
}

/* 连接前确保凭据可用：已保存 → 直接返回；未保存 → 先输入、再问是否保存。
   返回带临时凭据的会话副本；用户取消返回 null。 */
async function ensureCredentialBeforeConnect(session, protocol) {
  if (!session) return session;
  // 本地终端 / 串口 / RDP 不走密码认证
  if (['local', 'serial', 'rdp'].includes(protocol)) return session;
  const id = session.credentialId || session.id;
  const field = session.auth === 'privatekey' ? 'passphrase' : 'password';
  let has = false;
  try {
    const r = await api.credHas(id, field);
    has = !!(r && r.has);
  } catch (_) {}
  if (has) return session;                 // 已加密保存，直接连接
  const value = await askConnectCredential(session, field);
  if (value === null) return null;         // 用户取消连接
  const copy = { ...session, [field]: value };
  if (value) {
    const word = field === 'passphrase' ? '私钥口令' : '密码';
    const wantSave = confirm(
      `是否保存「${session.name || session.host}」的${word}？\n\n` +
      '保存后由系统加密存储（Windows DPAPI），不会写入会话文件；下次连接无需再输入。\n' +
      '点击「确定」保存，点击「取消」则本次连接临时使用、不保存。'
    );
    if (wantSave) {
      const password = field === 'password' ? value : '';
      const passphrase = field === 'passphrase' ? value : '';
      try {
        const r = await api.saveCredential(id, password, passphrase);
        if (!r || !r.ok) alert('密码保存失败，本次连接仍可继续：' + ((r && r.error) || '未知错误'));
      } catch (e) { alert('密码保存失败，本次连接仍可继续：' + (e.message || e)); }
    }
  }
  return copy;
}

/* ---------------- SSH 连接 ---------------- */
/* 查找可复用的标签：同一会话、且处于失败/断开状态（避免重复开新标签） */
function findReusableTab(session) {
  const key = session.id || `${session.protocol}|${session.host}|${session.port}|${session.user}`;
  for (const tab of tabs.values()) {
    if (tab.sessionKey !== key) continue;
    // 只复用失败或已断开的连接标签，正在连接的标签不复用
    if (tab.connState === 'failed' || tab.connState === 'closed' || tab.connState === 'idle') return tab;
  }
  return null;
}

/* 在指定标签内执行实际连接（SSH/Telnet/RLOGIN/Raw/SFTP）
   BUG 修复：重连时不再清屏，保留上一次的错误信息，追加分隔线后继续连接，方便排查。 */
async function connectIntoTab(tab, session, protocol) {
  const term = tab.term;
  // 临时内联凭据只用于本次 IPC；绝不留在 tab.session 中，避免随标签常驻内存
  const logging = session.logging || defaultLogging();
  tab.session = stripInlineCreds({ ...session, logging });
  tab.sessionKey = session.id || `${protocol}|${session.host}|${session.port}|${session.user}`;
  tab.connState = 'connecting';
  tab.attempts = (tab.attempts || 0) + 1;
  refreshSessionOps();
  const cyan = '\x1b[36m', dim = '\x1b[2m', reset = '\x1b[0m';
  if (tab.attempts > 1) {
    // 重连：保留历史错误信息，仅追加醒目的分隔标记
    term.writeln('');
    term.writeln('\x1b[90m────────────────────────────────────────\x1b[0m');
    term.writeln(`${cyan}◆ 第 ${tab.attempts} 次连接尝试${reset} ${dim}${new Date().toLocaleTimeString()}${reset}`);
    term.writeln('\x1b[90m────────────────────────────────────────\x1b[0m');
  } else {
    let ver = '2.13.1';
    try { ver = await api.appVersion(); } catch (_) {}
    term.writeln(`${cyan}OpenShell ${ver}${reset} · ${protocol.toUpperCase()}`);
    term.writeln('Copyright (c) 2026 OpenShell contributors. All rights reserved.');
    term.writeln('');
    term.writeln(`${dim}输入 help 查看远程 Shell 的可用命令。${reset}`);
    term.writeln('');
  }
  status(`正在连接 ${session.host}`);
  // 释放旧的数据监听，避免重连后重复绑定导致输入被发送两次
  if (tab.onDataDisposable) { try { tab.onDataDisposable.dispose(); } catch {} }
  tab.onDataDisposable = term.onData((data) => {
    writeToTab(tab, data);
    if (logging.enabled && logging.logInput && api.logWrite) {
      api.logWrite(tab.id, data, { session: tab.session, logging });
    }
  });
  const payload = { ...session, protocol, logging, forwardRules: getForwarding() };
  if (session.jump && session.jump.enabled && session.jump.sessionId) {
    const jc = resolveJumpChain(session.jump.sessionId, session.id, new Set(), 0);
    if (jc) payload.jumpSession = jc;
    else status('跳板机会话不可用（未找到或形成循环引用），将直接连接目标主机');
  }
  try {
    let result;
    if (['telnet', 'raw', 'rlogin'].includes(protocol)) result = await api.telnetConnect(tab.id, payload);
    else result = await api.sshConnect(tab.id, payload);
    // 主进程现在会真正等待握手：ok:false 表示握手/认证失败
    if (result && result.ok === false) {
      tab.connState = 'failed';
      refreshSessionOps();
      // 错误信息已由主进程通过 ssh:error 事件写入终端，这里只补充排查提示
      term.writeln('\x1b[33m可在终端区域或标签页右键选择“重新连接”，或从左侧会话列表再次连接（历史错误信息会保留）。\x1b[0m');
      status('连接失败');
      return;
    }
    tab.connState = 'connected';
    refreshSessionOps();
    // 不再写假的"连接成功"：主进程在 ready 时已推送"认证成功/已连接"
    if (protocol === 'sftp') {
      setTimeout(() => {
        if (tabs.has(tab.id) && $('sftp-panel').classList.contains('hidden')) toggleSftp();
      }, 700);
    }
  } catch (e) {
    tab.connState = 'failed';
    refreshSessionOps();
    // IPC 层异常时才在此写错误（主进程的 ssh:error 不会重复这条）
    term.writeln('\x1b[31m[连接失败] ' + String(e && e.message ? e.message : e) + '\x1b[0m');
    term.writeln('\x1b[33m可在终端区域或标签页右键选择“重新连接”，或从左侧会话列表再次连接（历史错误信息会保留）。\x1b[0m');
    status('连接失败');
  }
}

/* 在原标签重新连接（保留历史错误信息） */
async function reconnectTab(tab, session) {
  if (!tab || !tabs.has(tab.id)) return;
  const base = session || tab.session || {};
  const protocol = Fmt.normalizeProtocol(base.protocol || tab.protocol);
  // 这些协议不走 ssh/telnet 通道，也不在当前标签内重连；明确提示，避免误用 SSH 通道
  if (['local', 'serial', 'rdp'].includes(protocol)) {
    status('该协议请从左侧会话列表重新连接');
    return;
  }
  // 重连同样遵守「先输入密码 → 再问是否保存」，已保存的凭据则直接跳过
  const prepared = await ensureCredentialBeforeConnect(base, protocol);
  if (prepared === null) { status('已取消重新连接'); return; }

  const term = tab.term;
  const banner = () => {
    tab.attempts = (tab.attempts || 0) + 1;
    term.writeln('');
    term.writeln('\x1b[90m────────────────────────────────────────\x1b[0m');
    term.writeln(`${'\x1b[36m'}◆ 第 ${tab.attempts} 次连接尝试${'\x1b[0m'} ${'\x1b[2m'}${new Date().toLocaleTimeString()}${'\x1b[0m'}`);
    term.writeln('\x1b[90m────────────────────────────────────────\x1b[0m');
  };

  // FTP 使用独立的 ftp:connect / ftp:close 通道，不能直接套用 connectIntoTab
  if (protocol === 'ftp') {
    if (tab.onDataDisposable) { try { tab.onDataDisposable.dispose(); } catch {} tab.onDataDisposable = null; }
    try { api.ftpClose(tab.id); } catch {}
    tab.connState = 'connecting';
    tab.session = stripInlineCreds(prepared);
    tab.sessionKey = prepared.id || `ftp|${prepared.host}|${prepared.port}|${prepared.user}`;
    banner();
    status(`正在重新连接 FTP ${prepared.host}`);
    try {
      await api.ftpConnect(tab.id, { ...prepared, protocol: 'ftp' });
      tab.connState = 'connected';
      term.writeln('\x1b[32mFTP 已连接。点击工具栏“文件”查看远程目录。\x1b[0m');
      status('连接成功');
    } catch (e) {
      tab.connState = 'failed';
      term.writeln('\x1b[31m[连接失败] ' + String(e && e.message ? e.message : e) + '\x1b[0m');
      term.writeln('\x1b[33m可在终端区域或标签页右键选择“重新连接”，或从左侧会话列表再次连接（历史错误信息会保留）。\x1b[0m');
      status('连接失败');
    }
    refreshSessionOps();
    return;
  }

  // SSH / Telnet / RLOGIN / Raw / SFTP：停止旧监听、断开旧连接，但不清屏
  if (tab.onDataDisposable) { try { tab.onDataDisposable.dispose(); } catch {} tab.onDataDisposable = null; }
  try { api.sshDisconnect(tab.id); } catch {}
  await connectIntoTab(tab, prepared, protocol);
}

/* RDP 启动结果展示：远程桌面由系统 mstsc 独立渲染，这里用一个只读标签
   记录「连接过程 / 启动结果」，避免用户只看到日志里一行启动记录而误判失败。 */
function showRdpLaunchInfo(session, r) {
  const key = session.id || (session.host + ':' + session.port);
  let tab = null;
  for (const t of tabs.values()) {
    if (t.type === 'rdp' && t.rdpKey === key) { tab = t; break; }
  }
  if (!tab) {
    tab = createTab('RDP · ' + (session.name || session.host), 'rdp');
    tab.rdpKey = key;
    tab.protocol = 'rdp';
    tab.connState = 'info';   // 不是活动长连接，会话列表「断开」按钮保持禁用
  } else {
    try { tab.term.clear(); } catch (_) {}
    activateTab(tab.id);
  }
  tab.session = { ...stripInlineCreds(session), protocol: 'rdp' };
  const t = tab.term;
  try { t.options.disableStdin = true; } catch (_) {}
  const c = '\x1b[36m', g = '\x1b[32m', d = '\x1b[2m', z = '\x1b[0m';
  t.writeln(c + 'openshell · 远程桌面连接' + z);
  t.writeln('会话：' + (session.name || session.host));
  t.writeln('目标：' + (r.target || (session.host + ':' + session.port)));
  t.writeln('窗口：' + (r.options ? r.options.width + 'x' + r.options.height : '-') +
    '，缩放 ' + (r.options ? r.options.scaling : '-') + '%');
  t.writeln('');
  t.writeln(g + '[OK] 已调起系统「远程桌面连接」(mstsc) 窗口。' + z);
  t.writeln(d + '远程桌面画面显示在该独立窗口中，不会在本终端内渲染。' + z);
  t.writeln(d + '请在弹出的窗口中输入用户名与密码完成连接。' + z);
  t.writeln(d + '若输入凭据后仍无法连接，通常是目标主机的凭据 / NLA /' + z);
  t.writeln(d + '远程桌面服务设置问题，与 openshell 终端无关。' + z);
  t.writeln(d + '配置文件：' + (r.file || '-') + z);
  t.writeln(d + '本标签仅记录启动结果，可直接关闭。' + z);
  t.writeln('');
  refreshSessionOps();
}

async function connectSession(session, opts) {
  const protocol = Fmt.normalizeProtocol(session.protocol);
  // 首次连接先输入密码/口令并询问是否保存；取消则不发起连接
  const prepared = await ensureCredentialBeforeConnect(session, protocol);
  if (prepared === null) { status('已取消连接'); return; }
  // 未显式配置的旧会话：日志开关取全局偏好，保证连接参数完整
  session = { ...prepared, logging: prepared.logging || defaultLogging() };
  // RDP 是图形协议，无法在终端渲染，调用系统远程桌面客户端
  if (protocol === 'rdp') {
    status('正在启动系统「远程桌面连接」…');
    try {
      const r = await api.rdpLaunch(session);
      if (r && r.ok) {
        status(r.message || '已启动远程桌面');
        showRdpLaunchInfo(session, r);
      } else {
        const msg = (r && r.error) || 'RDP 启动失败';
        status('RDP 启动失败：' + msg);
        alert('RDP 启动失败：' + msg +
          (r && r.file ? '\n\n配置文件：' + r.file : '') +
          '\n\n排查建议：\n1) 确认系统已安装「远程桌面连接」(mstsc.exe)；\n' +
          '2) 可直接打开上面的配置文件核对目标地址 / 用户名 / NLA 参数；\n' +
          '3) 确认目标主机 3389 端口与远程桌面服务正常。');
      }
    } catch (e) {
      status('RDP 启动失败');
      alert('RDP 启动失败：' + (e.message || e));
    }
    return;
  }
  // 串口走 Web Serial，按会话里的端口/波特率等参数打开
  if (protocol === 'serial') { await openSerialTab(session); return; }
  // 本地终端：启动系统 shell
  if (protocol === 'local') {
    const tab = createTab('本地终端', 'local', opts);
    tab.protocol = 'local';
    tab.session = stripInlineCreds(session);
    tab.connState = 'idle';
    const term = tab.term;
    term.writeln('\x1b[36mopenshell · 本地终端\x1b[0m');
    term.writeln('\x1b[2m输入 exit 退出；本地终端直接在你的电脑上执行命令。\x1b[0m\r\n');
    status('正在启动本地终端…');
    tab.onDataDisposable = term.onData((data) => {
      writeToTab(tab, data);
      if (session.logging && session.logging.enabled && session.logging.logInput && api.logWrite) {
        api.logWrite(tab.id, data, { session: tab.session, logging: session.logging });
      }
    });
    try {
      await api.localSpawn(tab.id, session, { cols: term.cols, rows: term.rows });
      tab.connState = 'connected';
      setTimeout(() => { try { term.focus(); } catch {} }, 30);
    }
    catch (e) { tab.connState = 'failed'; term.writeln('\x1b[31m[启动失败] ' + String(e && e.message ? e.message : e) + '\x1b[0m'); status('启动失败'); }
    refreshSessionOps();
    return;
  }
  // FTP：建立控制连接，文件列表通过 FTP 面板呈现
  if (protocol === 'ftp') {
    const tab = createTab(session.name || `${session.user}@${session.host}`, 'ftp', opts);
    tab.protocol = 'ftp';
    tab.session = stripInlineCreds(session);
    tab.sessionKey = session.id || `ftp|${session.host}|${session.port}|${session.user}`;
    tab.connState = 'connecting';
    const term = tab.term;
    term.writeln('\x1b[36mopenshell · FTP\x1b[0m');
    term.writeln('\x1b[2mFTP 为文件传输协议，双击会话后可在文件面板列出远程目录。\x1b[0m\r\n');
    status(`正在连接 FTP ${session.host}`);
    try {
      await api.ftpConnect(tab.id, { ...session, protocol });
      tab.connState = 'connected';
      term.writeln('\x1b[32mFTP 已连接。点击工具栏“文件”查看远程目录。\x1b[0m');
    } catch (e) {
      tab.connState = 'failed';
      term.writeln('\x1b[31m[连接失败] ' + String(e && e.message ? e.message : e) + '\x1b[0m');
      term.writeln('\x1b[33m可在终端区域或标签页右键选择“重新连接”重试。\x1b[0m');
      status('连接失败');
    }
    refreshSessionOps();
    return;
  }
  // SSH / Telnet / RLOGIN / Raw / SFTP：优先复用同会话的失败/断开标签（在分屏中打开时不复用，新建标签放入新窗格）
  const wantSplit = !!(opts && opts.split);
  let tab = wantSplit ? null : findReusableTab(session);
  let reused = false;
  if (tab) {
    reused = true;
    activateTab(tab.id);
    // 不清屏：保留上一次连接的错误信息，由 connectIntoTab 追加分隔线后继续排查
    // 主动断开旧连接，清理主进程可能残留的 socket/转发资源
    try { api.sshDisconnect(tab.id); } catch {}
  } else {
    tab = createTab(session.name || `${session.user}@${session.host}`, 'ssh', opts);
  }
  tab.protocol = protocol;
  if (reused) status(`正在原标签重新连接 ${session.host}`);
  await connectIntoTab(tab, session, protocol);
}

/* ---------------- SFTP ---------------- */
function currentTab() { return activeTabId ? tabs.get(activeTabId) : null; }
function toggleSftp() {
  const panel = $('sftp-panel');
  const showing = !panel.classList.contains('hidden');
  panel.classList.toggle('hidden', showing);
  if (!showing) {
    const tab = currentTab();
    if (tab && tab.type === 'ssh') loadSftpDir(tab, tab.cwd);
    else $('sftp-list').textContent = '当前标签没有 SFTP 会话';
  }
}
async function loadSftpDir(tab, dir) {
  if (!tab || tab.type !== 'ssh') return;
  tab.cwd = dir || '.';
  // 请求序号：目录列表是异步返回的，快速切换目录/标签时用序号丢弃过期结果，
  // 避免「先发后到」让列表内容与实际 cwd 不一致（曾导致删除错目录的文件）。
  const mySeq = (tab.sftpSeq = (tab.sftpSeq || 0) + 1);
  $('sftp-path').textContent = tab.cwd;
  $('sftp-list').textContent = '读取中…';
  try {
    const list = await api.sftpReaddir(tab.id, tab.cwd);
    if (tab.sftpSeq !== mySeq || activeTabId !== tab.id) return;
    const host = $('sftp-list');
    host.textContent = '';
    if (tab.cwd !== '/' && tab.cwd !== '.') {
      const up = document.createElement('div');
      up.className = 'sftp-row dir';
      const icon = document.createElement('span');
      icon.className = 'icon';
      icon.textContent = 'DIR';
      const fname = document.createElement('span');
      fname.className = 'fname';
      fname.textContent = '..';
      up.append(icon, fname);
      up.onclick = () => loadSfptdirSafe(tab, posixDirname(tab.cwd));
      host.appendChild(up);
    }
    list.sort((a, b) => (!!(b.attrs.mode & 0o040000)) - (!!(a.attrs.mode & 0o040000)) || a.filename.localeCompare(b.filename));
    list.forEach((entry) => {
      const isDir = !!(entry.attrs.mode & 0o040000);
      const row = document.createElement('div');
      row.className = 'sftp-row' + (isDir ? ' dir' : '');
      row.dataset.name = String(entry.filename).toLowerCase();
      const icon = document.createElement('span');
      icon.className = 'icon';
      icon.textContent = isDir ? 'DIR' : 'FILE';
      const fname = document.createElement('span');
      fname.className = 'fname';
      fname.textContent = entry.filename;
      const fsize = document.createElement('span');
      fsize.className = 'fsize';
      fsize.textContent = isDir ? '' : formatBytes(entry.attrs.size);
      row.append(icon, fname, fsize);
      row.onclick = () => {
        // 记录选中时的实际目录：删除/下载必须用这个目录拼路径，
        // 不能用「当前 tab.cwd」（用户随后切换目录时会指向错误位置）。
        selectedSftpRow = { row, entry, tabId: tab.id, dir: tab.cwd };
        [...host.children].forEach((c) => c.style.background = '');
        row.style.background = 'var(--panel-2)';
      };
      row.ondblclick = () => { if (isDir) loadSfptdirSafe(tab, posixJoin(tab.cwd, entry.filename)); };
      host.appendChild(row);
    });
    applySftpFilter();
  } catch (e) {
    if (tab.sftpSeq !== mySeq || activeTabId !== tab.id) return;
    $('sftp-list').textContent = '';
    const div = document.createElement('div');
    div.className = 'danger';
    div.style.padding = '12px';
    div.textContent = e.message || String(e);
    $('sftp-list').appendChild(div);
  }
}
function loadSfptdirSafe(tab, dir) { loadSftpDir(tab, dir).catch(() => {}); }
function remotePath(name, dir) {
  // dir 显式传入时使用它（删除/下载用选中时的目录），否则回退到当前 tab.cwd
  let baseDir = dir;
  if (baseDir == null) { const tab = currentTab(); baseDir = tab ? tab.cwd : ''; }
  const base = (baseDir == null || baseDir === '.' || baseDir === '') ? '' : String(baseDir).replace(/\/$/, '') + '/';
  return base + name;
}

/* ---------------- 端口转发 ---------------- */
function getForwarding() { return loadJSON(FW_KEY, []); }
function renderForwarding() {
  const host = $('fw-list');
  host.textContent = '';
  getForwarding().forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'fw-row';
    const code = document.createElement('code');
    code.textContent = `127.0.0.1:${r.local} → ${r.host}:${r.remote}`;
    const btn = document.createElement('button');
    btn.textContent = '删除';
    btn.onclick = () => {
      const list = getForwarding();
      list.splice(i, 1);
      saveJSON(FW_KEY, list);
      renderForwarding();
    };
    row.append(code, btn);
    host.appendChild(row);
  });
}

/* ---------------- 串口（Web Serial，参数来自会话设置） ---------------- */
async function openSerialTab(session) {
  if (!navigator.serial) {
    alert('当前 Electron 版本不支持 Web Serial API。');
    return;
  }
  const s = session || {};
  const ser = Fmt.optionDefaults(s).params.serial;
  const logging = s.logging || defaultLogging();
  try {
    const port = await navigator.serial.requestPort();
    // Web Serial 标准仅支持 7/8 数据位、none/even/odd 校验、none/hardware 流控制
    const dataBits = (ser.dataBits === 7 || ser.dataBits === 8) ? ser.dataBits : 8;
    const parity = ['none', 'even', 'odd'].includes(ser.parity) ? ser.parity : 'none';
    const flowControl = ser.flowControl === 'hardware' ? 'hardware' : 'none';
    const notes = [];
    if (dataBits !== ser.dataBits) notes.push(`数据位 ${ser.dataBits} 不受 Web Serial 支持，已按 ${dataBits} 打开`);
    if (parity !== ser.parity) notes.push(`校验「${ser.parity}」不受支持，已按「${parity}」打开`);
    if (flowControl !== ser.flowControl) notes.push(`流控制「${ser.flowControl}」不受支持，已按「${flowControl}」打开`);
    await port.open({ baudRate: ser.baudRate, dataBits, stopBits: ser.stopBits, parity, flowControl });
    const label = s.name ? `串口 · ${s.name}` : `串口 ${Date.now().toString().slice(-4)}`;
    const tab = createTab(label, 'serial');
    tab.session = { ...stripInlineCreds(s), protocol: 'serial', logging };
    tab.serial = port;
    const meta = { session: tab.session, logging };
    const summary = `Serial ${ser.port} @ ${ser.baudRate} ${dataBits}${parity === 'none' ? 'N' : parity[0].toUpperCase()}${ser.stopBits} 已打开`;
    tab.term.writeln('\x1b[32m' + summary + '\x1b[0m');
    notes.forEach((n) => tab.term.writeln('\x1b[33m[提示] ' + n + '\x1b[0m'));
    if (logging.enabled && api.logWrite) {
      api.logWrite(tab.id, summary + '\r\n' + notes.map((n) => '[提示] ' + n).join('\r\n') + (notes.length ? '\r\n' : ''), meta);
    }
    const decoder = new TextDecoder();
    const writer = port.writable.getWriter();
    tab.serialWriter = writer;
    tab.serialReading = true;
    tab.onDataDisposable = tab.term.onData((data) => {
      writeToTab(tab, data);
      if (logging.enabled && logging.logInput && api.logWrite) api.logWrite(tab.id, data, meta);
    });
    // 把 reader 暴露到 tab 上，关闭标签时可主动 cancel()，唤醒永久 pending 的 read()
    (async () => {
      while (tab.serialReading && port.readable) {
        const reader = port.readable.getReader();
        tab.serialReader = reader;
        try {
          while (tab.serialReading) {
            const { value, done } = await reader.read();
            if (done) break;
            const chunk = decoder.decode(value, { stream: true });
            if (tab.term) tab.term.write(chunk);
            if (logging.enabled && api.logWrite) api.logWrite(tab.id, chunk, meta);
          }
        } catch (e) {
          // 正常关闭时 cancel() 会抛 AbortError，属于预期，不显示错误
          if (tab.serialReading && tab.term) tab.term.writeln(`\r\n\x1b[31m[Serial] ${e.message}\x1b[0m`);
          if (tab.serialReading && logging.enabled && api.logWrite) api.logWrite(tab.id, '[ERROR] ' + e.message + '\r\n', meta);
        } finally {
          try { reader.releaseLock(); } catch {}
          if (tab.serialReader === reader) tab.serialReader = null;
        }
      }
    })().catch((e) => { if (tab.term) tab.term.writeln(`\r\n\x1b[31m[Serial] 读取循环异常: ${e.message}\x1b[0m`); });
  } catch (e) {
    alert(`打开串口失败：${e.message}`);
  }
}

/* ---------------- 偏好设置 ---------------- */
function getPrefs() { return loadJSON(PREFS_KEY, { theme: 'light', fontSize: 14, scrollback: 5000 }); }
function updateThemeMenu(theme) {
  const l = $('mi-theme-light'), d = $('mi-theme-dark');
  if (l) l.classList.toggle('active', theme === 'light');
  if (d) d.classList.toggle('active', theme === 'dark');
}
/* ---------------- 2.8 / 2.9：命令补全候选栏不透明度（视图下拉菜单 / 设置可调，30%–100%） ---------------- */
const CMP_OPACITY_OPTIONS = [30, 40, 50, 60, 70, 78, 80, 90, 100];
const CMP_OPACITY_DEFAULT_LIGHT = 78;
const CMP_OPACITY_DEFAULT_DARK = 80;
function clampCmpOpacity(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(100, Math.max(30, n)) : CMP_OPACITY_DEFAULT_LIGHT;
}
function cmpOpacityPercent(p, theme) {
  if (p && typeof p.cmpOpacity === 'number' && Number.isFinite(p.cmpOpacity)) return clampCmpOpacity(p.cmpOpacity);
  return normalizeTheme(theme) === 'dark' ? CMP_OPACITY_DEFAULT_DARK : CMP_OPACITY_DEFAULT_LIGHT;
}
/* 2.9：视图菜单改为下拉选择百分比（不再点击循环切换）；设置中拖滑块即时生效 */
function fillCmpOpacityOptions(percent) {
  const sel = $('mi-cmp-opacity');
  if (!sel || sel.tagName !== 'SELECT') return;
  const cur = clampCmpOpacity(percent);
  const vals = CMP_OPACITY_OPTIONS.slice();
  if (!vals.includes(cur)) vals.push(cur);
  vals.sort((a, b) => a - b);
  const sig = vals.join(',');
  if (sel.dataset.sig !== sig) {
    sel.textContent = '';
    vals.forEach((v) => {
      const o = document.createElement('option');
      o.value = String(v);
      o.textContent = v + '%' + (v === CMP_OPACITY_DEFAULT_LIGHT ? '（默认）' : (CMP_OPACITY_OPTIONS.includes(v) ? '' : '（自定义）'));
      sel.appendChild(o);
    });
    sel.dataset.sig = sig;
  }
  sel.value = String(cur);
}
function updateCmpMenu(percent) {
  fillCmpOpacityOptions(percent);
}
function applyCmpOpacity(theme, pref) {
  const percent = cmpOpacityPercent({ cmpOpacity: pref }, theme);
  const a = Math.round(percent) / 100;
  // 2.10：浮层底色使用带色相的底（与终端白 / 黑底区分），不透明度百分比才会肉眼可见；
  // 原先用与终端同色的白 / 黑，透出来仍是白 / 黑，看起来“不透明度不生效”。
  const rgb = normalizeTheme(theme) === 'dark' ? '58, 67, 80' : '214, 223, 235';
  // 覆盖 CSS 变量 --cmp-bg（内联优先级高于主题样式表），补全浮层随设置变透明 / 不透明
  document.body.style.setProperty('--cmp-bg', 'rgba(' + rgb + ', ' + a + ')');
  updateCmpMenu(percent);
}
function setCmpOpacity(percent) {
  const p = getPrefs();
  const val = clampCmpOpacity(percent);
  p.cmpOpacity = val;
  saveJSON(PREFS_KEY, p);
  applyCmpOpacity(normalizeTheme(p.theme), val);
  // 设置弹窗若已打开，同步回填滑块与数值，避免两处显示不一致
  if ($('s-cmp-opacity')) $('s-cmp-opacity').value = val;
  if ($('s-cmp-opacity-val')) $('s-cmp-opacity-val').textContent = val + '%';
  return val;
}
function applyPrefs() {
  const p = getPrefs();
  const theme = normalizeTheme(p.theme);
  document.body.dataset.theme = theme;
  const tt = terminalTheme(theme);
  // 同步原生窗口背景，避免拖动/缩放窗口时闪出另一套底色
  if (api && typeof api.setWindowBackground === 'function') { try { api.setWindowBackground(tt.background); } catch (_) {} }
  // 2.11 把当前昼夜主题同步给主进程，由其推送给已打开的拓扑窗口
  if (api && typeof api.setTheme === 'function') { try { api.setTheme(theme); } catch (_) {} }
  tabs.forEach((t) => {
    t.term.options.fontSize = p.fontSize;
    t.term.options.theme = tt;
    setTimeout(() => { try { t.fit.fit(); } catch {} }, 10);
  });
  updateThemeMenu(theme);
  applyCmpOpacity(theme, p.cmpOpacity);
}

/* ---------------- 2.10：专注模式——会话栏向左收起，原生窗口同步从左侧收放，会话主区宽度不变 ---------------- */
let sidebarWidthCache = 212;
function measureSidebarWidth() {
  const side = document.querySelector('.sidebar');
  if (side) {
    const w = Math.round(side.getBoundingClientRect().width);
    if (w > 0) sidebarWidthCache = w;
  }
  return sidebarWidthCache;
}
async function applySidebar() {
  const hidden = !!getPrefs().sidebarHidden;
  const app = document.querySelector('.app');
  if (!app) return;
  const handle = $('sidebar-handle');
  const width = measureSidebarWidth();
  // 1) 先让主进程收 / 放原生窗口（折叠时左边界右移、展开时左边界左移），
  //    使会话主区在屏幕上的位置与宽度保持不变，终端不因侧栏开合而重排。
  fitSuppressedUntil = Date.now() + 360;
  if (api && typeof api.setSidebarCollapsed === 'function') {
    // 主进程收放失败时仍继续切换侧栏（退化为侧栏隐藏后主区占满，不影响可用性）
    try { await api.setSidebarCollapsed(hidden, width); } catch (_) {}
  }
  // 2) 再切换侧栏显示：隐藏侧栏减少的 212px 正好由收窄的原生窗口抵消，主区宽度前后一致。
  app.classList.toggle('sidebar-hidden', hidden);
  if (handle) handle.title = (hidden ? '点击显示会话栏' : '点击隐藏会话栏');
  // 3) 几何最终应与收起前一致；若窗口受屏幕 / 最小尺寸限制略有差异，再校正一次行列。
  const settle = () => {
    if (typeof refitAllVisible === 'function') refitAllVisible();
    setTimeout(() => {
      tabs.forEach((t) => {
        if (typeof isTabVisible === 'function' && !isTabVisible(t)) return;
        try { t.fit.fit(); } catch (_) {}
        if (t.cmp && t.cmp.active && t.cmpEl && !t.cmpEl.classList.contains('hidden')) {
          try { positionCmdPopup(t); } catch (_) {}
        }
      });
    }, 90);
  };
  settle();
  setTimeout(settle, 240);
}
function toggleSidebar() {
  const p = getPrefs();
  p.sidebarHidden = !p.sidebarHidden;
  saveJSON(PREFS_KEY, p);
  applySidebar();
  status(p.sidebarHidden ? '已收起会话栏（窗口同步收起），Ctrl+Alt+B 可恢复' : '已显示会话栏');
}

function openSettings() {
  const p = getPrefs();
  $('s-theme').value = normalizeTheme(p.theme);
  $('s-fontsize').value = p.fontSize;
  $('s-scrollback').value = p.scrollback;
  if ($('s-copyonselect')) $('s-copyonselect').checked = !!p.copyOnSelect;
  if ($('s-logdefault')) $('s-logdefault').checked = !!p.loggingDefault;
  if ($('s-autocomplete')) $('s-autocomplete').checked = p.autocomplete !== false;
  const cmpPct = cmpOpacityPercent(p, p.theme);
  if ($('s-cmp-opacity')) $('s-cmp-opacity').value = cmpPct;
  if ($('s-cmp-opacity-val')) $('s-cmp-opacity-val').textContent = cmpPct + '%';
  if ($('s-highlights')) $('s-highlights').value = typeof p.highlightsText === 'string' ? p.highlightsText : '';
  if ($('s-triggers')) $('s-triggers').value = typeof p.triggersText === 'string' ? p.triggersText : '';
  if ($('s-authprofiles')) $('s-authprofiles').value = typeof p.authProfilesText === 'string' ? p.authProfilesText : '';
  $('settings-modal').classList.remove('hidden');
}

/* ---------------- 批量导入 / 导出 ---------------- */
function sessionKey(s) { return `${String(s.host || '').toLowerCase()}|${Number(s.port) || 22}|${String(s.user || '').toLowerCase()}`; }

function renderBatchImportList() {
  const host = $('bi-list');
  host.textContent = '';
  batchImportFiles.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'batch-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = f.selected !== false && !f.error;
    cb.disabled = !!f.error;
    cb.onchange = () => { f.selected = cb.checked; };
    const name = document.createElement('span');
    name.className = 'bname';
    name.textContent = f.name || '(未命名文件)';
    name.title = f.sourcePath || f.name || '';
    const fmt = document.createElement('span');
    fmt.className = 'bfmt';
    let count = 0;
    let format = '未知';
    try {
      const result = Fmt.parseFile(f);
      format = result.format;
      count = (result.sessions || []).length;
    } catch (_) { format = '解析失败'; }
    fmt.textContent = format;
    const num = document.createElement('span');
    num.className = 'bnum';
    num.textContent = `${count} 个会话`;
    row.append(cb, name, fmt, num);
    if (f.error) {
      const err = document.createElement('span');
      err.className = 'berr';
      err.textContent = f.error;
      row.appendChild(err);
    }
    host.appendChild(row);
  });
  const total = batchImportFiles.length;
  const errs = batchImportFiles.filter((f) => f.error).length;
  $('bi-count').textContent = total ? `共 ${total} 个文件（${errs} 个读取失败）` : '尚未添加文件';
  $('btn-bi-do').disabled = !batchImportFiles.some((f) => f.selected !== false && !f.error);
}

function openBatchImport() {
  batchImportFiles = [];
  renderBatchImportList();
  $('bi-summary').textContent = '第三方客户端密码为私有加密，无法还原，导入后需重新填写。';
  $('batch-import-modal').classList.remove('hidden');
}

function addImportFiles(files, extra) {
  const incoming = (files || []).map((f) => ({ ...f, selected: true }));
  const seen = new Set(batchImportFiles.map((f) => f.sourcePath || f.name));
  incoming.forEach((f) => {
    const key = f.sourcePath || f.name;
    if (!seen.has(key)) { batchImportFiles.push(f); seen.add(key); }
  });
  if (extra && extra.skipped && extra.skipped.length) {
    extra.skipped.forEach((s) => batchImportFiles.push({
      name: String(s.path || '').split(/[\\/]/).pop() || '未知文件',
      text: '', selected: false, error: s.error
    }));
  }
  renderBatchImportList();
}

async function doBatchImport() {
  const selected = batchImportFiles.filter((f) => f.selected !== false && !f.error);
  if (!selected.length) return alert('请先选择要导入的文件。');
  const dedupe = $('bi-dedupe').checked;
  const override = $('bi-group-override').checked;
  const overrideGroup = $('bi-group-name').value.trim();
  const existing = getSessions();
  const existingKeys = new Set(existing.map(sessionKey));
  const all = [];
  const stats = {};
  const warnings = [];
  let duplicates = 0;
  let vaultPayload = '';
  for (const f of selected) {
    try {
      const result = Fmt.parseFile(f);
      if (result.warning) warnings.push(result.warning);
      if (result.xtsEncrypted) warnings.push('检测到 .xts 加密归档，请使用「文件 → 从本机 Xshell 会话导入…」自动导入本机 .xsh 会话。');
      const sessions = normalizeImported(result.sessions || []).map((s, i) => {
        const src = (result.sessions || [])[i] || {};
        s.credentialId = src.credentialId || src.id || s.id;
        if (override) s.group = overrideGroup;
        return s;
      });
      if (result.vault) vaultPayload = result.vault;
      for (const s of sessions) {
        const key = sessionKey(s);
        if (dedupe && (existingKeys.has(key) || all.some((x) => sessionKey(x) === key))) { duplicates++; continue; }
        existingKeys.add(key);
        all.push(s);
      }
      stats[result.format] = (stats[result.format] || 0) + sessions.length;
    } catch (_) { stats['解析失败'] = (stats['解析失败'] || 0) + 1; }
  }
  if (all.length) saveSessions([...existing, ...all]);
  let pwMsg = '密码需重新填写。';
  if (vaultPayload && all.length) {
    const vr = await decryptVaultOnImport(vaultPayload);
    pwMsg = vr.message || pwMsg;
  }
  const summary = Object.entries(stats).map(([k, v]) => `${k}: ${v}`).join('，') || '无';
  const warnText = warnings.length ? '\n\n提示：\n' + warnings.slice(0, 3).join('\n') : '';
  $('bi-summary').textContent = `已导入 ${all.length} 个会话，跳过重复 ${duplicates} 个（${summary}）。${pwMsg}` + warnText;
  status(`批量导入完成：${all.length} 个会话`);
  if (all.length) alert(`批量导入完成：${all.length} 个会话，跳过重复 ${duplicates} 个。\n${pwMsg}` + warnText);
  else if (warnings.length) alert(warnings.join('\n\n'));
}

function openBatchExport() {
  $('be-group').disabled = $('be-all').checked;
  const groups = [...new Set(getSessions().map((s) => s.group || '默认分组'))].sort();
  const sel = $('be-group');
  sel.textContent = '';
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = '（全部分组）';
  sel.appendChild(opt);
  groups.forEach((g) => {
    const o = document.createElement('option');
    o.value = g; o.textContent = g;
    sel.appendChild(o);
  });
  $('be-dir').value = outputPaths.exports;
  $('be-summary').textContent = '准备就绪。';
  $('batch-export-modal').classList.remove('hidden');
}

async function doBatchExport() {
  const all = getSessions();
  // be-all 与「仅分组」互斥：只有取消「全部会话」时才按分组过滤
  const group = $('be-all').checked ? '' : $('be-group').value;
  const list = group ? all.filter((s) => (s.group || '默认分组') === group) : all;
  if (!list.length) { alert('没有符合条件的会话可导出。'); return; }
  const defaultDir = $('be-dir').value.trim() || outputPaths.exports;
  const dir = await api.selectExportDir(defaultDir);
  if (!dir) { $('be-summary').textContent = '已取消导出。'; status('已取消导出'); return; }
  const useSub = $('be-subdir').checked;
  const files = [];
  const counts = {};
  let pwNote = '';
  if ($('be-fmt-openshell').checked) {
    const includePw = $('opt-include-password-batch') ? $('opt-include-password-batch').checked : true;
    const vr = await buildVaultPayload(list, includePw);
    if (vr === null) { $('be-summary').textContent = '已取消导出。'; return; }
    const out = Fmt.toOpenShell(list, vr.payload);
    files.push({ name: useSub ? 'openshell/' + out.name : out.name, content: out.content });
    counts['OpenShell'] = 1;
    pwNote = vr.note;
  }
  if ($('be-fmt-xshell').checked) {
    list.forEach((s) => {
      const out = Fmt.toXshell(s);
      files.push({ name: (useSub ? 'xshell/' : '') + out.name.replace(/\.xsh$/i, '') + '-' + Fmt.safeName(s.host) + '.xsh', content: out.content });
    });
    counts['Xshell'] = list.length;
  }
  if ($('be-fmt-securecrt').checked) {
    list.forEach((s) => {
      const out = Fmt.toSecureCrt(s);
      files.push({ name: (useSub ? 'securecrt/' : '') + out.name.replace(/\.ini$/i, '') + '-' + Fmt.safeName(s.host) + '.ini', content: out.content });
    });
    counts['SecureCRT'] = list.length;
  }
  if (!files.length) { alert('请至少选择一种导出格式。'); return; }
  try {
    const result = await api.writeExportFiles(dir, files);
    const summary = Object.entries(counts).map(([k, v]) => `${k} ${v} 个`).join('，');
    $('be-summary').textContent = `已导出 ${result.count} 个文件到 ${dir}（${summary}）` +
      (result.errors && result.errors.length ? `；失败 ${result.errors.length} 个` : '') + '。' + (pwNote ? ` 密码：${pwNote}。` : '');
    status(`批量导出完成：${result.count} 个文件`);
    alert(`批量导出完成：${result.count} 个文件\n${dir}` + (pwNote ? `\n密码：${pwNote}` : '\n第三方格式不含密码。'));
  } catch (e) { alert('导出失败：' + (e.message || String(e))); }
}

function normalizeImported(list) {
  return list.filter((s) => s && s.host && s.user).map((s) => Fmt.withOptions({
    id: `s-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    name: String(s.name || s.host).slice(0, 80),
    group: String(s.group || '').slice(0, 60),
    host: String(s.host).slice(0, 255),
    port: Math.min(65535, Math.max(1, Number(s.port) || Fmt.defaultPort(Fmt.normalizeProtocol(s.protocol)))),
    user: String(s.user).slice(0, 128),
    protocol: Fmt.normalizeProtocol(s.protocol),
    auth: s.auth === 'privatekey' ? 'privatekey' : 'password',
    keyfile: String(s.keyfile || '').slice(0, 500),
    credentialId: '',
    needsCredential: true
  }, s));
}
/* 把一批文件解析成会话；不写盘。xtsEncrypted 表示命中 Xshell 加密归档 */
function parseImportFiles(files) {
  const all = [];
  const stats = {};
  const warnings = [];
  let vaultPayload = '';
  let xtsEncrypted = false;
  for (const f of files || []) {
    if (f.error || !Fmt) { stats.unknown = (stats.unknown || 0) + 1; continue; }
    try {
      const result = Fmt.parseFile(f);
      const sessions = normalizeImported(result.sessions || []);
      // 还原会话 id，使导入的密码能对应到凭据
      (result.sessions || []).forEach((src, i) => {
        if (sessions[i]) sessions[i].credentialId = src.credentialId || src.id || sessions[i].id;
      });
      all.push(...sessions);
      stats[result.format] = (stats[result.format] || 0) + sessions.length;
      if (result.vault) vaultPayload = result.vault;
      if (result.warning) warnings.push(result.warning);
      if (result.xtsEncrypted) xtsEncrypted = true;
    } catch { stats.unknown = (stats.unknown || 0) + 1; }
  }
  return { all, stats, warnings, vaultPayload, xtsEncrypted };
}

function mergeParsed(target, extra) {
  target.all.push(...extra.all);
  Object.entries(extra.stats).forEach(([k, v]) => { target.stats[k] = (target.stats[k] || 0) + v; });
  target.warnings.push(...extra.warnings);
  if (extra.vaultPayload) target.vaultPayload = extra.vaultPayload;
}

/* 实际写盘 + 密码还原 + 结果提示 */
async function commitImported(parsed, opts) {
  const o = opts || {};
  if (!parsed.all.length) {
    const base = '未从所选文件中解析出有效会话。\n\n'
      + '支持：OpenShell JSON（含加密密码保险库）、Xshell .xsh / .csv / .tsv、SecureCRT .ini。\n'
      + 'Xshell 的 .xts 为加密备份，无法离线解密；请改用「文件 → 从本机 Xshell 会话导入…」，\n'
      + '或在 Xshell 中另存为 .xsh / 导出 CSV。';
    alert(parsed.warnings.length ? base + '\n\n' + parsed.warnings.join('\n\n') : base);
    return false;
  }
  saveSessions([...getSessions(), ...parsed.all]);
  const summary = Object.entries(parsed.stats).map(([k, v]) => `${k}: ${v}`).join('\n');
  let pwMsg = '\n\n密码未导入，首次连接时会提示输入。';
  if (parsed.vaultPayload) {
    const vr = await decryptVaultOnImport(parsed.vaultPayload);
    pwMsg = '\n\n密码还原：' + vr.message;
  }
  const head = o.sourceLabel ? `导入来源：${o.sourceLabel}\n` : '';
  alert(`${head}已导入 ${parsed.all.length} 个会话：\n${summary}${pwMsg}` +
    (parsed.warnings.length ? '\n\n提示：\n' + parsed.warnings.slice(0, 4).join('\n') : ''));
  status(`导入完成：${parsed.all.length} 个会话`);
  return true;
}

/* .xts 引导弹窗 */
function openXtsGuide(text) {
  $('xts-guide-text').textContent = text || '';
  $('xts-guide-modal').classList.remove('hidden');
}
if ($('xts-guide-close')) $('xts-guide-close').onclick = () => $('xts-guide-modal').classList.add('hidden');
if ($('xts-guide-dir')) $('xts-guide-dir').onclick = async () => {
  const picked = await api.selectImportDir();
  $('xts-guide-modal').classList.add('hidden');
  if (!picked || !picked.files || !picked.files.length) {
    alert('所选目录中没有找到可导入的会话文件（.xsh / .csv / .tsv / .ini / .json）。');
    return;
  }
  const parsed = parseImportFiles(picked.files);
  await commitImported(parsed, { sourceLabel: picked.dir || '所选目录' });
};

/* .xts 加密归档：自动改从本机 Xshell 会话目录导入同批 .xsh */
async function importFromLocalXshell(parsed) {
  let local;
  try { local = await api.importXshellLocal(); }
  catch (e) { local = { ok: false, error: e.message || String(e) }; }
  if (local && local.ok && local.files && local.files.length) {
    const extra = parseImportFiles(local.files);
    const before = parsed.all.length;
    mergeParsed(parsed, extra);
    const dirs = (local.dirs || []).join('、') || '本机 Xshell 会话目录';
    parsed.warnings.unshift(
      `已在「${dirs}」找到 ${local.files.length} 个 .xsh 会话文件，自动补入 ${parsed.all.length - before} 个会话。`
    );
    return true;
  }
  const why = (local && local.error) ? local.error : '未在本机找到 Xshell 会话文件（.xsh）';
  openXtsGuide(
    '所选 .xts 是 Xshell 用主密码加密的会话归档，OpenShell 无法离线解密。\n\n'
    + '替代方式（任选其一）：\n'
    + '① 在 Xshell 中把会话「另存为」.xsh，或导出为 CSV / TSV 后再导入；\n'
    + '② 点击下面按钮手动选择本机 Xshell 的 Sessions 目录；\n'
    + '③ 在 Xshell 中取消主密码后重新导出。\n\n'
    + `当前状态：${why}`
  );
  return false;
}

/* 文件菜单：直接从本机 Xshell 会话目录导入 */
async function importXshellLocalFiles() {
  let r;
  try { r = await api.importXshellLocal(); }
  catch (e) { alert('读取本机 Xshell 会话失败：' + (e.message || e)); return; }
  if (!r.ok) { alert('读取本机 Xshell 会话失败：' + (r.error || '未知错误')); return; }
  if (!r.files || !r.files.length) {
    openXtsGuide('未在本机找到 Xshell 会话文件（.xsh）。\n\n'
      + '常见位置：文档\\NetSarang Computer\\<版本>\\Xshell\\Sessions\\。\n'
      + '请点击下面按钮手动选择该目录，或在 Xshell 中导出为 CSV / .xsh 后再导入。');
    return;
  }
  const parsed = parseImportFiles(r.files);
  await commitImported(parsed, { sourceLabel: (r.dirs || []).join('、') || '本机 Xshell 会话目录' });
}

async function importSessions() {
  const files = await api.selectImportFiles();
  if (!files.length) return;
  const parsed = parseImportFiles(files);
  // 命中 .xts 加密归档：不再粗暴报错，自动尝试本机 .xsh 兜底
  if (parsed.xtsEncrypted) {
    const recovered = await importFromLocalXshell(parsed);
    if (!recovered && !parsed.all.length) return; // 已展示引导弹窗
  }
  await commitImported(parsed);
}
/* ---------------- 主密码保险库：导出/导入密码 ----------------
   导出：默认导出密码，先验证主密码，用主密码加密密码字典写入会话文件。
   导入：检测到加密保险库时要求输入主密码，仅主密码一致才能还原密码。
   用户可随时勾选"清除密码"选择不导出。                                */
async function buildVaultPayload(selectedSessions, includePassword) {
  const include = typeof includePassword === 'boolean' ? includePassword : ($('opt-include-password') ? $('opt-include-password').checked : true);
  if (!include) return { payload: '', note: '已按你的选择清除密码' };
  // 校验主密码是否已设置
  const status = await api.vaultStatus();
  if (!status.configured) {
    if (!confirm('尚未设置主密码。\n\n导出密码需要先设置一个主密码（用于加密保护，只有主密码相同的电脑才能导入还原）。\n\n点击“确定”前往设置主密码，或“取消”导出不含密码的会话。')) {
      return { payload: '', note: '未设置主密码，已清除密码导出' };
    }
    openMasterModal();
    return null; // 让用户在设置完主密码后重新点击导出
  }
  const pw = prompt('请输入工具主密码以加密导出密码：');
  if (pw === null) return null; // 用户取消整个导出
  const verify = await api.vaultVerifyMaster(pw);
  if (!verify.ok) { alert('主密码错误，已取消导出。'); return null; }
  const allCreds = await api.exportAllCredentials();
  // 仅保留本次导出会话涉及的凭据
  const ids = new Set(selectedSessions.map((s) => s.credentialId || s.id));
  const secrets = {};
  Object.entries(allCreds).forEach(([id, v]) => { if (ids.has(id)) secrets[id] = v; });
  const enc = await api.vaultEncrypt(pw, secrets);
  if (!enc.ok) { alert('密码加密失败：' + enc.error); return null; }
  return { payload: enc.payload, note: Object.keys(secrets).length ? `已加密导出 ${Object.keys(secrets).length} 个会话的密码` : '本次导出没有可导出的密码' };
}

async function decryptVaultOnImport(vaultPayload) {
  if (!vaultPayload) return { restored: 0, message: '' };
  const pw = prompt('该文件包含加密密码。请输入工具主密码以还原密码：\n（只有与导出时相同的主密码才能还原）');
  if (pw === null) return { restored: 0, message: '已跳过密码还原', skipped: true };
  const dec = await api.vaultDecrypt(pw, vaultPayload);
  if (!dec.ok) { alert('密码还原失败：' + dec.error + '\n\n会话将正常导入，但密码需重新填写。'); return { restored: 0, message: '主密码不匹配，密码未还原' }; }
  const imp = await api.importCredentials(dec.secrets);
  return { restored: imp.count || 0, message: imp.ok ? `已还原 ${imp.count} 个密码` : '密码写入失败' };
}

async function exportSessions(format) {
  const list = getSessions();
  if (!list.length) { alert('没有可导出的会话。'); return; }
  const dir = await api.selectExportDir(outputPaths.exports);
  if (!dir) { status('已取消导出'); return; }
  let files = [];
  let pwNote = '';
  if (format === 'openshell') {
    // OpenShell JSON 支持主密码加密的密码保险库
    const vr = await buildVaultPayload(list);
    if (vr === null) { status('已取消导出'); return; }
    files = [Fmt.toOpenShell(list, vr.payload)];
    pwNote = '\n\n' + vr.note;
  } else {
    // 第三方格式仍不写密码（其加密格式私有，无法安全写入）
    const generator = format === 'xshell' ? Fmt.toXshell : Fmt.toSecureCrt;
    files = list.map(generator);
    pwNote = '\n\n第三方格式不写入密码，请在目标客户端中重新输入。';
  }
  const result = await api.writeExportFiles(dir, files);
  alert(`已导出 ${result.count} 个文件到：\n${dir}` + (result.errors?.length ? `\n\n失败：\n${result.errors.join('\n')}` : '') + pwNote);
}

/* ---------------- 事件绑定 ---------------- */
$('btn-new-session').onclick = () => openSessionModal();
$('session-filter').oninput = renderSessions;
$('f-auth').onchange = toggleAuthFields;
$('f-protocol').onchange = () => {
  const p = $('f-protocol').value;
  const current = Number($('f-port').value);
  const def = Fmt.defaultPort(p);
  if (!current || current === 22 || current === 23) $('f-port').value = def;
  toggleProtocolFields();
  // 切到串口协议时重新枚举系统 COM 口（保留当前已选值）
  if (p === 'serial') loadSerialPorts().catch(() => {});
};
$('btn-pick-key').onclick = async () => {
  const p = await api.selectPrivateKey();
  if (p) $('f-keyfile').value = p;
};
/* 串口端口号下拉：手动刷新系统 COM 口（插拔 USB 转串口后使用） */
$('btn-serial-refresh').onclick = () => loadSerialPorts().catch(() => {});
/* 密码/口令框「显示·隐藏」切换，方便核对输入是否正确 */
function bindPasswordToggle(btnId, inputId) {
  const btn = $(btnId), input = $(inputId);
  if (!btn || !input) return;
  btn.onclick = (e) => {
    e.preventDefault();
    const visible = input.type === 'text';
    input.type = visible ? 'password' : 'text';
    btn.textContent = visible ? '显示' : '隐藏';
    btn.title = visible ? '显示密码' : '隐藏密码';
    btn.classList.toggle('on', !visible);
    input.focus();
  };
  // 关闭弹窗时复位为隐藏，避免明文残留
  input.closest('.modal')?.addEventListener('transitionend', () => {}, { once: true });
}
bindPasswordToggle('btn-toggle-password', 'f-password');
bindPasswordToggle('btn-toggle-passphrase', 'f-passphrase');
document.querySelectorAll('.modal-close, .cancel').forEach((b) => {
  b.onclick = () => b.closest('.modal').classList.add('hidden');
});
$('btn-session-save').onclick = async () => {
  const name = $('f-name').value.trim();
  const proto = $('f-protocol').value;
  // local/serial 的主机/端口输入框已禁用，保存时显式清空，避免残留上一次的旧值
  const host = ['local', 'serial'].includes(proto) ? '' : $('f-host').value.trim();
  const user = $('f-user').value.trim();
  // local/serial 不需要主机；raw 需要主机但不需要用户
  const needHost = !['local', 'serial'].includes(proto);
  const needUser = !['raw', 'local', 'serial', 'rdp'].includes(proto);
  if (!name || (needHost && !host) || (needUser && !user)) {
    alert('会话名称为必填项' + (needHost ? '，主机地址也必填' : '') + (needUser ? '，用户名也必填' : '') + '。');
    return;
  }
  const id = editingSessionId || `s-${Date.now()}`;
  const password = $('f-password').value;
  const passphrase = $('f-passphrase').value;
  const s = {
    id,
    name,
    group: $('f-group').value.trim(),
    host,
    port: Math.min(65535, Math.max(1, Number($('f-port').value) || Fmt.defaultPort($('f-protocol').value))),
    user,
    protocol: Fmt.normalizeProtocol($('f-protocol').value),
    auth: $('f-auth').value,
    keyfile: $('f-keyfile').value.trim(),
    credentialId: id,
    needsCredential: !!(password || passphrase),
    authProfile: $('f-authprofile') ? $('f-authprofile').value : ''
  };
  // 协议参数 / 保持活动 / 日志设置随会话一起保存与导出
  Object.assign(s, readSessionOptions());
  if (password || passphrase) {
    const r = await api.saveCredential(id, password, passphrase);
    if (!r.ok) { alert('凭据加密保存失败：' + (r.error || '未知错误')); return; }
  }
  const list = getSessions();
  const idx = list.findIndex((x) => x.id === id);
  if (idx >= 0) list[idx] = s; else list.push(s);
  saveSessions(list);
  $('session-modal').classList.add('hidden');
  status(`会话已保存：${s.name}`);
};
$('btn-session-delete').onclick = async () => {
  if (!editingSessionId || !confirm('删除该会话？')) return;
  await api.removeCredential(editingSessionId);
  saveSessions(getSessions().filter((x) => x.id !== editingSessionId));
  $('session-modal').classList.add('hidden');
};
$('btn-quick-connect').onclick = () => openSessionModal();
$('btn-import-sessions').onclick = importSessions;
$('btn-export-openshell').onclick = () => exportSessions('openshell');
$('btn-export-xshell').onclick = () => exportSessions('xshell');
$('btn-export-securecrt').onclick = () => exportSessions('securecrt');
$('btn-open-export-dir').onclick = () => api.openOutputDir('exports').catch(() => {});

/* 会话列表右键菜单 */
$('session-tree').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.session-item');
  if (!row) return;
  e.preventDefault();
  const id = row.dataset.id;
  selectedSessionId = id;
  renderSessions();
  const menu = $('context-menu');
  menu.dataset.id = id;
  menu.style.left = Math.min(e.clientX, window.innerWidth - 190) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - 200) + 'px';
  menu.classList.remove('hidden');
});
document.addEventListener('click', () => {
  $('context-menu').classList.add('hidden');
  $('term-context-menu').classList.add('hidden');
});
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('.session-item') && !e.target.closest('#context-menu')) {
    $('context-menu').classList.add('hidden');
  }
  // 终端右键菜单：点击非菜单、非终端、非标签页区域时关闭。
  // 标签页右键复用同一菜单，因此这里必须排除 .tab，否则菜单刚弹出就被关掉。
  if (!e.target.closest('#term-context-menu') && !e.target.closest('.xterm') && !e.target.closest('.tab')) {
    $('term-context-menu').classList.add('hidden');
  }
});
document.querySelectorAll('#term-context-menu button[data-action]').forEach((btn) => {
  btn.onclick = async (e) => {
    e.stopPropagation();
    const tabId = $('term-context-menu').dataset.tabId;
    const tab = tabs.get(tabId) || currentTab();
    const action = btn.dataset.action;
    hideTermMenu();
    if (action === 'toggle-split') { toggleSplit(); return; }
    if (!tab) { alert('当前没有终端标签。'); return; }
    if (action === 'copy') copyTermSelection(tab);
    else if (action === 'paste') pasteToTerm(tab);
    else if (action === 'select-all') { try { tab.term.selectAll(); tab.term.focus(); } catch {} }
    else if (action === 'clear') { if (tab.term) { tab.term.clear(); status('当前终端已清空'); } }
    else if (action === 'reconnect') {
      const s = tab.session;
      if (s) reconnectTab(tab, s);
      else status('该标签没有关联会话，请从左侧会话列表重新连接。');
    }
    else if (action === 'split-tab') openTabInSplit(tab.id);
  };
});
document.querySelectorAll('#context-menu button[data-action]').forEach((btn) => {
  btn.onclick = async (e) => {
    e.stopPropagation();
    const id = $('context-menu').dataset.id;
    const s = getSessions().find((x) => x.id === id);
    $('context-menu').classList.add('hidden');
    if (!s) return;
    const action = btn.dataset.action;
    if (action === 'connect') connectSession(s);
    else if (action === 'connect-split') connectSession(s, { split: true });
    else if (action === 'disconnect') disconnectSession(s);
    else if (action === 'edit') openSessionModal(s.id);
    else if (action === 'duplicate') {
      const copy = {
        ...s,
        id: `s-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        name: `${s.name} - 副本`,
        credentialId: ''
      };
      saveSessions([...getSessions(), copy]);
      status('会话已复制，请重新填写凭据');
    } else if (action === 'delete') {
      if (!confirm(`删除会话「${s.name}」？`)) return;
      await api.removeCredential(s.id);
      if (selectedSessionId === s.id) selectedSessionId = null;
      saveSessions(getSessions().filter((x) => x.id !== s.id));
      status('会话已删除');
    }
  };
});

/* 批量导入事件 */
if ($('btn-batch-import')) $('btn-batch-import').onclick = openBatchImport;
$('btn-bi-files').onclick = async () => {
  const files = await api.selectImportFiles();
  if (files && files.length) addImportFiles(files);
};
$('btn-bi-dir').onclick = async () => {
  const result = await api.selectImportDir();
  if (result && result.files && result.files.length) addImportFiles(result.files, result);
  else if (result && result.skipped && result.skipped.length) addImportFiles([], result);
  else if (result && result.dir) alert('该目录中没有找到可导入的会话文件。');
};
$('btn-bi-clear').onclick = () => { batchImportFiles = []; renderBatchImportList(); };
$('bi-group-override').onchange = (e) => { $('bi-group-name').disabled = !e.target.checked; };
$('btn-bi-do').onclick = doBatchImport;

/* 批量导出事件 */
$('be-all').onchange = (e) => { $('be-group').disabled = e.target.checked; };
if ($('btn-batch-export')) $('btn-batch-export').onclick = openBatchExport;
$('btn-be-pick').onclick = async () => {
  const dir = await api.selectExportDir();
  if (dir) $('be-dir').value = dir;
};
$('btn-be-do').onclick = doBatchExport;
$('btn-be-open').onclick = () => api.openOutputDir('exports').catch(() => {});

/* 顶部中文菜单 */
document.querySelectorAll('.menu-trigger').forEach((btn) => {
  btn.onclick = (e) => {
    e.stopPropagation();
    const menu = btn.closest('.menu');
    const wasOpen = menu.classList.contains('open');
    document.querySelectorAll('.menu').forEach((m) => m.classList.remove('open'));
    if (!wasOpen) menu.classList.add('open');
  };
});
document.addEventListener('click', () => document.querySelectorAll('.menu').forEach((m) => m.classList.remove('open')));

function selectedSession() {
  return selectedSessionId ? getSessions().find((s) => s.id === selectedSessionId) : null;
}
function setThemeAndSave(theme) {
  const p = getPrefs(); p.theme = normalizeTheme(theme);
  saveJSON(PREFS_KEY, p); applyPrefs();
  status(p.theme === 'dark' ? '已切换为深色背景（石墨 · 夜间）' : '已切换为浅色背景（纸白 · 白天）');
}
const menuActions = {
  'copy-selection': async () => {
    const t = currentTab();
    const text = t && t.term ? t.term.getSelection() : '';
    if (!text) { status('当前没有选中内容'); return; }
    await api.writeClipboard(text);
    status('已复制选中内容');
  },
  'paste': async () => {
    const t = currentTab();
    if (!t) { alert('请先打开一个终端标签。'); return; }
    const text = await api.readClipboard();
    if (text) api.sshWrite(t.id, text);
    else status('剪贴板为空');
  },
  'duplicate-selected': () => {
    const s = selectedSession();
    if (!s) { alert('请先在左侧选择一个会话。'); return; }
    const copy = {
      ...s,
      id: `s-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name: `${s.name} - 副本`,
      credentialId: ''
    };
    saveSessions([...getSessions(), copy]);
    status('会话已复制，请重新填写凭据');
  },
  'clear-terminal': () => {
    const t = currentTab();
    if (t && t.term) { t.term.clear(); status('当前终端已清空'); }
    else alert('请先打开一个终端标签。');
  },
  'compare': () => $('compare-modal').classList.remove('hidden'),
  'new-session': () => openSessionModal(),
  'quick-connect': () => openSessionModal(),
  'batch-import': openBatchImport,
  'batch-export': openBatchExport,
  'import-xshell-local': importXshellLocalFiles,
  'open-exports': () => api.openOutputDir('exports').catch(() => {}),
  'open-downloads': () => api.openOutputDir('downloads').catch(() => {}),
  'open-logs': () => api.openOutputDir('logs').catch(() => {}),
  'connect-selected': () => { const s = selectedSession(); if (s) connectSession(s); else alert('请先在左侧选择一个会话。'); },
  'edit-selected': () => { const s = selectedSession(); if (s) openSessionModal(s.id); else alert('请先在左侧选择一个会话。'); },
  'delete-selected': async () => {
    const s = selectedSession();
    if (!s) { alert('请先在左侧选择一个会话。'); return; }
    if (!confirm(`删除会话「${s.name}」？`)) return;
    await api.removeCredential(s.id);
    saveSessions(getSessions().filter((x) => x.id !== s.id));
    selectedSessionId = null; renderSessions(); status('会话已删除');
  },
  'disconnect-current': () => { const t = currentTab(); if (t && t.type === 'ssh') { api.sshDisconnect(t.id); status('已断开当前连接'); } else alert('当前标签没有 SSH 连接。'); },
  'close-current': () => { if (activeTabId) closeTab(activeTabId); },
  'find': () => openFind(),
  'open-advanced-settings': () => {
    openSettings();
    const el = $('s-triggers');
    if (el) setTimeout(() => { try { el.focus(); el.scrollIntoView({ block: 'center' }); } catch (_) {} }, 30);
  },
  'quickcmd-toggle': () => toggleQuickBar(),
  'sync-input': () => setSyncInput(!getPrefs().syncInput),
  'autocomplete-toggle': () => setAutocomplete(getPrefs().autocomplete === false),
  'sftp-toggle': toggleSftp,
  'forwarding': () => { renderForwarding(); $('forward-modal').classList.remove('hidden'); },
  'serial': openSerialTab,
  'script': () => $('script-modal').classList.remove('hidden'),
  'topology': () => { api.openTopology().catch((e) => alert('打开拓扑工具失败：' + (e.message || e))); },
  'linux-cmd': openLinuxModal,
  'deploy-config': openDeployModal,
  'master-password': openMasterModal,
  'settings': openSettings,
  'theme-dark': () => setThemeAndSave('dark'),
  'theme-light': () => setThemeAndSave('light'),
  'toggle-split': () => toggleSplit(),
  'font-larger': () => { const p = getPrefs(); p.fontSize = Math.min(24, (p.fontSize || 14) + 1); saveJSON(PREFS_KEY, p); applyPrefs(); },
  'font-smaller': () => { const p = getPrefs(); p.fontSize = Math.max(10, (p.fontSize || 14) - 1); saveJSON(PREFS_KEY, p); applyPrefs(); },
  'about': async () => {
    let ver = '2.13.1';
    try { ver = await api.appVersion(); } catch (_) {}
    const mode = outputPaths.portable ? '免安装模式（数据随程序目录）' : '标准模式';
    alert(`openshell ${ver}\n开源 · 多协议 · 无注册 · 无有效期\n\n运行模式：${mode}\n默认输出目录：\n${outputPaths.root}\n\n许可证：MIT`);
  }
};
document.querySelectorAll('.menu-popup button[data-action]').forEach((btn) => {
  btn.onclick = (e) => {
    e.stopPropagation();
    document.querySelectorAll('.menu').forEach((m) => m.classList.remove('open'));
    const fn = menuActions[btn.dataset.action];
    if (fn) Promise.resolve(fn()).catch((err) => alert('操作失败：' + (err.message || String(err))));
  };
});
/* 一级直达菜单（网络拓扑 / Linux 命令查询）：点击立即执行，不需要展开子菜单 */
document.querySelectorAll('.menu-direct[data-action]').forEach((btn) => {
  btn.onclick = (e) => {
    e.stopPropagation();
    document.querySelectorAll('.menu').forEach((m) => m.classList.remove('open'));
    const fn = menuActions[btn.dataset.action];
    if (fn) Promise.resolve(fn()).catch((err) => alert('操作失败：' + (err.message || String(err))));
  };
});

function bind(id, handler) { const el = $(id); if (el) el.onclick = handler; }
// 分界线按钮：点击隐藏 / 显示侧栏；隐藏后按钮仍在最左侧可再次点击
bind('sidebar-handle', toggleSidebar);
bind('btn-tab-split', toggleSplit);
// Ctrl+Alt+B：备用快捷键；避开终端常用的 Ctrl+B，不干扰 Shell 快捷键
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey && e.altKey && !e.metaKey)) return;
  if ((e.key || '').toLowerCase() !== 'b') return;
  const tag = (e.target && e.target.tagName) || '';
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  e.preventDefault();
  toggleSidebar();
});
bind('btn-settings', openSettings);
// 2.9：设置中的不透明度滑块拖动即生效（实时预览并持久化），无需等到点「保存」才生效
if ($('s-cmp-opacity')) $('s-cmp-opacity').addEventListener('input', (e) => {
  const v = setCmpOpacity(e.target.value);
  if ($('s-cmp-opacity-val')) $('s-cmp-opacity-val').textContent = v + '%';
});
if ($('s-cmp-opacity')) $('s-cmp-opacity').addEventListener('change', (e) => {
  const v = setCmpOpacity(e.target.value);
  status('补全候选栏不透明度：' + v + '%');
});
// 2.9：视图菜单中的不透明度下拉选择（选择即生效，弹层不因点击选择框而收起）
(function bindCmpOpacitySelect() {
  const sel = $('mi-cmp-opacity');
  if (!sel || sel.tagName !== 'SELECT') return;
  ['click', 'mousedown', 'pointerdown', 'keydown'].forEach((ev) => {
    sel.addEventListener(ev, (e) => e.stopPropagation());
  });
  sel.addEventListener('change', () => {
    const v = setCmpOpacity(sel.value);
    status('补全候选栏不透明度：' + v + '%');
  });
  fillCmpOpacityOptions(cmpOpacityPercent(getPrefs(), getPrefs().theme));
})();
$('btn-settings-save').onclick = () => {
  // 以现有偏好为基底合并，避免新增字段（高亮集 / 快速命令 / 同步输入 / 侧栏状态）被覆盖丢失
  const prev = getPrefs();
  saveJSON(PREFS_KEY, {
    ...prev,
    theme: $('s-theme').value,
    fontSize: Math.min(24, Math.max(10, Number($('s-fontsize').value) || 14)),
    scrollback: Math.min(50000, Math.max(1000, Number($('s-scrollback').value) || 5000)),
    copyOnSelect: $('s-copyonselect') ? $('s-copyonselect').checked : false,
    loggingDefault: $('s-logdefault') ? $('s-logdefault').checked : false,
    autocomplete: $('s-autocomplete') ? $('s-autocomplete').checked : (prev.autocomplete !== false),
    cmpOpacity: $('s-cmp-opacity') ? clampCmpOpacity($('s-cmp-opacity').value) : prev.cmpOpacity,
    highlightsText: $('s-highlights') ? $('s-highlights').value : (prev.highlightsText || ''),
    triggersText: $('s-triggers') ? $('s-triggers').value : (prev.triggersText || ''),
    authProfilesText: $('s-authprofiles') ? $('s-authprofiles').value : (prev.authProfilesText || ''),
    sidebarHidden: !!prev.sidebarHidden
  });
  applyPrefs();
  if (typeof setAutocomplete === 'function') setAutocomplete(getPrefs().autocomplete !== false, true);
  if (typeof refreshAllHighlights === 'function') refreshAllHighlights();
  if (typeof resetTriggerStates === 'function') resetTriggerStates();
  refreshAuthProfileSelect($('f-authprofile') ? $('f-authprofile').value : '');
  $('settings-modal').classList.add('hidden');
  status('设置已保存');
};

bind('btn-forwarding', () => { renderForwarding(); $('forward-modal').classList.remove('hidden'); });
$('btn-fw-add').onclick = () => {
  const rule = { local: Number($('fw-local').value), host: $('fw-host').value.trim(), remote: Number($('fw-remote').value) };
  if (!rule.local || !rule.host || !rule.remote || rule.local < 1 || rule.local > 65535 || rule.remote < 1 || rule.remote > 65535) {
    alert('请填写有效的转发规则（端口 1-65535）。'); return;
  }
  const list = getForwarding();
  list.push(rule);
  saveJSON(FW_KEY, list);
  $('fw-local').value = $('fw-host').value = $('fw-remote').value = '';
  renderForwarding();
  status('转发规则已保存；重新连接后生效');
};

bind('btn-script', () => $('script-modal').classList.remove('hidden'));
bind('btn-serial', openSerialTab);
$('btn-script-run').onclick = async () => {
  const tab = currentTab();
  if (!tab || (tab.type !== 'ssh' && tab.type !== 'telnet')) { alert('当前标签没有可用的终端会话。'); return; }
  if (scriptRunning) { scriptRunning = false; status('脚本已停止'); return; }
  const lines = $('script-text').value.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return;
  const delay = Math.max(50, Number($('script-delay').value) || 300);
  scriptRunning = true;
  $('btn-script-run').textContent = '停止发送';
  let sent = 0;
  for (const line of lines) {
    if (!scriptRunning || !tabs.has(tab.id)) break;
    api.sshWrite(tab.id, line + '\n');
    sent++;
    await new Promise((r) => setTimeout(r, delay));
  }
  scriptRunning = false;
  $('btn-script-run').textContent = '发送到当前终端';
  status(`[Script] 已发送 ${sent} 行`);
  $('script-modal').classList.add('hidden');
};

$('btn-sftp-close').onclick = () => $('sftp-panel').classList.add('hidden');
if ($('btn-sftp-toggle')) $('btn-sftp-toggle').onclick = toggleSftp;
$('btn-sftp-refresh').onclick = () => { const t = currentTab(); if (t && t.type === 'ssh') loadSfptdirSafe(t, t.cwd); };
$('btn-sftp-up').onclick = () => { const t = currentTab(); if (t && t.type === 'ssh') loadSfptdirSafe(t, posixDirname(t.cwd)); };
$('btn-sftp-upload').onclick = () => $('upload-file').click();
$('upload-file').onchange = async (e) => {
  const files = Array.from(e.target.files || []);
  const t = currentTab();
  e.target.value = '';
  if (!files.length || !t || t.type !== 'ssh') { alert('请先打开一个 SSH 终端标签。'); return; }
  let ok = 0;
  const failed = [];
  for (const file of files) {
    try {
      const localPath = api.getPathForFile(file);
      if (!localPath) { failed.push(file.name + ': 无法读取本地路径'); continue; }
      await api.sftpUpload(t.id, localPath, remotePath(file.name));
      ok++;
      status(`已上传 ${file.name}`);
    } catch (err) { failed.push(file.name + ': ' + (err.message || String(err))); }
  }
  loadSfptdirSafe(t, t.cwd);
  if (failed.length) alert(`上传完成 ${ok} 个，失败 ${failed.length} 个：\n${failed.join('\n')}`);
  else status(`已上传 ${files.length} 个文件`);
};
$('btn-sftp-download').onclick = async () => {
  if (!selectedSftpRow || selectedSftpRow.tabId !== activeTabId) { alert('请先选择一个文件。'); return; }
  const { entry, tabId, dir } = selectedSftpRow;
  if (entry.attrs.mode & 0o040000) {
    const localDir = await api.selectFolder(entry.filename);
    if (!localDir) return;
    status('正在递归下载目录 ' + entry.filename + '…');
    try {
      const res = await api.sftpDownloadDir(tabId, remotePath(entry.filename, dir), localDir);
      const extra = res.skipped ? '，跳过完整文件 ' + res.skipped + ' 个' : '';
      status('已下载目录 ' + entry.filename + '（' + res.files + ' 个文件，' + formatBytes(res.bytes) + extra + '）');
    } catch (err) { alert('目录下载失败：' + (err.message || String(err))); status('目录下载失败'); }
    return;
  }
  const savePath = await api.saveFile(entry.filename);
  if (!savePath) return;
  try {
    const res = await api.sftpDownload(tabId, remotePath(entry.filename, dir), savePath);
    if (res && res.skipped) status(`${entry.filename} 已完整存在，无需重复下载`);
    else if (res && res.resumed) status(`已续传下载 ${entry.filename}（共 ${formatBytes(res.bytes)}）`);
    else status(`已下载 ${entry.filename}`);
  } catch (err) { alert('下载失败：' + (err.message || String(err))); status('下载失败'); }
};
$('btn-sftp-delete').onclick = async () => {
  if (!selectedSftpRow || selectedSftpRow.tabId !== activeTabId) { alert('请先选择一个文件或目录。'); return; }
  const { entry, tabId, dir } = selectedSftpRow;
  if (!confirm(`删除 ${entry.filename}？目录将被递归删除。`)) return;
  try {
    // 用选中时的目录拼路径，而不是当前 cwd——避免切换目录后误删同名文件
    await api.sftpDelete(tabId, remotePath(entry.filename, dir), !!(entry.attrs.mode & 0o040000));
    selectedSftpRow = null;
    const t = tabs.get(tabId);
    if (t) loadSfptdirSafe(t, dir);
    status(`已删除 ${entry.filename}`);
  } catch (err) { alert('删除失败：' + (err.message || String(err))); }
};

/* ---------------- 主密码设置 ---------------- */
async function openMasterModal() {
  $('master-modal').classList.remove('hidden');
  try {
    const st = await api.vaultStatus();
    $('master-status').textContent = st.configured
      ? `状态：已设置主密码（设置时间 ${st.updatedAt ? new Date(st.updatedAt).toLocaleString() : '未知'}）。修改后，用旧主密码加密的导出文件将无法还原密码。`
      : '状态：尚未设置主密码。设置后，导出会话时可用它加密密码。';
  } catch (_) { $('master-status').textContent = '状态：无法读取（preload 未就绪？）'; }
}

$('btn-master-save').onclick = async () => {
  const pw = $('mp-new').value;
  const confirm = $('mp-confirm').value;
  if (!pw || pw.length < 4) { alert('主密码至少 4 位。'); return; }
  if (pw !== confirm) { alert('两次输入的主密码不一致。'); return; }
  try {
    const r = await api.vaultSetMaster(pw);
    if (!r.ok) { alert('设置失败：' + (r.error || '未知错误')); return; }
    $('mp-new').value = ''; $('mp-confirm').value = '';
    alert('主密码已设置。请牢记：无法找回。');
    await openMasterModal();
  } catch (e) { alert('设置失败：' + (e.message || e)); }
};
$('btn-master-clear').onclick = async () => {
  if (!confirm('清除主密码后，将无法再解密此前导出的加密密码文件。确定清除？')) return;
  await api.vaultClearMaster();
  alert('主密码已清除。');
  await openMasterModal();
};

/* ---------------- Linux 命令查询 ---------------- */
let linuxReady = false;
function renderLinuxList() {
  const data = (window.LINUX_COMMANDS && window.LINUX_COMMANDS.commands) || [];
  const kw = ($('linux-search').value || '').trim().toLowerCase();
  const cat = $('linux-category').value;
  const list = data.filter((c) => {
    if (cat && c.category !== cat) return false;
    if (!kw) return true;
    return [c.cmd, c.name, c.desc, c.category, (c.tags || []).join(' ')]
      .join(' ').toLowerCase().includes(kw) ||
      (c.options || []).some((o) => (o.flag + o.desc).toLowerCase().includes(kw)) ||
      (c.examples || []).some((e) => (e.cmd + e.desc).toLowerCase().includes(kw));
  });
  $('linux-count').textContent = `共 ${list.length} 条`;
  const box = $('linux-list');
  box.textContent = '';
  if (!list.length) { box.innerHTML = '<div class="linux-empty">没有匹配的命令，换个关键词试试。</div>'; return; }
  list.forEach((c) => {
    const card = document.createElement('div');
    card.className = 'linux-card';
    const head = document.createElement('div');
    head.className = 'linux-card-head';
    const name = document.createElement('span');
    name.className = 'linux-cmd';
    name.textContent = c.cmd;
    name.title = '点击复制命令：' + c.cmd;
    name.onclick = () => copyText(c.cmd, '命令 ' + c.cmd);
    const title = document.createElement('span');
    title.className = 'linux-name';
    title.textContent = c.name;
    const tag = document.createElement('span');
    tag.className = 'linux-cat';
    tag.textContent = c.category;
    const send = document.createElement('button');
    send.className = 'linux-send';
    send.type = 'button';
    send.textContent = '发送到终端';
    send.title = '把该命令送到当前终端光标处（不自动执行，确认后回车）';
    send.onclick = () => sendCommandToTerminal(c.cmd);
    head.append(name, title, tag, send);
    const desc = document.createElement('div');
    desc.className = 'linux-desc';
    desc.textContent = c.desc;
    const usage = document.createElement('div');
    usage.className = 'linux-usage';
    usage.textContent = '语法：' + c.usage;
    card.append(head, desc, usage);
    if (c.options && c.options.length) {
      const ol = document.createElement('div');
      ol.className = 'linux-options';
      c.options.forEach((o) => {
        const row = document.createElement('div');
        const flag = document.createElement('code');
        flag.textContent = o.flag;
        const d = document.createElement('span');
        d.textContent = o.desc;
        row.append(flag, d);
        ol.appendChild(row);
      });
      card.appendChild(ol);
    }
    if (c.examples && c.examples.length) {
      const el = document.createElement('div');
      el.className = 'linux-examples';
      c.examples.forEach((ex) => {
        const row = document.createElement('div');
        const code = document.createElement('code');
        code.textContent = '$ ' + ex.cmd;
        code.title = '点击复制示例：' + ex.cmd;
        code.onclick = () => copyText(ex.cmd, '示例命令');
        const d = document.createElement('span');
        d.textContent = ex.desc;
        row.append(code, d);
        el.appendChild(row);
      });
      card.appendChild(el);
    }
    box.appendChild(card);
  });
}
function openLinuxModal() {
  if (!linuxReady) {
    const cats = (window.LINUX_COMMANDS && window.LINUX_COMMANDS.categories) || [];
    const sel = $('linux-category');
    cats.forEach((c) => { const o = document.createElement('option'); o.value = c; o.textContent = c; sel.appendChild(o); });
    linuxReady = true;
  }
  const panel = $('linux-modal');
  const minBtn = $('linux-btn-min');
  const expandMinimized = () => {
    panel.classList.remove('minimized');
    if (minBtn) { minBtn.textContent = '—'; minBtn.title = '收起为标题栏（不遮挡终端）'; }
  };
  // 非模态浮动面板：再次点击菜单时若已显示则收起（相当于 toggle），方便反复查命令
  if (!panel.classList.contains('hidden')) {
    // 已收起为标题栏时，点菜单先展开，而不是直接关掉
    if (panel.classList.contains('minimized')) { expandMinimized(); return; }
    panel.classList.add('hidden'); return;
  }
  panel.classList.remove('hidden');
  // 收起状态时点开自动展开，避免看起来「没反应」
  expandMinimized();
  renderLinuxList();
  setTimeout(() => { try { $('linux-search').focus(); } catch (_) {} }, 30);
}
$('linux-search').oninput = renderLinuxList;
$('linux-category').onchange = renderLinuxList;

/* ---------------- 下发配置到交换机（2.11 厂商感知 / diff / 回滚 / 快照） ---------------- */
let deployLastRollback = '';
function deployDiffText(diff, hasRunning) {
  if (!diff) {
    return hasRunning === false
      ? '未能解析现网配置（厂商选择是否匹配？），无法计算差异。可直接「下发并保存配置」按完整配置下发。'
      : '';
  }
  const st = diff.stats || { add: (diff.adds || []).length, remove: (diff.removes || []).length };
  const lines = [];
  lines.push(diff.empty ? '现网配置与待下发配置一致（幂等校验通过），无需变更。'
    : '差异：新增 ' + st.add + ' 项，移除/覆盖 ' + st.remove + ' 项。');
  if (diff.patchText) { lines.push('', '── 最小增量脚本（将只下发以下命令） ──', String(diff.patchText).trim()); }
  if (diff.rollbackText) { lines.push('', '── 回滚脚本（已填入下方文本框） ──', String(diff.rollbackText).trim()); }
  return lines.join('\n');
}
function openDeployModal() {
  const sel = $('deploy-session');
  sel.textContent = '';
  const sshSessions = getSessions().filter((s) => ['ssh', 'sftp'].includes(Fmt.normalizeProtocol(s.protocol)));
  if (!sshSessions.length) {
    const o = document.createElement('option'); o.value = ''; o.textContent = '（没有可用的 SSH 会话，请先新建）'; sel.appendChild(o);
  } else {
    sshSessions.forEach((s) => {
      const o = document.createElement('option'); o.value = s.id; o.textContent = `${s.name} (${s.user}@${s.host}:${s.port})`; sel.appendChild(o);
    });
  }
  $('deploy-result').textContent = '';
  if ($('deploy-rollback')) $('deploy-rollback').value = '';
  deployLastRollback = '';
  $('deploy-modal').classList.remove('hidden');
}
function deployTarget() {
  const id = $('deploy-session').value;
  const session = getSessions().find((s) => s.id === id);
  return session || null;
}
function deployRequest(session, dryRun) {
  const vendor = $('deploy-vendor') ? $('deploy-vendor').value : '';
  const payload = {
    text: $('deploy-text').value.trim(),
    vendor: vendor,
    dryRun: !!dryRun,
    deviceName: String(session.name || session.host || 'device')
  };
  return api.deployConfig({ ...session, credentialId: session.credentialId || session.id }, payload);
}
if ($('btn-deploy-preview')) {
  $('btn-deploy-preview').onclick = async () => {
    const session = deployTarget();
    if (!session) { alert('请先选择目标 SSH 会话。'); return; }
    if (!$('deploy-text').value.trim()) { alert('请粘贴要下发的配置命令。'); return; }
    $('deploy-result').textContent = '正在连接 ' + session.host + ' 拉取现网配置并计算差异（只读，不会修改设备）…';
    status('正在拉取现网配置并对比');
    try {
      const r = await deployRequest(session, true);
      if (!r || !r.ok) {
        $('deploy-result').textContent = '预览失败：' + ((r && r.error) || '未知错误');
        status('配置预览失败');
        return;
      }
      $('deploy-rollback').value = (r.diff && r.diff.rollbackText) || '';
      deployLastRollback = $('deploy-rollback').value;
      const head = '【' + (r.vendor || '通用') + '】' + (r.message || '') + '\n\n';
      $('deploy-result').textContent = head + (deployDiffText(r.diff, r.hasRunning) || '（无差异信息）');
      status('已生成差异预览');
    } catch (e) {
      $('deploy-result').textContent = '预览失败：' + (e.message || e);
      status('配置预览失败');
    }
  };
}
$('btn-deploy-do').onclick = async () => {
  const session = deployTarget();
  if (!session) { alert('请先选择目标 SSH 会话。'); return; }
  const text = $('deploy-text').value.trim();
  if (!text) { alert('请粘贴要下发的配置命令。'); return; }
  const vendorLabel = $('deploy-vendor') && $('deploy-vendor').selectedOptions.length
    ? $('deploy-vendor').selectedOptions[0].textContent : '通用';
  if (!confirm(`即将把配置下发到 ${session.user}@${session.host}:${session.port}（厂商方言：${vendorLabel}）。\n将先拉取现网配置计算最小增量，无错误才自动保存并留下配置快照，确定继续？`)) return;
  $('deploy-result').textContent = '正在拉取现网配置、计算差异并下发，请稍候（大配置可能需 30 秒以上）…';
  status('正在下发配置到 ' + session.host);
  try {
    const r = await deployRequest(session, false);
    if (r && r.ok) {
      const lines = [];
      if (r.noChange) {
        lines.push('无需变更：' + (r.message || '配置与现网一致'));
      } else {
        lines.push('下发完成：应用 ' + (r.applied || 0) + ' 条命令' + (r.saved ? '，已保存配置（' + (r.vendor || '通用') + '）' : '，未保存（设备无保存命令）'));
        if (r.diff && r.diff.stats) lines.push('差异：新增 ' + r.diff.stats.add + ' 项 / 移除 ' + r.diff.stats.remove + ' 项');
        if (r.beforeSnapshot) lines.push('下发前快照：' + r.beforeSnapshot);
        if (r.afterSnapshot) lines.push('下发后快照：' + r.afterSnapshot);
      }
      if (r.diff && r.diff.rollbackText) { $('deploy-rollback').value = r.diff.rollbackText; deployLastRollback = r.diff.rollbackText; }
      lines.push('', '设备返回（末尾）：', r.output || '（无输出）');
      $('deploy-result').textContent = lines.join('\n');
      status(r.noChange ? '配置无变化：' + session.host : '配置下发完成：' + session.host);
    } else {
      let msg = '下发失败：' + ((r && r.error) || '未知错误');
      if (r && r.diff) {
        if (r.diff.rollbackText) { $('deploy-rollback').value = r.diff.rollbackText; deployLastRollback = r.diff.rollbackText; }
        msg += '\n\n' + deployDiffText(r.diff, true);
      }
      $('deploy-result').textContent = msg;
      status('配置下发失败');
    }
  } catch (e) { $('deploy-result').textContent = '下发失败：' + (e.message || e); status('配置下发失败'); }
};
if ($('btn-deploy-copy-rollback')) {
  $('btn-deploy-copy-rollback').onclick = async () => {
    const text = ($('deploy-rollback') && $('deploy-rollback').value) || deployLastRollback;
    if (!text.trim()) { status('暂无回滚脚本，请先「拉取现网并对比」'); return; }
    try { await api.writeClipboard(text); status('回滚脚本已复制'); } catch (_) { status('复制失败'); }
  };
}

/* ======================================================================
   2.4 终端效率工具（clean-room 实现，对标公开产品特性：查找栏 / 关键字高亮集 /
   快速命令栏 / 多终端同步输入 / SFTP 名称过滤与断点续传）
   ====================================================================== */

/* ---------- 公共：可输入终端判定与统一写入（同步输入广播） ---------- */
function isTextTerminal(tab) {
  return !!tab && !!tab.term && (tab.type === 'ssh' || tab.type === 'local' || tab.type === 'serial');
}
function sendRawToTab(tab, data) {
  if (tab.type === 'local') api.localWrite(tab.id, data);
  else if (tab.type === 'ssh') api.sshWrite(tab.id, data);
  else if (tab.type === 'serial') {
    if (tab.serialWriter) tab.serialWriter.write(new TextEncoder().encode(data)).catch(() => {});
  }
}
/* 所有键盘输入 / 粘贴统一经此发送。同步输入开启时：仅当前活动标签的输入广播到其它已连接终端。 */
function writeToTab(tab, data) {
  if (!tab || !data || !isTextTerminal(tab)) return;
  // 2.6：先按用户输入回放当前命令行，更新补全候选，再发送到终端
  if (typeof trackTerminalInput === 'function') trackTerminalInput(tab, data);
  sendRawToTab(tab, data);
  if (!getPrefs().syncInput) return;
  if (tab.id !== activeTabId) return;
  tabs.forEach((t) => {
    if (t.id === tab.id || !isTextTerminal(t)) return;
    if (t.connState !== 'connected') return;
    sendRawToTab(t, data);
  });
}
function setSyncInput(on, silent) {
  const p = getPrefs();
  p.syncInput = !!on;
  saveJSON(PREFS_KEY, p);
  const btn = $('btn-sync-input');
  if (btn) {
    btn.textContent = '同步输入：' + (on ? '开' : '关');
    btn.classList.toggle('on', !!on);
  }
  if (!silent) status(on ? '同步输入已开启：当前标签的输入将广播到所有已连接终端' : '同步输入已关闭');
}

/* ---------- 关键字高亮集 ---------- */
function highlightRules() {
  try { return TTools.parseHighlights(getPrefs().highlightsText); } catch (_) { return []; }
}
function disposeDecos(list) {
  if (!Array.isArray(list)) return;
  list.forEach((d) => { try { d.dispose(); } catch (_) {} });
  list.length = 0;
}
function clearHighlightDecos(tab) {
  if (!tab) return;
  if (tab.hlTimer) { clearTimeout(tab.hlTimer); tab.hlTimer = null; }
  disposeDecos(tab.hlDecos);
}
function applyHighlights(tab) {
  if (!tab || !tab.term) return;
  disposeDecos(tab.hlDecos);
  if (!isTabVisible(tab)) return;                // 只为当前可见的终端着色（分屏时各窗格同时着色）
  const rules = highlightRules();
  if (!rules.length) return;
  try {
    const term = tab.term;
    const buf = term.buffer.active;
    const cursorAbs = buf.baseY + buf.cursorY;
    const top = buf.viewportY;
    const bottom = Math.min(buf.length - 1, top + term.rows - 1);
    let count = 0;
    for (let row = top; row <= bottom && count < 400; row++) {
      const line = buf.getLine(row);
      if (!line) continue;
      const text = line.translateToString(true);
      if (!text) continue;
      for (const rule of rules) {
        const needle = rule.text.toLowerCase();
        if (!needle) continue;
        const hay = text.toLowerCase();
        let from = 0;
        while (count < 400) {
          const idx = hay.indexOf(needle, from);
          if (idx < 0) break;
          const marker = term.registerMarker(row - cursorAbs);
          if (marker) {
            const deco = term.registerDecoration({
              marker, x: idx, width: needle.length,
              backgroundColor: rule.color, foregroundColor: '#0b0f14', layer: 'top'
            });
            if (deco) tab.hlDecos.push(deco);
          }
          count++;
          from = idx + needle.length;
        }
      }
    }
  } catch (_) {}
}
function scheduleHighlights(tab) {
  if (!tab || !tab.term) return;
  if (!getPrefs().highlightsText) { if (tab.hlDecos && tab.hlDecos.length) clearHighlightDecos(tab); return; }
  if (tab.hlTimer) clearTimeout(tab.hlTimer);
  tab.hlTimer = setTimeout(() => {
    tab.hlTimer = null;
    if (tabs.has(tab.id)) applyHighlights(tab);
  }, 120);
}
function refreshAllHighlights() {
  tabs.forEach((t) => {
    clearHighlightDecos(t);
    if (isTabVisible(t)) applyHighlights(t);
  });
}

/* ---------- 快速命令栏 ---------- */
function quickCommandList() {
  const p = getPrefs();
  const raw = typeof p.quickCommands === 'string' ? p.quickCommands : undefined;
  try { return TTools.parseQuickCommands(raw === undefined ? TTools.DEFAULT_QUICK_COMMANDS : raw); }
  catch (_) { return []; }
}
function renderQuickBar() {
  const host = $('quickcmd-list');
  if (!host) return;
  host.textContent = '';
  quickCommandList().forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'quickcmd-btn';
    b.textContent = c.label;
    b.title = c.text;
    b.onclick = () => sendQuickCommand(c.text, c.label);
    host.appendChild(b);
  });
}
function sendQuickCommand(text, label) {
  const tab = currentTab();
  if (!isTextTerminal(tab)) { status('请先切换到可输入的终端标签'); return; }
  writeToTab(tab, text + '\r');
  try { tab.term.focus(); } catch (_) {}
  status('[快速命令] ' + (label || text));
}
function refitActive() {
  const t = currentTab();
  if (t) setTimeout(() => { try { t.fit.fit(); } catch (_) {} }, 30);
}
function toggleQuickBar(force) {
  const bar = $('quickcmd-bar');
  if (!bar) return;
  const show = typeof force === 'boolean' ? force : bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !show);
  if (show) renderQuickBar();
  refitActive();
}
function openQuickCmdModal() {
  const p = getPrefs();
  $('qc-text').value = typeof p.quickCommands === 'string'
    ? p.quickCommands
    : quickCommandList().map((c) => c.label + ' = ' + c.text).join('\n');
  $('quickcmd-modal').classList.remove('hidden');
}
function saveQuickCommands() {
  const p = getPrefs();
  p.quickCommands = $('qc-text').value;
  saveJSON(PREFS_KEY, p);
  $('quickcmd-modal').classList.add('hidden');
  renderQuickBar();
  status('快速命令已保存');
}

/* ---------- 终端查找栏 ---------- */
function disposeFindDecos(tab) {
  if (tab) disposeDecos(tab.findDecos);
}
function resetFind() {
  const tab = findState.tabId ? tabs.get(findState.tabId) : null;
  if (tab) {
    disposeFindDecos(tab);
    try { tab.term.clearSelection(); } catch (_) {}
  }
  findState = { query: '', caseSensitive: false, matches: [], index: -1, tabId: null };
  const bar = $('find-bar');
  if (bar) bar.classList.add('hidden');
}
function closeFind() {
  resetFind();
  const tab = currentTab();
  if (tab && tab.term) { try { tab.term.focus(); } catch (_) {} }
}
function openFind() {
  const tab = currentTab();
  if (!tab || !tab.term) { status('请先打开一个终端标签'); return; }
  $('find-bar').classList.remove('hidden');
  const input = $('find-input');
  setTimeout(() => { try { input.focus(); input.select(); } catch (_) {} }, 10);
}
function bufferLines(term) {
  const buf = term.buffer.active;
  const lines = [];
  for (let i = 0; i < buf.length; i++) {
    const l = buf.getLine(i);
    lines.push(l ? l.translateToString(true) : '');
  }
  return lines;
}
function runFind() {
  const tab = currentTab();
  if (!tab || !tab.term) return;
  const prevTab = findState.tabId ? tabs.get(findState.tabId) : null;
  if (prevTab && prevTab !== tab) disposeFindDecos(prevTab);
  disposeFindDecos(tab);
  try { tab.term.clearSelection(); } catch (_) {}

  const query = $('find-input').value;
  const caseSensitive = !!$('find-case').checked;
  let matches = [];
  try { matches = query ? TTools.findMatches(bufferLines(tab.term), query, { caseSensitive }) : []; }
  catch (_) { matches = []; }
  findState = { query, caseSensitive, matches, index: -1, tabId: tab.id };

  // 所有匹配项用黄色装饰高亮（最多 500 个），当前项由终端选区标出
  try {
    const buf = tab.term.buffer.active;
    const cursorAbs = buf.baseY + buf.cursorY;
    matches.slice(0, 500).forEach((m) => {
      const marker = tab.term.registerMarker(m.row - cursorAbs);
      if (!marker) return;
      const d = tab.term.registerDecoration({
        marker, x: m.col, width: m.len,
        backgroundColor: '#facc15', foregroundColor: '#111827', layer: 'top'
      });
      if (d) tab.findDecos.push(d);
    });
  } catch (_) {}

  if (!matches.length) {
    $('find-count').textContent = query ? '0/0' : '';
    status(query ? '未找到「' + query + '」' : '');
    return;
  }
  // 起点：视口顶部及之后的第一处；若没有则回到第一处
  const top = tab.term.buffer.active.viewportY;
  const k = matches.findIndex((m) => m.row >= top);
  findState.index = k >= 0 ? k : 0;
  focusMatch(tab);
}
function focusMatch(tab) {
  const m = findState.matches[findState.index];
  if (!m) return;
  try {
    tab.term.select(m.col, m.row, m.len);
    tab.term.scrollToLine(Math.max(0, m.row - 2));
  } catch (_) {}
  $('find-count').textContent = (findState.index + 1) + '/' + findState.matches.length;
}
function stepFind(delta) {
  const tab = findState.tabId ? tabs.get(findState.tabId) : null;
  if (!tab || !tab.term || !findState.matches.length) return;
  const n = findState.matches.length;
  findState.index = ((findState.index + delta) % n + n) % n;
  focusMatch(tab);
}

/* ---------- SFTP 名称过滤 ---------- */
function applySftpFilter() {
  const el = $('sftp-filter');
  const q = (el && el.value || '').trim().toLowerCase();
  document.querySelectorAll('#sftp-list .sftp-row').forEach((row) => {
    const name = row.dataset.name || '';
    if (!name) { row.style.display = ''; return; }   // ".." 与提示行始终显示
    row.style.display = (!q || name.includes(q)) ? '' : 'none';
  });
}

/* ======================================================================
   2.5 高级连接与自动化工具（clean-room 实现）
   - 触发器：终端输出匹配正则 → 自动发送响应
   - 认证配置文件：用户名 / 认证方式 / 私钥路径 的命名模板
   - 跳板机链：把已保存会话解析为可交给主进程的 jumpSession 链
   ====================================================================== */

/* 把已保存会话解析成跳板链节点：{ id, host, port, user, auth, keyfile, credentialId, proxy, jumpSession }。
   最多 4 层，检测自引用/循环引用；找不到会话返回 null。 */
function resolveJumpChain(sessionId, selfId, seen, depth) {
  const d = depth || 0;
  if (!sessionId || d >= 4) return null;
  const visited = seen || new Set();
  if (selfId) visited.add(selfId);
  if (visited.has(sessionId)) return null;
  visited.add(sessionId);
  const js = getSessions().find((x) => x.id === sessionId);
  if (!js || !js.host) return null;
  const node = {
    id: js.id,
    host: js.host,
    port: Number(js.port) || Fmt.defaultPort(Fmt.normalizeProtocol(js.protocol)),
    user: js.user || '',
    auth: js.auth === 'privatekey' ? 'privatekey' : 'password',
    keyfile: js.keyfile || '',
    credentialId: js.credentialId || js.id,
    proxy: js.proxy && js.proxy.enabled ? { ...js.proxy } : null,
    jumpSession: null
  };
  if (js.jump && js.jump.enabled && js.jump.sessionId) {
    node.jumpSession = resolveJumpChain(js.jump.sessionId, js.id, visited, d + 1);
  }
  return node;
}

/* 认证配置文件下拉：从偏好 authProfilesText 解析生成 */
function refreshAuthProfileSelect(selected) {
  const sel = $('f-authprofile');
  if (!sel) return;
  const prev = selected != null ? selected : sel.value;
  let profiles = [];
  try { profiles = TTools.parseAuthProfiles(getPrefs().authProfilesText); } catch (_) { profiles = []; }
  sel.textContent = '';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '— 不使用认证配置 —';
  sel.appendChild(empty);
  profiles.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.name;
    o.textContent = p.name + '（' + (p.user || '?') + ' · ' + (p.auth === 'privatekey' ? '私钥' : '密码') + '）';
    sel.appendChild(o);
  });
  sel.value = (prev && profiles.some((p) => p.name === prev)) ? prev : '';
}
function applyAuthProfile(name) {
  if (!name) return;
  let profiles = [];
  try { profiles = TTools.parseAuthProfiles(getPrefs().authProfilesText); } catch (_) {}
  const p = profiles.find((x) => x.name === name);
  if (!p) return;
  if (p.user) $('f-user').value = p.user;
  $('f-auth').value = p.auth;
  if (p.auth === 'privatekey' && p.keyfile) $('f-keyfile').value = p.keyfile;
  toggleAuthFields();
  status('已应用认证配置文件：' + p.name);
}

/* 跳板机会话下拉：列出其它已保存的 SSH/SFTP 会话 */
function fillJumpSessionSelect(editingId, selectedId) {
  const sel = $('f-jump-session');
  if (!sel) return;
  sel.textContent = '';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '（请选择已保存的会话）';
  sel.appendChild(empty);
  getSessions().forEach((s) => {
    if (!s || !s.host || (editingId && s.id === editingId)) return;
    const proto = Fmt.normalizeProtocol(s.protocol);
    if (!['ssh', 'sftp'].includes(proto)) return;
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = (s.name || s.host) + '（' + (s.user || '') + '@' + s.host + ':' + (s.port || 22) + '）';
    sel.appendChild(o);
  });
  sel.value = (selectedId && [...sel.options].some((o) => o.value === selectedId)) ? selectedId : '';
}

/* 触发器状态管理 */
function resetTriggerStates() {
  tabs.forEach((t) => { t.triggerState = {}; t.triggerBuf = ''; });
}
function feedTriggers(tab, chunk) {
  if (!tab || !tab.term) return;
  const raw = getPrefs().triggersText;
  if (typeof raw !== 'string' || !raw.trim()) return;
  const text = typeof chunk === 'string' ? chunk : String(chunk || '');
  if (!text) return;
  // 去掉 ANSI 颜色/控制序列，避免转义码干扰正则匹配
  const clean = text
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  // 保留最近 4096 字符输出窗口；Password: / yes/no 等提示通常不带换行，因此对整窗匹配
  tab.triggerBuf = ((tab.triggerBuf || '') + clean).slice(-4096);
  let rules = [];
  try { rules = TTools.parseTriggers(raw); } catch (_) { return; }
  if (!rules.length) return;
  tab.triggerState = tab.triggerState || {};
  let fired = [];
  try { fired = TTools.matchTriggers(tab.triggerBuf, rules, tab.triggerState, Date.now(), 2000); } catch (_) { return; }
  if (!fired.length) return;
  const reply = fired.map((x) => x.reply).join('');
  if (!reply) return;
  // 触发后清空匹配缓冲：否则本次命中的文本会在 4096 窗口内留存，冷却（2s）结束后
  // 任意无关输出会再次匹配到旧文本并重复自动发送（实测确认的误发路径）。
  tab.triggerBuf = '';
  sendRawToTab(tab, reply);
  const p = fired[0].pattern;
  const label = p.length > 40 ? p.slice(0, 40) + '…' : p;
  try { tab.term.write('\r\n\x1b[2m[触发器] 命中「' + label + '」，已自动发送响应\x1b[0m\r\n'); } catch (_) {}
  status('[触发器] 命中规则并已自动发送响应');
}

/* ======================================================================
   2.6 命令自动补全（Linux / openEuler 常用命令）
   - 输入命令首字母自动弹出候选（仅 SSH / 本地终端，行首单词）
   - Tab 补全当前候选并补一个空格；↑ / ↓ 在候选间切换并实时改写命令行
   - Enter 采用当前候选直接执行；Esc 取消并还原最初输入的前缀；点击候选项亦可补全
   通过按按键回放命令行内容（不解析屏幕输出）实现，菜单仅作为提示与选择界面。
   ====================================================================== */
const CMD_DICT = window.CommandDict || null;

function completionEnabled() {
  return getPrefs().autocomplete !== false; // 默认开启
}
function supportsCompletion(tab) {
  return !!tab && !!tab.term && (tab.type === 'ssh' || tab.type === 'local');
}
function newCmpState() {
  return { active: false, base: '', candidates: [], index: 0, total: 0 };
}
function hideCmdPopup(tab) {
  if (tab && tab.cmpEl) tab.cmpEl.classList.add('hidden');
}
function closeCompletion(tab) {
  if (!tab) return;
  tab.cmp = newCmpState();
  hideCmdPopup(tab);
}
function resetCompletion(tab) {
  if (!tab) return;
  tab.cmdLine = '';
  tab.cmdSuppressed = false;
  closeCompletion(tab);
}
/* 把用户输入回放到 tab.cmdLine，按当前行首单词刷新候选 */
function trackTerminalInput(tab, data) {
  if (!tab || !supportsCompletion(tab)) return;
  if (!completionEnabled()) { resetCompletion(tab); return; }
  const s = data == null ? '' : String(data);
  if (!s) return;
  // 焦点上报序列（xterm 聚焦/失焦时发出的 ESC[I / ESC[O）与命令行无关，直接忽略
  if (s === '\x1b[I' || s === '\x1b[O') return;
  // 回车：提交当前行并重置；多行输入（粘贴脚本、快速命令 text+\r 等）只保留最后一段并禁用本行补全
  if (s === '\r' || s === '\n' || s === '\r\n') { resetCompletion(tab); return; }
  if (/[\r\n]/.test(s)) {
    const parts = s.split(/\r\n|\r|\n/);
    tab.cmdLine = parts[parts.length - 1] || '';
    tab.cmdSuppressed = true;
    closeCompletion(tab);
    return;
  }
  if (s === '\x7f' || s === '\b') { // 退格
    if (tab.cmdSuppressed) return;
    if (tab.cmdLine.length) {
      tab.cmdLine = tab.cmdLine.slice(0, -1);
      updateCompletion(tab);
    } else {
      closeCompletion(tab);
    }
    return;
  }
  if (s === '\x03' || s === '\x15' || s === '\x0c') { resetCompletion(tab); return; } // Ctrl+C / Ctrl+U / Ctrl+L
  if (s === '\t') return; // 没有候选时 Tab 原样交给远端（路径补全等）
  if (/^[\x20-\x7e]+$/.test(s)) { // 可见 ASCII 输入（含粘贴的单词）
    tab.cmdLine += s;
    if (tab.cmdLine.length > 512) tab.cmdLine = tab.cmdLine.slice(-512);
    if (!tab.cmdSuppressed) updateCompletion(tab);
    return;
  }
  // 方向键 / Home / End / 功能键等控制序列会移动光标：本行不再补全，避免替换错位置
  tab.cmdSuppressed = true;
  closeCompletion(tab);
}
function updateCompletion(tab) {
  if (!supportsCompletion(tab) || !completionEnabled() || !CMD_DICT) { closeCompletion(tab); return; }
  const line = tab.cmdLine || '';
  // 只在行首输入命令名时弹补全；出现空格（已进入参数）、管道、路径等即收起
  if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(line)) { closeCompletion(tab); return; }
  let res;
  try { res = CMD_DICT.matchCommands(line, 12); } catch (_) { closeCompletion(tab); return; }
  const items = res && res.items ? res.items : [];
  if (!items.length) { closeCompletion(tab); return; }
  const prev = tab.cmp && tab.cmp.active && tab.cmp.candidates[tab.cmp.index]
    ? tab.cmp.candidates[tab.cmp.index].cmd : null;
  let idx = prev ? items.findIndex((c) => c.cmd === prev) : -1;
  if (idx < 0) idx = 0;
  tab.cmp = { active: true, base: line, candidates: items, index: idx, total: res.total || items.length };
  renderCmdPopup(tab);
}
function positionCmdPopup(tab) {
  const el = tab && tab.cmpEl, host = (el && el.parentElement) || $('terminal-host'), term = tab && tab.term;
  if (!el || !host || !term || !term.element) return;
  const screen = term.element.querySelector('.xterm-screen');
  if (!screen) return;
  const hostRect = host.getBoundingClientRect();
  const sRect = screen.getBoundingClientRect();
  if (!sRect.width || !sRect.height) return;
  const cellW = sRect.width / Math.max(1, term.cols);
  const cellH = sRect.height / Math.max(1, term.rows);
  const buf = term.buffer.active;
  const cx = buf.cursorX || 0, cy = buf.cursorY || 0;
  const pw = el.offsetWidth || 200, ph = el.offsetHeight || 160;
  // 2.9：候补栏跟随输入光标——水平锚定在光标所在列，垂直贴在光标行下方
  const caretX = sRect.left - hostRect.left + cx * cellW;
  const caretTop = sRect.top - hostRect.top + cy * cellH;
  let left = caretX;
  // 右侧空间不足时改为贴光标左侧弹出，保持紧贴光标而不被窗口边缘裁掉
  if (left + pw > hostRect.width - 8) left = Math.max(6, caretX - pw);
  left = Math.max(6, Math.min(left, Math.max(6, hostRect.width - pw - 8)));
  let top = caretTop + cellH + 4;
  // 光标在屏幕底部时向上弹出，避免被终端区域裁剪
  if (top + ph > hostRect.height - 4) top = caretTop - ph - 4;
  top = Math.max(4, top);
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
}
function renderCmdPopup(tab) {
  if (!tab || !tab.cmpEl) return;
  const st = tab.cmp;
  if (!st || !st.active || !st.candidates || !st.candidates.length || tab.id !== activeTabId || !completionEnabled()) {
    hideCmdPopup(tab);
    return;
  }
  const el = tab.cmpEl;
  el.textContent = '';
  const base = st.base || '';
  st.candidates.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'cmd-item' + (i === st.index ? ' selected' : '');
    row.dataset.idx = String(i);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', i === st.index ? 'true' : 'false');
    const term = document.createElement('span');
    term.className = 'cmd-term';
    const hit = document.createElement('span');
    hit.className = 'cmd-hit';
    hit.textContent = c.cmd.slice(0, base.length);
    term.appendChild(hit);
    term.appendChild(document.createTextNode(c.cmd.slice(base.length)));
    // 2.10：候选项显示匹配命令 + 命令简介说明（仍不显示所属系统）
    row.appendChild(term);
    if (c.desc) {
      const desc = document.createElement('span');
      desc.className = 'cmd-desc';
      desc.textContent = c.desc;
      row.appendChild(desc);
    }
    el.appendChild(row);
  });
  const foot = document.createElement('div');
  foot.className = 'cmd-foot';
  const hints = document.createElement('span');
  hints.textContent = 'Tab 补全 · ↑↓ 选择 · Esc 取消';
  const total = document.createElement('span');
  total.className = 'cmd-total';
  total.textContent = '共 ' + (st.total || st.candidates.length) + ' 项';
  foot.append(hints, total);
  el.appendChild(foot);
  el.classList.remove('hidden');
  positionCmdPopup(tab);
  // 回显 / 光标移动后可能落后一帧，再校正一次位置
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => { if (tab.cmp === st && tab.cmp && tab.cmp.active && tab.cmpEl && !tab.cmpEl.classList.contains('hidden')) positionCmdPopup(tab); });
  }
}
/* Tab：接受当前选中的候选，补一个空格并关闭菜单 */
function acceptCompletion(tab) {
  const st = tab && tab.cmp;
  if (!st || !st.active || !st.candidates || !st.candidates.length) return;
  const c = st.candidates[st.index];
  if (!c || !supportsCompletion(tab)) { closeCompletion(tab); return; }
  const cur = tab.cmdLine || '';
  sendRawToTab(tab, '\x7f'.repeat(cur.length) + c.cmd + ' ');
  tab.cmdLine = c.cmd + ' ';
  tab.cmdSuppressed = false;
  closeCompletion(tab);
  status('已补全命令：' + c.cmd);
}
/* ↑ / ↓：在候选中循环切换，并把命令行上的命令替换为当前候选（Enter 可直接执行） */
function stepCompletion(tab, delta) {
  const st = tab && tab.cmp;
  if (!st || !st.active || !st.candidates || !st.candidates.length) return;
  const n = st.candidates.length;
  st.index = ((st.index + (delta < 0 ? -1 : 1)) % n + n) % n;
  const c = st.candidates[st.index];
  const cur = tab.cmdLine || '';
  if (cur !== c.cmd) {
    sendRawToTab(tab, '\x7f'.repeat(cur.length) + c.cmd);
    tab.cmdLine = c.cmd;
  }
  // 保持 base 为最初输入的前缀，候选列表与高亮前缀保持不变
  renderCmdPopup(tab);
}
/* Esc：关闭菜单，并把命令行还原为最初输入的前缀 */
function cancelCompletion(tab) {
  const st = tab && tab.cmp;
  if (!st || !st.active) return;
  const base = st.base || '';
  const cur = tab.cmdLine || '';
  if (base && cur && cur !== base) {
    sendRawToTab(tab, '\x7f'.repeat(cur.length) + base);
    tab.cmdLine = base;
  }
  tab.cmdSuppressed = true;
  closeCompletion(tab);
}
/* 补全开关：偏好持久化 + 状态栏按钮 + 关闭时清理所有标签的菜单 */
function setAutocomplete(on, silent) {
  const p = getPrefs();
  p.autocomplete = !!on;
  saveJSON(PREFS_KEY, p);
  const btn = $('btn-autocomplete');
  if (btn) {
    btn.textContent = '补全：' + (on ? '开' : '关');
    btn.classList.toggle('on', !!on);
  }
  if (!on) tabs.forEach((t) => resetCompletion(t));
  if (!silent) status(on ? '命令自动补全已开启：输入命令首字母匹配，Tab 补全，↑↓ 选择' : '命令自动补全已关闭');
}

function initTerminalTools() {
  setSyncInput(!!getPrefs().syncInput, true);
  renderQuickBar();
  // 2.6 命令自动补全开关
  setAutocomplete(getPrefs().autocomplete !== false, true);
  if ($('btn-autocomplete')) $('btn-autocomplete').onclick = () => setAutocomplete(getPrefs().autocomplete === false);

  // 查找栏
  const findInput = $('find-input');
  if (findInput) {
    findInput.addEventListener('input', runFind);
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
    });
  }
  if ($('find-case')) $('find-case').addEventListener('change', runFind);
  if ($('find-next')) $('find-next').onclick = () => stepFind(1);
  if ($('find-prev')) $('find-prev').onclick = () => stepFind(-1);
  if ($('find-close')) $('find-close').onclick = closeFind;

  // Ctrl+F 打开查找栏（捕获阶段拦截，避免 ^F 被发送到远端 Shell）
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey)) return;
    if ((e.key || '').toLowerCase() !== 'f') return;
    const t = e.target;
    if (t && t.closest && (t.closest('.modal') || t.id === 'find-input' || t.id === 'session-filter' || t.id === 'sftp-filter')) return;
    e.preventDefault();
    e.stopPropagation();
    openFind();
  }, true);

  // 快速命令栏
  if ($('btn-quickcmd-edit')) $('btn-quickcmd-edit').onclick = openQuickCmdModal;
  if ($('btn-quickcmd-close')) $('btn-quickcmd-close').onclick = () => toggleQuickBar(false);
  if ($('btn-qc-save')) $('btn-qc-save').onclick = saveQuickCommands;
  if ($('btn-sync-input')) $('btn-sync-input').onclick = () => setSyncInput(!getPrefs().syncInput);

  // SFTP 过滤
  if ($('sftp-filter')) $('sftp-filter').addEventListener('input', applySftpFilter);

  // 认证配置文件下拉
  const apSel = $('f-authprofile');
  if (apSel) apSel.onchange = () => applyAuthProfile(apSel.value);
  refreshAuthProfileSelect('');
}

window.addEventListener('resize', () => {
  // 侧栏收放导致的原生窗口尺寸过渡由 applySidebar 自己收尾 fit，避免使用中间尺寸重排终端
  if (Date.now() < fitSuppressedUntil) return;
  tabs.forEach((t) => { try { t.fit.fit(); } catch {} });
});

/* 启动 */
if (!api || !Fmt || !Terminal || !FitAddon || !TTools || !window.CommandDict) {
  document.body.innerHTML = '<div style="padding:40px;color:#c00">安全层或终端组件未加载：请确认 preload.js、session-format.js 与 xterm 资源已正确安装。</div>';
} else {
  if (api.outputDirs) {
    Promise.resolve(api.outputDirs()).then((d) => {
      if (d && d.exports) {
        outputPaths = d;
        if ($('be-dir') && !$('be-dir').value) $('be-dir').value = d.exports;
        const sr = $('status-right');
        if (sr) sr.textContent = 'openshell 2.13.1 · MIT · ' + (d.portable ? '免安装模式 · 数据目录 ' + d.root : '输出目录 ' + d.root);
      }
    }).catch(() => {});
  }
  renderSessions();
  applyPrefs();
  applySidebar();
  initPanes();
  initTerminalTools();
  // 会话参数编辑：常规 / 串口 / RLOGIN / RDP / 保持活动 / 日志标签切换
  initSessionTabs();
  // 所有模态框（新建会话、设置、密码框等）支持按住标题栏拖动
  initModalDragging();
  // Linux 命令查询：非模态浮动面板的拖动 / 缩放 / 收起 / 位置记忆
  initLinuxPanel();
}
