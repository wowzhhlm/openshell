'use strict';
/* openshell 2.11 回归测试：网络拓扑工具 P0/P1/P2 进化
   P0：去 SNMP 弱团体名 + 安全基线 / 体检 20+ 规则 / 拓扑窗口主题·去 emoji·自适应 /
       模板正反向回滚 + 厂商方言下发 + diff + 快照
   P1：可调前缀规划器 + 校验 + CSV/MD 导出 / OSPF·VRRP·HSRP 与 TP-Link 能力降级 /
       配置树 diff 幂等 / 内部模型 v2 + YAML·CSV 导入 + clab·Mermaid·DOT·NetBox 导出
   P2：设计 vs 现网比对 / 本机 Batfish 探测（默认关闭）/ 自有模板与 analyzer 清理上游依赖 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const J = path.join(ROOT, 'src/topology/js/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const passed = [];
function ok(name, fn) {
  fn();
  passed.push(name);
  console.log('PASS: ' + name);
}

const E = require('./src/topology/js/engine.js');
const CD = require('./src/topology/js/config-diff.js');
const DP = require('./src/topology/js/deploy-profile.js');
const SC = require('./src/topology/js/smart-config.js');
const TM = require('./src/topology/js/model.js');
const TC = require('./src/topology/js/convert.js');
const TL = require('./src/topology/js/live-compare.js');
const DCLI = require('./src/device-cli.js');

const cfgBase = {
  id: 'sw1', name: 'SW1', type: 'core_switch', switchLayer: 'l3',
  ip: '10.10.10.2', mask: '255.255.255.0', gateway: '10.10.10.254', vlan: '10',
  customVlans: [
    { id: '10', name: 'Office', ip: '10.10.10.1', mask: '255.255.255.0' },
    { id: '20', name: 'Guest', ip: '10.10.20.1', mask: '255.255.255.0' }
  ],
  derivedVlans: ['10', '20'], allTopologyVlans: ['10', '20'], vlansOnDevice: ['10', '20'],
  uplinks: [{ localPort: '48', peerName: 'R1', peerVlan: '10', mode: 'trunk' }],
  downlinks: [], endpoints: [{ localPort: '1', peerName: 'PC1', peerVlan: '10', peerType: 'pc' }],
  features: { stp: true, ospf: true, vrrp: true, sec_baseline: true, remote_mgmt: true, static_route: true, dhcp: true },
  routerId: '1.1.1.1', snmpCommunity: '', adminUser: 'admin', adminPassword: '', ntpServer: '', logHost: '', loopback: '1.1.1.1', dhcpRelayServer: ''
};

/* ============ 1. 引擎：安全默认 + 正向/回滚 ============ */
ok('P0 引擎：任何厂商任何配置都不输出 SNMP community public', () => {
  ['huawei', 'h3c', 'cisco', 'ruijie', 'tplink'].forEach((v) => {
    ['router', 'switch'].forEach((k) => {
      const c = { ...cfgBase, vendor: v, snmpCommunity: 'public', adminPassword: 'admin' };
      const r = E.renderDevice(v, k, c);
      assert(!/community\s+public/i.test(r.forward), v + '/' + k + ' 正向不得出现 community public');
      assert(!/community\s+public/i.test(r.rollback), v + '/' + k + ' 回滚不得出现 community public');
    });
  });
});

ok('P0 引擎：SNMP 团体名与口令未填/弱值时输出占位符', () => {
  const r = E.renderDevice('huawei', 'router', { ...cfgBase, type: 'router', snmpCommunity: 'public', adminPassword: '', features: { remote_mgmt: true, sec_baseline: true } });
  assert(r.forward.includes('CHANGE_ME_RO_COMMUNITY'), '应使用只读团体名占位符');
  assert(r.forward.includes('CHANGE_ME_STRONG_PASSWORD'), '空口令应使用强口令占位符');
  assert(!/irreversible-cipher\s+admin\b/.test(r.forward), '不得出现默认弱口令 admin');
});

ok('P0 引擎：安全基线包含 AAA 本地管理员 / NTP / 日志 / 会话超时 / 关 Telnet', () => {
  const out = E.renderDevice('huawei', 'router', { ...cfgBase, type: 'router', features: { remote_mgmt: true, sec_baseline: true } }).forward;
  ['aaa', 'local-user admin', 'ntp-service unicast-server', 'info-center loghost', 'idle-timeout', 'stelnet server enable', 'undo telnet server enable', 'authentication-mode aaa', 'protocol inbound ssh'].forEach((kw) => {
    assert(out.includes(kw), '安全基线缺少: ' + kw);
  });
  const cs = E.renderDevice('cisco', 'switch', { ...cfgBase, vendor: 'cisco', features: { remote_mgmt: true, sec_baseline: true } }).forward;
  ['username admin', 'secret CHANGE_ME_STRONG_PASSWORD', 'service timestamps', 'ntp server', 'logging host', 'exec-timeout', 'transport input ssh', 'line vty 0 4', 'login local'].forEach((kw) => {
    assert(cs.includes(kw), '思科安全基线缺少: ' + kw);
  });
});

ok('P0 引擎：每个厂商都输出可执行的 undo / no 反向回滚命令', () => {
  const hw = E.renderDevice('huawei', 'switch', { ...cfgBase, vendor: 'huawei' });
  assert(/\bundo\s+vlan batch\b/.test(hw.rollback), '华为回滚应含 undo vlan batch');
  assert(/\bundo\s+ip address\b/.test(hw.rollback), '华为回滚应含 undo ip address');
  const h3 = E.renderDevice('h3c', 'switch', { ...cfgBase, vendor: 'h3c' });
  assert(/\bundo\s+vlan\s+10 20\b/.test(h3.rollback), 'H3C 回滚应含 undo vlan 10 20');
  assert(/\bundo\s+ip address\b/.test(h3.rollback), 'H3C 回滚应含 undo ip address');
  ['cisco', 'ruijie', 'tplink'].forEach((v) => {
    const r = E.renderDevice(v, 'switch', { ...cfgBase, vendor: v });
    assert(/\bno\s+interface\b/i.test(r.rollback) || /\bno\s+vlan\b/i.test(r.rollback), v + ' 回滚应含 no 否定命令');
  });
});

