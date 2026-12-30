const { app, BrowserWindow, ipcMain, dialog, session, safeStorage, shell, clipboard, Menu, screen } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const net = require('net');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
// 本地终端使用 ConPTY：Windows 控制台的逐字回显、方向键、Ctrl+C、中文 UTF-8
// 都只有真终端（pty）才能正确处理。旧实现用 spawn + 管道，表现为中文乱码且
// 键入无回显，误以为“无法输入”。node-pty 提供 N-API 预编译，无需本机编译器。
let PTY = null;
try { PTY = require('node-pty'); } catch (e) { console.error('[openshell] node-pty 加载失败:', e.message); }
const { Client } = require('ssh2');
const SSH_CONST = require('ssh2/lib/protocol/constants');
const Vault = require('./vault');
const FTP = require('./ftp');
const Fmt = require('./session-format');
const { normalizeProxy, openProxyTunnel } = require('./net-tunnel');
const DeployProfile = require('./topology/js/deploy-profile');
const ConfigDiff = require('./topology/js/config-diff');
const { runShellSession, buildDeviceCfg, sanitizeSnapshotName } = require('./device-cli');

// 构建"现代优先 + 兼容旧设备"的算法列表：直接使用 ssh2 官方 DEFAULT/SUPPORTED 全集，
// 把旧算法（group14-sha1 / group1-sha1 / cbc / 3des / ssh-rsa / ssh-dss）也纳入，
// 解决老服务器 "no matching key exchange algorithm / cipher / host key" 握手失败。
// 注意：ssh2 的 generateAlgorithmList() 会逐项严格校验数组中的算法名，
// 任何自造/不支持的名称都会直接抛错，因此这里绝不能手写算法名，只用官方常量。
function uniq(list) { return [...new Set(list.filter(Boolean))]; }
const KEX_LIST = uniq([...(SSH_CONST.DEFAULT_KEX || []), ...(SSH_CONST.SUPPORTED_KEX || [])]);
const CIPHER_LIST = uniq([...(SSH_CONST.DEFAULT_CIPHER || []), ...(SSH_CONST.SUPPORTED_CIPHER || [])]);
const HOSTKEY_LIST = uniq([...(SSH_CONST.DEFAULT_SERVER_HOST_KEY || []), ...(SSH_CONST.SUPPORTED_SERVER_HOST_KEY || [])]);
const HMAC_LIST = uniq([...(SSH_CONST.DEFAULT_MAC || []), ...(SSH_CONST.SUPPORTED_MAC || [])]);

let mainWindow = null;
let topologyWindow = null;
const tabs = new Map();

/* ---------------- 运行时路径 ----------------
   免安装模式：exe 同级存在 portable.txt 时，所有数据与配置写入程序所在目录，
   因此整套目录复制到 U 盘后换电脑仍可正常使用（不依赖 D 盘）。
   普通模式：保持原有约定，统一写入 D:\openshell。                       */
let APP_DIR = 'D:\\openshell';
let PORTABLE_MODE = false;
try { APP_DIR = path.dirname(process.execPath); } catch {}
try { PORTABLE_MODE = fs.existsSync(path.join(APP_DIR, 'portable.txt')); } catch {}
const OUTPUT_ROOT = PORTABLE_MODE ? path.join(APP_DIR, 'openshell数据') : 'D:\\openshell';
if (PORTABLE_MODE) {
  try { app.setPath('userData', path.join(OUTPUT_ROOT, '配置')); } catch {}
}

const CRED_FILE = () => path.join(app.getPath('userData'), 'credentials.json');
const HOSTS_FILE = () => path.join(app.getPath('userData'), 'known_hosts.json');
const MASTER_FILE = () => path.join(app.getPath('userData'), 'master-verifier.json');

const EXPORT_DIR = path.join(OUTPUT_ROOT, '导出');
const DOWNLOAD_DIR = path.join(OUTPUT_ROOT, '下载');
const REPORT_DIR = path.join(OUTPUT_ROOT, '报告');
const LOG_DIR = path.join(OUTPUT_ROOT, '日志');
const CONFIG_DIR = path.join(OUTPUT_ROOT, '配置');
const SESSION_EXTS = new Set(['.xsh', '.ini', '.json', '.xml', '.txt', '.csv', '.tsv', '.xts', '.xse']);
const MAX_BATCH_FILES = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function ensureOutputDirs() {
  [OUTPUT_ROOT, EXPORT_DIR, DOWNLOAD_DIR, REPORT_DIR, LOG_DIR, CONFIG_DIR].forEach((d) => {
    try { fs.mkdirSync(d, { recursive: true }); } catch {}
  });
}
ensureOutputDirs();

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
/* 同步原子写：凭据 / known_hosts / 主密码校验串这类「读-改-写」数据必须同步落盘。
   异步写会让多个 IPC handler 各自读到同一旧值再写回，后完成者覆盖先完成者造成丢失；
   先写同目录临时文件再 rename（同分区原子替换），中途失败也不会破坏原文件。 */
function writeJson(file, value) {
  const tmp = file + '.tmp-' + process.pid;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}
function loadCreds() { return readJson(CRED_FILE(), {}); }
function loadHosts() { return readJson(HOSTS_FILE(), {}); }

/* ---------------- 会话连接日志 ----------------
   所有终端输出、连接进度、状态与错误都经过 send()，在此统一写入日志文件，
   因此 SSH / Telnet / RLOGIN / Raw / FTP / Local 无需各自埋点；串口（渲染层 Web Serial）
   通过 log:write IPC 走同一个 writeSessionLog()。日志默认关闭，按会话单独配置。 */
const logStates = new Map();

function stripAnsi(s) {
  return String(s == null ? '' : s)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '');
}
function logStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
function fileStamp(d) {
  return logStamp(d).replace(/[-: ]/g, '-');
}
function logStateFor(tabId, sess, cfg) {
  const existing = logStates.get(tabId);
  if (existing) return existing;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}
  const name = Fmt.safeName(sess.name || sess.host || 'session');
  const file = path.join(LOG_DIR,
    cfg.mode === 'append' ? name + '.log' : name + '_' + fileStamp(new Date()) + '.log');
  const header = [
    '===== openshell 会话日志 =====',
    '会话: ' + String(sess.name || sess.host || 'session'),
    '协议: ' + String(sess.protocol || '').toUpperCase() +
      '  主机: ' + String(sess.host || '') + ':' + String(sess.port || '') +
      '  用户: ' + String(sess.user || ''),
    '开始时间: ' + logStamp(new Date()),
    '============================',
    ''
  ].join(os.EOL);
  try {
    const exists = fs.existsSync(file);
    fs.writeFileSync(file, header, { encoding: 'utf8', flag: (cfg.mode === 'append' && exists) ? 'a' : 'w' });
  } catch { return null; }
  const st = { file, cfg, buffer: '' };
  logStates.set(tabId, st);
  return st;
}
function writeSessionLog(tabId, text, meta) {
  if (text == null || text === '') return;
  const key = String(tabId || '');
  if (!key) return;
  const tab = tabs.get(key);
  const sess = (tab && tab.session) || (meta && meta.session) || meta || {};
  const raw = (tab && tab.session && tab.session.logging) ||
    (meta && (meta.logging || (meta.session && meta.session.logging))) || sess.logging || {};
  const cfg = Fmt.optionDefaults({ logging: raw }).logging;
  if (!cfg.enabled) return;
  const st = logStateFor(key, sess, cfg);
  if (!st) return;
  st.buffer += stripAnsi(text);
  const lines = st.buffer.split(/\r\n|\n|\r/);
  st.buffer = lines.pop() || '';
  if (!lines.length) return;
  const now = logStamp(new Date());
  const out = lines.map((l) => (cfg.timestamp ? '[' + now + '] ' : '') + l).join(os.EOL) + os.EOL;
  try { fs.appendFileSync(st.file, out, 'utf8'); } catch {}
}
function endLog(tabId, tail) {
  const key = String(tabId || '');
  const st = logStates.get(key);
  if (!st) return;
  if (st.buffer) {
    try {
      fs.appendFileSync(st.file,
        (st.cfg.timestamp ? '[' + logStamp(new Date()) + '] ' : '') + stripAnsi(st.buffer) + os.EOL, 'utf8');
    } catch {}
  }
  // RDP 等由外部客户端运行的协议可传入自定义尾行，避免默认「连接结束」被误读为连接失败
  const endText = tail || ('===== 连接结束 ' + logStamp(new Date()) + ' =====');
  try { fs.appendFileSync(st.file, endText + os.EOL, 'utf8'); } catch {}
  logStates.delete(key);
}

function send(channel, ...args) {
  // 数据到达即刷新「最近活动时间」，供空闲发送字符串判断
  if (channel === 'ssh:data' && args[0] != null) {
    const t = tabs.get(String(args[0]));
    if (t) t.kaLastDataAt = Date.now();
  }
  if (['ssh:data', 'ssh:progress', 'ssh:status', 'ssh:error', 'ssh:forwardLog'].includes(channel) && args[0] != null) {
    const raw = channel === 'ssh:error' ? '[ERROR] ' + String(args[1] || '') : String(args[1] || '');
    writeSessionLog(args[0], channel === 'ssh:data' ? raw : raw + os.EOL);
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

ipcMain.on('log:write', (_event, tabId, text, meta) => writeSessionLog(tabId, text, meta));
ipcMain.on('log:end', (_event, tabId) => endLog(tabId));

let ctxGuard = false; // 终端区域右键时为 true，抑制原生编辑菜单
ipcMain.on('ctx:guard', (e, v) => { ctxGuard = !!v; e.returnValue = true; });

/* 为输入框/文本区域提供原生右键编辑菜单。
   由于 Menu.setApplicationMenu(null) 禁用了全局菜单，Electron 默认不再为
   input/textarea 显示右键菜单，导致新建会话表单无法复制粘贴。这里显式补上。 */
function attachEditContextMenu(win) {
  if (!win || !win.webContents) return;
  win.webContents.on('context-menu', (_event, params) => {
    if (ctxGuard) { ctxGuard = false; return; } // 终端自定义菜单接管，跳过原生菜单
    const { isEditable, selectionText, editFlags } = params;
    const template = [];
    if (isEditable) {
      template.push(
        { label: '撤销', role: 'undo', enabled: editFlags.canUndo },
        { label: '重做', role: 'redo', enabled: editFlags.canRedo },
        { type: 'separator' },
        { label: '剪切', role: 'cut', enabled: editFlags.canCut },
        { label: '复制', role: 'copy', enabled: editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: editFlags.canPaste },
        { label: '全选', role: 'selectAll', enabled: editFlags.canSelectAll },
        { type: 'separator' },
        { label: '删除', role: 'delete', enabled: editFlags.canDelete }
      );
    } else if (selectionText && selectionText.length) {
      // 非编辑区域但选中了文本（如标签名、说明文字），提供复制
      template.push({ label: '复制', role: 'copy' });
    }
    if (!template.length) return;
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: win });
  });
}

const MIN_WIN_WIDTH = 960;
const MIN_WIN_HEIGHT = 640;
let sidebarCollapsed = false;
let sidebarCollapseState = null;
let sidebarWindowQueue = Promise.resolve();
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(fn, timeout = 800) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await waitMs(20);
  }
  return false;
}

function createWindow() {
  sidebarCollapsed = false;
  sidebarCollapseState = null;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: MIN_WIN_WIDTH,
    minHeight: MIN_WIN_HEIGHT,
    backgroundColor: '#ffffff',
    title: 'openshell 2.13.1 - 多协议终端与网络拓扑配置工具',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      spellcheck: false
    }
  });
  attachEditContextMenu(mainWindow);
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('closed', () => {
    tabs.forEach((tab) => closeTabResources(tab));
    tabs.clear();
    mainWindow = null;
    sidebarCollapsed = false;
    sidebarCollapseState = null;
  });
}

