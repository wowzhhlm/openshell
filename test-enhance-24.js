/* openshell 2.4 回归：查找栏 / 关键字高亮集 / 快速命令栏 / 同步输入 / SFTP 续传与过滤 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const tools = require('./src/terminal-tools.js');
const html = read('src/index.html');
const css = read('src/styles.css');
const js = read('src/renderer.js');
const main = read('src/main.js');
const pkg = JSON.parse(read('package.json'));

/* ---------- 纯逻辑：查找匹配 ---------- */
{
  const lines = ['error: disk full', 'All good', 'ERROR again error', ''];
  const ci = tools.findMatches(lines, 'error', {});
  assert.strictEqual(ci.length, 3, '大小写不敏感应命中 3 处');
  assert.deepStrictEqual(ci[0], { row: 0, col: 0, len: 5 });
  assert.deepStrictEqual(ci[1], { row: 2, col: 0, len: 5 }, '第三行第一个匹配');
  assert.deepStrictEqual(ci[2], { row: 2, col: 12, len: 5 }, '同一行多个匹配都要返回');
  const cs = tools.findMatches(lines, 'ERROR', { caseSensitive: true });
  assert.strictEqual(cs.length, 1, '区分大小写只命中大写');
  assert.deepStrictEqual(tools.findMatches(lines, 'error', { caseSensitive: true })[0], { row: 0, col: 0, len: 5 });
  assert.deepStrictEqual(tools.findMatches(lines, ''), [], '空查询返回空');
  assert.deepStrictEqual(tools.findMatches(lines, '不存在'), [], '无匹配返回空');
  const rx = tools.findMatches(['a1 b22 c333'], '\\d+', { regex: true });
  assert.deepStrictEqual(rx.map((m) => m.len), [1, 2, 3], '正则模式返回各匹配长度');
  assert.deepStrictEqual(tools.findMatches(['x'], '(' , { regex: true }), [], '非法正则应安全返回空');
  // 中文与限流
  const zh = tools.findMatches(['失败：连接超时', '连接成功'], '连接');
  assert.deepStrictEqual(zh, [{ row: 0, col: 3, len: 2 }, { row: 1, col: 0, len: 2 }]);
  const many = Array.from({ length: 200 }, () => 'aaaa');
  assert.strictEqual(tools.findMatches(many, 'a', { maxMatches: 50 }).length, 50, '应遵守匹配上限');
}