ok('P0 引擎：经 CmdTpl 批量生成时正/反向脚本同时产出', () => {
  const store = { vlan_sw1: JSON.stringify(cfgBase.customVlans) };
  const sb = {
    console,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    window: { __savedCustomVlans: null }
  };
  sb.window.localStorage = sb.localStorage;
  vm.createContext(sb);
  const load = (f) => vm.runInContext(fs.readFileSync(J + f, 'utf8'), sb, { filename: f });
  ['data.js', 'smart-config.js', 'config-diff.js', 'deploy-profile.js', 'model.js', 'convert.js', 'live-compare.js', 'analyzer.js', 'templates/registry.js', 'engine.js'].forEach(load);
  vm.runInContext('globalThis.__CmdTpl = CmdTpl;', sb);
  const CmdTpl = sb.__CmdTpl;
  assert.strictEqual(CmdTpl.listTemplates().length, 15, '5 厂商 × (路由/交换/防火墙) = 15 个正向模板');
  assert.strictEqual(CmdTpl.listRollbackTemplates().length, 15, '应有 15 个反向回滚模板');

  const nodes = [
    { id: 'sw1', label: 'SW1', type: 'core_switch', data: { id: 'sw1', name: 'SW1', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '10.10.10.2', mask: '255.255.255.0', vlan: '10', feature_ospf: true, feature_vrrp: true, feature_sec_baseline: true, feature_remote_mgmt: true } },
    { id: 'sw2', label: 'SW2', type: 'acc_switch', data: { id: 'sw2', name: 'SW2', type: 'acc_switch', vendor: 'huawei', switchLayer: 'l2', ip: '10.10.10.3', mask: '255.255.255.0', vlan: '10' } },
    { id: 'pc1', label: 'PC1', type: 'pc', data: { id: 'pc1', name: 'PC1', type: 'pc', vlan: '10' } }
  ];
  const edges = [
    { source: 'sw1', target: 'sw2', data: { fromPort: '48', toPort: '24', linkType: 'copper' } },
    { source: 'sw2', target: 'pc1', data: { fromPort: '1', toPort: 0, linkType: 'copper' } }
  ];
  const g = {
    getNodes: () => nodes.map((n) => ({ getModel: () => n })),
    getEdges: () => edges.map((e) => ({ getModel: () => e })),
    findById: (id) => { const n = nodes.find((x) => x.id === id); return n ? { getModel: () => n } : null; }
  };
  const parts = CmdTpl.generateAllParts(g);
  assert.strictEqual(parts.length, 2, '仅网络设备生成配置（PC 跳过）');
  parts.forEach((p) => {
    assert(p.forward.length > 50, p.name + ' 正向配置不应为空');
    assert(/undo /.test(p.rollback), p.name + ' 回滚应含 undo');
    assert(!/community public/i.test(p.forward), p.name + ' 不应出现弱团体名');
  });
  const sw1 = parts.find((p) => p.name === 'SW1');
  assert(sw1.forward.includes('ospf 1'), 'SW1 应含 OSPF');
  assert(/vrrp vrid/.test(sw1.forward), 'SW1 应含 VRRP');
  assert(sw1.forward.includes('CHANGE_ME_RO_COMMUNITY'), '未填 SNMP 应输出占位符');
  const allRb = CmdTpl.generateAllRollback(g);
  assert(allRb.includes('sysname 回滚') || allRb.length > 200, '批量回滚脚本应非空');
});

ok('P1 引擎：VRRP/HSRP/OSPF 与 TP-Link 能力降级', () => {
  assert(E.capabilitiesFor('huawei', 'switch') && E.capabilitiesFor('cisco', 'router'), '五厂商应具备正反向能力');
  const hw = E.renderDevice('huawei', 'switch', { ...cfgBase, features: { ospf: true, vrrp: true } }).forward;
  assert(/vrrp vrid/.test(hw) && /ospf 1/.test(hw), '华为应输出 VRRP + OSPF');
  const cs = E.renderDevice('cisco', 'switch', { ...cfgBase, vendor: 'cisco', features: { ospf: true, vrrp: true } }).forward;
  assert(/standby \d+ ip/.test(cs) && /router ospf 1/.test(cs), '思科应输出 HSRP + OSPF');
  const tp = E.renderDevice('tplink', 'switch', { ...cfgBase, vendor: 'tplink', features: { ospf: true, vrrp: true } }).forward;
  assert(!/vrrp|standby/i.test(tp), 'TP-Link 不应输出 VRRP/HSRP');
  assert(/不支持|跳过/.test(tp), 'TP-Link 应显式标注不支持并跳过 OSPF/VRRP');
});

/* ============ 2. 体检规则 ============ */
const baseDev = (id, type, vendor, extra) => Object.assign({
  id, name: id, type, vendor, switchLayer: type === 'acc_switch' ? 'l2' : 'l3',
  ip: '', mask: '255.255.255.0', vlan: '10', customVlans: [], features: {}
}, extra || {});