function decodeTextBuffer(buf) {
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const swapped = Buffer.from(buf.slice(2));
    for (let i = 0; i < swapped.length - 1; i += 2) {
      const tmp = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = tmp;
    }
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

/* ---------------- 窗口与对话框 ---------------- */
const APP_VERSION = '2.13.1';
ipcMain.handle('app:version', () => '2.13.1');
/* 2.11 主题同步：主窗口切昼夜主题时记录，并推送给已打开的拓扑窗口 */
let currentTheme = 'light';
ipcMain.on('ui:setTheme', (_event, theme) => {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  if (topologyWindow && !topologyWindow.isDestroyed()) {
    try { topologyWindow.webContents.send('topology:theme', currentTheme); } catch {}
  }
});
ipcMain.on('ui:setBackground', (_event, color) => {
  const hex = typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null;
  if (hex && mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(hex);
});

/* ---------------- 2.10 会话栏收放：原生窗口左侧收 / 放 ----------------
   收起侧栏时窗口左边界右移、宽度减少与侧栏等宽，右边界不动，因此会话主区
   在屏幕上的位置与宽度保持不变（不会放大、不会触发终端重排）；展开时反向还原。
   最大化 / 全屏状态下先退出到同样覆盖范围的非最大化窗口再执行，展开时恢复。 */
/* 由目标内容区反推原生窗口外框：最大化 / 全屏退出后系统边框宽度会变化，
   用当前窗口实测的边框差值折算，保证会话主区宽度与收起前一致。 */
function outerBoundsForContent(win, content) {
  const o = win.getBounds();
  const c = win.getContentBounds();
  return {
    x: content.x - (c.x - o.x),
    y: content.y - (c.y - o.y),
    width: content.width + Math.max(0, o.width - c.width),
    height: content.height + Math.max(0, o.height - c.height)
  };
}
async function applySidebarWindow(payload) {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return null;
  const collapsed = !!(payload && payload.collapsed);
  const rawW = Number(payload && payload.width);
  const width = Math.round(Number.isFinite(rawW) && rawW > 0 ? Math.min(420, Math.max(120, rawW)) : 212);
  if (collapsed === sidebarCollapsed) return win.getBounds();

  if (collapsed) {
    const wasMaximized = win.isMaximized();
    const wasFullScreen = win.isFullScreen();
    const outerBefore = win.getBounds();
    const contentBefore = win.getContentBounds();
    // 侧栏收起后窗口变窄，临时降低最小宽度限制，避免 960px 下限把会话主区撑大
    win.setMinimumSize(Math.max(520, MIN_WIN_WIDTH - width), MIN_WIN_HEIGHT);
    if (wasFullScreen) { win.setFullScreen(false); await waitUntil(() => !win.isFullScreen()); }
    if (wasMaximized) { win.unmaximize(); await waitUntil(() => !win.isMaximized()); }
    let next;
    if (wasMaximized || wasFullScreen) {
      // 退出最大化 / 全屏后按内容区折算外框，主区宽度精确减去侧栏宽度，不因边框变化缩水
      next = outerBoundsForContent(win, {
        x: contentBefore.x + width,
        y: contentBefore.y,
        width: Math.max(520, contentBefore.width - width),
        height: contentBefore.height
      });
    } else {
      // 普通窗口：左边界右移侧栏宽度、宽度减少同样数值（右边界不动）
      next = {
        x: outerBefore.x + width,
        y: outerBefore.y,
        width: Math.max(520, outerBefore.width - width),
        height: outerBefore.height
      };
    }
    sidebarCollapseState = { width, wasMaximized, wasFullScreen, fullOuter: outerBefore, fullContent: contentBefore };
    sidebarCollapsed = true;
    win.setBounds(next);
    await waitMs(30);
    return win.getBounds();
  }

  const st = sidebarCollapseState || { width, wasMaximized: false, wasFullScreen: false, fullOuter: null, fullContent: null };
  const w = st.width || width;
  const cur = win.getBounds();
  let next;
  if (st.wasMaximized || st.wasFullScreen) {
    // 恢复内容区再还原最大化 / 全屏（不能直接 setBounds 回外框，边框宽度不同会导致主区偏差）
    next = st.fullContent
      ? outerBoundsForContent(win, st.fullContent)
      : (st.fullOuter || { x: cur.x - w, y: cur.y, width: cur.width + w, height: cur.height });
  } else {
    const wa = screen.getDisplayMatching(cur).workArea;
    next = {
      x: Math.max(wa.x, cur.x - w),
      y: cur.y,
      width: cur.width + w,
      height: cur.height
    };
  }
  win.setBounds(next);
  win.setMinimumSize(MIN_WIN_WIDTH, MIN_WIN_HEIGHT);
  await waitMs(30);
  if (st.wasFullScreen) { win.setFullScreen(true); await waitUntil(() => win.isFullScreen()); }
  else if (st.wasMaximized) { win.maximize(); await waitUntil(() => win.isMaximized()); }
  sidebarCollapsed = false;
  sidebarCollapseState = null;
  return win.getBounds();
}
ipcMain.handle('ui:setSidebarCollapsed', (_event, payload) => {
  // 串行化：快速连续点击收 / 放时按顺序执行，避免并发重复收放
  const task = sidebarWindowQueue.then(() => applySidebarWindow(payload)).catch(() => null);
  sidebarWindowQueue = task;
  return task;
});
ipcMain.handle('app:outputDirs', () => ({
  root: OUTPUT_ROOT, exports: EXPORT_DIR, downloads: DOWNLOAD_DIR, reports: REPORT_DIR,
  logs: LOG_DIR, portable: PORTABLE_MODE, appDir: APP_DIR
}));
ipcMain.handle('app:openPath', async (_event, target) => {
  const dirs = { exports: EXPORT_DIR, downloads: DOWNLOAD_DIR, reports: REPORT_DIR, logs: LOG_DIR };
  const dir = dirs[target] || OUTPUT_ROOT;
  await shell.openPath(dir);
  return dir;
});

ipcMain.handle('dialog:selectPrivateKey', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择私钥文件',
    properties: ['openFile'],
    filters: [{ name: 'Private key', extensions: ['pem', 'key', 'ppk', 'txt'] }, { name: 'All files', extensions: ['*'] }]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:saveFile', async (_event, suggestedName) => {
  const name = path.basename(String(suggestedName || 'download'));
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '保存文件', defaultPath: path.join(DOWNLOAD_DIR, name)
  });
  return result.canceled ? null : result.filePath;
});

ipcMain.handle('dialog:selectImportFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入会话文件（支持多选）',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '会话与表格文件', extensions: ['xsh', 'ini', 'json', 'xml', 'xse', 'csv', 'tsv', 'xts'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled) return [];
  const files = [];
  for (const p of result.filePaths) {
    try {
      const buf = await fsp.readFile(p);
      files.push({ name: path.basename(p), text: decodeTextBuffer(buf), group: path.basename(path.dirname(p)) });
    } catch (e) {
      files.push({ name: path.basename(p), text: '', group: '', error: e.message });
    }
  }
  return files;
});

async function collectSessionFiles(rootDir) {
  const files = [];
  const skipped = [];
  async function walk(dir, depth) {
    if (files.length >= MAX_BATCH_FILES || depth > 6) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch (e) { skipped.push({ path: dir, error: e.message }); return; }
    for (const entry of entries) {
      if (files.length >= MAX_BATCH_FILES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && SESSION_EXTS.has(path.extname(entry.name).toLowerCase())) {
        try {
          const st = await fsp.stat(full);
          if (st.size > MAX_FILE_BYTES) { skipped.push({ path: full, error: '文件超过 2MB，已跳过' }); continue; }
          const buf = await fsp.readFile(full);
          files.push({
            name: entry.name,
            text: decodeTextBuffer(buf),
            group: path.basename(path.dirname(full)) || '',
            sourcePath: full
          });
        } catch (e) { skipped.push({ path: full, error: e.message }); }
      }
    }
  }
  await walk(rootDir, 0);
  return { files, skipped };
}

ipcMain.handle('dialog:selectImportDir', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '批量导入：选择会话文件目录（递归扫描）',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths[0]) return { files: [], skipped: [], dir: null };
  const dir = result.filePaths[0];
  const { files, skipped } = await collectSessionFiles(dir);
  return { files, skipped, dir };
});

