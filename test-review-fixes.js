/* test-review-fixes.js — 上线前 Code Review 七项修复的回归测试（零 Electron 依赖）
   覆盖：#1 华为模板变量作用域 / #3 配置注入净化 / #4 writeJson 同步原子写 /
         #7 INI 导出控制字符净化。 #2/#5/#6 为 UI 层改动，由 CDP 实跑覆盖。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');

const passed = [];
function ok(name, fn) {
  fn();
  passed.push(name);
  console.log('PASS: ' + name);
}

/* ============ 加载命令模板（与浏览器一致的全局脚本环境） ============ */
const T = path.join(__dirname, 'src/topology/js/templates/');
const J = path.join(__dirname, 'src/topology/js/');
const store = {};
const ctx = vm.createContext({
  console,
  window: { __savedCustomVlans: null },
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  }
});
vm.runInContext(fs.readFileSync(T + 'registry.js', 'utf8'), ctx, { filename: 'registry.js' });
vm.runInContext(fs.readFileSync(J + 'engine.js', 'utf8'), ctx, { filename: 'engine.js' });
vm.runInContext('globalThis.__tpl = CmdTpl;', ctx);
const CmdTpl = ctx.__tpl;

const base = {
  id: 'sw1', name: 'SW1', type: 'core_switch', switchLayer: 'l3',
  ip: '192.168.1.1', mask: '255.255.255.0', gateway: '192.168.1.254',
  vlan: '10', customVlans: [], derivedVlans: ['1', '10'],
  allTopologyVlans: ['1', '10'], vlansOnDevice: ['1', '10'],
  uplinks: [], downlinks: [], endpoints: [], features: {}
};

/* ---------------- #1 华为模板变量作用域 ---------------- */
ok('#1 华为模板：直连终端未设 VLAN 不再抛 ReferenceError', () => {
  const cfg = { ...base, endpoints: [{ localPort: '1', peerName: 'PC1', peerType: 'pc', peerVlan: '' }] };
  const out = CmdTpl.generate('huawei', 'switch', cfg);
  assert(!/模板执行异常|customVlans is not defined/.test(out), '不应输出模板异常注释');
  assert(out.startsWith('system-view'), '应正常输出配置，首行为 system-view');
  assert(/port default vlan/.test(out), '接入端口 VLAN 配置应存在');
});

ok('#1 华为模板：customVlans 从 cfg 正确取用', () => {
  const cfg = { ...base, customVlans: [{ id: '20', name: 'Office', ip: '192.168.20.1', mask: '255.255.255.0' }],
    endpoints: [{ localPort: '2', peerName: 'PC2', peerType: 'pc', peerVlan: '' }] };
  const out = CmdTpl.generate('huawei', 'switch', cfg);
  assert(out.includes('interface Vlanif 20'), '应使用自定义 VLAN 20');
  assert(out.includes('ip address 192.168.20.1'), '应使用自定义 VLAN 的 IP');
});

/* ---------------- #3 交换机配置注入净化 ---------------- */
ok('#3 配置注入：设备名含换行不再生成独立设备命令', () => {
  const evil = 'SW1\n aaa local-user hacker password irreversible-cipher P@ss\n aaa local-user hacker privilege level 15';
  const out = CmdTpl.generate('huawei', 'switch', { ...base, name: evil });
  const asCommand = out.split('\n').some((l) => /^\s*aaa\s+local-user\s+hacker/.test(l));
  assert(!asCommand, '注入内容不得作为独立命令行');
  assert(out.split('\n')[1] === 'sysname SW1 aaa local-user hacker password irreversible-cipher P@ss aaa local-user hacker privilege level 15',
    '换行应被折叠进 sysname 同一行');
});

ok('#3 配置注入：peerName / VLAN 名 / desc 均被净化', () => {
  const inj = 'R1\nundo vlan batch 1 to 4094';
  const cfg = { ...base,
    uplinks: [{ localPort: '24', peerName: inj }],
    customVlans: [{ id: '30', name: 'X\nsysname pwned', ip: '192.168.30.1', mask: '255.255.255.0' }] };
  const out = CmdTpl.generate('huawei', 'switch', cfg);
  const lines = out.split('\n');
  assert(!lines.some((l) => /^sysname pwned/.test(l.trim())), 'VLAN 名注入不得生成独立 sysname');
  assert(!lines.some((l) => /^undo vlan batch/.test(l.trim())), 'peerName 注入不得生成独立命令');
});