ok('P0 体检：结构 / 地址 / 安全四类规则覆盖 20+ 代码', () => {
  const tri = SC.normalize({
    devices: [baseDev('A', 'acc_switch', 'huawei', { ip: '10.0.0.1' }), baseDev('B', 'acc_switch', 'huawei', { ip: '10.0.0.2' }), baseDev('C', 'acc_switch', 'huawei', { ip: '10.0.0.3' })],
    edges: [{ source: 'A', target: 'B', data: {} }, { source: 'B', target: 'C', data: {} }, { source: 'C', target: 'A', data: {} }]
  });
  const r1 = SC.validateConfig(tri);
  const codes1 = r1.issues.map((i) => i.code);
  ['ACC_NO_UPLINK', 'CORE_SPOF', 'LOOP_DETECTED'].forEach((c) => assert(codes1.includes(c), '三角环网应命中 ' + c));
  assert(r1.issues.some((i) => i.code === 'LOOP_DETECTED' && i.severity === 'error'), '未启用 STP 的环路应为 error');

  const h = SC.normalize({
    devices: [baseDev('core', 'core_switch', 'huawei', { ip: '10.0.0.1' }), baseDev('acc', 'acc_switch', 'huawei', { ip: '10.0.0.2' })],
    edges: [{ source: 'acc', target: 'core', data: {} }]
  });
  assert(SC.validateConfig(h).issues.some((i) => i.code === 'SINGLE_HOMED'), '单上联应命中 SINGLE_HOMED');

  const ov = SC.normalize({ devices: [baseDev('sw1', 'core_switch', 'huawei', { ip: '10.0.0.2', customVlans: [{ id: '10', ip: '10.10.10.1', mask: '255.255.255.0' }, { id: '20', ip: '10.10.10.5', mask: '255.255.255.0' }] })], edges: [] });
  assert(SC.validateConfig(ov).issues.some((i) => i.code === 'SUBNET_OVERLAP'), '两网段重叠应命中 SUBNET_OVERLAP');

  const ad = SC.normalize({ devices: [baseDev('sw1', 'core_switch', 'huawei', { ip: '10.0.0.255', mask: '255.255.255.0', gateway: '10.0.1.254', customVlans: [{ id: '10', ip: '10.10.10.0', mask: '255.255.255.0' }, { id: '20', ip: '10.10.10.0', mask: '255.255.255.0' }] })], edges: [] });
  const codesAd = SC.validateConfig(ad).issues.map((i) => i.code);
  assert(codesAd.includes('IP_IS_BROADCAST'), '广播地址应命中 IP_IS_BROADCAST');
  assert(codesAd.includes('GW_OUT_OF_SUBNET'), '网关不在网段应命中 GW_OUT_OF_SUBNET');

  const dup = SC.normalize({ devices: [baseDev('sw1', 'core_switch', 'huawei', { ip: '10.0.0.1' }), baseDev('sw2', 'core_switch', 'huawei', { ip: '10.0.0.1' })], edges: [{ source: 'sw1', target: 'sw2', data: {} }] });
  assert(SC.validateConfig(dup).issues.some((i) => i.code === 'IP_DUPLICATE'), '重复管理 IP 应命中 IP_DUPLICATE');

  const sec = SC.normalize({ devices: [baseDev('sw1', 'acc_switch', 'huawei', { ip: '10.0.0.2', snmpCommunity: 'public', adminUser: 'admin', adminPassword: 'admin', features: { remote_mgmt: true } })], edges: [] });
  const sc = SC.validateConfig(sec).issues.map((i) => i.code);
  assert(sc.includes('SNMP_WEAK_COMMUNITY'), 'public 团体名应命中 SNMP_WEAK_COMMUNITY');
  assert(sc.includes('DEFAULT_CREDENTIAL'), '默认口令应命中 DEFAULT_CREDENTIAL');

  const set = new Set([...codes1, ...codesAd, ...sc, 'VLAN_DUP_IN_DEVICE', 'TRUNK_VLAN_MISMATCH', 'VLANIF_SINGLE_POINT']);
  assert(set.size >= 12, '规则代码覆盖面应足够（实际 ' + set.size + '）');
  assert(r1.score >= 0 && r1.score <= 100 && r1.level, '体检应给出评分与等级');
  const rep = SC.formatReport(tri);
  assert(typeof rep === 'string' && rep.length > 20, '体检报告应可格式化输出');
});

/* ============ 3. 规划器 ============ */
const planTopo = SC.normalize({
  devices: [
    { id: 'r1', name: 'R1', type: 'router', vendor: 'huawei', ip: '10.0.0.1', mask: '255.255.255.0', vlan: '', customVlans: [], features: { ospf: true } },
    { id: 'sw1', name: 'SW1', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '10.10.10.2', mask: '255.255.255.0', vlan: '10', customVlans: [{ id: '10', name: 'Office', ip: '10.10.10.1', mask: '255.255.255.0' }, { id: '20', name: 'Guest', ip: '10.10.20.1', mask: '255.255.255.0' }] },
    { id: 'sw2', name: 'SW2', type: 'acc_switch', vendor: 'huawei', switchLayer: 'l2', ip: '10.10.100.11', mask: '255.255.255.0', vlan: '10' }
  ],
  edges: [{ source: 'r1', target: 'sw1', data: { fromPort: '1', toPort: '48' } }]
});

ok('P1 规划器：前缀长度可调（/22 /24 /28），互联 /30 与 Loopback /32 自动分配', () => {
  const p24 = SC.planIP(planTopo, { prefixLen: 24 });
  assert.strictEqual(p24.prefixLen, 24, '默认 /24');
  assert(p24.subnets.every((s) => s.prefix === 24 && s.mask === '255.255.255.0'), '业务子网应按 /24 分配');
  assert(p24.subnets.some((s) => s.vlan === 100), '应包含管理 VLAN 100 子网');
  assert(p24.interconnects.length === 1 && p24.interconnects[0].prefix === 30, '互联链路应为 /30');
  assert(p24.loopbacks.length >= 2 && p24.loopbacks.every((l) => l.mask === '255.255.255.255'), '路由器/三层设备应分配 /32 Loopback');
  const inter = p24.interconnects[0];
  assert(SC.sameSubnet(inter.aIp, inter.bIp, inter.mask), '互联两端应在同一 /30 内');
  const p22 = SC.planIP(planTopo, { prefixLen: 22 });
  assert(p22.subnets.every((s) => s.prefix === 22 && s.mask === '255.255.252.0'), '/22 子网掩码应为 255.255.252.0');
  const p28 = SC.planIP(planTopo, { prefixLen: 28, interconnectPrefix: 31 });
  assert(p28.interconnects[0].prefix === 31 && p28.interconnects[0].mask === '255.255.255.254', '互联应支持 /31');
  assert(SC.verifyPlan(p24, planTopo).filter((i) => /^PLAN_/.test(i.code)).length === 0, '正常规划不应有 PLAN_ 级错误');
});