ipcMain.handle('dialog:selectFolder', async (_event, suggestedName) => {
  const name = path.basename(String(suggestedName || '')).replace(/[\\/:*?"<>|]/g, '').trim();
  const defaultPath = path.join(DOWNLOAD_DIR, name || '');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择下载保存目录', defaultPath,
    properties: ['openDirectory', 'createDirectory']
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('dialog:selectExportDir', async (_event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择导出目录', defaultPath: defaultPath || EXPORT_DIR,
    properties: ['openDirectory', 'createDirectory']
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('clipboard:readText', () => clipboard.readText());
ipcMain.handle('clipboard:writeText', async (_event, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('export:writeFiles', async (_event, dir, files) => {
  if (!dir || !Array.isArray(files)) return { count: 0, errors: [] };
  let count = 0;
  const errors = [];
  const root = path.resolve(dir);
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || typeof f.content !== 'string') continue;
    // 允许相对子目录（如 xshell/xxx.xsh），但拒绝越界路径
    const parts = f.name.split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..');
    if (!parts.length) continue;
    const target = path.resolve(root, ...parts);
    if (target !== root && !target.startsWith(root + path.sep)) {
      errors.push(f.name + ': 非法路径');
      continue;
    }
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, f.content, 'utf8');
      count++;
    } catch (e) { errors.push(f.name + ': ' + e.message); }
  }
  return { count, errors, dir };
});

/* ---------------- 主密码保险库 ----------------
   主密码校验串仅存本地；导出时用主密码把密码字典加密进会话文件，
   只有主密码相同的电脑才能解密还原密码。                       */
function loadMasterVerifier() { return readJson(MASTER_FILE(), null); }

ipcMain.handle('vault:status', () => {
  const v = loadMasterVerifier();
  return { configured: !!(v && v.verifier), updatedAt: v ? v.updatedAt : null };
});

ipcMain.handle('vault:setMaster', async (_event, password) => {
  const pw = String(password || '');
  if (pw.length < 4) return { ok: false, error: '主密码至少 4 位' };
  const verifier = Vault.makeVerifier(pw);
  if (!writeJson(MASTER_FILE(), { verifier, updatedAt: new Date().toISOString() })) {
    return { ok: false, error: '主密码写入失败，请检查磁盘空间或目录权限' };
  }
  return { ok: true };
});

ipcMain.handle('vault:verifyMaster', async (_event, password) => {
  const v = loadMasterVerifier();
  if (!v || !v.verifier) return { ok: false, error: '尚未设置主密码' };
  const ok = Vault.checkVerifier(String(password || ''), v.verifier);
  return { ok, error: ok ? '' : '主密码错误' };
});

ipcMain.handle('vault:encrypt', async (_event, password, secrets) => {
  try { return { ok: true, payload: Vault.encryptVault(String(password || ''), secrets || {}) }; }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('vault:decrypt', async (_event, password, payload) => {
  const r = Vault.decryptVault(String(password || ''), payload);
  return r.ok ? { ok: true, secrets: r.secrets } : { ok: false, error: r.error };
});

ipcMain.handle('vault:clearMaster', async () => {
  try { await fsp.unlink(MASTER_FILE()); } catch {}
  return { ok: true };
});

/* ---------------- 凭据加密 ---------------- */
ipcMain.handle('cred:save', async (_event, id, password, passphrase) => {
  const key = String(id || '');
  if (!key) return { ok: false, error: '缺少会话标识' };
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: '系统未提供凭据加密能力' };
  const creds = loadCreds();
  const entry = {};
  if (password) entry.password = safeStorage.encryptString(String(password)).toString('base64');
  if (passphrase) entry.passphrase = safeStorage.encryptString(String(passphrase)).toString('base64');
  if (Object.keys(entry).length === 0) delete creds[key];
  else creds[key] = entry;
  if (!writeJson(CRED_FILE(), creds)) return { ok: false, error: '凭据写入失败，请检查磁盘空间或目录权限' };
  return { ok: true };
});

ipcMain.handle('cred:remove', async (_event, id) => {
  const creds = loadCreds();
  delete creds[String(id || '')];
  if (!writeJson(CRED_FILE(), creds)) return { ok: false, error: '凭据删除失败，请检查磁盘空间或目录权限' };
  return { ok: true };
});

/* 首次连接前判断是否已保存凭据：没有则先弹密码输入框 */
ipcMain.handle('cred:has', (_event, id, field) => {
  const entry = loadCreds()[String(id || '')];
  return { ok: true, has: !!(entry && entry[String(field || 'password')]) };
});

/* ---------------- 从本机 Xshell 会话目录导入 ----------------
   .xts 是 Xshell 用「主密码」加密的归档，离线无法解密；但同一批会话的原始
   .xsh 文件就在 文档\NetSarang Computer\<版本>\Xshell\Sessions 下且为明文 INI。
   遇到 .xts 时自动改从这里导入，用户无需再手动重新导出。                  */
function findXshellSessionDirs(root) {
  const dirs = [];
  function walk(dir, depth) {
    if (depth > 6 || dirs.length > 30) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (/^sessions$/i.test(e.name) && /xshell/i.test(full)) { dirs.push(full); continue; }
      if (/xshell|netsarang|sessions/i.test(full) || depth < 2) walk(full, depth + 1);
    }
  }
  walk(root, 0);
  return [...new Set(dirs)];
}
function collectXshFiles(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (out.length < MAX_BATCH_FILES) collectXshFiles(full, out); continue; }
    if (!e.isFile() || !/\.xsh$/i.test(e.name)) continue;
    try {
      if (fs.statSync(full).size > MAX_FILE_BYTES) continue;
      out.push({ name: e.name, text: decodeTextBuffer(fs.readFileSync(full)), group: 'Xshell' });
    } catch {}
  }
}
function xshellLocalRoots() {
  const home = process.env.USERPROFILE || app.getPath('home');
  return [
    path.join(home, 'Documents', 'NetSarang Computer'),
    path.join(home, '文档', 'NetSarang Computer'),
    path.join(home, 'Documents', 'NetSarang'),
    path.join(home, 'AppData', 'Roaming', 'NetSarang')
  ].filter((p) => { try { return fs.existsSync(p); } catch { return false; } });
}
ipcMain.handle('xshell:importLocal', async () => {
  const dirs = [];
  xshellLocalRoots().forEach((r) => dirs.push(...findXshellSessionDirs(r)));
  const uniqDirs = [...new Set(dirs)];
  const files = [];
  uniqDirs.forEach((d) => collectXshFiles(d, files));
  return { ok: true, dirs: uniqDirs, files: files.slice(0, MAX_BATCH_FILES) };
});
ipcMain.handle('xshell:importFromDir', async (_event, dir) => {
  const root = String(dir || '');
  if (!root || !fs.existsSync(root)) return { ok: false, error: '目录不存在', files: [], dirs: [] };
  const files = [];
  collectXshFiles(root, files);
  return { ok: true, dirs: [root], files: files.slice(0, MAX_BATCH_FILES) };
});

/* 批量导出凭据明文（供主密码保险库加密；仅在渲染层主动请求时返回） */
ipcMain.handle('cred:exportAll', () => {
  const creds = loadCreds();
  const out = {};
  Object.entries(creds).forEach(([id, entry]) => {
    const item = {};
    try { if (entry.password) item.password = safeStorage.decryptString(Buffer.from(entry.password, 'base64')); } catch {}
    try { if (entry.passphrase) item.passphrase = safeStorage.decryptString(Buffer.from(entry.passphrase, 'base64')); } catch {}
    if (Object.keys(item).length) out[id] = item;
  });
  return out;
});

/* 批量导入凭据（解密后写回安全存储） */
ipcMain.handle('cred:importMany', async (_event, secrets) => {
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: '系统未提供凭据加密能力', count: 0 };
  const creds = loadCreds();
  let count = 0;
  Object.entries(secrets || {}).forEach(([id, item]) => {
    if (!id || !item || typeof item !== 'object') return;
    const entry = {};
    try { if (item.password) entry.password = safeStorage.encryptString(String(item.password)).toString('base64'); } catch {}
    try { if (item.passphrase) entry.passphrase = safeStorage.encryptString(String(item.passphrase)).toString('base64'); } catch {}
    if (Object.keys(entry).length) { creds[id] = entry; count++; }
  });
  if (!writeJson(CRED_FILE(), creds)) return { ok: false, error: '凭据导入写入失败，请检查磁盘空间或目录权限', count: 0 };
  return { ok: true, count };
});

function decryptCredential(id, field) {
  try {
    const entry = loadCreds()[String(id || '')];
    const value = entry && entry[field];
    if (!value) return '';
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  } catch { return ''; }
}

/* 用户首次连接时输入的临时凭据：仅在内存中随 IPC 传递一次，绝不写盘 */
function inlineCredential(session, field) {
  return String((session && session[field]) || '');
}
function stripInlineCreds(session) {
  const c = { ...(session || {}) };
  delete c.password;
  delete c.passphrase;
  return c;
}

/* ---------------- 主机密钥校验 ---------------- */
function fingerprint(hex) {
  const pairs = (String(hex || '').toUpperCase().match(/.{2}/g) || []);
  return 'SHA256:' + pairs.join(':');
}

async function verifyHostKey(hostAndPort, hex) {
  const hosts = loadHosts();
  const known = hosts[hostAndPort];
  if (known) return known === hex;
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['信任并保存', '拒绝连接'],
    defaultId: 1,
    cancelId: 1,
    title: '首次连接：确认主机指纹',
    message: '无法确认主机身份，请通过可信渠道核对该指纹：\n\n' + hostAndPort + '\n' + fingerprint(hex) + '\n\n确认无误后方可继续。'
  });
  if (result.response !== 0) return false;
  hosts[hostAndPort] = hex;
  if (!writeJson(HOSTS_FILE(), hosts)) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error', buttons: ['确定'], title: '主机指纹保存失败',
      message: '无法把主机指纹写入 known_hosts.json（磁盘空间不足或目录只读）。为避免每次连接都重复确认，已拒绝本次连接。请检查文件路径后重试：\n\n' + HOSTS_FILE()
    });
    return false;
  }
  return true;
}

/* ---------------- 端口转发 ---------------- */
function applyForwarding(tab, rules) {
  (Array.isArray(rules) ? rules : []).forEach((rule) => {
    const local = Number(rule.local);
    const remote = Number(rule.remote);
    if (!local || local < 1 || local > 65535 || !remote || remote < 1 || remote > 65535 || !rule.host) return;
    try {
      const server = net.createServer((sock) => {
        tab.conn.forwardOut('127.0.0.1', 0, String(rule.host), remote, (err, upstream) => {
          if (err) { sock.destroy(); return; }
          sock.pipe(upstream).pipe(sock);
          upstream.on('error', () => sock.destroy());
          sock.on('error', () => upstream.destroy());
        });
      });
      server.on('error', (e) => send('ssh:forwardLog', tab.id, `转发 ${local} 失败: ${e.message}`));
      server.listen(local, '127.0.0.1', () => send('ssh:forwardLog', tab.id, `Local forwarding 127.0.0.1:${local} → ${rule.host}:${remote}`));
      tab.forwardServers.push(server);
    } catch (e) {
      send('ssh:forwardLog', tab.id, `转发规则无效: ${e.message}`);
    }
  });
}

/* ---------------- 保持活动状态 ----------------
   Xshell「连接 > 保持活动状态」的三类能力：
   1) 协议层 keepalive（SSH cfg.keepaliveInterval，由调用方应用）
   2) 底层 TCP SO_KEEPALIVE（telnet/rlogin/raw 用公开 API，SSH 在 ready 后设置底层 socket）
   3) 网络空闲时发送字符串（此处统一由定时器实现，数据到达时间由 send() 刷新） */
function decodeIdleString(s) {
  return String(s == null ? '' : s)
    .replace(/\\n/gi, '\n').replace(/\\r/gi, '\r')
    .replace(/\\t/gi, '\t').replace(/\\0/gi, '\0');
}
function setupKeepalive(tab, session) {
  const ka = Fmt.optionDefaults(session).keepalive;
  tab.kaLastDataAt = Date.now();
  if (ka.sendStringOnIdle && ka.idleInterval > 0 && ka.idleString) {
    const payload = decodeIdleString(ka.idleString);
    tab.kaTimer = setInterval(() => {
      if (Date.now() - (tab.kaLastDataAt || Date.now()) < ka.idleInterval * 1000) return;
      const t = tabs.get(tab.id);
      if (t && t.stream && typeof t.stream.write === 'function') {
        try { t.stream.write(payload); } catch {}
      }
      tab.kaLastDataAt = Date.now();
    }, Math.max(1000, Math.min(5000, ka.idleInterval * 500)));
  }
  return ka;
}

function closeTabResources(tab) {
  (tab.jumpConns || []).forEach((c) => { try { c.end(); } catch {} });
  tab.jumpConns = [];
  (tab.forwardServers || []).forEach((s) => { try { s.close(); } catch {} });
  tab.forwardServers = [];
  if (tab.kaTimer) { try { clearInterval(tab.kaTimer); } catch {} tab.kaTimer = null; }
  if (tab.sftp) { try { tab.sftp.end(); } catch {} tab.sftp = null; }
  if (tab.ftp) { try { tab.ftp.close(); } catch {} tab.ftp = null; }
  if (tab.localChild) { try { tab.localChild.kill(); } catch {} tab.localChild = null; }
  if (tab.localPty) { try { tab.localPty.kill(); } catch {} tab.localPty = null; }
  if (tab.stream) { try { tab.stream.end(); } catch {} tab.stream = null; }
  if (tab.conn) { try { tab.conn.end(); } catch {} tab.conn = null; }
  endLog(tab.id);
}

/* ---------------- Telnet / 原始 TCP 连接 ---------------- */
function telnetParser(onData, replyOption) {
  let state = 0;
  let cmd = 0;
  let sub = [];
  return (chunk) => {
    const out = [];
    for (const b of chunk) {
      if (state === 0) {
        if (b === 255) state = 1; else out.push(b);
      } else if (state === 1) {
        if (b === 255) { out.push(255); state = 0; }
        else { cmd = b; state = (b === 250) ? 3 : 2; }
      } else if (state === 2) {
        if (cmd === 251 || cmd === 253) replyOption(255, 254, b);
        else if (cmd === 252 || cmd === 254) replyOption(255, 252, b);
        state = 0;
      } else if (state === 3) {
        if (b === 255) state = 4; else sub.push(b);
      } else if (state === 4) {
        if (b === 240) { state = 0; sub = []; }
        else if (b === 255) sub.push(255);
        else { sub = []; state = 3; }
      }
    }
    if (out.length) onData(Buffer.from(out));
  };
}

