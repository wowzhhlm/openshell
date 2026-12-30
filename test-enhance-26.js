'use strict';
/* openshell 2.6 回归测试：命令自动补全（Linux / openEuler 词典、前缀匹配、渲染层挂点、样式与设置项） */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const dict = require('./src/command-dict');
const pkg = require('./package.json');

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ---------- 1. 词典完整性 ---------- */
assert(dict.COMMANDS.length >= 280, '词典应覆盖 Linux 与 openEuler 常用命令（当前 ' + dict.COMMANDS.length + '）');
const seen = new Set();
for (const c of dict.COMMANDS) {
  assert(c.cmd && /^[a-z0-9][a-z0-9_.+-]*$/.test(c.cmd), '命令名应为小写合法形式: ' + c.cmd);
  assert(c.desc && c.desc.length >= 2, c.cmd + ' 应有中文说明');
  assert(c.cat && c.cat.length >= 2, c.cmd + ' 应有分类');
  assert(!seen.has(c.cmd), '命令不应重复: ' + c.cmd);
  seen.add(c.cmd);
}
['ls', 'cd', 'grep', 'awk', 'sed', 'tar', 'find', 'chmod', 'systemctl', 'journalctl',
  'dnf', 'yum', 'rpm', 'firewall-cmd', 'nmcli', 'ip', 'ss', 'isulad', 'dmesg', 'tcpdump']
  .forEach((name) => assert(seen.has(name), '词典应包含常用命令: ' + name));
assert(dict.COMMANDS.filter((c) => c.oe).length >= 15, '应标注至少 15 条 openEuler 常用命令');

/* ---------- 2. 前缀匹配 ---------- */
const empty = dict.matchCommands('');
assert.deepStrictEqual(empty, { items: [], total: 0 });

const sys = dict.matchCommands('sys');
assert.strictEqual(sys.total, 4, 'sys 应命中 4 条（sysctl/systemctl/systemd-analyze/systemd-run）');
assert.deepStrictEqual(sys.items.map((c) => c.cmd).sort(), ['sysctl', 'systemctl', 'systemd-analyze', 'systemd-run']);

const ip = dict.matchCommands('ip');
assert.strictEqual(ip.items[0].cmd, 'ip', '完全匹配应排在最前');
assert.strictEqual(ip.total, 3, 'ip 应另含 ip6tables/iptables');
assert(ip.items.every((c) => c.cmd.startsWith('ip')), '所有候选应为前缀匹配');

const sy = dict.matchCommands('sy');
assert.strictEqual(sy.total, 5, 'sy 应命中 5 条（sync/sysctl/systemctl/systemd-analyze/systemd-run）');
assert.strictEqual(sy.items[0].cmd, 'sync');

const upper = dict.matchCommands('SY');
assert.deepStrictEqual(upper.items.map((c) => c.cmd), sy.items.map((c) => c.cmd), '匹配应忽略大小写');

const s = dict.matchCommands('s', 5);
assert.strictEqual(s.items.length, 5, 'limit 应限制返回条数');
assert(s.total > 5, 'total 应返回全部命中数量');
assert(s.items.every((c) => c.cmd.startsWith('s')));

const fire = dict.matchCommands('fire');
assert.strictEqual(fire.items.length, 1);
assert.strictEqual(fire.items[0].cmd, 'firewall-cmd');
assert.strictEqual(fire.items[0].oe, true, 'firewall-cmd 应标注 openEuler');
assert.strictEqual(dict.matchCommands('zzzzzz').items.length, 0, '无匹配时返回空');
assert.strictEqual(dict.findCommand('DNf').cmd, 'dnf', 'findCommand 应忽略大小写');
assert.strictEqual(dict.findCommand('not-exist'), null);

/* ---------- 3. 渲染层挂点 ---------- */
const renderer = read('src/renderer.js');
[
  'const CMD_DICT = window.CommandDict || null;',
  'function trackTerminalInput(tab, data)',
  'function updateCompletion(tab)',
  'function renderCmdPopup(tab)',
  'function positionCmdPopup(tab)',
  'function acceptCompletion(tab)',
  'function stepCompletion(tab, delta)',
  'function cancelCompletion(tab)',
  'function setAutocomplete(on, silent)',
  'term.attachCustomKeyEventHandler((e) => {'
].forEach((needle) => assert(renderer.includes(needle), 'renderer.js 应包含: ' + needle));

// 键盘：仅菜单激活且无修饰键时接管 Tab / ↑ / ↓ / Esc
assert(/e\.key === 'Tab'\)\s*\{\s*e\.preventDefault\(\);\s*acceptCompletion\(tab\);\s*return false;/.test(renderer), 'Tab 应接受补全');
assert(/e\.key === 'ArrowUp'\)\s*\{\s*e\.preventDefault\(\);\s*stepCompletion\(tab, -1\);/.test(renderer), '↑ 应向上选择');
assert(/e\.key === 'ArrowDown'\)\s*\{\s*e\.preventDefault\(\);\s*stepCompletion\(tab, 1\);/.test(renderer), '↓ 应向下选择');
assert(/e\.key === 'Escape'\)\s*\{\s*e\.preventDefault\(\);\s*cancelCompletion\(tab\);/.test(renderer), 'Esc 应取消补全');
assert(/if \(e\.ctrlKey \|\| e\.altKey \|\| e\.metaKey \|\| e\.shiftKey\) return true;/.test(renderer), '修饰键组合不应被补全拦截');

