'use strict';
/* openshell 2.7 回归测试：纸白 / 石墨昼夜主题、半透明命令补全、左侧会话栏隐藏、多栏分屏 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const html = read('src/index.html');
const css = read('src/styles.css');
const js = read('src/renderer.js');
const main = read('src/main.js');
const preload = read('src/preload.js');
const pkg = require('./package.json');

/* ---------- 1. 主题：纸白（默认，白天）+ 石墨（深色，夜间） ---------- */
assert(/function getPrefs\(\) \{ return loadJSON\(PREFS_KEY, \{ theme: 'light', fontSize: 14, scrollback: 5000 \}\); \}/.test(js),
  '默认主题应为浅色（纸白）');
assert(/function normalizeTheme\(name\) \{ return name === 'dark' \|\| name === 'solarized' \? 'dark' : 'light'; \}/.test(js),
  '旧版 solarized / dark 偏好应归一化为深色，其余为浅色');
assert(/function terminalTheme\(name\) \{\s*if \(normalizeTheme\(name\) === 'dark'\)/.test(js), '终端配色应跟随归一化后的主题');
assert(/background: '#121417', foreground: '#e6e8eb', cursor: '#5aa2ff'/.test(js), '深色终端配色应为石墨（#121417）');
assert(/background: '#ffffff', foreground: '#1f2328', cursor: '#2563eb'/.test(js), '浅色终端配色应为纸白（#ffffff）');
assert(/:root \{[\s\S]*?--bg: #ffffff;[\s\S]*?--panel-2: #f6f7f9;[\s\S]*?--text: #1f2328;[\s\S]*?--accent: #2563eb;/.test(css),
  '浅色主题变量应为方案 A 纸白色板');
assert(/body\[data-theme="dark"\] \{[\s\S]*?--bg: #1a1c20;[\s\S]*?--panel: #202327;[\s\S]*?--text: #e6e8eb;[\s\S]*?--accent: #5aa2ff;[\s\S]*?--term-bg: #121417;/.test(css),
  '深色主题变量应为方案 B 石墨色板');
assert(!/body\[data-theme="solarized"\]/.test(css), '不再保留 Solarized 主题样式');
assert(!/data-action="theme-solarized"/.test(html), '视图菜单不再提供 Solarized');
assert(/<button data-action="theme-light" id="mi-theme-light">/.test(html) && /<button data-action="theme-dark" id="mi-theme-dark">/.test(html),
  '视图菜单应可选择浅色 / 深色背景');
assert(/'theme-dark': \(\) => setThemeAndSave\('dark'\),\s*'theme-light': \(\) => setThemeAndSave\('light'\),/.test(js), '视图菜单动作应保存主题');
assert(/document\.body\.dataset\.theme = theme;/.test(js), 'applyPrefs 应把归一化主题写入 body');
assert(/updateThemeMenu\(theme\);/.test(js) && /function updateThemeMenu\(theme\)/.test(js), '视图菜单应标记当前主题');
assert(/setWindowBackground/.test(js) && /'ui:setBackground'/.test(preload) && /ipcMain\.on\('ui:setBackground'/.test(main),
  '切换主题应同步原生窗口背景色');
assert(/<select id="s-theme">\s*<option value="light">/.test(html) && /<option value="dark">/.test(html) && !/value="solarized"/.test(html),
  '设置中的主题下拉应为浅色 / 深色两项');

/* ---------- 2. 左侧会话栏隐藏（既有能力保留，不新增菜单项） ---------- */
assert(/id="sidebar-handle"/.test(html), '分界线按钮应保留');
assert(!/data-action="toggle-sidebar"/.test(html), '不应把侧栏开关塞进视图菜单（沿用分界线按钮）');
assert(/\.app\.sidebar-hidden \.sidebar \{ display: none; \}/.test(css), '隐藏侧栏时整栏收起，不留空白占位（2.9）');
assert(/function applySidebar\(\)/.test(js) && /function toggleSidebar\(\)/.test(js) && /bind\('sidebar-handle', toggleSidebar\)/.test(js),
  '侧栏隐藏 / 显示逻辑应保留');

/* ---------- 3. 命令补全浮层半透明（带底色 + 可调不透明度，2.10 调整） ---------- */
assert(/--cmp-bg: rgba\(214, 223, 235, \.\d+\);/.test(css), '浅色主题补全浮层应为半透明（带底色）');
assert(/--cmp-bg: rgba\(58, 67, 80, \.\d+\);/.test(css), '深色主题补全浮层应为半透明（带底色）');
const popupBlock = css.slice(css.indexOf('.cmd-popup {'), css.indexOf('.cmd-popup.hidden'));
assert(/background: var\(--cmp-bg\);/.test(popupBlock), '补全浮层背景应使用半透明变量');
assert(!/backdrop-filter: blur\(/.test(popupBlock), '2.10 起不再用背景模糊（避免透出不透明、让不透明度设置可见生效）');
assert(/background: var\(--cmp-bg\);[\s\S]*?border: 1px solid var\(--border-strong\);/.test(popupBlock), '补全浮层应以边框与底色和终端区分');
assert(/--cmp-sel: rgba\(/.test(css), '选中项应为半透明强调色');
assert(/--cmp-sel: rgba\(/.test(css) && /\.cmd-item\.selected \{ background: var\(--cmp-sel\)/.test(css), '选中态应使用半透明高亮');
assert(!/\.cmd-popup \{[^}]*background: var\(--panel\);/.test(css), '补全浮层不应是不透明面板');

/* ---------- 4. 多栏分屏（复用方案 D 的双栏 / 多栏对照） ---------- */
assert(/const panes = \[\];/.test(js) && /const MAX_PANES = 3;/.test(js), '应维护窗格列表并限制最多 3 栏');
[
  'function paneById(id)', 'function activePane()', 'function isSplit()', 'function isTabVisible(tab)',
  'function updatePaneChrome()', 'function createPane(pos)', 'function initPanes()',
  'function detachTabFromPane(tab)', 'function assignTabToPane(tab, pane)',
  'function focusPane(paneId, fromPointer)', 'function addPane(opts)', 'function closePane(paneId)',
  'function toggleSplit()', 'function openTabInSplit(tabId)', 'function refitAllVisible()'
].forEach((fn) => assert(js.includes(fn), 'renderer.js 应实现: ' + fn));
assert(/function activateTab\(id, opts\) \{/.test(js), 'activateTab 应支持指定目标窗格');
assert(/pane\.body\.appendChild\(tab\.slot\);/.test(js) && /if \(tab\.cmpEl\) pane\.body\.appendChild\(tab\.cmpEl\);/.test(js),
  '标签槽位与补全菜单应随标签放入窗格');
assert(/if \(opts && opts\.split\) \{/.test(js) && /addPane\(\{ fill: false, silent: true \}\)/.test(js), '创建标签时支持在分屏中打开');
assert(/async function connectSession\(session, opts\) \{/.test(js), 'connectSession 应接受分屏选项');
assert(/const wantSplit = !!\(opts && opts\.split\);/.test(js), '分屏打开会话时不应复用原标签');
assert(/const el = tab && tab\.cmpEl, host = \(el && el\.parentElement\) \|\| \$\('terminal-host'\), term = tab && tab\.term;/.test(js),
  '补全菜单应按所在窗格定位');
assert(/if \(!isTabVisible\(tab\)\) return;/.test(js), '关键字高亮应作用于所有可见窗格');
assert(/otherPane = isSplit\(\) \? panes\.find\(/.test(js), '关闭活动标签时应优先聚焦其它窗格');

/* 页面入口 */
assert(/<div class="tabrow">\s*<div id="tabbar" class="tabbar"><\/div>\s*<button id="btn-tab-split" class="tabbar-tool"/.test(html),
  '标签栏右侧应有「分屏」按钮');
assert(/<button data-action="toggle-split">左右分屏（开 \/ 关）<\/button>/.test(html), '视图菜单应有左右分屏开关');
assert(/<button data-action="split-tab">在右侧分屏打开此标签<\/button>/.test(html), '终端/标签右键菜单应有在分屏中打开');
assert(/<button data-action="connect-split">在分屏中打开<\/button>/.test(html), '会话右键菜单应有在分屏中打开');
assert(/'toggle-split': \(\) => toggleSplit\(\)/.test(js) && /bind\('btn-tab-split', toggleSplit\)/.test(js), '分屏入口应绑定到视图菜单与标签栏按钮');
assert(/else if \(action === 'split-tab'\) openTabInSplit\(tab\.id\);/.test(js), '右键「在右侧分屏打开」应调用 openTabInSplit');
assert(/else if \(action === 'connect-split'\) connectSession\(s, \{ split: true \}\);/.test(js), '会话右键「在分屏中打开」应以 split 选项连接');

/* 分屏样式 */
assert(/\.pane \{[\s\S]*?flex: 1 1 0;/.test(css), '窗格应等分宽度');
assert(/\.terminal-host\.split \.pane \+ \.pane \{ border-left: 1px solid var\(--border-strong\); \}/.test(css), '分屏窗格之间应有 1px 分隔线');
assert(/\.terminal-host\.split \.pane-head \{/.test(css), '分屏时应显示窗格标题条');
assert(/\.pane-body \{ position: relative;/.test(css), '窗格终端容器应为定位父级');
assert(/splitBtn\.className = 'pane-btn pane-split'/.test(js) && /closeBtn\.className = 'pane-btn pane-close'/.test(js), '窗格标题条应有分栏与关闭按钮');

/* ---------- 5. 顶栏精简与版本 ---------- */
assert(/<div class="top-actions">\s*<button id="btn-new-session" class="primary">/.test(html), '顶栏右侧只保留新建会话主按钮');
assert(!/id="btn-batch-import"/.test(html) && !/id="btn-batch-export"/.test(html) && !/id="btn-sftp-toggle"/.test(html),
  '顶栏不再堆放批量导入/导出/文件传输按钮（改由菜单进入）');
assert(/if \(\$\('btn-batch-import'\)\) \$\('btn-batch-import'\)\.onclick/.test(js) &&
  /if \(\$\('btn-batch-export'\)\) \$\('btn-batch-export'\)\.onclick/.test(js) &&
  /if \(\$\('btn-sftp-toggle'\)\) \$\('btn-sftp-toggle'\)\.onclick/.test(js), '已移除的顶栏按钮绑定应做空值保护');
assert(/<details class="export-box">/.test(html), '侧栏导出区应折叠为 details，降低视觉噪声');
const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
assert(!emoji.test(html), '页面文案不应残留装饰性 emoji');
assert(!emoji.test(js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), '渲染层界面文案不应残留装饰性 emoji');

assert(/^2\.\d+\.\d+$/.test(pkg.version), 'package.json 版本应为 2.x.y');
assert(/<title>openshell 2\.\d/.test(html), '页面标题应为 openshell 2.x');
assert(/title: 'openshell 2\.\d+(?:\.\d+)? - /.test(main) && /ipcMain\.handle\('app:version', \(\) => '2\.\d+(?:\.\d+)?'\)/.test(main), '主进程标题与版本应为 2.x');
assert(/window\.addEventListener\('resize', \(\) => \{\s*\/\/[^\n]*\n\s*if \(Date\.now\(\) < fitSuppressedUntil\) return;\s*tabs\.forEach\(\(t\) => \{ try \{ t\.fit\.fit\(\); \} catch \{\} \}\);\s*\}\);/.test(js),
  '窗口缩放仍应重新 fit 所有终端（侧栏收放过渡期间的中间尺寸除外）');

console.log('ENHANCE_27_ALL_PASS — 纸白/石墨主题、半透明补全、侧栏隐藏、多栏分屏回归通过');