ipcMain.handle('telnet:connect', async (_event, tabId, session) => {
  if (!tabId || !session || !session.host) throw new Error('连接参数不完整');
  if (tabs.has(tabId)) closeTabResources(tabs.get(tabId));
  const tab = { id: tabId, conn: null, stream: null, sftp: null, forwardServers: [], session: stripInlineCreds(session) };
  tabs.set(tabId, tab);
  const ka = setupKeepalive(tab, session);
  const protoParams = Fmt.optionDefaults(session).params;

  const isRaw = session.protocol === 'raw';
  const isRlogin = session.protocol === 'rlogin';
  const host = String(session.host);
  const port = Number(session.port) || (isRlogin ? 513 : 23);
  const credentialId = session.credentialId || session.id;
  const user = String(session.user || '');
  const password = inlineCredential(session, 'password') || decryptCredential(credentialId, 'password');
  let loginSent = false;
  let passSent = false;
  let tail = '';

  send('ssh:progress', tabId, `Connecting to ${host}:${port}...`);
  if (isRlogin) send('ssh:progress', tabId, 'RLOGIN 明文远程登录，正在建立连接…');
  else send('ssh:progress', tabId, isRaw ? '原始 TCP 连接建立中…' : 'Telnet 选项协商中，请等待远程提示…');
  const socket = net.createConnection({ host, port });
  tab.stream = socket;
  try { socket.setKeepAlive(!!ka.tcpKeepAlive, ka.interval * 1000); } catch {}

  // RLOGIN 无 IAC 协商，就是明文透传；登录由首包固定格式完成
  const plainParse = (chunk) => send('ssh:data', tabId, chunk.toString('utf8'));
  const parse = (isRaw || isRlogin)
    ? plainParse
    : telnetParser(
      (buf) => {
        const text = buf.toString('utf8');
        tail = (tail + text).slice(-1024);
        if (!loginSent && user && /(?:login|username|用户(?:名)?)\s*[:：]\s*$/i.test(tail)) {
          socket.write(user + '\r\n');
          loginSent = true;
          send('ssh:progress', tabId, '已自动发送用户名，请按远程提示继续。');
        }
        if (loginSent && !passSent && password && /(?:password|口令|密码)\s*[:：]\s*$/i.test(tail)) {
          socket.write(password + '\r\n');
          passSent = true;
          send('ssh:progress', tabId, '已自动发送密码（Telnet 为明文协议，请注意网络安全）。');
        }
        send('ssh:data', tabId, text);
      },
      (...bytes) => { try { socket.write(Buffer.from(bytes)); } catch {} }
    );

  socket.on('connect', () => {
    if (isRlogin) {
      // RFC 1258：\0<local-user>\0<remote-user>\0<terminal>\0<speed>\0
      // 终端速度来自「RLOGIN」参数设置（Xshell 对应「终端速度(T)」，默认 38400）。
      const localUser = user || process.env.USERNAME || process.env.USER || 'root';
      const term = 'xterm';
      const speed = String(protoParams.rlogin.terminalSpeed);
      const init = Buffer.from('\0' + localUser + '\0' + user + '\0' + term + '\0' + speed + '\0', 'utf8');
      socket.write(init);
      send('ssh:progress', tabId, `RLOGIN 登录请求已发送（终端速度 ${speed}），连接已建立。`);
    } else {
      send('ssh:progress', tabId, isRaw ? 'TCP 连接已建立，开始透传数据。' : 'Telnet 连接已建立。');
    }
    send('ssh:status', tabId, '已连接 ' + host + ':' + port);
  });
  socket.on('data', parse);
  socket.on('error', (err) => {
    send('ssh:error', tabId, err.message);
    send('ssh:status', tabId, '连接失败');
    try { socket.destroy(); } catch {}
    if (tabs.get(tabId) === tab) { tabs.delete(tabId); send('ssh:close', tabId); }
    if (tab.kaTimer) { clearInterval(tab.kaTimer); tab.kaTimer = null; }
    endLog(tabId);
  });
  socket.on('close', () => {
    send('ssh:progress', tabId, '\x1b[2m[连接已关闭]\x1b[0m');
    if (tabs.get(tabId) === tab) send('ssh:close', tabId);
    if (tab.kaTimer) { clearInterval(tab.kaTimer); tab.kaTimer = null; }
    endLog(tabId);
  });
  return { ok: true };
});

/* ---------------- 跳板机 / 代理隧道（2.5） ----------------
   openSshTunnel 建立「到 js.host 的 SSH 连接」，并请求从跳板机 forwardOut 到目标 host:port，
   返回可直接交给 ssh2 cfg.sock 的流。js 自身还可带 proxy（SOCKS5 / HTTP CONNECT）或
   更上一层 jumpSession，从而形成「代理 → 跳板1 → 跳板2 → … → 目标」的链路（最多 4 层）。 */
function buildJumpClientConfig(js, sock, tabId) {
  const host = String(js.host);
  const port = Number(js.port) || 22;
  const cfg = {
    host,
    port,
    username: String(js.user || ''),
    readyTimeout: 20000,
    keepaliveInterval: 30000,
    keepaliveCountMax: 3,
    hostHash: 'sha256',
    algorithms: { kex: KEX_LIST, cipher: CIPHER_LIST, hmac: HMAC_LIST, serverHostKey: HOSTKEY_LIST },
    hostVerifier: (hex, callback) => {
      verifyHostKey(host + ':' + port, hex).then((ok) => callback(ok)).catch(() => callback(false));
    }
  };
  if (sock) cfg.sock = sock;
  return cfg;
}

async function openSshTunnel(tab, js, targetHost, targetPort, depth) {
  if (!js || !js.host) throw new Error('跳板机会话配置不完整');
  if (depth > 3) throw new Error('跳板机链过深（最多 4 层）');
  const host = String(js.host);
  const port = Number(js.port) || 22;
  const tabId = tab.id;

  // 到达跳板机本身的通路：本跳板机若还配置了上层跳板/代理，则递归/先建立
  let sock = null;
  if (js.jumpSession && js.jumpSession.host) {
    sock = await openSshTunnel(tab, js.jumpSession, host, port, depth + 1);
  } else {
    const proxy = normalizeProxy(js.proxy);
    if (proxy) {
      send('ssh:progress', tabId, '通过 ' + proxy.type.toUpperCase() + ' 代理 ' + proxy.host + ':' + proxy.port + ' 连接跳板机 ' + host + '…');
      sock = await openProxyTunnel(proxy, host, port);
    }
  }

  const conn = new Client();
  tab.jumpConns = tab.jumpConns || [];
  tab.jumpConns.push(conn);
  const cfg = buildJumpClientConfig(js, sock, tabId);
  const credId = js.credentialId || js.id;
  if (js.auth === 'privatekey') {
    const keyPath = String(js.keyfile || '');
    if (!keyPath) throw new Error('跳板机 ' + host + ' 未指定私钥文件');
    cfg.privateKey = await fsp.readFile(keyPath);
    const pp = inlineCredential(js, 'passphrase') || decryptCredential(credId, 'passphrase');
    if (pp) cfg.passphrase = pp;
  } else {
    cfg.password = inlineCredential(js, 'password') || decryptCredential(credId, 'password');
  }

  send('ssh:progress', tabId, '正在连接跳板机 ' + host + ':' + port + '…');
  await new Promise((resolve, reject) => {
    let settled = false;
    const done = (err) => { if (settled) return; settled = true; err ? reject(err) : resolve(); };
    conn.once('ready', () => done());
    conn.once('error', (e) => done(new Error('跳板机 ' + host + ' 连接失败：' + e.message)));
    conn.once('close', () => done(new Error('跳板机 ' + host + ' 连接已关闭')));
    try { conn.connect(cfg); } catch (e) { done(new Error('跳板机配置错误：' + e.message)); }
  });

  return await new Promise((resolve, reject) => {
    conn.forwardOut('127.0.0.1', 0, String(targetHost), Number(targetPort), (err, stream) => {
      if (err) reject(new Error('跳板机转发到 ' + targetHost + ':' + targetPort + ' 失败：' + err.message));
      else resolve(stream);
    });
  });
}

