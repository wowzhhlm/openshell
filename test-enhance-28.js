'use strict';
/* openshell 2.8 回归测试：侧栏向会话窗口收缩（终端不重排）、拖动标签自由分栏、命令补全候选栏不透明度可调 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const html = read('src/index.html');
const css = read('src/styles.css');
const js = read('src/renderer.js');
const main = read('src/main.js');
const pkg = require('./package.json');

/* ---------- 1. 隐藏会话栏：会话栏向会话窗口收缩，会话窗口位置 / 宽度不变 ---------- */
assert(/\.sidebar \{[\s\S]*?width: 212px; flex: 0 0 212px;[\s\S]*?clip-path: inset\(0 0 0 0\);[\s\S]*?transition: clip-path \.18s ease;/.test(css),
  '侧栏应保持 212px 占位，并用 clip-path 过渡向会话窗口收缩');
assert(/\.app\.sidebar-hidden \.sidebar \{ clip-path: inset\(0 0 0 100%\); pointer-events: none; \}/.test(css),
  '隐藏态应以右边缘为锚点收缩（裁剪到右侧分界线），不改变布局宽度');
assert(!/\.app\.sidebar-hidden \.sidebar \{[^}]*display: none/.test(css),
  '隐藏侧栏不应再用 display:none 让会话窗口向左扩张');
assert(/\.app\.sidebar-hidden \.sidebar-handle span \{ transform: translate\(-50%, -50%\) rotate\(180deg\); \}/.test(css),
  '隐藏后分界线按钮仍留在原位置并翻转方向');
// applySidebar 不应重新 fit 终端（几何未变，不应触发重排）
const applySidebarBody = js.slice(js.indexOf('function applySidebar()'), js.indexOf('function toggleSidebar()'));
assert(applySidebarBody.length > 0 && !/fit\.fit\(\)/.test(applySidebarBody),
  '隐藏 / 显示侧栏时不应重新 fit 终端（会话窗口尺寸不变，内容不重排）');
assert(/if \(app\) app\.classList\.toggle\('sidebar-hidden', hidden\);/.test(applySidebarBody), 'applySidebar 仍切换 sidebar-hidden 类');

/* ---------- 2. 拖动会话标签自由分栏 ---------- */
assert(/tabEl\.draggable = true;/.test(js), '标签应可拖动');
assert(/tabEl\.addEventListener\('dragstart'/.test(js) && /e\.dataTransfer\.setData\('text\/plain', id\)/.test(js),
  'dragstart 应记录拖拽标签并写入 dataTransfer');
assert(/tabEl\.addEventListener\('dragover'/.test(js) && /tabEl\.addEventListener\('drop'/.test(js) && /mergeTabsToSplit\(from, id\);/.test(js),
  '拖到另一个标签上应触发并排分栏');
assert(/tabEl\.addEventListener\('dragend'/.test(js) && /function clearDropHints\(\)/.test(js), '拖拽结束应清理落点提示');
[
  'function clearDropHints()', 'function placePaneBeside(pane, refPane, side)',
  'function swapPaneTabs(p1, p2)', 'function placeTabOnPane(tabId, refPaneId, side)',
  'function mergeTabsToSplit(dragId, targetId)'
].forEach((fn) => assert(js.includes(fn), 'renderer.js 应实现: ' + fn));
assert(/function createPane\(pos\) \{/.test(js) && /pos\.before/.test(js) && /pos\.after/.test(js) && /host\.insertBefore\(el, ref\.el\)/.test(js),
  'createPane 应支持把新窗格插入到指定窗格左 / 右侧');
assert(/el\.addEventListener\('dragover'/.test(js) && /const zone = rel < 0\.28 \? 'left' : \(rel > 0\.72 \? 'right' : 'swap'\)/.test(js),
  '窗格应按鼠标位置判定左侧 / 中间 / 右侧落点');
assert(/el\.addEventListener\('drop'/.test(js) && /placeTabOnPane\(from, id, zone\);/.test(js), '窗格落下时应按落点分栏');
assert(/panes\.splice\(idx \+ \(pos\.after \? 1 : 0\), 0, pane\);/.test(js), '窗格顺序应按插入位置维护');
assert(/panes\.splice\(at, 0, pane\);/.test(js) && /host\.insertBefore\(pane\.el, refPane\.el\.nextSibling\)/.test(js),
  '已显示的标签拖到窗格边缘时应移动其窗格到对应侧');
assert(/if \(side === 'swap'\) \{[\s\S]*?swapPaneTabs\(srcPane, refPane\)/.test(js), '两个已显示窗格互拖到中间应交换会话');
assert(/panes\.length >= MAX_PANES/.test(js) && /替换了相邻窗格的会话/.test(js), '满 3 栏时拖动应替换相邻窗格并提示');
assert(/\.tab\.dragging \{ opacity: \.45; \}/.test(css) && /\.tab\.drop-target \{[^}]*var\(--accent-soft\)/.test(css),
  '拖拽标签与目标标签应有视觉反馈');
assert(/\.pane\.drop-left::before \{ left: 0; border-right: 2px solid var\(--accent\); \}/.test(css) &&
  /\.pane\.drop-right::before \{ right: 0; border-left: 2px solid var\(--accent\); \}/.test(css) &&
  /\.pane\.drop-swap::after \{ display: block; inset: 0; border: 2px solid var\(--accent\);/.test(css),
  '窗格左 / 右 / 中间落点应有提示样式');

/* ---------- 3. 命令补全候选栏不透明度可调（视图菜单 + 设置） ---------- */
assert(/<button data-action="cmp-opacity" id="mi-cmp-opacity">补全候选栏不透明度：78%（点击切换）<\/button>/.test(html),
  '视图菜单应提供补全候选栏不透明度切换');
assert(/<input id="s-cmp-opacity" type="range" min="30" max="100" step="1" value="78" \/>/.test(html) &&
  /id="s-cmp-opacity-val"/.test(html), '设置中应有补全候选栏不透明度滑块与数值显示');
assert(/const CMP_OPACITY_PRESETS = \[78, 90, 100, 60, 45, 30\];/.test(js), '视图菜单应循环切换多档不透明度');
assert(/function clampCmpOpacity\(v\) \{[\s\S]*?Math\.min\(100, Math\.max\(30, n\)\)/.test(js), '不透明度应限制在 30%–100%');
assert(/function cmpOpacityPercent\(p, theme\) \{[\s\S]*?normalizeTheme\(theme\) === 'dark' \? 80 : 78/.test(js),
  '未设置时应按主题使用默认不透明度（浅色 78% / 深色 80%）');
assert(/function applyCmpOpacity\(theme, pref\) \{[\s\S]*?document\.body\.style\.setProperty\('--cmp-bg', 'rgba\(' \+ rgb \+ ', ' \+ a \+ '\)'\);/.test(js),
  '不透明度应写入 --cmp-bg 变量（rgba）');
assert(/function setCmpOpacity\(percent\) \{[\s\S]*?p\.cmpOpacity = val;[\s\S]*?saveJSON\(PREFS_KEY, p\);/.test(js), '不透明度应持久化到偏好设置');
assert(/'cmp-opacity': \(\) => cycleCmpOpacity\(\),/.test(js), '视图菜单动作应调用 cycleCmpOpacity');
assert(/applyCmpOpacity\(theme, p\.cmpOpacity\);/.test(js), 'applyPrefs 应按主题应用不透明度');
assert(/const cmpPct = cmpOpacityPercent\(p, p\.theme\);[\s\S]*?\$\('s-cmp-opacity'\)\.value = cmpPct;/.test(js), '打开设置时应回填当前不透明度');
assert(/cmpOpacity: \$\('s-cmp-opacity'\) \? clampCmpOpacity\(\$\('s-cmp-opacity'\)\.value\) : prev\.cmpOpacity,/.test(js),
  '保存设置时应写入补全栏不透明度（以现有偏好为基底合并）');
assert(/\$\('s-cmp-opacity'\)\.addEventListener\('input'/.test(js), '拖动滑块时应实时更新百分比显示');
assert(/--cmp-bg: rgba\(255, 255, 255, \.\d+\);/.test(css) && /--cmp-bg: rgba\(28, 31, 36, \.\d+\);/.test(css),
  'CSS 仍提供浅色 / 深色默认半透明值（未设置时生效）');
assert(/\.cmd-popup \{[\s\S]*?background: var\(--cmp-bg\);[\s\S]*?backdrop-filter: blur\(8px\) saturate\(140%\);/.test(css),
  '补全浮层继续使用半透明变量与背景模糊');

/* ---------- 4. 版本 ---------- */
assert.strictEqual(pkg.version, '2.8.0', 'package.json 版本应为 2.8.0');
assert(/<title>openshell 2\.8/.test(html), '页面标题应为 2.8');
assert(/title: 'openshell 2\.8 - /.test(main) && /ipcMain\.handle\('app:version', \(\) => '2\.8'\)/.test(main), '主进程标题与版本应为 2.8');
assert(/let ver = '2\.8';/.test(js) && /openshell 2\.8 · MIT · /.test(js), '渲染层版本应为 2.8');

console.log('ENHANCE_28_ALL_PASS — 侧栏向会话窗口收缩、拖动标签自由分栏、补全候选栏不透明度可调回归通过');