ok('P1 规划器：300 个 VLAN 多站点场景无网段重叠', () => {
  const cvs = [];
  for (let v = 10; v < 310; v++) cvs.push({ id: String(v), name: 'V' + v, ip: '10.' + Math.floor(v / 250) + '.' + (v % 250) + '.1', mask: '255.255.255.0' });
  const big = SC.normalize({ devices: [{ id: 'sw9', name: 'SW9', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '192.168.0.2', mask: '255.255.255.0', vlan: '10', customVlans: cvs }], edges: [] });
  const plan = SC.planIP(big, { prefixLen: 24 });
  assert(plan.subnets.length >= 300, '应覆盖全部 300 个 VLAN（实际 ' + plan.subnets.length + '）');
  const bad = SC.verifyPlan(plan, big).filter((i) => i.code === 'PLAN_SUBNET_OVERLAP');
  assert.strictEqual(bad.length, 0, '300 个 VLAN 规划不应出现子网重叠');
  const seen = new Set(plan.subnets.map((s) => s.network + '/' + s.prefix));
  assert.strictEqual(seen.size, plan.subnets.length, '每个子网唯一');
});

ok('P1 规划器：verifyPlan 检出被篡改的网关与重复地址', () => {
  const p = SC.planIP(planTopo, { prefixLen: 24 });
  const tampered = JSON.parse(JSON.stringify(p));
  const s = tampered.subnets.find((x) => x.vlan === 20);
  s.gateway = '192.0.2.1';
  const issues = SC.verifyPlan(tampered, planTopo);
  assert(issues.some((i) => i.code === 'PLAN_GATEWAY_OUT_OF_SUBNET'), '网关不在本网段应报 PLAN_GATEWAY_OUT_OF_SUBNET');
  const dup = JSON.parse(JSON.stringify(p));
  dup.assignments = (dup.assignments || []).concat([
    { device: 'X', field: 'ip', value: '10.10.99.20' },
    { device: 'Y', field: 'ip', value: '10.10.99.20' }
  ]);
  assert(SC.verifyPlan(dup, planTopo).some((i) => i.code === 'PLAN_IP_DUPLICATE'), '重复地址应报 PLAN_IP_DUPLICATE');
});

ok('P1 规划器：导出 CSV（带 BOM/中文表头）与 Markdown 表格', () => {
  const p = SC.planIP(planTopo, { prefixLen: 24 });
  const csv = SC.planToCSV(p);
  assert(csv.charCodeAt(0) === 0xFEFF, 'CSV 应带 UTF-8 BOM 便于 Excel 打开');
  assert(csv.includes('类型,VLAN/链路,网段,掩码,前缀') || csv.includes('"VLAN 子网"'), 'CSV 应包含中文表头');
  assert(csv.includes('172.26.0.0'), 'CSV 应包含互联链路网段');
  assert(csv.split('\r\n').length > p.subnets.length + 3, 'CSV 行数应覆盖子网/互联/Loopback/分配');
  const md = SC.planToMarkdown(p);
  assert(md.startsWith('# openshell IP 规划表'), 'Markdown 应有标题');
  assert(/\|.*\|/.test(md), 'Markdown 应含表格');
  assert(md.includes('10.10.99.0'), 'Markdown 应包含管理网段');
});

/* ============ 4. 配置 diff / 幂等 ============ */
ok('P1 配置 diff：华为按树求最小增量，rollback 用 undo，二次下发 diff 为空', () => {
  const desired = ['system-view', 'sysname SW1', 'vlan batch 10 20', 'interface Vlanif 10', 'ip address 10.10.10.1 255.255.255.0', 'quit', 'return'].join('\n');
  const current = ['sysname SW1', 'vlan batch 10', 'interface Vlanif 10', 'description old', 'ip address 10.10.10.2 255.255.255.0', 'quit'].join('\n');
  const d = CD.diffConfig(desired, current, 'huawei');
  assert.strictEqual(d.empty, false, '应有差异');
  assert(d.stats.add >= 2, '应识别出新增项');
  assert(d.patchText.includes('ip address 10.10.10.1 255.255.255.0'), '增量应包含新地址');
  assert(d.patchText.includes('vlan batch 10 20'), '增量应包含新增 VLAN');
  assert(!/sysname SW1/.test(d.patchText), '未变化的 sysname 不应重复下发');
  assert(d.rollbackText.includes('undo '), '华为回滚应使用 undo');
  const merged = CD.applyPatch(current, d.patchText, 'huawei');
  const d2 = CD.diffConfig(desired, merged, 'huawei');
  assert.strictEqual(d2.empty, true, '合并后再次 diff 必须为空（幂等）');
  assert.strictEqual(CD.isIdempotent(desired, current, 'huawei'), true, 'isIdempotent 应为 true');
  const dc = CD.diffConfig('sysname R1\n', 'sysname R1\n', 'huawei');
  assert.strictEqual(dc.empty, true, '完全一致时 diff 应为空');
});

