/* 本地终端修复回归：ConPTY 链路 + 真实中文输出/输入冒烟测试 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const main = read('src/main.js');
const preload = read('src/preload.js');
const renderer = read('src/renderer.js');
const pkg = JSON.parse(read('package.json'));

assert(/require\('node-pty'\)/.test(main), '主进程应加载 node-pty');
assert(/PTY\.spawn\(shell, \[\]/.test(main), '本地终端应使用 ConPTY 而非管道 spawn');
assert(/child\.onData\(\(data\) => send\('ssh:data', tabId, data\)\)/.test(main), 'ConPTY 输出应原样转发 UTF-8');
assert(/ipcMain\.on\('local:resize'/.test(main), '应提供 local:resize');
assert(/ipcMain\.on\('local:disconnect'/.test(main), '应提供 local:disconnect');
assert(/tab\.localPty\)\s*\{\s*try\s*\{\s*tab\.localPty\.kill\(\)/.test(main), '关闭标签应结束 ConPTY 子进程');
assert(/decodeTextBuffer\(b\)/.test(main) === false || !/child\.stdout\.on\('data'/.test(main), '不应再用管道 stdout 解码本地终端');

assert(/'local:resize'/.test(preload) && /'local:disconnect'/.test(preload), 'preload 应放行本地终端新通道');
assert(/localSpawn: \(tabId, session, size\)/.test(preload), 'localSpawn 应传递终端尺寸');
assert(/localDisconnect: \(tabId\) => send\('local:disconnect', tabId\)/.test(preload), 'preload 应暴露 localDisconnect');

assert(/else if \(tab\.type === 'local'\) api\.localResize\(tab\.id, cols, rows\)/.test(renderer), '窗口缩放应同步到 ConPTY');
assert(/api\.localDisconnect\(t\.id\)/.test(renderer), '关闭本地标签应断开 ConPTY');
assert(/api\.localSpawn\(tab\.id, session, \{ cols: term\.cols, rows: term\.rows \}\)/.test(renderer), '启动时应传入行列数');

assert(pkg.dependencies && pkg.dependencies['node-pty'], 'package.json 应声明 node-pty 依赖');
assert(pkg.build.asarUnpack && pkg.build.asarUnpack.some((x) => /node-pty/.test(x)), '打包时应解包 node-pty 原生模块');

async function smoke() {
  if (process.platform !== 'win32') return;
  // node-pty 的 ConPTY 助手进程在无控制台环境下会打印 AttachConsole failed，
  // 这是非致命的探测失败（5 秒后自动回退到 shell PID）。测试里静音该助手。
  const cp = require('child_process');
  const origFork = cp.fork;
  cp.fork = (m, a, o) => origFork(m, a, { ...(o || {}), silent: true });
  const pty = require('node-pty');
  const shell = process.env.ComSpec || 'cmd.exe';
  const child = pty.spawn(shell, [], {
    name: 'xterm-256color', cols: 80, rows: 24, cwd: root, env: { ...process.env }
  });
  let text = '';
  child.onData((d) => { text += d; });
  await new Promise((r) => setTimeout(r, 400));
  child.write('echo 中文测试_ABC\r');
  await new Promise((r) => setTimeout(r, 700));
  child.write('exit\r');
  await new Promise((r) => setTimeout(r, 400));
  try { child.kill(); } catch {}
  cp.fork = origFork;
  assert(text.includes('中文测试_ABC'), 'ConPTY 应正确回显并执行中文命令');
  assert(!text.includes('\uFFFD'), 'ConPTY 输出不应含 UTF-8 替换字符');
}

(async () => {
  await smoke();
  console.log('LOCAL_FIXES_ALL_PASS');
})().catch((e) => { console.error(e); process.exitCode = 1; });