/* ---------------- SSH 连接 ---------------- */
ipcMain.handle('ssh:connect', async (_event, tabId, session) => {
  if (!tabId || !session || !session.host) throw new Error('连接参数不完整');
  if (tabs.has(tabId)) closeTabResources(tabs.get(tabId));
  const tab = { id: tabId, conn: null, stream: null, sftp: null, jumpConns: [], forwardServers: [], session: stripInlineCreds(session) };
  tabs.set(tabId, tab);
  const ka = setupKeepalive(tab, session);

  const cfg = {
    host: String(session.host),
    port: Number(session.port) || 22,
    username: String(session.user || ''),
    readyTimeout: 20000,
    // 保持活动：默认 60 秒发送一次 SSH 协议层 keepalive；取消勾选则禁用（0）。
    keepaliveInterval: ka.enabled ? ka.interval * 1000 : 0,
    keepaliveCountMax: 3,
    hostHash: 'sha256',
    // 关键：ssh2 只读取 cfg.algorithms 对象内的算法列表（键名为 kex/cipher/serverHostKey/hmac）。
    // 之前误放在 cfg 顶层，ssh2 完全忽略，仍用默认算法导致老旧服务器握手失败。
    // 此处用 DEFAULT+SUPPORTED 全集，现代算法优先、旧算法兜底：
    // 兼容 diffie-hellman-group14-sha1 / aes128-cbc / ssh-rsa 等旧设备算法。
    algorithms: {
      kex: KEX_LIST,
      cipher: CIPHER_LIST,
      hmac: HMAC_LIST,
      serverHostKey: HOSTKEY_LIST
    },
    hostVerifier: (hex, callback) => {
      send('ssh:progress', tabId, '正在验证主机密钥…');
      verifyHostKey(cfg.host + ':' + cfg.port, hex).then((ok) => {
        if (ok) send('ssh:progress', tabId, '主机密钥已确认 ' + fingerprint(hex));
        else {
          send('ssh:progress', tabId, '\x1b[31m主机密钥未确认，已拒绝连接\x1b[0m');
          send('ssh:status', tabId, '已拒绝：主机指纹未确认');
        }
        callback(ok);
      }).catch(() => callback(false));
    }
  };

  const credentialId = session.credentialId || session.id;
  if (session.auth === 'privatekey') {
    try {
      const keyPath = String(session.keyfile || '');
      if (!keyPath) throw new Error('未指定私钥文件');
      cfg.privateKey = await fsp.readFile(keyPath);
      const passphrase = inlineCredential(session, 'passphrase') || decryptCredential(credentialId, 'passphrase');
      if (passphrase) cfg.passphrase = passphrase;
    } catch (e) {
      send('ssh:error', tabId, '读取私钥失败: ' + e.message);
      send('ssh:status', tabId, '连接失败');
      return { ok: false, error: e.message };
    }
  } else {
    cfg.password = inlineCredential(session, 'password') || decryptCredential(credentialId, 'password');
  }

  const conn = new Client();
  tab.conn = conn;
  send('ssh:progress', tabId, `Connecting to ${cfg.host}:${cfg.port}...`);

  // 真正等待握手/认证结果：只有 ready 才算成功，error/close 都要让 await 结束，
  // 避免旧逻辑"立刻返回 ok:true"造成的假"连接成功"提示。
  const handshake = new Promise((resolve) => {
    let settled = false;
    const done = (ok, err) => {
      if (settled) return;
      settled = true;
      resolve({ ok, error: err || '' });
    };
    conn.on('handshake', () => {
      send('ssh:progress', tabId, 'SSH 握手完成，正在认证…');
    });
    conn.on('ready', () => {
      // TCP SO_KEEPALIVE：仅当会话显式启用时设置底层 socket，默认路径完全不变
      if (ka.tcpKeepAlive) {
        try {
          const sock = conn._sock;
          if (sock && typeof sock.setKeepAlive === 'function') sock.setKeepAlive(true, ka.interval * 1000);
        } catch {}
      }
      send('ssh:progress', tabId, '认证成功，正在打开终端…');
      send('ssh:status', tabId, '已连接 ' + cfg.host);
      done(true);
      if (session.protocol === 'sftp') {
        send('ssh:progress', tabId, 'SFTP 文件传输模式已就绪。');
        conn.sftp((sftpErr, sftp) => {
          if (sftpErr) { send('ssh:error', tabId, 'SFTP 初始化失败: ' + sftpErr.message); return; }
          tab.sftp = sftp;
          send('ssh:status', tabId, '已连接 ' + cfg.host + '（SFTP 可用）');
        });
        return;
      }
      conn.shell((err, stream) => {
        if (err) { send('ssh:error', tabId, 'Shell 打开失败: ' + err.message); return; }
        tab.stream = stream;
        stream.on('data', (data) => send('ssh:data', tabId, data.toString('utf8')));
        stream.stderr.on('data', (data) => send('ssh:data', tabId, data.toString('utf8')));
        stream.on('close', () => {
          send('ssh:data', tabId, '\r\n[Connection closed]');
          send('ssh:close', tabId);
        });
        stream.setWindow(24, 80, 0, 0);
        applyForwarding(tab, session.forwardRules);
        conn.sftp((sftpErr, sftp) => {
          if (sftpErr) return;
          tab.sftp = sftp;
          send('ssh:status', tabId, '已连接 ' + cfg.host + '（SFTP 可用）');
        });
      });
    });
    conn.on('error', (err) => {
      send('ssh:error', tabId, err.message);
      send('ssh:status', tabId, '连接失败');
      done(false, err.message);
    });
    conn.on('close', () => {
      send('ssh:progress', tabId, '\x1b[2m[Connection closed]\x1b[0m');
      (tab.forwardServers || []).forEach((s) => { try { s.close(); } catch {} });
      tab.forwardServers = [];
      if (tabs.get(tabId) === tab) send('ssh:close', tabId);
      if (tab.kaTimer) { clearInterval(tab.kaTimer); tab.kaTimer = null; }
      endLog(tabId);
      done(false, '连接已关闭');
    });
  });

  // 2.5：跳板机链 / SOCKS5 / HTTP CONNECT 代理。先建立底层通路（cfg.sock），再交给 ssh2 握手。
  try {
    if (session.jumpSession && session.jumpSession.host) {
      send('ssh:progress', tabId, '经由跳板机 ' + session.jumpSession.host + ' 连接 ' + cfg.host + ':' + cfg.port + '…');
      cfg.sock = await openSshTunnel(tab, session.jumpSession, String(session.host), Number(session.port) || 22, 1);
    } else {
      const proxy = normalizeProxy(session.proxy);
      if (proxy) {
        send('ssh:progress', tabId, '通过 ' + proxy.type.toUpperCase() + ' 代理 ' + proxy.host + ':' + proxy.port + ' 连接 ' + cfg.host + ':' + cfg.port + '…');
        cfg.sock = await openProxyTunnel(proxy, String(session.host), Number(session.port) || 22);
      }
    }
  } catch (e) {
    send('ssh:error', tabId, e.message || String(e));
    send('ssh:status', tabId, '连接失败');
    closeTabResources(tab);
    tabs.delete(tabId);
    return { ok: false, error: e.message || String(e) };
  }

  try {
    conn.connect(cfg);
  } catch (e) {
    // 算法配置等非法时 ssh2 会在此抛错，给出明确提示而不是让整个 handler 崩溃
    send('ssh:error', tabId, '连接配置错误: ' + e.message);
    send('ssh:status', tabId, '连接失败');
    return { ok: false, error: e.message };
  }
  return handshake;
});

ipcMain.on('ssh:write', (_event, tabId, data) => {
  const tab = tabs.get(tabId);
  if (tab && tab.stream && typeof data === 'string') tab.stream.write(data);
});

ipcMain.on('ssh:resize', (_event, tabId, cols, rows) => {
  const tab = tabs.get(tabId);
  if (tab && tab.stream && cols > 0 && rows > 0) {
    try { tab.stream.setWindow(rows, cols, 0, 0); } catch {}
  }
});

ipcMain.on('ssh:disconnect', (_event, tabId) => {
  const tab = tabs.get(tabId);
  if (tab) { closeTabResources(tab); tabs.delete(tabId); }
  else endLog(tabId);
});

/* ---------------- SFTP ---------------- */
function getSftp(tabId) {
  const tab = tabs.get(tabId);
  if (!tab || !tab.sftp) throw new Error('当前标签没有 SFTP 会话');
  return tab;
}

ipcMain.handle('sftp:readdir', async (_event, tabId, dir) => {
  const tab = getSftp(tabId);
  return new Promise((resolve, reject) => {
    tab.sftp.readdir(String(dir || '.'), (err, list) => {
      if (err) return reject(new Error(err.message));
      resolve((list || []).map((e) => ({
        filename: e.filename,
        longname: e.longname || '',
        attrs: { mode: e.attrs.mode || 0, size: e.attrs.size || 0, mtime: e.attrs.mtime || 0 }
      })));
    });
  });
});

ipcMain.handle('sftp:upload', async (_event, tabId, localPath, remotePath) => {
  const tab = getSftp(tabId);
  if (!localPath || !remotePath) throw new Error('路径参数不完整');
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(localPath);
    const ws = tab.sftp.createWriteStream(remotePath);
    let sent = 0;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      rs.destroy(); ws.destroy();
      reject(new Error(e && e.message ? e.message : '上传失败'));
    };
    rs.on('data', (chunk) => {
      sent += chunk.length;
      send('sftp:progress', tabId, path.basename(localPath), sent, -1);
    });
    rs.on('error', fail);
    ws.on('error', fail);
    ws.on('close', () => { if (!settled) { settled = true; resolve({ ok: true, bytes: sent }); } });
    rs.pipe(ws);
  });
});

/* 单文件下载（支持断点续传）：返回 { ok, bytes, resumed, skipped }。
   本地已有完整同名文件时跳过；存在未完成文件（0 < 本地大小 < 远端大小）时从本地大小处续传追加。 */
async function sftpDownloadFile(tab, tabId, remotePath, localPath) {
  let offset = 0;
  let flags = 'w';
  const remoteSize = await new Promise((resolve) => {
    tab.sftp.stat(remotePath, (err, st) => resolve(!err && st ? Number(st.size) : -1));
  });
  try {
    if (remoteSize > 0 && fs.existsSync(localPath)) {
      const localSize = fs.statSync(localPath).size;
      if (localSize === remoteSize) return { ok: true, bytes: 0, resumed: false, skipped: true };
      if (localSize > 0 && localSize < remoteSize) { offset = localSize; flags = 'a'; }
    }
  } catch (_) { offset = 0; flags = 'w'; }
  return new Promise((resolve, reject) => {
    const rs = offset > 0
      ? tab.sftp.createReadStream(remotePath, { start: offset })
      : tab.sftp.createReadStream(remotePath);
    const ws = fs.createWriteStream(localPath, { flags });
    let received = 0;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      rs.destroy(); ws.destroy();
      reject(new Error(e && e.message ? e.message : '下载失败'));
    };
    rs.on('data', (chunk) => {
      received += chunk.length;
      send('sftp:progress', tabId, path.basename(remotePath), offset + received, remoteSize);
    });
    rs.on('error', fail);
    ws.on('error', fail);
    ws.on('close', () => {
      if (!settled) { settled = true; resolve({ ok: true, bytes: offset + received, resumed: offset > 0, skipped: false }); }
    });
    rs.pipe(ws);
  });
}

ipcMain.handle('sftp:download', async (_event, tabId, remotePath, localPath) => {
  const tab = getSftp(tabId);
  if (!remotePath || !localPath) throw new Error('路径参数不完整');
  return sftpDownloadFile(tab, tabId, String(remotePath), String(localPath));
});

/* 目录递归下载：按远端目录结构在本地重建目录并逐文件下载（复用断点续传逻辑）。 */
async function sftpDownloadDirRecursive(tab, tabId, remoteDir, localDir, stats, depth) {
  if (depth > 20) throw new Error('远端目录层级过深（超过 20 层）');
  const base = String(remoteDir).replace(/\/+$/, '') || '/';
  const list = await new Promise((resolve, reject) => {
    tab.sftp.readdir(base, (err, items) => err ? reject(new Error(err.message)) : resolve(items || []));
  });
  await fsp.mkdir(localDir, { recursive: true });
  for (const e of list) {
    const name = String(e.filename || '');
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) continue;
    const isDir = !!(e.attrs && e.attrs.mode && (e.attrs.mode & 0o040000));
    const rp = (base === '/' ? '' : base) + '/' + name;
    const lp = path.join(localDir, name);
    if (isDir) {
      stats.dirs += 1;
      await sftpDownloadDirRecursive(tab, tabId, rp, lp, stats, depth + 1);
    } else {
      send('sftp:progress', tabId, rp, 0, e.attrs ? Number(e.attrs.size) || 0 : -1);
      const res = await sftpDownloadFile(tab, tabId, rp, lp);
      stats.files += 1;
      stats.bytes += res.bytes || 0;
      if (res.skipped) stats.skipped += 1;
    }
  }
}

ipcMain.handle('sftp:downloadDir', async (_event, tabId, remoteDir, localDir) => {
  const tab = getSftp(tabId);
  if (!remoteDir || !localDir) throw new Error('路径参数不完整');
  if (!path.isAbsolute(String(localDir))) throw new Error('本地保存目录必须是绝对路径');
  const stats = { files: 0, dirs: 0, bytes: 0, skipped: 0 };
  await sftpDownloadDirRecursive(tab, tabId, String(remoteDir), path.resolve(String(localDir)), stats, 0);
  return { ok: true, ...stats };
});

function sftpRemove(sftp, remotePath, isDir) {
  return new Promise((resolve, reject) => {
    if (!isDir) {
      sftp.unlink(remotePath, (err) => err ? reject(new Error(err.message)) : resolve());
      return;
    }
    sftp.readdir(remotePath, (err, list) => {
      if (err) return reject(new Error(err.message));
      const items = (list || []).filter((e) => e.filename !== '.' && e.filename !== '..');
      let index = 0;
      const next = () => {
        if (index >= items.length) {
          sftp.rmdir(remotePath, (e) => e ? reject(new Error(e.message)) : resolve());
          return;
        }
        const item = items[index++];
        const child = remotePath.replace(/\/$/, '') + '/' + item.filename;
        const childIsDir = !!(item.attrs && item.attrs.mode && (item.attrs.mode & 0o040000));
        sftpRemove(sftp, child, childIsDir).then(next).catch(reject);
      };
      next();
    });
  });
}

ipcMain.handle('sftp:delete', async (_event, tabId, remotePath, isDir) => {
  const tab = getSftp(tabId);
  await sftpRemove(tab.sftp, String(remotePath), !!isDir);
  return { ok: true };
});