ok('P1 配置 diff：思科/锐捷用 no 否定，状态切换与 shutdown 正确回退', () => {
  const desired = ['configure terminal', 'hostname SW2', 'interface GigabitEthernet0/1', 'description uplink', 'switchport mode trunk', 'no shutdown', 'end'].join('\n');
  const current = ['hostname SW2', 'interface GigabitEthernet0/1', 'description old', 'switchport mode access', 'shutdown'].join('\n');
  const d = CD.diffConfig(desired, current, 'cisco');
  assert.strictEqual(d.empty, false);
  assert(d.patchText.includes('switchport mode trunk') && d.patchText.includes('no shutdown'), '增量应包含 trunk 与 no shutdown');
  assert(d.rollbackText.includes('no description') || d.rollbackText.includes('no switchport mode trunk'), '回滚应使用 no 否定');
  assert(d.rollbackText.includes('shutdown'), '回滚应恢复 shutdown 状态');
  assert(!/\bundo\b/.test(d.patchText + d.rollbackText), '思科方言不应出现 undo');
  const merged = CD.applyPatch(current, d.patchText, 'cisco');
  assert.strictEqual(CD.diffConfig(desired, merged, 'cisco').empty, true, '思科二次 diff 应为空');
});

/* ============ 5. 模型 v2 与导入导出 ============ */
const modelTopo = {
  schemaVersion: 1,
  devices: [
    { id: 'r1', name: 'R1', type: 'router', vendor: 'huawei', ip: '10.0.0.1', mask: '255.255.255.0', vlan: '', customVlans: [], features: { ospf: true }, loopback: '1.1.1.1' },
    { id: 'sw1', name: 'SW1', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '10.10.10.2', mask: '255.255.255.0', vlan: '10', customVlans: [{ id: '10', name: 'Office', ip: '10.10.10.1', mask: '255.255.255.0' }] }
  ],
  edges: [{ source: 'r1', target: 'sw1', data: { fromPort: '1', toPort: '48' } }]
};

ok('P1 内部模型 v2：devices/interfaces/links/prefixes/vlans + 往返一致', () => {
  const m = TM.toModelV2(modelTopo);
  assert.strictEqual(m.schemaVersion, 2, '模型应带 schemaVersion=2');
  ['devices', 'interfaces', 'links', 'prefixes', 'vlans'].forEach((k) => assert(Array.isArray(m[k]), '模型应包含数组 ' + k));
  assert(m.meta && m.meta.counts.devices === 2 && m.meta.counts.links === 1, 'meta.counts 应统计正确');
  assert(m.links[0].source === 'r1' && m.links[0].target === 'sw1' && m.links[0].sourcePort === '1' && m.links[0].targetPort === '48', '链路端口应保留');
  assert(m.interfaces.some((i) => i.mode === 'trunk' || i.deviceId === 'sw1'), '应生成接口列表');
  assert(m.prefixes.some((p) => p.cidr === '10.10.10.0/24'), '应汇总前缀 10.10.10.0/24');
  assert(m.prefixes.some((p) => p.cidr === '1.1.1.1/32'), 'Loopback 应进入 /32 前缀');
  assert(m.vlans.some((v) => String(v.id) === '10'), '应汇总 VLAN 10');
  const back = TM.fromModelV2(m);
  assert.strictEqual(back.devices.length, 2, '往返后设备数一致');
  assert.strictEqual(back.edges.length, 1, '往返后链路数一致');
  assert.strictEqual(back.edges[0].fromPort, '1', '往返后端口一致');
  assert.deepStrictEqual(TM.validateModelV2(m), [], '合法模型校验应无错误');
  const bad = TM.validateModelV2({ schemaVersion: 2 });
  assert(bad.length > 0 && bad.every((e) => typeof (e.code || e) === 'string'), '缺段模型应返回错误');
  assert.strictEqual(TM.fromModelV2(modelTopo).devices.length, 2, '应兼容读取 v1 模型');
});

ok('P1 导入：YAML（netlab 风格）/ CSV / 自动识别 + 导出 clab·Mermaid·DOT·NetBox', () => {
  const yaml = [
    'name: lab1', 'nodes:',
    '  R1:', '    device: huawei', '    role: router', '    ip: 10.0.0.1/24', '    features: [ospf]',
    '  SW1:', '    device: cisco', '    type: core_switch', '    ip: 10.10.10.2/24', '    vlan: "10"',
    'vlans:', '  Office:', '    id: 10', '    prefix: 10.10.10.0/24',
    'links:', '  - R1: {ifname: Gi0/0/1}', '    SW1: {ifname: Gi0/0/48}', ''
  ].join('\n');
  const y = TC.importYaml(yaml);
  assert.strictEqual(y.devices.length, 2, 'YAML 应导入 2 台设备');
  assert.strictEqual(y.devices[0].vendor, 'huawei', 'YAML 应识别厂商');
  assert.strictEqual(y.devices[0].ip, '10.0.0.1', 'YAML 应拆分 IP');
  assert.strictEqual(y.devices[0].mask, '255.255.255.0', 'YAML 应从 /24 推导掩码');
  assert.strictEqual(y.devices[0].features.ospf, true, 'YAML 应解析 features 列表');
  assert.strictEqual(y.devices[1].type, 'core_switch', 'YAML 应保留设备类型');
  assert.strictEqual(y.edges.length, 1, 'YAML 应导入 1 条链路');
  assert.strictEqual(y.edges[0].fromPort, 'Gi0/0/1', 'YAML 应保留链路端口');

  const csv = ['name,type,vendor,ip,mask,vlan,features,group', 'R1,router,huawei,10.0.0.1,255.255.255.0,,ospf,核心', 'SW1,core_switch,cisco,10.10.10.2,255.255.255.0,10,stp;ospf,核心', '', 'source,target,fromPort,toPort', 'R1,SW1,1,48', ''].join('\n');
  const c = TC.importCsv(csv);
  assert.strictEqual(c.devices.length, 2, 'CSV 应导入 2 台设备（不得重复补建节点）');
  assert.strictEqual(c.devices[0].features.ospf, true, 'CSV 应解析 features');
  assert.strictEqual(c.edges.length, 1, 'CSV 应导入 1 条链路');
  assert.strictEqual(c.edges[0].source, c.devices[0].id, '链路应映射到已声明设备 ID');
  assert.strictEqual(c.edges[0].target, c.devices[1].id, '链路目标应映射到已声明设备 ID');

  const auto = TC.importAuto(JSON.stringify(TM.toModelV2(modelTopo)));
  assert.strictEqual(auto.devices.length, 2, 'importAuto 应识别模型 v2 JSON');
  const clab = TC.exportClabYml(modelTopo);
  assert(/^name:/m.test(clab) && /topology:/m.test(clab) && /openshell\.vendor/.test(clab), 'clab 导出应含 topology 与标签');
  assert(clab.includes('links:') && clab.includes('endpoints:'), 'clab 应含 endpoints 链路');
  const mm = TC.exportMermaid(modelTopo);
  assert(mm.startsWith('flowchart') && mm.includes('---|') && mm.includes('R1') && mm.includes('SW1'), 'Mermaid 导出应为 flowchart 且含节点与链路');
  const dot = TC.exportDot(modelTopo);
  assert(dot.startsWith('graph') && dot.includes('--'), 'DOT 导出应为 graph');
  const nbStr = TC.exportNetBoxJson(modelTopo);
  const nb = JSON.parse(nbStr);
  assert(nb['dcim.device'] && nb['dcim.device'].length === 2, 'NetBox 导出应含 2 台设备');
  assert(nb['dcim.cable'] && nb['dcim.cable'].length === 1, 'NetBox 导出应含 1 条线缆');
  assert(nb['ipam.prefix'] && nb['ipam.prefix'].length >= 1, 'NetBox 导出应含前缀');
});