ok('#3 全厂商模板：批量生成标题的换行也被净化', () => {
  const cfg = { ...base, name: 'SW1\nsave' };
  ['huawei', 'cisco', 'h3c', 'ruijie', 'tplink'].forEach((v) => {
    const out = CmdTpl.generate(v, 'switch', cfg);
    assert(!out.split('\n').some((l) => l.trim() === 'save'), v + ' 不应生成独立 save 行');
  });
});

/* ---------------- #7 会话导出 INI 注入 ---------------- */
const F = require('./src/session-format');
ok('#7 toXshell：host/user/keyfile 的控制字符被清除', () => {
  const evil = '1.2.3.4\r\n[SSH]\r\nUserKeyFile=/tmp/attacker.key';
  const r = F.toXshell({ name: 't', host: evil, user: 'root', protocol: 'ssh', auth: 'password', keyfile: evil });
  const lines = r.content.split('\r\n');
  assert.strictEqual(lines.filter((l) => /^\[SSH\]/.test(l)).length, 1, '只能有一个 [SSH] section');
  assert(lines.every((l) => !/^UserKeyFile=\/tmp\/attacker/.test(l)), '注入的私钥行不得出现在独立行');
  assert(/^Host=1\.2\.3\.4 \[SSH\]/.test(lines[2]), '换行折叠进同一行');
});

ok('#7 toSecureCrt：字段注入不产生新 section', () => {
  const evil = 'h\r\n[S:evil]\r\nS:"Hostname"=attacker';
  const r = F.toSecureCrt({ name: 't', host: evil, user: 'u', protocol: 'ssh', keyfile: '/tmp/k', auth: 'privatekey' });
  const sectionLines = r.content.split('\r\n').filter((l) => /^\[S:/.test(l));
  assert.strictEqual(sectionLines.length, 1, '只能有一个行首 session section，实际: ' + JSON.stringify(sectionLines));
  assert(!/^S:"Hostname"=attacker/m.test(r.content), '注入的 Hostname 不得独占行');
});

/* ---------------- #4 writeJson 同步原子写 + 并发安全 ---------------- */
// 从真实 main.js 抽取 writeJson 函数源码（它仅依赖 fs/path），以测试真实实现
const mainSrc = fs.readFileSync(path.join(__dirname, 'src/main.js'), 'utf8');
const m = mainSrc.match(/function writeJson\(file, value\) \{[\s\S]*?\n\}/);
assert(m, '应从 main.js 提取到 writeJson 定义');
const sandbox = { fs, path, process };
vm.createContext(sandbox);
vm.runInContext(m[0] + '\nglobalThis.__writeJson = writeJson;', sandbox);
const writeJson = sandbox.__writeJson;

ok('#4 writeJson：写失败返回 false 而非静默吞掉', () => {
  const badFile = path.join(os.tmpdir(), 'os-nonexistent-dir-' + process.pid, 'x.json');
  assert.strictEqual(writeJson(badFile, { a: 1 }), true, '应自动创建目录并成功');
  // 目标为目录时 rename 必失败
  const dirAsFile = path.join(os.tmpdir(), 'os-wj-dir-' + process.pid);
  fs.mkdirSync(dirAsFile, { recursive: true });
  assert.strictEqual(writeJson(dirAsFile, { a: 1 }), false, '写目标为目录应返回 false');
  try { fs.rmSync(dirAsFile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(path.dirname(badFile), { recursive: true, force: true }); } catch {}
});

ok('#4 writeJson：并发读-改-写不再互相覆盖（同步写语义）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osv-wj-'));
  const f = path.join(tmp, 'creds.json');
  writeJson(f, {});
  const load = () => JSON.parse(fs.readFileSync(f, 'utf8'));
  // 模拟两个 IPC handler：同步读 → 改 → 同步写；单线程下不会交错
  const a = load(); a['session-A'] = { password: 'ENC_A' }; writeJson(f, a);
  const b = load(); b['session-B'] = { password: 'ENC_B' }; writeJson(f, b);
  const final = load();
  assert(final['session-A'] && final['session-B'], '两个会话的凭据都应保留');
  // 原子性：不应残留 .tmp 文件
  assert.strictEqual(fs.readdirSync(tmp).filter((x) => x.includes('.tmp-')).length, 0, '不应残留临时文件');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

console.log('\n共 ' + passed.length + ' 项通过');
console.log('REVIEW_FIXES_ALL_PASS — Code Review 修复回归测试全部通过');
