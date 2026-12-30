'use strict';
/* openshell 2.9 回归测试：
   1) 隐藏会话栏整栏收起、会话窗口占满并重新适配终端（修复原空白占位）
   2) 设置中不透明度滑块即时生效（修复设置后不生效）
   3) 视图菜单不透明度改为下拉选择百分比
   4) 补全候选栏跟随输入光标移动，且只显示匹配命令（无说明 / 无所属系统） */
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

/* ---------- 1. 隐藏会话栏：整栏收起，不留空白，终端重新适配 ---------- */
assert(/\.app\.sidebar-hidden \.sidebar \{ display: none; \}/.test(css),
  '隐藏会话栏应真正收起侧栏（display:none），让会话窗口向左扩展占满');
assert(!/\.app\.sidebar-hidden \.sidebar \{[^}]*clip-path/.test(css), '不应再用 clip-path 保留 212px 空白占位');
assert(!/transition: clip-path/.test(css), '不应残留侧栏 clip-path 过渡');
assert(/\.sidebar \{\s*width: 212px; flex: 0 0 212px;/.test(css), '展开时侧栏宽度保持 212px');
const sidebarBody = js.slice(js.indexOf('function applySidebar()'), js.indexOf('function toggleSidebar()'));
assert(/refitAllVisible\(\)/.test(sidebarBody), 'applySidebar 应调用 refitAllVisible 重新适配可见终端');
assert(/t\.fit\.fit\(\)/.test(sidebarBody), 'applySidebar 应在布局变化后对可见终端执行 fit');
assert(/positionCmdPopup\(t\)/.test(sidebarBody), '侧栏开合后若补全菜单打开应重新定位到光标');
assert(/\.app\.sidebar-hidden \.sidebar-handle span \{ transform: translate\(-50%, -50%\) rotate\(180deg\); \}/.test(css),
  '隐藏后分界线按钮仍留在最左侧并可点击恢复');

/* ---------- 2. 设置中不透明度：拖动即时生效并持久化 ---------- */
assert(/\$\('s-cmp-opacity'\)\.addEventListener\('input', \(e\) => \{\s*const v = setCmpOpacity\(e\.target\.value\);/.test(js),
  '设置滑块 input 事件应直接调用 setCmpOpacity（即时生效）');
assert(/\$\('s-cmp-opacity'\)\.addEventListener\('change', \(e\) => \{\s*const v = setCmpOpacity\(e\.target\.value\);/.test(js),
  '设置滑块 change 事件也应应用并提示');
assert(/function setCmpOpacity\(percent\) \{[\s\S]*?saveJSON\(PREFS_KEY, p\);[\s\S]*?applyCmpOpacity\(normalizeTheme\(p\.theme\), val\);[\s\S]*?\$\('s-cmp-opacity'\)\.value = val;/.test(js),
  'setCmpOpacity 应保存偏好、应用 --cmp-bg 并同步设置滑块与数值');
assert(/applyCmpOpacity\(theme, p\.cmpOpacity\);/.test(js), 'applyPrefs 启动 / 保存后仍按偏好应用不透明度');

/* ---------- 3. 视图菜单：不透明度为下拉选择，不再点击循环 ---------- */
assert(/<select id="mi-cmp-opacity" class="menu-select" aria-label="补全候选栏不透明度"><\/select>/.test(html),
  '视图菜单应使用 select 下拉选择不透明度');
assert(/<label for="mi-cmp-opacity">补全候选栏不透明度<\/label>/.test(html), '下拉应有对应标签');
assert(!/data-action="cmp-opacity"/.test(html), '不应保留点击切换的按钮');
assert(!/cycleCmpOpacity/.test(js) && !/'cmp-opacity':/.test(js), '应移除点击循环切换逻辑');
assert(/const CMP_OPACITY_OPTIONS = \[30, 40, 50, 60, 70, 78, 80, 90, 100\];/.test(js), '下拉应提供多档百分比');
assert(/function fillCmpOpacityOptions\(percent\) \{[\s\S]*?if \(!vals\.includes\(cur\)\) vals\.push\(cur\);[\s\S]*?sel\.value = String\(cur\);/.test(js),
  '下拉应回填当前百分比，并在设置为非预设值时补充自定义项');
assert(/sel\.addEventListener\('change', \(\) => \{\s*const v = setCmpOpacity\(sel\.value\);\s*status\('补全候选栏不透明度：' \+ v \+ '%'\);/.test(js),
  '下拉选择后应调用 setCmpOpacity 并给出状态提示');
assert(/\[\]\.forEach|for \(const ev of|'click', 'mousedown', 'pointerdown', 'keydown'/.test(js) &&
  /sel\.addEventListener\(ev, \(e\) => e\.stopPropagation\(\)\);/.test(js),
  '点击下拉不应触发文档点击导致菜单提前收起');
assert(/\.menu-row \{[\s\S]*?justify-content: space-between;[\s\S]*?\}/.test(css) && /\.menu-select \{[\s\S]*?border: 1px solid var\(--border-strong\);/.test(css),
  '视图菜单下拉应有对应样式');

/* ---------- 4. 补全候选栏：显示匹配命令 + 命令简介（仍不显示所属系统），跟随输入光标 ---------- */
const renderBody = js.slice(js.indexOf('function renderCmdPopup(tab)'), js.indexOf('/* Tab：接受当前选中的候选'));
assert(renderBody.length > 0, '应存在 renderCmdPopup');
assert(/row\.appendChild\(term\);/.test(renderBody), '候选项应追加命令文本');
assert(/cmd-desc/.test(renderBody) && /desc\.textContent = c\.desc;/.test(renderBody), '2.10 起候选项应恢复显示命令简介说明');
assert(!/cmd-tag/.test(renderBody) && !/c\.cat/.test(renderBody) && !/c\.oe/.test(renderBody), '候选项仍不显示所属系统');
assert(/\.cmd-desc\s*\{/.test(css) && !/\.cmd-tag\s*\{/.test(css) && !/\.cmd-tag\.oe/.test(css), '应有简介样式、无所属系统标签样式');
assert(/\.cmd-popup \{[\s\S]*?min-width: 0;[\s\S]*?max-width: min\(480px, calc\(100% - 12px\)\);/.test(css),
  '候选栏宽度随命令名与简介自适应');
assert(/positionCmdPopup\(tab\);\s*(?:\/\/[^\n]*\n\s*)?if \(typeof requestAnimationFrame === 'function'\)/.test(renderBody),
  '渲染后应定位到光标并在下一帧再校正一次');
const posBody = js.slice(js.indexOf('function positionCmdPopup(tab)'), js.indexOf('function renderCmdPopup(tab)'));
assert(/const caretX = sRect\.left - hostRect\.left \+ cx \* cellW;/.test(posBody), '水平位置应按当前光标列计算');
assert(/const caretTop = sRect\.top - hostRect\.top \+ cy \* cellH;/.test(posBody), '垂直位置应按当前光标行计算');
assert(/let left = caretX;/.test(posBody), '候补栏左缘应贴齐输入光标');
assert(/if \(left \+ pw > hostRect\.width - 8\) left = Math\.max\(6, caretX - pw\);/.test(posBody),
  '右侧空间不足时应翻转到光标左侧，避免脱离光标或被裁切');
assert(/let top = caretTop \+ cellH \+ 4;/.test(posBody) && /if \(top \+ ph > hostRect\.height - 4\) top = caretTop - ph - 4;/.test(posBody),
  '应贴在光标下方，底部空间不足时翻到光标上方');
assert(/term\.onCursorMove\(\(\) => \{[\s\S]*?if \(tab\.cmp && tab\.cmp\.active && tab\.cmpEl && !tab\.cmpEl\.classList\.contains\('hidden'\)\) positionCmdPopup\(tab\);/.test(js),
  '终端光标移动（输入回显）时应实时重新定位候补栏');

/* ---------- 5. 版本 ---------- */
assert(/^2\.\d+\.\d+$/.test(pkg.version), 'package.json 版本应为 2.x.y');
assert(/<title>openshell 2\.\d+/.test(html), '页面标题应为 2.x');
assert(/title: 'openshell 2\.\d+(?:\.\d+)? - /.test(main) && /ipcMain\.handle\('app:version', \(\) => '2\.\d+(?:\.\d+)?'\)/.test(main), '主进程标题与版本应为 2.x');
assert(/let ver = '2\.\d+(?:\.\d+)?';/.test(js) && /openshell 2\.\d+(?:\.\d+)? · MIT · /.test(js), '渲染层版本应为 2.x');

console.log('ENHANCE_29_ALL_PASS — 补全不透明度即时生效与下拉选择、补全跟随光标并显示命令简介回归通过');