function openTopologyWindow() {
  if (topologyWindow && !topologyWindow.isDestroyed()) {
    topologyWindow.focus();
    return;
  }
  topologyWindow = new BrowserWindow({
    width: 1500,
    height: 960,
    title: 'openshell 2.13.1 · 网络拓扑配置工具',
    backgroundColor: currentTheme === 'dark' ? '#14161a' : '#f4f4f0',
    webPreferences: {
      preload: path.join(__dirname, 'topology', 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      spellcheck: false
    }
  });
  topologyWindow.loadFile(path.join(__dirname, 'topology', 'index.html'));
  topologyWindow.webContents.on('did-finish-load', () => {
    if (topologyWindow && !topologyWindow.isDestroyed()) {
      try { topologyWindow.webContents.send('topology:theme', currentTheme); } catch {}
    }
  });
  attachEditContextMenu(topologyWindow);
  topologyWindow.on('closed', () => { topologyWindow = null; });
}

ipcMain.handle('topology:open', () => { openTopologyWindow(); return { ok: true }; });
ipcMain.handle('topology:getAppInfo', () => ({ version: APP_VERSION, theme: currentTheme }));
ipcMain.handle('topology:setTheme', (_event, theme) => {
  // 拓扑窗口内切换主题：只记录，供下次打开/主窗口同步；不回推，避免与上方主题广播形成回环
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  return { ok: true, theme: currentTheme };
});

/* ---------------- 拓扑配置包导出（智能面板） ----------------
   渲染层只允许提交 [{name, content}]，文件名/内容/数量全部在主进程复核，
   防止路径穿越与超大文件；结果统一写入 D:\openshell\导出。
   ------------------------------------------------------------ */
ipcMain.handle('topology:saveConfigPackage', async (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const files = Array.isArray(p.files) ? p.files : [];
  const packageText = String(p.packageText || '');
  if (!files.length && !packageText.trim()) return { ok: false, error: '没有可导出的配置内容' };
  if (files.length > 200) return { ok: false, error: '设备文件数量超过上限（200）' };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(EXPORT_DIR, '配置包_' + stamp);
  await fsp.mkdir(dir, { recursive: true });

  const written = [];
  const MAX_BYTES = 1024 * 1024;
  const MAX_TOTAL = 8 * 1024 * 1024;
  let total = 0;
  for (const f of files) {
    if (!f || typeof f !== 'object') continue;
    const safe = (path.basename(String(f.name || 'device.cfg'))
      .replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120)) || 'device.cfg';
    const content = String(f.content || '');
    const size = Buffer.byteLength(content, 'utf8');
    if (size > MAX_BYTES || total + size > MAX_TOTAL) continue;
    await fsp.writeFile(path.join(dir, safe), content, 'utf8');
    total += size;
    written.push(safe);
  }
  if (packageText.trim() && Buffer.byteLength(packageText, 'utf8') <= MAX_BYTES * 4) {
    const pkgName = (path.basename(String(p.packageName || 'openshell-配置包.txt'))
      .replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120)) || 'openshell-配置包.txt';
    await fsp.writeFile(path.join(dir, pkgName), packageText, 'utf8');
    written.push(pkgName);
  }
  const manifest = [
    'openshell · 配置包清单',
    '生成时间: ' + String(p.generatedAt || new Date().toLocaleString('zh-CN')),
    '文件数: ' + written.length,
    '',
    ...written.map((n, i) => String(i + 1).padStart(2, '0') + '. ' + n),
    '',
    '请先人工复核配置，确认无误后再下发到设备。',
    '"!" 开头的行为阅读注释，部分设备不接受注释行，下发前可整行删除。'
  ].join('\r\n');
  await fsp.writeFile(path.join(dir, '清单.txt'), manifest, 'utf8');
  written.push('清单.txt');
  return { ok: true, dir, written };
});

/* ---------------- 拓扑图导出为 PNG（2.13.1） ----------------
   渲染层在屏幕外用副本图把整张拓扑渲染成 PNG dataURL 发来（不改动主画布视口），
   主进程解码、校验 PNG 魔数后弹出「另存为」对话框由用户自选保存目录与文件名
   （默认定位上次导出目录或 导出\拓扑图），写入后返回实际路径；取消则返回 canceled。
   兼容旧版 rect 参数：按窗口内容区域 capturePage 截取并写入默认导出目录。 */
let lastTopologyExportPath = null;
let lastTopologyExportDir = null;