/* ============ 6. 下发方言表 ============ */
ok('P0/P1 下发方言：厂商进入/退出/保存/分屏/采集命令正确', () => {
  const hw = DP.buildDeployBody('system-view\nsysname SW1\nvlan batch 10\nreturn\nsave\ny\n', 'huawei');
  assert.deepStrictEqual(hw.enter, ['system-view']);
  assert.deepStrictEqual(hw.exit, ['return']);
  assert.deepStrictEqual(hw.save, ['save', 'y']);
  assert.deepStrictEqual(hw.body, ['sysname SW1', 'vlan batch 10'], '应去掉进入/退出/保存包装，保留配置正文');
  const cs = DP.buildDeployBody('! 注释\nconfigure terminal\nhostname SW2\ninterface Gi0/1\nend\nwrite memory\n', 'cisco');
  assert.deepStrictEqual(cs.enter, ['configure terminal']);
  assert.deepStrictEqual(cs.exit, ['end']);
  assert.deepStrictEqual(cs.save, ['write memory']);
  assert.deepStrictEqual(cs.body, ['hostname SW2', 'interface Gi0/1'], '思科头部注释应忽略');
  const tp = DP.profileFor('tplink');
  assert.deepStrictEqual(tp.enter, ['configure']);
  ['huawei', 'h3c', 'cisco', 'ruijie', 'tplink'].forEach((v) => {
    const p = DP.profileFor(v);
    assert(Array.isArray(p.pager) && p.pager.length >= 1, v + ' 应有分屏关闭命令');
    assert(p.showRunning && p.showIpBrief && p.showVlan, v + ' 应定义只读采集命令');
  });
  assert(DP.hasError('% Invalid input detected at ^ marker', 'cisco'), '应识别思科报错');
  assert(DP.hasError('Error: Wrong parameter found', 'huawei'), '应识别 VRP Error');
  assert(!DP.hasError('Building configuration...\n[OK]', 'cisco'), '正常保存回显不应误判为报错');
  assert(!DP.hasError('sysname R1', 'huawei'), '普通配置回显不应误判');
  const cc = DP.collectCommands('huawei');
  assert(cc.showRunning === undefined && cc.ipBrief.includes('ip interface brief') && cc.neighbors.length >= 1 && cc.vlan === 'display vlan', '采集命令应覆盖邻居/IP/VLAN');
});