// 输入回放：writeToTab 统一接入；多行输入重置；退格与 Ctrl+C 处理
assert(/trackTerminalInput\(tab, data\);/.test(renderer), 'writeToTab 应回放输入以跟踪命令行');
assert(/if \(\/\[\\r\\n\]\/\.test\(s\)\)/.test(renderer), '多行输入（含回车）应重置命令行跟踪');
assert(/s === '\\r' \|\| s === '\\n' \|\| s === '\\r\\n'\)\s*\{\s*resetCompletion\(tab\);/.test(renderer), '单独回车应重置补全状态（不抑制下一行）');
assert(/s === '\\x1b\[I' \|\| s === '\\x1b\[O'/.test(renderer), '焦点上报序列应被忽略，不抑制补全');
assert(/s === '\\x7f' \|\| s === '\\b'/.test(renderer), '应处理退格键');
assert(/s === '\\x03' \|\| s === '\\x15' \|\| s === '\\x0c'/.test(renderer), 'Ctrl+C/U/L 应重置补全状态');

// 候选替换：退格擦除当前行 + 写入候选
assert(/sendRawToTab\(tab, '\\x7f'\.repeat\(cur\.length\) \+ c\.cmd \+ ' '\);/.test(renderer), 'Tab 应擦除已输入内容并补全命令加空格');
assert(/sendRawToTab\(tab, '\\x7f'\.repeat\(cur\.length\) \+ c\.cmd\);/.test(renderer), '↑↓ 应以候选实时替换命令行');
assert(/cur !== base && cur\.length/.test(renderer) || /cur && cur !== base/.test(renderer), 'Esc 应还原最初前缀');

// 菜单生命周期：仅当前标签显示，关闭标签清理节点，切标签隐藏
assert(/t\.cmpEl\.remove\(\)/.test(renderer), '关闭标签应移除补全菜单节点');
assert(/hideCmdPopup\(t\)/.test(renderer), '切换标签应隐藏其它标签的补全菜单');
assert(/tab\.id !== activeTabId/.test(renderer), '补全菜单仅在当前活动标签显示');
assert(/renderCmdPopup\(cur\)/.test(renderer), '切回标签应恢复显示补全菜单');
assert(/autocomplete: \$?\('s-autocomplete'\)/.test(renderer) || /autocomplete: \$\('s-autocomplete'\)/.test(renderer), '设置保存应持久化补全开关');
assert(/p\.autocomplete !== false/.test(renderer), '补全默认开启');
assert(/'autocomplete-toggle': \(\) => setAutocomplete\(getPrefs\(\)\.autocomplete === false\)/.test(renderer), '菜单应提供补全开关');

/* ---------- 4. 页面入口、设置项与样式 ---------- */
const html = read('src/index.html');
assert(html.indexOf('src="command-dict.js"') > 0 && html.indexOf('src="command-dict.js"') < html.indexOf('src="renderer.js"'),
  'command-dict.js 应在 renderer.js 之前加载');
assert(html.includes('id="s-autocomplete"'), '设置中应有补全开关');
assert(html.includes('id="btn-autocomplete"'), '状态栏应有补全开关按钮');
assert(html.includes('data-action="autocomplete-toggle"'), '工具菜单应有补全开关');
assert(/openshell 2\.\d/.test(html), '页面标题应为 openshell 2.x');

const css = read('src/styles.css');
assert(css.includes('.cmd-popup'), '样式应包含候选菜单');
assert(css.includes('.cmd-item.selected'), '样式应包含选中项高亮');
assert(css.includes('.cmd-term'), '样式应包含候选命令文本');
assert(/\.cmd-desc\s*\{/.test(css) && /row\.appendChild\(term\);[\s\S]*?cmd-desc/.test(renderer),
  '2.10 起候选栏恢复显示命令简介说明');
assert(!/\.cmd-tag\s*\{/.test(css) && !/\.cmd-tag\.oe/.test(css), '候选栏不再显示所属系统标签');

const main = read('src/main.js');
assert(/ipcMain\.handle\('app:version', \(\) => '2\.\d+(?:\.\d+)?'\)/.test(main), 'app:version 应为 2.x');
assert(/v2\.\d/.test(read('README.md')), 'README 应包含最新迭代说明');

assert(/^2\.\d+\.\d+$/.test(pkg.version), 'package.json 版本应为 2.x.y');

console.log('ENHANCE_26_ALL_PASS: commands=' + dict.COMMANDS.length);