/* ---------- 纯逻辑：关键字高亮解析 ---------- */
{
  const rules = tools.parseHighlights('ERROR=#ef4444\nWARNING\nFailed, #f59e0b\n// 注释\n\n error=#38bdf8\nOK=zzz');
  assert.strictEqual(rules.length, 4, '应解析 4 条有效规则（大小写无关去重 + 忽略注释空行）');
  assert.deepStrictEqual(rules[0], { text: 'ERROR', color: '#ef4444' });
  assert.strictEqual(rules[1].color, tools.HIGHLIGHT_PALETTE[1], '缺省颜色按调色板回退');
  assert.deepStrictEqual(rules[2], { text: 'Failed', color: '#f59e0b' });
  assert.deepStrictEqual(rules[3], { text: 'OK=zzz', color: tools.HIGHLIGHT_PALETTE[3] }, '非法颜色回退调色板');
  assert.strictEqual(tools.normalizeHex('#ABC', 0), '#aabbcc', '3 位十六进制应展开');
  assert.strictEqual(tools.normalizeHex('38bdf8', 0), '#38bdf8', '可省略 #');
  // xterm 装饰仅支持 #RRGGBB
  rules.forEach((r) => assert(/^#[0-9a-f]{6}$/.test(r.color), '颜色必须为 #RRGGBB'));
  assert.deepStrictEqual(tools.parseHighlights(''), []);
  assert.deepStrictEqual(tools.parseHighlights('ERROR=rgba(1,2,3)'), [{ text: 'ERROR=rgba(1,2,3)', color: tools.HIGHLIGHT_PALETTE[0] }],
    '非颜色后缀保留为完整关键字');
}

/* ---------- 纯逻辑：快速命令解析 ---------- */
{
  const cmds = tools.parseQuickCommands('磁盘使用 = df -h\nfree -m\n# 注释\n空行忽略=\n查看磁盘=df -h\n磁盘使用=echo dup');
  assert.strictEqual(cmds.length, 3, '应忽略注释/空命令并按名称去重');
  assert.deepStrictEqual(cmds[0], { label: '磁盘使用', text: 'df -h' });
  assert.deepStrictEqual(cmds[1], { label: 'free -m', text: 'free -m' }, '无等号时自动生成名称');
  assert.deepStrictEqual(cmds[2], { label: '查看磁盘', text: 'df -h' }, '命令含等号只按第一个等号分割');
  assert.strictEqual(tools.parseQuickCommands(tools.DEFAULT_QUICK_COMMANDS).length >= 5, true, '默认快速命令应可用');
}

/* ---------- 界面结构断言 ---------- */
{
  assert(/<title>openshell 2\.\d/.test(html), '标题应为 openshell 2.x');
  assert(/id="find-bar"/.test(html) && /id="find-input"/.test(html) && /id="find-next"/.test(html) && /id="find-prev"/.test(html), '应有查找栏与上下跳转按钮');
  assert(/data-action="find"/.test(html), '编辑菜单应有查找入口');
  assert(/id="quickcmd-bar"/.test(html) && /id="quickcmd-list"/.test(html) && /id="quickcmd-modal"/.test(html), '应有快速命令栏与管理模态');
  assert(/id="btn-sync-input"/.test(html), '状态栏应有同步输入开关');
  assert(/id="s-highlights"/.test(html), '设置应有高亮集文本域');
  assert(/id="sftp-filter"/.test(html), 'SFTP 面板应有名称过滤框');
  assert(/<script src="terminal-tools\.js"><\/script>/.test(html), '应加载 terminal-tools.js');
  assert(/\.find-bar\s*\{[^}]*position:\s*absolute/.test(css), '查找栏应悬浮于终端之上，不改变几何');
  assert(/\.status-toggle\.on/.test(css) && /\.quickcmd-bar/.test(css), '新增控件应有样式');
  assert(/id="s-highlights"[\s\S]*?<\/textarea>/.test(html), '高亮集输入应为 textarea');
}

/* ---------- 渲染层接线断言 ---------- */
{
  assert(/const TTools = window\.TerminalTools/.test(js), '渲染层应引用 TerminalTools');
  // 输入统一走 writeToTab，且三处终端 onData 均已替换
  assert(!/term\.onData\(\(data\) => \{\s*api\.sshWrite\(tab\.id, data\);/.test(js), 'SSH 输入不应再直接调用 sshWrite');
  assert(!/term\.onData\(\(data\) => \{\s*api\.localWrite\(tab\.id, data\);/.test(js), '本地终端输入不应再直接调用 localWrite');
  assert(/tab\.onDataDisposable = tab\.term\.onData\(\(data\) => \{\s*writeToTab\(tab, data\);/.test(js), '串口输入应走 writeToTab');
  assert(/function writeToTab\(/.test(js) && /getPrefs\(\)\.syncInput/.test(js), '同步输入应根据偏好广播');
  assert(/if \(tab\.id !== activeTabId\) return;/.test(js), '仅广播当前活动标签的输入，避免多标签互相回环');
  assert(/t\.connState !== 'connected'/.test(js), '只广播到已连接终端');
  // 查找
  assert(/function runFind\(/.test(js) && /TTools\.findMatches\(bufferLines\(tab\.term\)/.test(js), '查找应扫描终端缓冲区');
  assert(/registerDecoration\(\{[\s\S]{0,160}backgroundColor: '#facc15'/.test(js), '匹配项应通过装饰高亮');
  assert(/term\.select\(m\.col, m\.row, m\.len\)/.test(js) && /term\.scrollToLine\(/.test(js), '当前匹配应被选中并滚动到可见位置');
  assert(/function disposeDecos\(/.test(js), '装饰应有释放逻辑');
  assert(/Ctrl\+F/.test(js) && /\.closest\('\.modal'\)/.test(js), 'Ctrl+F 应仅在非模态输入时拦截');
  assert(/function resetFind\(/.test(js), '切换标签时应重置查找');
  // 高亮
  assert(/function applyHighlights\(/.test(js) && /term\.onWriteParsed\(/.test(js), '输出后应刷新高亮');
  assert(/allowProposedApi: true/.test(js), 'xterm 装饰 API 需要开启 allowProposedApi');
  assert(/term\.onScroll\(/.test(js), '滚动后应刷新可见区高亮');
  assert(/if \(!isTabVisible\(tab\)\) return;\s*\/\/ 只为当前可见的终端着色/.test(js), '高亮作用于所有可见终端（分屏时各窗格同时着色）');
  assert(/highlightsText: \$\('s-highlights'\)/.test(js) && /\.\.\.prev/.test(js), '保存设置时应合并保留其它偏好');
  // 快速命令
  assert(/function sendQuickCommand\(/.test(js) && /writeToTab\(tab, text \+ '\\r'\)/.test(js), '快速命令应发送命令并回车');
  // SFTP
  assert(/function applySftpFilter\(/.test(js) && /row\.dataset\.name/.test(js), 'SFTP 列表应支持名称过滤');
  assert(/'sftp-filter'\)\.addEventListener\('input', applySftpFilter\)/.test(js), '过滤框输入应即时过滤');
  // 主进程续传
  assert(/createReadStream\(remotePath, \{ start: offset \}\)/.test(main), '续传应从本地大小处读取远端');
  assert(/createWriteStream\(localPath, \{ flags \}\)/.test(main) && /localSize < remoteSize/.test(main), '续传应追加写入');
  assert(/localSize === remoteSize\) return \{ ok: true, bytes: 0, resumed: false, skipped: true \}/.test(main), '完整文件应跳过重复下载');
  assert(/resumed: offset > 0/.test(main), '应返回续传标记');
  // 版本
  assert(/^2\.\d+\.\d+$/.test(pkg.version), 'package 版本应为 2.x.y');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.\d+(?:\.\d+)?'\)/.test(main), '主进程版本应为 2.x');
  assert(/openshell 2\.\d+(?:\.\d+)? - 多协议终端/.test(main), '窗口标题应为 2.x');
  assert(!/openshell 2\.3/.test(html), '界面不应残留 2.3 版本号');
}

console.log('ENHANCE_24_ALL_PASS');