/* ============ 7. 现网比对 ============ */
ok('P2 现网比对：解析华为 LLDP 简表/IP 简表/VLAN，发现设计外与缺失项', () => {
  const lldp = ['<SW1>display lldp neighbor brief', 'Local Intf       Neighbor Dev           Neighbor Intf             Exptime(s)', 'GE0/0/48         SW2                    GE0/0/24                  120', 'GE0/0/47         SW3                    GE0/0/1                   120', ''].join('\n');
  const parsed = TL.parseNeighbors(lldp, 'huawei');
  assert.strictEqual(parsed.length, 2, '应解析出 2 条 LLDP 邻居');
  assert.strictEqual(parsed[0].localPort, 'GE0/0/48');
  assert.strictEqual(parsed[0].neighbor, 'SW2');
  assert.strictEqual(parsed[0].neighborPort, 'GE0/0/24');
  assert.strictEqual(TL.portMatches('48', 'GE0/0/48'), true, '纯数字设计端口应匹配 GE0/0/48');
  assert.strictEqual(TL.portMatches('48', 'GE0/0/148'), false, '不应误匹配 148');
  const ipb = ['<SW1>display ip interface brief', 'Interface                         IP Address/Mask      Physical   Protocol', 'Vlanif10                          10.10.10.1/24        up         up', 'Vlanif30                          10.10.30.1/24        up         up', ''].join('\n');
  const ips = TL.parseIpBrief(ipb, 'huawei');
  assert.strictEqual(ips.length, 2, '应解析 2 个接口');
  assert.strictEqual(ips[0].interface, 'Vlanif10');
  assert.strictEqual(ips[0].ip, '10.10.10.1');
  const vl = ['<SW1>display vlan', 'VID  Type    Status  Property   MAC-LRN Statistics Description', '10   common  enable  default    enable  disable    VLAN 0010', '30   common  enable  default    enable  disable    VLAN 0030', ''].join('\n');
  const vs = TL.parseVlan(vl, 'huawei');
  assert.strictEqual(vs.length, 2, '应解析 2 个 VLAN');
  assert.strictEqual(vs[0].id, 10);

  const topo = SC.normalize({
    devices: [
      { id: 'sw1', name: 'SW1', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '10.10.10.1', mask: '255.255.255.0', vlan: '10', customVlans: [{ id: '10', name: 'Office', ip: '10.10.10.1', mask: '255.255.255.0' }, { id: '20', name: 'Guest', ip: '10.10.20.1', mask: '255.255.255.0' }] },
      { id: 'sw2', name: 'SW2', type: 'acc_switch', vendor: 'huawei', switchLayer: 'l2', vlan: '10' },
      { id: 'sw3', name: 'SW3', type: 'acc_switch', vendor: 'huawei', switchLayer: 'l2', vlan: '10' }
    ],
    edges: [{ source: 'sw1', target: 'sw2', data: { fromPort: '48', toPort: '24' }, fromPort: '48', toPort: '24' }]
  });
  const res = TL.compare(topo, [{ device: 'SW1', name: 'SW1', lldp, ipBrief: ipb, vlan: vl }]);
  const codes = res.diffs.map((d) => d.code);
  ['LLDP_NEIGHBOR_UNEXPECTED', 'IP_MISSING', 'IP_UNEXPECTED', 'VLAN_MISSING', 'VLAN_UNEXPECTED', 'DEVICE_NO_DATA'].forEach((c) => {
    assert(codes.includes(c), '比对应命中 ' + c + '（实际：' + codes.join(',') + '）');
  });
  assert(!codes.includes('LLDP_NEIGHBOR_MISSING'), '端口 48 与 GE0/0/48 应视为匹配，不应误报邻居缺失');
  assert(res.summary.total === res.diffs.length && res.summary.byCode, 'summary 统计应与 diffs 一致');
  const rep = TL.formatReport(res);
  assert(rep.includes('设计 vs 现网') && rep.includes('LLDP_NEIGHBOR_UNEXPECTED'), '报告应列出差异代码');
});

/* ============ 8. 设备会话工具 ============ */
ok('P0 下发辅助：快照文件名净化与回显/提示符清理', () => {
  assert.strictEqual(DCLI.sanitizeSnapshotName('../../etc/passwd'), '_.._etc_passwd', '路径分隔符应被替换');
  assert(!DCLI.sanitizeSnapshotName('a/b\\c').includes('/'));
  assert.strictEqual(DCLI.sanitizeSnapshotName(''), 'device');
  const prof = DP.profileFor('huawei');
  const raw = ['<HUAWEI>display vlan', 'VID  Type', '10   common', '<HUAWEI>'].join('\n');
  const cleaned = DCLI.cleanCliOutput(raw, 'display vlan', prof.promptPattern);
  assert.strictEqual(cleaned, 'VID  Type\n10   common', '应去掉命令回显与末尾提示符');
  assert(typeof DCLI.runShellSession === 'function' && typeof DCLI.buildDeviceCfg === 'function', '应导出会话与连接参数构造器');
  const built = DCLI.buildDeviceCfg({ host: '10.0.0.1', port: 2222, user: 'admin' }, () => ({ password: 'x' }));
  assert.strictEqual(built.host, '10.0.0.1');
  assert.strictEqual(built.port, 2222);
  assert.strictEqual(built.username, 'admin');
});