ipcMain.handle('topology:exportImage', async (_event, payload) => {
  try {
    if (!topologyWindow || topologyWindow.isDestroyed() || _event.sender !== topologyWindow.webContents) {
      return { ok: false, error: '只能从拓扑窗口导出图片' };
    }
    const p = payload && typeof payload === 'object' ? payload : {};
    let png = null;
    let outW = 0, outH = 0;
    let fromDataUrl = false;

    if (typeof p.dataUrl === 'string' && p.dataUrl.indexOf('data:image/png;base64,') === 0) {
      const b64 = p.dataUrl.slice('data:image/png;base64,'.length);
      if (!b64 || b64.length > 80 * 1024 * 1024) return { ok: false, error: '图片数据无效或过大' };
      png = Buffer.from(b64, 'base64');
      if (png.length >= 24) {
        outW = png.readUInt32BE(16);
        outH = png.readUInt32BE(20);
      }
      fromDataUrl = true;
    } else {
      // 兼容旧版：按渲染层提交的区域 capturePage
      const r = p.rect && typeof p.rect === 'object' ? p.rect : {};
      const bx = Math.round(Number(r.x)), by = Math.round(Number(r.y));
      const bw = Math.round(Number(r.width)), bh = Math.round(Number(r.height));
      if (![bx, by, bw, bh].every((n) => Number.isFinite(n)) || bw < 16 || bh < 16 || bw > 8000 || bh > 8000) {
        return { ok: false, error: '导出区域无效' };
      }
      const size = _event.sender.getOwnerBrowserWindow().getContentSize();
      const cx = Math.max(0, Math.min(bx, Math.max(0, size[0] - 1)));
      const cy = Math.max(0, Math.min(by, Math.max(0, size[1] - 1)));
      const cw = Math.max(1, Math.min(bw, size[0] - cx));
      const ch = Math.max(1, Math.min(bh, size[1] - cy));
      if (cw < 16 || ch < 16) return { ok: false, error: '导出区域太小' };

      const img = await _event.sender.capturePage({ x: cx, y: cy, width: cw, height: ch });
      if (!img || img.isEmpty()) return { ok: false, error: '截取画面失败（窗口可能被最小化）' };
      png = img.toPNG();
      outW = img.getSize().width;
      outH = img.getSize().height;
    }

    if (!png || png.length < 100) return { ok: false, error: '生成 PNG 失败' };
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (png.length < 8 || !png.subarray(0, 8).equals(sig)) return { ok: false, error: 'PNG 格式校验失败' };

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '_' +
      pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());

    if (fromDataUrl) {
      // 新流程：弹出系统「另存为」对话框，由用户自行选择保存目录与文件名
      let defDir = lastTopologyExportDir || path.join(EXPORT_DIR, '拓扑图');
      try { await fsp.mkdir(defDir, { recursive: true }); } catch (e0) { defDir = EXPORT_DIR; }
      const saveRes = await dialog.showSaveDialog(topologyWindow, {
        title: '导出拓扑图',
        defaultPath: path.join(defDir, '拓扑图_' + stamp + '.png'),
        buttonLabel: '保存',
        filters: [{ name: 'PNG 图片', extensions: ['png'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (!saveRes || saveRes.canceled || !saveRes.filePath) {
        return { ok: false, canceled: true, error: '已取消导出' };
      }
      let full = saveRes.filePath;
      if (!/\.png$/i.test(full)) full += '.png';
      await fsp.writeFile(full, png);
      lastTopologyExportDir = path.dirname(full);
      lastTopologyExportPath = full;
      return { ok: true, path: full, bytes: png.length, width: outW, height: outH };
    }

    // 旧版 capturePage 兼容：写入默认导出目录
    const dir = path.join(EXPORT_DIR, '拓扑图');
    await fsp.mkdir(dir, { recursive: true });
    let name = '拓扑图_' + stamp + '.png';
    let full = path.join(dir, name);
    let seq = 1;
    while (fs.existsSync(full)) {
      name = '拓扑图_' + stamp + '_' + seq + '.png';
      full = path.join(dir, name);
      seq++;
      if (seq > 999) break;
    }
    await fsp.writeFile(full, png);
    lastTopologyExportDir = dir;
    lastTopologyExportPath = full;
    return { ok: true, path: full, bytes: png.length, width: outW, height: outH };
  } catch (e) {
    return { ok: false, error: '保存图片失败：' + ((e && e.message) || String(e)) };
  }
});

/* 在资源管理器中显示刚导出的图片（仅允许本次导出文件或导出目录内的文件） */
ipcMain.handle('topology:revealExport', async (_event, filePath) => {
  try {
    if (!topologyWindow || topologyWindow.isDestroyed() || _event.sender !== topologyWindow.webContents) {
      return { ok: false, error: '只能从拓扑窗口调用' };
    }
    if (typeof filePath !== 'string' || !filePath) return { ok: false, error: '路径无效' };
    const full = path.resolve(filePath);
    const rel = path.relative(path.resolve(EXPORT_DIR), full);
    const inExportDir = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    const isLast = !!lastTopologyExportPath && path.resolve(lastTopologyExportPath) === full;
    if (!inExportDir && !isLast) return { ok: false, error: '只能打开本次导出或导出目录内的文件' };
    if (!fs.existsSync(full)) return { ok: false, error: '文件不存在' };
    shell.showItemInFolder(full);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: '打开文件夹失败：' + ((e && e.message) || String(e)) };
  }
});

/* ---------------- 本地终端 (local) ----------------
   使用 ConPTY 而非普通管道：管道模式下的 cmd.exe 不会逐字回显，中文按 GBK
   输出被 UTF-8 解码成乱码，方向键/Ctrl+C 也失效。ConPTY 输出本身就是 UTF-8，
   直接转发给 xterm 即可，输入仍是 UTF-8，中文命令也能正确执行。 */
ipcMain.handle('local:spawn', async (_event, tabId, session, size) => {
  if (!PTY) throw new Error('本地终端组件未加载（缺少 node-pty），请重新解压完整程序');
  const shell = process.platform === 'win32'
    ? (process.env.ComSpec || path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'cmd.exe'))
    : (process.env.SHELL || '/bin/bash');
  const cols = Math.max(20, Number(size && size.cols) || 80);
  const rows = Math.max(5, Number(size && size.rows) || 24);
  let child;
  try {
    child = PTY.spawn(shell, [], {
      name: process.platform === 'win32' ? 'xterm-256color' : (process.env.TERM || 'xterm-256color'),
      cols, rows, cwd: OUTPUT_ROOT, env: { ...process.env }
    });
  } catch (e) { throw new Error('启动本地终端失败: ' + e.message); }
  if (tabs.has(tabId)) closeTabResources(tabs.get(tabId));
  const tab = {
    id: tabId, localPty: child, forwardServers: [],
    session: { ...stripInlineCreds(session || {}), protocol: 'local' }
  };
  tabs.set(tabId, tab);
  child.onData((data) => send('ssh:data', tabId, data));
  child.onExit(({ exitCode }) => {
    send('ssh:data', tabId, `\r\n\x1b[2m[本地终端已退出，代码 ${exitCode}]\x1b[0m\r\n`);
    send('ssh:close', tabId);
    if (tabs.get(tabId) === tab) { tabs.delete(tabId); endLog(tabId); }
  });
  send('ssh:progress', tabId, `本地终端已启动：${path.basename(shell)}（UTF-8 终端）`);
  return { ok: true };
});

ipcMain.on('local:write', (_event, tabId, data) => {
  const tab = tabs.get(tabId);
  if (tab && tab.localPty) { try { tab.localPty.write(data); } catch {} }
});

ipcMain.on('local:resize', (_event, tabId, cols, rows) => {
  const tab = tabs.get(tabId);
  if (tab && tab.localPty) {
    try { tab.localPty.resize(Math.max(20, Number(cols) || 80), Math.max(5, Number(rows) || 24)); } catch {}
  }
});

ipcMain.on('local:disconnect', (_event, tabId) => {
  const tab = tabs.get(tabId);
  if (tab) {
    if (tab.localPty) { try { tab.localPty.kill(); } catch {} tab.localPty = null; }
    tabs.delete(tabId);
  } else endLog(tabId);
});

/* ---------------- FTP 文件传输 ---------------- */
ipcMain.handle('ftp:connect', async (_event, tabId, session) => {
  if (!tabId || !session || !session.host) throw new Error('FTP 连接参数不完整');
  const client = FTP.createFtpClient();
  try {
    await client.connect(String(session.host), Number(session.port) || 21);
    await client.auth(String(session.user || 'anonymous'),
      inlineCredential(session, 'password') || decryptCredential(session.credentialId || session.id, 'password') || 'anonymous@');
    const tab = { id: tabId, ftp: client, session, forwardServers: [] };
    tabs.set(tabId, tab);
    send('ssh:progress', tabId, `FTP 已连接 ${session.host}`);
    send('ssh:status', tabId, 'FTP 已连接 ' + session.host);
    return { ok: true };
  } catch (e) { client.close(); throw e; }
});
ipcMain.handle('ftp:list', async (_event, tabId, dir) => {
  const tab = tabs.get(tabId);
  if (!tab || !tab.ftp) throw new Error('当前标签没有 FTP 连接');
  return tab.ftp.list(dir);
});
ipcMain.handle('ftp:download', async (_event, tabId, remotePath, localPath) => {
  const tab = tabs.get(tabId);
  if (!tab || !tab.ftp) throw new Error('当前标签没有 FTP 连接');
  const buf = await tab.ftp.download(remotePath);
  await fsp.writeFile(localPath, buf);
  return { ok: true, size: buf.length };
});
ipcMain.handle('ftp:delete', async (_event, tabId, remotePath) => {
  const tab = tabs.get(tabId);
  if (!tab || !tab.ftp) throw new Error('当前标签没有 FTP 连接');
  await tab.ftp.remove(remotePath);
  return { ok: true };
});
ipcMain.on('ftp:close', (_event, tabId) => {
  const tab = tabs.get(tabId);
  if (tab && tab.ftp) tab.ftp.close();
  if (tabs.get(tabId) === tab) tabs.delete(tabId);
});

/* ---------------- 枚举系统真实串口（会话表单「端口号」下拉数据源） ----------------
   Windows 下 HKLM\HARDWARE\DEVICEMAP\SERIALCOMM 登记了全部已枚举的 COM 口
   （含主板串口与 USB 转串口）。没有设备 / 非 Windows / 查询失败都返回空数组，
   前端下拉框即「无可选项」，不再让用户手填并不存在的 COM1..COM20。 */
function listWindowsSerialPorts() {
  const ids = new Set();
  try {
    const out = execFileSync('reg',
      ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM', '/s'],
      { encoding: 'utf8', timeout: 5000, windowsHide: true });
    String(out || '').split(/\r?\n/).forEach((line) => {
      const m = line.match(/REG_SZ\s+(COM\d+)/i);
      if (m) ids.add(m[1].toUpperCase());
    });
  } catch {}
  return [...ids]
    .sort((a, b) => parseInt(a.slice(3), 10) - parseInt(b.slice(3), 10))
    .map((id) => ({ id, label: id }));
}
ipcMain.handle('serial:listPorts', async () => {
  try { return { ok: true, ports: process.platform === 'win32' ? listWindowsSerialPorts() : [] }; }
  catch (e) { return { ok: false, error: e.message, ports: [] }; }
});

/* ---------------- RDP：生成 .rdp 配置文件后调用系统远程桌面客户端 ----------------
   参照 Xshell「Connection > RDP」：窗口大小、智能重新连接、缩放、颜色质量、
   密钥组合、驱动器共享、远程音频、录制、Windows 身份验证。
   不写入明文密码；连接时由系统客户端提示凭据。
   缺陷复查修复：
   1) 之前 spawn('mstsc') 的 error 被静默吞掉、未验证启动结果就返回 ok:true，
      日志还立刻写「连接结束」，造成「假成功 / 被误读为连接失败」；现等待
      error / exit 并把真实结果回报给界面；
   2) enablecredsspsupport 曾被 windowsAuth 反转，勾选「Windows 身份验证」会
      禁用 NLA，遇到要求网络级别身份验证的服务器必然连不上；现始终启用 CredSSP；
   3) 之前 RDP 会话在 UI 里连用户名都被隐藏，.rdp 的 username 永远为空；
      现允许填写用户名，并显式写出 host:port；
   4) .rdp 改用微软官方的 UTF-16LE + BOM，保证中文用户名也能被正确解析。 */
ipcMain.handle('rdp:launch', async (_event, session) => {
  const s = session || {};
  const host = String(s.host || '').trim();
  const port = Number(s.port) || 3389;
  if (!host) return { ok: false, error: '请填写主机地址' };
  if (process.platform !== 'win32') return { ok: false, error: 'RDP 一键启动仅支持 Windows，请手动使用远程桌面客户端连接 ' + host + ':' + port };
  const target = host + ':' + port;   // 显式端口，避免网关 / 非默认端口解析差异
  const rdp = Fmt.optionDefaults(s).params.rdp;
  const work = (() => {
    try { return screen.getPrimaryDisplay().workAreaSize || { width: 1920, height: 1080 }; }
    catch { return { width: 1920, height: 1080 }; }
  })();
  let screenMode = 1, w = work.width, h = work.height;
  if (rdp.windowMode === 'fullscreen') screenMode = 2;
  else if (rdp.windowMode === 'custom') { w = rdp.width; h = rdp.height; }
  const audioMap = { noplay: 2, local: 0, remote: 1 };
  const audio = Object.prototype.hasOwnProperty.call(audioMap, rdp.audioMode) ? audioMap[rdp.audioMode] : 2;
  const user = String(s.user || '');
  const lines = [
    'full address:s:' + target,
    'username:s:' + user,
    'screen mode id:i:' + screenMode,
    'desktopwidth:i:' + Math.round(w),
    'desktopheight:i:' + Math.round(h),
    'smart reconnect:i:' + (rdp.smartReconnect ? 1 : 0),
    'desktopscalefactor:i:' + rdp.scaling,
    'devicescalefactor:i:100',
    'session bpp:i:' + rdp.colorDepth,
    'keyboardhook:i:' + (rdp.applyKeyCombinations ? 1 : 2),
    'drivestoredirect:s:' + (rdp.shareDrives ? '*' : ''),
    'audiomode:i:' + audio,
    'audiocapturemode:i:' + (rdp.recordAudio ? 1 : 0),
    'enablecredsspsupport:i:1',
    'promptcredentialonce:i:' + (rdp.windowsAuth ? 1 : 0),
    'redirectclipboard:i:1',
    'prompt for credentials:i:1',
    ''
  ];
  let file = '';
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    file = path.join(CONFIG_DIR, 'rdp-' + Fmt.safeName(s.name || host) + '-' + Date.now() + '.rdp');
    const text = lines.join('\r\n');
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(text, 'utf16le')]));
  } catch (e) {
    return { ok: false, error: '写入 RDP 配置失败：' + e.message };
  }

  // 用绝对路径定位 mstsc.exe，避免 PATH 差异导致「静默启动失败」
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const abs = path.join(windir, 'System32', 'mstsc.exe');
  const exe = fs.existsSync(abs) ? abs : 'mstsc';

  // 真正等待启动结果：error / 立即退出都要回报给界面，杜绝「假成功」
  const launch = await new Promise((resolve) => {
    let child, settled = false;
    const finish = (r) => { if (settled) return; settled = true; resolve(r); };
    try {
      child = spawn(exe, [file], { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      finish({ ok: false, error: '启动远程桌面客户端失败：' + e.message });
      return;
    }
    child.on('error', (e) => finish({
      ok: false,
      error: '启动远程桌面客户端失败：' + e.message + '（请确认系统已安装「远程桌面连接」mstsc.exe）'
    }));
    child.on('exit', (code) => {
      if (code) finish({ ok: false, error: '远程桌面客户端启动后立即退出（代码 ' + code + '），请检查配置文件：' + file });
    });
    setTimeout(() => finish({ ok: true }), 900);
    try { child.unref(); } catch {}
  });

  // 连接日志：RDP 由系统客户端独立运行，只记录启动参数与启动结果，
  // 不再写「连接结束」（会被误读为连接失败 / 连接被断开）。
  const lg = Fmt.optionDefaults(s).logging;
  if (lg.enabled) {
    const key = 'rdp-' + String(s.id || host) + '-' + Date.now();
    const detail = [
      '目标：' + target,
      '用户名：' + (user || '（留空，由远程桌面客户端提示输入）'),
      '窗口：' + Math.round(w) + 'x' + Math.round(h) + '，' + rdp.colorDepth + 'bit，缩放 ' + rdp.scaling + '%',
      'NLA(CredSSP)：启用；密钥组合：' + (rdp.applyKeyCombinations ? '远程应用' : '本机应用'),
      '客户端：' + exe,
      '配置文件：' + file,
      '启动结果：' + (launch.ok ? '已成功调起系统「远程桌面连接」窗口' : '失败 - ' + launch.error)
    ].join(os.EOL + '           ');
    writeSessionLog(key,
      '已发起远程桌面连接 ' + target + os.EOL + '           ' + detail + os.EOL,
      { session: s, logging: lg });
    endLog(key, '===== 启动记录结束 · 远程桌面由系统客户端独立运行，连接过程与结果请在「远程桌面连接」窗口中查看 =====');
  }

  if (!launch.ok) return { ok: false, error: launch.error, file };
  return {
    ok: true,
    message: '已启动系统「远程桌面连接」：' + target + '（' + Math.round(w) + 'x' + Math.round(h) +
      '）。请在弹出的窗口中输入凭据；openshell 不会在终端内显示远程桌面。',
    file, target,
    options: { width: Math.round(w), height: Math.round(h), scaling: rdp.scaling, colorDepth: rdp.colorDepth }
  };
});

/* ---------------- 2.11 设备配置闭环（厂商感知 / diff / 回滚 / 快照） ----------------
   · 下发前先拉 running-config，交给 ConfigDiff 算最小增量（顺序无关、二次下发 diff 为空）
   · 进入 / 退出 / 保存命令按厂商取 DeployProfile（华为/H3C system-view…return+save，
     思科/锐捷/TP-Link configure terminal…end+write memory）
   · 设备返回报错立即中止且不保存；下发前后各留一份配置快照到 导出/设备快照
   · 明文命令逐条检查错误，绝不在出错时执行保存
   ---------------------------------------------------------------------------- */
const SNAPSHOT_DIR = path.join(EXPORT_DIR, '设备快照');

function resolveSessionCred(session) {
  const s = session || {};
  return {
    password: inlineCredential(s, 'password') || decryptCredential(s.credentialId || s.id, 'password'),
    passphrase: inlineCredential(s, 'passphrase') || decryptCredential(s.credentialId || s.id, 'passphrase') || undefined
  };
}
function computeDeviceCfg(session) { return buildDeviceCfg(session, resolveSessionCred); }
function stampNow() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }

