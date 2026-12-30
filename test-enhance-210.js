'use strict';
/* openshell 2.10 回归测试：
   1) 会话栏收起 = 原生窗口从左侧向右收（左边界右移、宽度减去侧栏宽），会话主区位置与宽度不变
   2) 补全候选栏不透明度真实可见生效（带底色 + 去背景模糊，设置 / 视图下拉均可调）
   3) 补全候选栏恢复显示命令简介说明（仍不显示所属系统标签） */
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

/* ---------- 1. 侧栏收起：原生窗口同步从左侧收放，主区不变 ---------- */
assert(/const MIN_WIN_WIDTH = 960;/.test(main) && /const MIN_WIN_HEIGHT = 640;/.test(main), '主进程应保留最小窗口尺寸常量');
assert(/async function applySidebarWindow\(payload\)/.test(main), '主进程应实现 applySidebarWindow');
assert(/ipcMain\.handle\('ui:setSidebarCollapsed'/.test(main), '应注册 ui:setSidebarCollapsed IPC');
assert(/x: outerBefore\.x \+ width,[\s\S]*?width: Math\.max\(520, outerBefore\.width - width\),/.test(main),
  '收起时窗口左边界右移侧栏宽度，宽度减少同样数值（右边界不动，主区不放大）');
assert(/x: Math\.max\(wa\.x, cur\.x - w\),[\s\S]*?width: cur\.width \+ w,/.test(main),
  '展开时窗口左边界左移、宽度还原，主区宽度保持不变');
assert(/function outerBoundsForContent\(win, content\)/.test(main) && /outerBoundsForContent\(win, \{/.test(main),
  '最大化 / 全屏退出后应按内容区折算外框，保证主区宽度精确不变');
assert(/win\.setMinimumSize\(Math\.max\(520, MIN_WIN_WIDTH - width\), MIN_WIN_HEIGHT\)/.test(main),
  '收起期间应临时降低最小宽度，避免 960 下限撑大会话主区');
assert(/wasMaximized/.test(main) && /wasFullScreen/.test(main) && /win\.maximize\(\)/.test(main),
  '最大化 / 全屏状态收起后展开应恢复');
assert(/sidebarWindowQueue = task/.test(main), '窗口收放 IPC 应串行执行，避免快速连点并发');
assert(/'ui:setSidebarCollapsed'/.test(preload) && /setSidebarCollapsed: \(collapsed, width\) => invoke\('ui:setSidebarCollapsed'/.test(preload),
  'preload 应暴露 setSidebarCollapsed 白名单通道');

const sidebarBody = js.slice(js.indexOf('async function applySidebar()'), js.indexOf('function toggleSidebar()'));
assert(sidebarBody.length > 0, '应存在 applySidebar');
assert(/await api\.setSidebarCollapsed\(hidden, width\)/.test(sidebarBody), 'applySidebar 应先同步收放原生窗口');
assert(/fitSuppressedUntil = Date\.now\(\) \+ 360;/.test(sidebarBody), '收放过渡期间应暂停自动 fit，避免中间尺寸重排终端');
assert(/app\.classList\.toggle\('sidebar-hidden', hidden\);/.test(sidebarBody), '原生窗口收放后再切换侧栏显示');
assert(/\.app\.sidebar-hidden \.sidebar \{ display: none; \}/.test(css), '侧栏隐藏时不再占位');
assert(/window\.addEventListener\('resize', \(\) => \{[\s\S]*?if \(Date\.now\(\) < fitSuppressedUntil\) return;[\s\S]*?t\.fit\.fit\(\);/.test(js),
  '窗口 resize 自动 fit 应尊重收放过渡抑制');
assert(/function measureSidebarWidth\(\)/.test(js) && /getBoundingClientRect\(\)\.width/.test(js), '应实际测量侧栏宽度传给主进程');
assert(/已收起会话栏（窗口同步收起）/.test(js), '状态栏应说明窗口同步收起');

/* ---------- 2. 不透明度：带底色半透明 + 去模糊，肉眼可见生效 ---------- */
assert(/--cmp-bg: rgba\(214, 223, 235, \.78\);/.test(css), '浅色主题补全浮层默认应为带底色半透明');
assert(/--cmp-bg: rgba\(58, 67, 80, \.80\);/.test(css), '深色主题补全浮层默认应为带底色半透明');
const popupCss = css.slice(css.indexOf('.cmd-popup {'), css.indexOf('.cmd-popup.hidden'));
assert(/background: var\(--cmp-bg\);/.test(popupCss), '补全浮层背景应使用变量 --cmp-bg');
assert(!/backdrop-filter/.test(popupCss), '补全浮层不应使用背景模糊（避免看起来不透明、不透明度设置无感）');
assert(/const rgb = normalizeTheme\(theme\) === 'dark' \? '58, 67, 80' : '214, 223, 235';/.test(js),
  'applyCmpOpacity 的底色 RGB 应与 CSS 默认值一致');
assert(/document\.body\.style\.setProperty\('--cmp-bg', 'rgba\(' \+ rgb \+ ', ' \+ a \+ '\)'\);/.test(js),
  '不透明度应以 rgba 写入 --cmp-bg');
assert(/\.cmd-popup \{[^}]*background: var\(--cmp-bg\);/.test(css) && /\.cmd-item\.selected \{ background: var\(--cmp-sel\)/.test(css),
  '浮层背景与选中态都应透出底层内容');
assert(/function clampCmpOpacity\(v\) \{[\s\S]*?Math\.min\(100, Math\.max\(30, n\)\)/.test(js), '不透明度应限制在 30%–100%');
assert(/\$\('s-cmp-opacity'\)\.addEventListener\('input', \(e\) => \{[\s\S]*?setCmpOpacity\(e\.target\.value\)/.test(js),
  '设置滑块 input 事件应即时调用 setCmpOpacity');
assert(/<select id="mi-cmp-opacity" class="menu-select" aria-label="补全候选栏不透明度"><\/select>/.test(html),
  '视图菜单保留下拉选择不透明度');
assert(/sel\.addEventListener\('change', \(\) => \{[\s\S]*?setCmpOpacity\(sel\.value\)/.test(js), '视图下拉选择后即应用并持久化');

/* ---------- 3. 候选栏显示命令简介说明（不再显示所属系统） ---------- */
const renderBody = js.slice(js.indexOf('function renderCmdPopup(tab)'), js.indexOf('/* Tab：接受当前选中的候选'));
assert(/const desc = document\.createElement\('span'\);[\s\S]*?desc\.className = 'cmd-desc';[\s\S]*?desc\.textContent = c\.desc;[\s\S]*?row\.appendChild\(desc\);/.test(renderBody),
  '候选项应渲染命令简介说明（.cmd-desc）');
assert(!/cmd-tag/.test(renderBody) && !/c\.cat/.test(renderBody) && !/c\.oe/.test(renderBody), '候选项仍不显示所属系统');
assert(/\.cmd-desc \{[\s\S]*?color: var\(--cmp-desc\);[\s\S]*?text-overflow: ellipsis;/.test(css), '简介列应有省略号样式');
assert(/--cmp-desc: #4b5563;/.test(css) && /--cmp-desc: #b9c1cc;/.test(css),
  '简介文字在浅 / 深主题及高不透明度下都应保持 4.5:1 以上对比度');
assert(!/\.cmd-tag\s*\{/.test(css) && !/\.cmd-tag\.oe/.test(css), '不应存在所属系统标签样式');
assert(/\.cmd-popup \{[\s\S]*?max-width: min\(480px, calc\(100% - 12px\)\);/.test(css), '候选栏宽度应容纳命令名与简介');

/* ---------- 4. 版本 ---------- */
assert.strictEqual(pkg.version, '2.13.1', 'package.json 版本应为 2.13.1');
assert(/<title>openshell 2\.13/.test(html), '页面标题应为 2.13');
assert(/title: 'openshell 2\.13\.1 - /.test(main) && /ipcMain\.handle\('app:version', \(\) => '2\.13\.1'\)/.test(main), '主进程标题与版本应为 2.13');
assert(/let ver = '2\.13\.1';/.test(js) && /openshell 2\.13\.1 · MIT · /.test(js), '渲染层版本应为 2.13');

console.log('ENHANCE_210_ALL_PASS — 侧栏窗口级收放、不透明度可见生效、候选栏显示命令简介回归通过');