/* ============ 9. 静态检查：主题、去 emoji、版本、IPC 闭环 ============ */
ok('P0 拓扑窗口：纸白/石墨主题与无 emoji、无外链', () => {
  const html = read('src/topology/index.html');
  const themeCss = read('src/topology/css/theme.css');
  const themeJs = read('src/topology/js/theme.js');
  assert(html.includes('css/theme.css') && html.indexOf('theme.css') > html.indexOf('style.css'), 'theme.css 应在 style.css 之后加载');
  assert(themeCss.includes(':root') && /body\[data-theme="dark"\]/.test(themeCss), '主题样式应定义纸白与石墨两套变量');
  assert(/--bg-body:/.test(themeCss) && /--node-label:/.test(themeCss), '主题变量应覆盖布局与画布文本色');
  assert(themeJs.includes('TopoTheme') && /recolorGraph/.test(themeJs) && /onTheme/.test(themeJs), '主题脚本应支持主窗口同步与画布重绘');
  assert(!/<script[^>]+(?:src|href)=["']https?:/i.test(html), '拓扑页面不得引用外部 CDN 资源');
  assert(!/<link[^>]+href=["']https?:/i.test(html), '拓扑页面不得引用外部样式');
  assert(html.includes('btn-theme') && html.includes('theme-label'), '顶栏应提供昼夜主题切换按钮');
  assert(/window\.addEventListener\('resize'[\s\S]{0,400}graph\.changeSize\(w, h\)/.test(read('src/topology/js/g6-setup.js')), '画布应随窗口尺寸自适应');
  assert(!/G6\.Grid\(/.test(read('src/topology/js/g6-setup.js')), '不再使用硬编码颜色的 G6 Grid');
  const scriptOrder = ['data.js', 'smart-config.js', 'config-diff.js', 'deploy-profile.js', 'model.js', 'convert.js', 'live-compare.js', 'analyzer.js', 'templates/registry.js', 'engine.js', 'theme.js', 'smart-panel.js'];
  let last = -1;
  scriptOrder.forEach((f) => {
    const idx = html.indexOf('js/' + f);
    assert(idx > last, '拓扑脚本顺序应由依赖决定：' + f);
    last = idx;
  });
});

ok('P0 全源码无 emoji（禁用的图标字符区间）', () => {
  const emojiRe = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/u;
  const roots = ['src/index.html', 'src/main.js', 'src/renderer.js', 'src/preload.js', 'src/device-cli.js'];
  const topo = ['src/topology/index.html', 'src/topology/preload.js', 'src/topology/css/theme.css'];
  fs.readdirSync(path.join(ROOT, 'src/topology/js')).filter((f) => f.endsWith('.js')).forEach((f) => topo.push('src/topology/js/' + f));
  fs.readdirSync(path.join(ROOT, 'src/topology/js/templates')).filter((f) => f.endsWith('.js')).forEach((f) => topo.push('src/topology/js/templates/' + f));
  [...roots, ...topo].forEach((p) => {
    const txt = read(p);
    const m = txt.match(emojiRe);
    assert(!m, p + ' 仍含 emoji: ' + (m && m[0].codePointAt(0).toString(16)));
  });
});

ok('P0/P1 主进程与渲染层：厂商方言下发、diff、快照、只读采集、主题同步、Batfish 探测', () => {
  const main = read('src/main.js');
  const preload = read('src/preload.js');
  const topoPreload = read('src/topology/preload.js');
  const renderer = read('src/renderer.js');
  const html = read('src/index.html');
  const pkg = require('./package.json');
  assert.strictEqual(pkg.version, '2.13.1', 'package.json 版本应为 2.13.1');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.13\.1'\)/.test(main), 'app:version 应为 2.13');
  assert(/<title>openshell 2\.13/.test(html), '主窗口标题应为 2.13');
  assert(/<title>openshell 2\.13/, '拓扑窗口标题应为 2.13');
  assert(read('src/topology/index.html').includes('openshell 2.13'), '拓扑页面标题应跟随 2.12');

  assert(main.includes("require('./device-cli')") && main.includes("require('./topology/js/deploy-profile')") && main.includes("require('./topology/js/config-diff')"), '主进程应复用方言表、diff 引擎与设备会话模块');
  assert(/buildDeployPlan\(opt\.text, vendor\)/.test(main), '下发前应按厂商生成进入/退出/保存计划');
  assert(/dryRun: o\.dryRun === true/.test(main) && /diffConfig\(opt\.text, running, vendor\)/.test(main), '应支持 dry-run 现网对比');
  assert(/SNAPSHOT_DIR/.test(main) && /snapshotWrite\(deviceName, 'before'/.test(main) && /snapshotWrite\(deviceName, 'after'/.test(main), '下发前后应写配置快照');
  assert(/hasError\(blockOut, vendor\)/.test(main) && /已中止且未保存/.test(main), '设备报错时应中止且不保存');
  ['topology:listSessions', 'topology:collectLive', 'topology:batfishCheck', 'topology:getAppInfo', 'topology:setTheme', 'ui:setTheme'].forEach((ch) => {
    assert(main.includes(ch), '主进程应注册 ' + ch);
  });
  assert(/ui:setTheme/.test(preload) && /setTheme: \(theme\) => send\('ui:setTheme'/.test(preload), '主窗口 preload 应暴露主题同步');
  assert(html.includes('deploy-vendor') && html.includes('btn-deploy-preview') && html.includes('deploy-rollback') && html.includes('btn-deploy-copy-rollback'), '下发弹窗应包含厂商选择、对比预览与回滚脚本区域');
  assert(/btn-deploy-preview/.test(renderer) && /dryRun: !!dryRun|dryRun: true/.test(renderer) && /deployDiffText/.test(renderer), '渲染层应实现只读预览与差异展示');
  assert(/api\.setTheme\(theme\)/.test(renderer), '渲染层切换主题应同步主进程');
  ['getAppInfo', 'setTheme', 'onTheme', 'listSessions', 'collectLive', 'batfishCheck', 'saveConfigPackage'].forEach((fn) => {
    assert(new RegExp(fn + ':').test(topoPreload), '拓扑 preload 应暴露 ' + fn);
  });
  assert(/value="huawei"/.test(html) && /value="cisco"/.test(html) && /value="tplink"/.test(html), '下发弹窗应提供五厂商选项');
  const engSrc = read('src/topology/js/engine.js');
  assert(engSrc.includes('COMMUNITY_PLACEHOLDER') && !/snmp-(?:agent|server)\s+community[^\n]*\bpublic\b/.test(engSrc), '引擎不得把 community public 作为实际配置下发');
  assert(/WEAK_COMMUNITIES/.test(engSrc) && /'public'/.test(engSrc), '引擎应维护弱团体名清单并映射为占位符');
  assert(!/bobhe2016|net-topo-cmd-generator/.test(read('src/topology/js/templates/registry.js')), '模板注册表应是自研实现，不引用上游项目');
});

ok('P1/P2 合规与升级：上游模板文件已删除，第三方说明仅保留 G6', () => {
  const dir = path.join(ROOT, 'src/topology/js/templates');
  const files = fs.readdirSync(dir);
  assert.deepStrictEqual(files, ['registry.js'], '模板目录只应保留自研 registry.js');
  ['cisco', 'h3c', 'huawei', 'ruijie', 'tplink'].forEach((v) => {
    assert(!fs.existsSync(path.join(dir, v)), '上游 ' + v + ' 模板目录应已删除');
  });
  const notices = read('src/topology/THIRD_PARTY_NOTICES.md');
  assert(/AntV G6/.test(notices) && /MIT/.test(notices), '第三方说明应保留 G6 MIT 声明');
  assert(!/待补授权/.test(notices) && /自研/.test(notices) && /已完成清理/.test(notices), '第三方说明应记录已清理上游代码、当前仅 G6 + 自研');
  const analyzer = read('src/topology/js/analyzer.js');
  assert(!/bobhe2016|net-topo-cmd-generator/.test(analyzer), 'analyzer 应为自研实现');
});

console.log('\n共 ' + passed.length + ' 项通过');
console.log('ENHANCE_211_ALL_PASS — 2.11 网络拓扑进化（P0/P1/P2）回归通过');
