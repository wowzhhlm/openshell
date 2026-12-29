/* 专注模式回归：侧栏分界线按钮折叠 + 终端滚动条常驻 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('src/index.html');
const css = read('src/styles.css');
const js = read('src/renderer.js');

assert(/id="sidebar-handle"/.test(html), '侧栏与工作区之间应有分界线按钮');
assert(!/id="btn-toggle-sidebar"/.test(html), '不应新增顶部隐藏按钮');
assert(!/id="btn-sidebar-collapse"/.test(html), '不应在侧栏标题内新增收起按钮');
assert(!/data-action="toggle-sidebar"/.test(html), '不应新增隐藏侧栏菜单项');
assert(!/id="btn-scroll-bottom"/.test(html), '不应新增右下角下箭头按钮');

assert(/\.app\.sidebar-hidden \.sidebar \{ clip-path: inset\(0 0 0 100%\); pointer-events: none; \}/.test(css), '隐藏时侧栏应以右边缘为锚点向会话窗口收缩（保持占位，不挤压终端）');
assert(/\.sidebar-handle \{/.test(css), '分界线按钮应有样式');
assert(/\.app\.sidebar-hidden \.sidebar-handle span/.test(css), '隐藏后按钮仍可见并翻转方向');
assert(/overflow-y: scroll !important/.test(css), 'xterm 滚动条应强制常驻');
assert(/\.xterm-scrollable-element > \.scrollbar\.vertical/.test(css), '应强制 xterm 自绘滚动条常驻');
assert(/opacity: 1 !important/.test(css), '滚动条闲置时不能被淡出');
assert(/\.scrollbar\.vertical > \.slider/.test(css), '应定义可见的滚动滑块');
assert(/\.scrollbar\.vertical > \.xterm-scroll-arrow/.test(css), '滚动条上下箭头应常驻');
assert(/\.xterm-scroll-arrow\.up \{ top: 0; \}/.test(css), '上箭头应固定在顶部');
assert(/\.xterm-scroll-arrow\.down \{ bottom: 0; \}/.test(css), '下箭头应固定在底部');
assert(!/\.scroll-bottom \{/.test(css), '不应残留下箭头按钮样式');

assert(/function applySidebar\(\)/.test(js) && /function toggleSidebar\(\)/.test(js), '应实现会话栏折叠逻辑');
assert(/bind\('sidebar-handle', toggleSidebar\)/.test(js), '分界线按钮应绑定切换');
assert(/sidebarHidden/.test(js), '折叠状态应持久化到偏好设置');
assert(/sidebarHidden: !!prev\.sidebarHidden/.test(js) && /\.\.\.prev,/.test(js), '保存设置时应合并保留折叠状态');
assert(!/function scrollToLatest\(\)/.test(js), '不应残留旧的右下角按钮逻辑');
assert(/function addScrollArrows\(/.test(js) && /term\.scrollLines\(-1\)/.test(js), '应实现上箭头向上翻看历史');
assert(/sb\.appendChild\(make\('up'\)\)/.test(js) && /sb\.appendChild\(make\('down'\)\)/.test(js), '上下两个箭头都应加入滚动条');
// 向下按钮：到达最新内容后写入空行把当前屏幕内容上移，保证无论内容多少都能持续向下翻屏
assert(/b\.baseY - b\.viewportY/.test(js), '向下翻屏应先判断是否还有下方已有内容');
assert(/'\\r\\n'\.repeat\(/.test(js), '到达最新内容后应写入空行把屏幕内容上移一屏');
assert(/term\.rows/.test(js), '每次上移应为一屏（按当前终端行数）');
assert(/applySidebar\(\);/.test(js), '启动时应初始化侧栏状态');

console.log('FOCUS_UI_ALL_PASS');