async function readRendererSessions() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const raw = await mainWindow.webContents.executeJavaScript('localStorage.getItem("openshell.sessions.v1")', true);
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
async function findRendererSession(id) {
  const list = await readRendererSessions();
  return list.find((s) => s && (String(s.id) === id || String(s.name) === id)) || null;
}

function normalizeDeployPayload(commandsOrOpts) {
  if (Array.isArray(commandsOrOpts)) return { text: commandsOrOpts.join('\n'), vendor: '', dryRun: false, deviceName: '', useDiff: true };
  if (typeof commandsOrOpts === 'string') return { text: commandsOrOpts, vendor: '', dryRun: false, deviceName: '', useDiff: true };
  const o = commandsOrOpts && typeof commandsOrOpts === 'object' ? commandsOrOpts : {};
  let text = '';
  if (Array.isArray(o.commands)) text = o.commands.join('\n');
  else if (typeof o.text === 'string') text = o.text;
  return {
    text: text,
    vendor: String(o.vendor || ''),
    dryRun: o.dryRun === true,
    deviceName: String(o.deviceName || ''),
    useDiff: o.useDiff !== false
  };
}

function snapshotWrite(deviceName, kind, text) {
  try {
    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    const file = path.join(SNAPSHOT_DIR, sanitizeSnapshotName(deviceName) + '-' + stampNow() + '-' + kind + '.cfg');
    fs.writeFileSync(file, String(text || ''), 'utf8');
    return file;
  } catch (e) { return ''; }
}

async function deployConfigToDevice(session, commandsOrOpts) {
  const opt = normalizeDeployPayload(commandsOrOpts);
  const cfg = computeDeviceCfg(session);
  if (!cfg.host) return { ok: false, error: '目标交换机主机不能为空' };
  if (!String(opt.text || '').trim()) return { ok: false, error: '没有可下发的命令' };
  const vendor = opt.vendor || session.vendor || '';
  const plan = DeployProfile.buildDeployPlan(opt.text, vendor);
  const prof = plan.profile;
  const deviceName = opt.deviceName || String(session.name || session.host || 'device');
  const pagerCmds = Array.isArray(prof.pager) ? prof.pager : [];
  const run = (handler) => runShellSession(cfg, handler, { timeout: 180000, promptPattern: prof.promptPattern });

  // 1) 仅预览：拉取现网配置并返回 diff，不改动设备
  if (opt.dryRun) {
    const res = await run(async (sh) => {
      for (const c of pagerCmds) { try { await sh.sendAndWait(c, { maxMs: 2500, idleMs: 400 }); } catch {} }
      const running = String(await sh.sendAndWait(prof.showRunning, { maxMs: 20000, idleMs: 1500 }) || '');
      const hasConfig = running.trim().length > 20;
      const diff = hasConfig ? ConfigDiff.diffConfig(opt.text, running, vendor) : null;
      return { dryRun: true, vendor: prof.vendor, running: running.slice(0, 200000), hasRunning: hasConfig, diff: diff, output: running.slice(-4000) };
    });
    if (!res.ok) return { ok: false, error: res.error, logs: res.logs };
    return {
      ok: true, dryRun: true, vendor: prof.vendor, diff: res.diff, hasRunning: res.hasRunning,
      running: res.running, output: res.output, logs: res.logs,
      message: res.hasRunning
        ? (res.diff && res.diff.empty ? '配置与现网一致，无需变更' : '已拉取现网配置并生成差异')
        : '未能识别现网配置，无法计算差异'
    };
  }

  // 2) 真正下发：抓现网 → 最小增量 → 下发 → 校验 → 保存 → 快照
  const res = await run(async (sh) => {
    for (const c of pagerCmds) { try { await sh.sendAndWait(c, { maxMs: 2500, idleMs: 400 }); } catch {} }
    let runningBefore = '';
    if (opt.useDiff) {
      const raw = String(await sh.sendAndWait(prof.showRunning, { maxMs: 20000, idleMs: 1500 }) || '');
      if (raw.trim().length > 20) runningBefore = raw;
    }
    let diff = null;
    let bodyLines = plan.body.slice();
    let blockText = '';
    if (runningBefore) {
      diff = ConfigDiff.diffConfig(opt.text, runningBefore, vendor);
      if (diff.empty) {
        return { noChange: true, saved: false, applied: 0, vendor: prof.vendor, diff: diff, output: '配置与现网一致，未下发任何命令', message: '配置已是最新，未做任何变更' };
      }
      const patchLines = String(diff.patchText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (patchLines.length) bodyLines = patchLines;
    }
    for (const en of plan.enter) await sh.sendAndWait(en, { maxMs: 6000, idleMs: 700 });
    const block = bodyLines.join('\n');
    const blockOut = await sh.sendBlock(block, { maxMs: Math.min(60000, 8000 + bodyLines.length * 250), idleMs: 1500 });
    if (DeployProfile.hasError(blockOut, vendor)) {
      for (const ex of plan.exit) { try { await sh.sendAndWait(ex, { maxMs: 4000, idleMs: 400 }); } catch {} }
      return { failed: true, error: '设备拒绝命令，已中止且未保存。设备回显（末尾）：\n' + blockOut.slice(-2000), applied: 0, output: blockOut.slice(-4000), diff: diff };
    }
    for (const ex of plan.exit) await sh.sendAndWait(ex, { maxMs: 5000, idleMs: 500 });
    let saveOut = '';
    for (const sv of plan.save) {
      const out = await sh.sendAndWait(sv, { maxMs: 8000, idleMs: 900 });
      saveOut += out + '\n';
      if (DeployProfile.hasError(out, vendor)) {
        return { failed: true, error: '保存配置失败：' + out.slice(-1500), saved: false, applied: bodyLines.length, output: (blockOut + '\n' + saveOut).slice(-4000), diff: diff };
      }
    }
    const saved = plan.save.length > 0;
    let runningAfter = '';
    try {
      const out = String(await sh.sendAndWait(prof.showRunning, { maxMs: 20000, idleMs: 1500 }) || '');
      if (out.trim().length > 20) runningAfter = out;
    } catch {}
    return { vendor: prof.vendor, diff: diff, applied: bodyLines.length, saved: saved, runningBefore: runningBefore, runningAfter: runningAfter, output: (blockOut + '\n' + saveOut).slice(-4000) };
  });
  if (!res.ok) return { ok: false, error: res.error, logs: res.logs };
  if (res.failed) return { ok: false, error: res.error, logs: res.logs, output: res.output, diff: res.diff };
  const payload = { ok: true, vendor: res.vendor, diff: res.diff || null, applied: res.applied || 0, saved: !!res.saved, noChange: !!res.noChange, output: res.output || res.message || '', logs: res.logs };
  if (res.noChange) { payload.message = res.message; return payload; }
  if (res.runningBefore) payload.beforeSnapshot = snapshotWrite(deviceName, 'before', res.runningBefore);
  if (res.runningAfter) payload.afterSnapshot = snapshotWrite(deviceName, 'after', res.runningAfter);
  const notes = [];
  if (payload.beforeSnapshot) notes.push('下发前快照已保存');
  if (payload.afterSnapshot) notes.push('下发后快照已保存');
  if (notes.length) payload.message = notes.join('；');
  return payload;
}

ipcMain.handle('net:deployConfig', async (_event, session, commandsOrOpts) => {
  return await deployConfigToDevice(session || {}, commandsOrOpts);
});

/* ---------------- 拓扑窗口：会话列表 / 只读采集 / Batfish 本地探测 ---------------- */
ipcMain.handle('topology:listSessions', async () => {
  const list = await readRendererSessions();
  return list.filter((s) => s && ['ssh', 'sftp'].includes(String(s.protocol || 'ssh').toLowerCase()))
    .map((s) => ({ id: s.id, name: s.name || '', host: s.host || '', port: s.port || 22, user: s.user || '', protocol: String(s.protocol || 'ssh').toLowerCase() }));
});

ipcMain.handle('topology:collectLive', async (_event, payload) => {
  const p = payload && typeof payload === 'object' ? payload : {};
  const session = await findRendererSession(String(p.sessionId || ''));
  if (!session) return { ok: false, error: '未找到已保存的会话（请确认主窗口保存过该 SSH 会话）' };
  if (!['ssh', 'sftp'].includes(String(session.protocol || 'ssh').toLowerCase())) return { ok: false, error: '该会话不是 SSH/SFTP 协议，无法执行设备命令' };
  const cfg = computeDeviceCfg(session);
  if (!cfg.host) return { ok: false, error: '会话缺少主机地址' };
  const prof = DeployProfile.profileFor(p.vendor || session.vendor || '');
  const res = await runShellSession(cfg, async (sh) => {
    for (const c of (prof.pager || [])) { try { await sh.sendAndWait(c, { maxMs: 2500, idleMs: 400 }); } catch {} }
    const errors = [];
    async function collect(cmds) {
      const parts = [];
      for (const c of cmds || []) {
        try {
          const out = await sh.sendAndWait(c, { maxMs: 15000, idleMs: 1200 });
          if (DeployProfile.hasError(out, prof.vendor)) errors.push(c + ': ' + out.slice(0, 200));
          else if (out.trim()) parts.push(out);
        } catch (e) { errors.push(c + ': ' + (e.message || e)); }
      }
      return parts.join('\n');
    }
    const lldp = await collect(prof.showLldp || []);
    const cdp = await collect(prof.showCdp || []);
    const ipBrief = await collect(prof.showIpBrief ? [prof.showIpBrief] : []);
    const vlan = await collect(prof.showVlan ? [prof.showVlan] : []);
    return { lldp: lldp, cdp: cdp, ipBrief: ipBrief, vlan: vlan, errors: errors };
  }, { timeout: 120000, promptPattern: prof.promptPattern });
  if (!res.ok) return { ok: false, error: res.error, logs: res.logs };
  return { ok: true, vendor: prof.vendor, lldp: res.lldp || '', cdp: res.cdp || '', ipBrief: res.ipBrief || '', vlan: res.vlan || '', errors: res.errors || [] };
});

function probeCommand(cmd, args, timeout) {
  try {
    const out = execFileSync(cmd, args, { timeout: timeout || 6000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { ok: true, stdout: String(out || '') };
  } catch (e) { return { ok: false, stdout: e && e.stdout ? String(e.stdout) : '' }; }
}
ipcMain.handle('topology:batfishCheck', async () => {
  const v = probeCommand('docker', ['--version'], 5000);
  const dockerReady = v.ok;
  if (!dockerReady) return { docker: false, image: false, available: false, hint: '未检测到可用的 Docker（仅本地探测，不联网、不自动安装）' };
  const imgs = probeCommand('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], 8000);
  const image = !!(imgs.ok && /batfish/i.test(imgs.stdout || ''));
  return {
    docker: true, image: image, available: image,
    hint: image ? '可用：在终端运行 docker run --rm -v <快照目录>:/data batfish/allinone 做离线校验' : '未找到 batfish/allinone 镜像，可手动执行 docker pull batfish/allinone 后重新检测'
  };
});

/* ---------------- 生命周期 ---------------- */
function configurePermissions() {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'serial');
  });
}

app.whenReady().then(() => {
  // 禁用 Electron 默认原生菜单（File/Edit/View/Window/Help），界面只保留自绘的中文菜单
  Menu.setApplicationMenu(null);
  configurePermissions();
  createWindow();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on('before-quit', () => {
  tabs.forEach((tab) => closeTabResources(tab));
  tabs.clear();
  [...logStates.keys()].forEach((k) => endLog(k));
});
