/* test-ui-fixes.js — 2.3 界面问题的回归检查（零 Electron 依赖）
   1) 连接失败后“标签页右键重新连接”必须真实可用；
   2) 终端槽位留白不能用 padding，否则 FitAddon 多算一行压到状态栏边框。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const r = fs.readFileSync(path.join(__dirname, 'src/renderer.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'src/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'src/index.html'), 'utf8');
const passed = [];
function ok(name, fn) { fn(); passed.push(name); console.log('PASS: ' + name); }

ok('#1 标签页绑定 contextmenu，并复用终端右键菜单', () => {
  const create = r.slice(r.indexOf('function createTab('), r.indexOf('function activateTab('));
  assert(/tabEl\.addEventListener\('contextmenu'/.test(create), 'createTab 内应有标签右键监听');
  assert(/menu\.dataset\.tabId = id/.test(create), '应把当前标签 id 写入菜单');
  assert(/showTermMenu\(e\.clientX, e\.clientY\)/.test(create), '应弹出与终端一致的右键菜单');
});

ok('#1 文档级 contextmenu 不误关标签页右键菜单', () => {
  const cond = /if \(!e\.target\.closest\('#term-context-menu'\) && !e\.target\.closest\('\.xterm'\) && !e\.target\.closest\('\.tab'\)\)/;
  assert(cond.test(r), '隐藏条件必须排除 .tab');
});

ok('#1 重连不再误用 SSH 通道处理 FTP / 本机协议', () => {
  const fn = r.slice(r.indexOf('async function reconnectTab('), r.indexOf('function showRdpLaunchInfo('));
  assert(/\['local', 'serial', 'rdp'\]\.includes\(protocol\)/.test(fn), '本机协议应有明确分支');
  assert(/protocol === 'ftp'/.test(fn), 'FTP 应走独立 ftp 通道');
  assert(/api\.ftpConnect\(tab\.id/.test(fn), 'FTP 重连应调用 ftpConnect');
  assert(/await connectIntoTab\(tab, prepared, protocol\)/.test(fn), 'SSH 类协议保留原标签重连');
});

ok('#1 无关联会话时不再直接关闭标签', () => {
  const handler = r.slice(r.indexOf("action === 'reconnect'"), r.indexOf("action === 'connect'") + 40);
  assert(!/closeTab\(tab\.id\)/.test(handler), '重连失败不应关闭标签');
  assert(/status\('该标签没有关联会话/.test(handler), '应给出状态提示');
});

ok('#1 设置与失败提示说明标签页也可右键重连', () => {
  assert(/终端区域或标签页上?右键/.test(html), '设置页说明应包含标签页右键');
  assert((r.match(/终端区域或标签页右键选择“重新连接”/g) || []).length >= 2, '连接失败提示应同步更新');
});

ok('#2 终端槽位用 inset 留白而非 padding，FitAddon 不再多算一行', () => {
  const block = css.slice(css.indexOf('.terminal-slot {'), css.indexOf('.terminal-slot.active'));
  assert(/inset: 8px/.test(block), '槽位应使用 inset:8px');
  assert(!/padding:\s*8px/.test(block), '槽位不应使用 padding');
});

console.log(`\n共 ${passed.length} 项通过`);
console.log('UI_FIXES_ALL_PASS — 标签右键重连与终端底部留白修复已回归');
