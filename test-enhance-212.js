'use strict';
/* openshell 2.12 回归测试：网格画布 / 自动对齐 / 防火墙 / 傻瓜交换机
   - 画布 24px 网格：吸附、分层布局全部落在网格上
   - 核心设备补防火墙（USG / SecPath 安全域与策略 + 其余厂商说明）
   - 接入侧补傻瓜交换机（非网管：免 CLI、免 IP 规划、体检不误报）
   - 页面、主题、脚本顺序与版本静态检查 */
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
const SC = require('./src/topology/js/smart-config.js');
const TC = require('./src/topology/js/convert.js');
const TLay = require('./src/topology/js/layout.js');

function loadBrowserSandbox(extra) {
  const sb = Object.assign({
    console,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    window: {}
  }, extra || {});
  sb.window.localStorage = sb.localStorage;
  vm.createContext(sb);
  const load = (f) => vm.runInContext(fs.readFileSync(J + f, 'utf8'), sb, { filename: f });
  ['data.js', 'layout.js', 'smart-config.js', 'analyzer.js', 'templates/registry.js', 'engine.js'].forEach(load);
  return sb;
}

/* ============ 1. 设备类型定义 ============ */
ok('2.12 设备类型：防火墙与傻瓜交换机已注册到类型表、面板分类与端口表', () => {
  const sb = loadBrowserSandbox();
  const defs = vm.runInContext('DeviceTypeDefs', sb);
  assert(defs.firewall && defs.firewall.label === '防火墙', '应有防火墙设备类型');
  assert(defs.dumb_switch && defs.dumb_switch.label === '傻瓜交换机', '应有傻瓜交换机设备类型');
  const cats = vm.runInContext('DeviceCategories', sb);
  const netTypes = cats.find((c) => c.name === '网络设备').types;
  ['router', 'firewall', 'core_switch', 'agg_switch', 'acc_switch', 'dumb_switch'].forEach((t) => {
    assert(netTypes.includes(t), '网络设备分类应包含 ' + t);
  });
  assert.strictEqual(vm.runInContext("isEndpointDevice('firewall')", sb), false, '防火墙不是终端');
  assert.strictEqual(vm.runInContext("isUnmanagedDevice('dumb_switch')", sb), true, '傻瓜交换机是非网管设备');
  assert.strictEqual(vm.runInContext("isCliFreeDevice('dumb_switch')", sb), true, '傻瓜交换机免 CLI');
  assert.strictEqual(vm.runInContext("isCliFreeDevice('firewall')", sb), false, '防火墙需要生成配置');
  const cls = vm.runInContext('DeviceClassMap', sb);
  assert.strictEqual(cls.firewall, 'firewall', '防火墙模板类别为 firewall');
  assert.strictEqual(cls.dumb_switch, 'unmanaged', '傻瓜交换机模板类别为 unmanaged');
  const ports = vm.runInContext("getPortOptions('firewall').length", sb);
  assert.strictEqual(ports, 10, '防火墙应有 8 电口 + 2 光口');
  assert.strictEqual(vm.runInContext("getPortOptions('dumb_switch').length", sb), 8, '傻瓜交换机默认 8 电口');
  const nd = vm.runInContext("createNodeData('dumb_switch', 'node_x')", sb);
  assert.strictEqual(nd.vendor, 'unmanaged', '傻瓜交换机默认厂商为非网管');
  const fwnd = vm.runInContext("createNodeData('firewall', 'node_y')", sb);
  assert(/防火墙-/.test(fwnd.name), '防火墙自动编号命名');
  const vendors = vm.runInContext('VendorList.map(function(v){return v.slug;})', sb);
  assert(vendors.includes('unmanaged'), '厂商下拉应包含非网管选项');
});

/* ============ 2. 网格与自动对齐（纯布局函数） ============ */
ok('2.12 网格：吸附函数把任意坐标对齐到 24 的整数倍', () => {
  assert.strictEqual(TLay.GRID, 24);
  assert.strictEqual(TLay.snap(0), 0);
  assert.strictEqual(TLay.snap(13), 24);
  assert.strictEqual(TLay.snap(11), 0);
  assert.strictEqual(TLay.snap(71), 72);
  assert.strictEqual(TLay.snap(601), 600);
  assert.strictEqual(TLay.snap(-1), 0);
  assert.strictEqual(TLay.snap(-25), -24);
});

ok('2.12 自动对齐：路由器→防火墙→核心→汇聚→接入→傻瓜交换机→终端逐层分行，全部落在网格上', () => {
  const nodes = [
    { id: 'r1', type: 'router' }, { id: 'fw1', type: 'firewall' },
    { id: 'core', type: 'core_switch' }, { id: 'agg', type: 'agg_switch' },
    { id: 'acc1', type: 'acc_switch' }, { id: 'acc2', type: 'acc_switch' },
    { id: 'dumb', type: 'dumb_switch' }, { id: 'pc1', type: 'pc' }, { id: 'pc2', type: 'pc' },
    { id: 'srv', type: 'server' }
  ];
  const edges = [
    { source: 'r1', target: 'fw1' }, { source: 'fw1', target: 'core' },
    { source: 'core', target: 'agg' }, { source: 'agg', target: 'acc1' }, { source: 'agg', target: 'acc2' },
    { source: 'acc1', target: 'dumb' }, { source: 'dumb', target: 'pc1' }, { source: 'dumb', target: 'pc2' },
    { source: 'acc2', target: 'srv' }
  ];
  const lay = TLay.computeLayeredLayout(nodes, edges);
  const P = lay.positions;
  Object.keys(P).forEach((id) => {
    assert.strictEqual(P[id].x % 24, 0, id + ' 的 x 应在网格上');
    assert.strictEqual(P[id].y % 24, 0, id + ' 的 y 应在网格上');
  });
  assert(P.r1.y < P.fw1.y, '路由器应在防火墙上方');
  assert(P.fw1.y < P.core.y, '防火墙应在核心交换机上方');
  assert(P.core.y < P.agg.y, '核心应在汇聚上方');
  assert(P.agg.y < P.acc1.y, '汇聚应在接入上方');
  assert(P.acc1.y < P.dumb.y, '接入应在傻瓜交换机上方');
  assert(P.dumb.y < P.pc1.y, '傻瓜交换机应在终端上方');
  assert.strictEqual(P.acc1.y, P.acc2.y, '同层设备在同一行');
  assert.strictEqual(P.pc1.y, P.pc2.y, '同层终端在同一行');
  assert.strictEqual(P.pc1.y, P.srv.y, '终端与服务器同一行');
  // 同一行不重叠且等距
  assert(Math.abs(P.pc1.x - P.pc2.x) === TLay.COL_GAP, '同层相邻设备列距应等于 COL_GAP');
  assert(P.dumb.x === P.pc1.x || Math.abs(P.dumb.x - P.pc1.x) < 200, '下挂设备应靠近其父设备（按重心排序）');
  // 全图无位置冲突
  const seen = {};
  Object.keys(P).forEach((id) => {
    const k = P[id].x + ',' + P[id].y;
    assert(!seen[k], '节点位置不应重叠: ' + id + ' 与 ' + seen[k]);
    seen[k] = id;
  });
  // 空输入安全
  const empty = TLay.computeLayeredLayout([], []);
  assert.deepStrictEqual(Object.keys(empty.positions), []);
});

/* ============ 3. 防火墙配置模板 ============ */
const fwBase = {
  id: 'fw1', name: 'FW1', type: 'firewall', vendor: 'huawei',
  ip: '10.10.10.254', mask: '255.255.255.0', gateway: '', vlan: '',
  customVlans: [], features: { sec_baseline: true, remote_mgmt: true },
  uplinks: [{ localPort: '1', peerName: 'R1', peerType: 'router', peerVlan: '' }],
  downlinks: [{ localPort: '2', peerName: 'CORE', peerType: 'core_switch', peerVlan: '' }],
  peerDevices: [], endpoints: [],
  snmpCommunity: '', adminUser: 'admin', adminPassword: '', ntpServer: '', logHost: '', loopback: '', routerId: '', dhcpRelayServer: ''
};

ok('2.12 防火墙引擎：华为 USG 生成 trust/untrust 安全域与 trust→untrust 策略，回滚用 undo', () => {
  assert(E.capabilitiesFor('huawei', 'firewall'), '华为应具备防火墙模板能力');
  const r = E.renderDevice('huawei', 'firewall', fwBase);
  assert(r.forward.includes('sysname FW1'), '应设置主机名');
  assert(r.forward.includes('firewall zone trust'), '应创建 trust 域');
  assert(r.forward.includes('add interface GigabitEthernet0/0/2'), '应把下联核心的接口加入 trust 域');
  assert(r.forward.includes('firewall zone untrust'), '应创建 untrust 域');
  assert(r.forward.includes('add interface GigabitEthernet0/0/1'), '应把上联路由器的接口加入 untrust 域');
  assert(r.forward.includes('security-policy'), '应进入安全策略视图');
  assert(r.forward.includes('rule name trust_to_untrust'), '应生成信任到非信任的规则');
  assert(/source-zone\s+trust/.test(r.forward) && /destination-zone\s+untrust/.test(r.forward), '规则应匹配源/目的安全域');
  assert(/action\s+permit/.test(r.forward), '规则动作应为 permit');
  assert(r.forward.includes('stelnet server enable') && r.forward.includes('undo telnet server enable'), '防火墙同样遵循安全基线');
  assert(/undo rule name trust_to_untrust/.test(r.rollback), '回滚应撤销安全策略规则');
  assert(/undo add interface GigabitEthernet0\/0\/1/.test(r.rollback), '回滚应把接口移出安全域');
  assert(!/community\s+public/i.test(r.forward), '防火墙配置不得出现 public 团体名');
});

ok('2.12 防火墙引擎：H3C SecPath 生成 security-zone / security-policy ip（action pass），回滚用 undo', () => {
  const r = E.renderDevice('h3c', 'firewall', fwBase);
  assert(r.forward.includes('security-zone trust'), 'H3C 应创建 trust 安全域');
  assert(r.forward.includes('import interface GigabitEthernet1/0/2'), 'H3C 应把下联接口加入 trust');
  assert(r.forward.includes('security-zone untrust'), 'H3C 应创建 untrust 安全域');
  assert(r.forward.includes('import interface GigabitEthernet1/0/1'), 'H3C 应把上联接口加入 untrust');
  assert(r.forward.includes('security-policy ip'), 'H3C 应进入安全策略视图');
  assert(r.forward.includes('rule name trust_to_untrust'), 'H3C 应生成规则');
  assert(/action\s+pass/.test(r.forward), 'H3C 规则动作应为 pass');
  assert(/undo rule name trust_to_untrust/.test(r.rollback), 'H3C 回滚应撤销规则');
  assert(/undo import interface GigabitEthernet1\/0\/1/.test(r.rollback), 'H3C 回滚应移除接口绑定');
  assert(/return/.test(r.rollback), 'H3C 回滚应以 return 结束');
});

ok('2.12 防火墙引擎：思科/锐捷/TP-Link 输出可执行基础配置并注明策略需按型号配置', () => {
  ['cisco', 'ruijie', 'tplink'].forEach((v) => {
    const r = E.renderDevice(v, 'firewall', Object.assign({}, fwBase, { vendor: v }));
    assert(r.forward && r.forward.length > 50, v + ' 防火墙配置不应为空');
    assert(/防火墙/.test(r.forward) && /具体型号/.test(r.forward), v + ' 应注明安全策略需按具体型号配置');
    assert(/hostname FW1/i.test(r.forward), v + ' 应设置主机名');
    assert(!/community\s+public/i.test(r.forward), v + ' 不应输出 public 团体名');
    assert(/no\s/.test(r.rollback), v + ' 回滚应使用 no 否定');
  });
  const noLink = E.renderDevice('huawei', 'firewall', Object.assign({}, fwBase, { uplinks: [], downlinks: [] })).forward;
  assert(noLink.includes('未检测到上下行物理链路'), '无链路时应给出明确提示而不是报错');
});

ok('2.12 模板注册：5 厂商 × (路由/交换/防火墙) = 15 个正向与 15 个回滚模板', () => {
  const sb = loadBrowserSandbox();
  const list = vm.runInContext('CmdTpl.listTemplates()', sb);
  const rb = vm.runInContext('CmdTpl.listRollbackTemplates()', sb);
  assert.strictEqual(list.length, 15, '应注册 15 个正向模板（实际 ' + list.length + '）');
  assert.strictEqual(rb.length, 15, '应注册 15 个回滚模板（实际 ' + rb.length + '）');
  ['huawei', 'h3c', 'cisco', 'ruijie', 'tplink'].forEach((v) => {
    assert(list.includes(v + '_firewall'), '应存在 ' + v + '_firewall 模板');
  });
  const skip = vm.runInContext("CmdTpl.generate('unmanaged', 'unmanaged', { name: '傻瓜1' })", sb);
  assert(skip.includes('[跳过]') && skip.includes('非网管'), '非网管设备生成应直接跳过并说明原因');
  const skipRb = vm.runInContext("CmdTpl.generateRollback('unmanaged', 'unmanaged', { name: '傻瓜1' })", sb);
  assert(skipRb.includes('[跳过]'), '非网管设备回滚应跳过');
});

/* ============ 4. 分析器与批量生成 ============ */
ok('2.12 分析器与批量生成：防火墙归类为三层安全设备，傻瓜交换机透传终端 VLAN 且不产出配置', () => {
  const sb = loadBrowserSandbox();
  const topology = {
    devices: [
      { id: 'r1', name: 'R1', type: 'router', vendor: 'huawei', ip: '10.10.100.1', mask: '255.255.255.0' },
      { id: 'fw1', name: 'FW1', type: 'firewall', vendor: 'huawei', ip: '10.10.100.2', mask: '255.255.255.0', features: { sec_baseline: true } },
      { id: 'core', name: 'CORE', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '10.10.10.2', mask: '255.255.255.0', vlan: '10', customVlans: [{ id: '10', name: 'Office', ip: '10.10.10.1', mask: '255.255.255.0' }] },
      { id: 'acc1', name: 'ACC1', type: 'acc_switch', vendor: 'huawei', switchLayer: 'l2', ip: '10.10.10.3', mask: '255.255.255.0', vlan: '10' },
      { id: 'dumb1', name: '傻瓜交换机-1', type: 'dumb_switch', vendor: 'unmanaged' },
      { id: 'pc1', name: 'PC1', type: 'pc', vendor: 'endpoint', vlan: '10' }
    ],
    edges: [
      { source: 'r1', target: 'fw1', data: { fromPort: '2', toPort: '1' } },
      { source: 'fw1', target: 'core', data: { fromPort: '2', toPort: '48' } },
      { source: 'core', target: 'acc1', data: { fromPort: '1', toPort: '24' } },
      { source: 'acc1', target: 'dumb1', data: { fromPort: '1', toPort: '1' } },
      { source: 'dumb1', target: 'pc1', data: { fromPort: '2', toPort: '1' } }
    ]
  };
  sb.__topology = topology;
  const analysis = vm.runInContext('analyzeTopology({ getNodes: function(){ return __topology.devices.map(function(d){ return { getModel: function(){ return { id: d.id, type: d.type, label: d.name, data: d }; } }; }); }, getEdges: function(){ return __topology.edges.map(function(e){ return { getModel: function(){ return { source: e.source, target: e.target, data: e.data || {} }; } }; }); } })', sb);
  const byId = {};
  analysis.devices.forEach((d) => { byId[d.id] = d; });
  assert.strictEqual(vm.runInContext('DeviceClassMap.firewall', sb), 'firewall');
  assert(byId.fw1.uplinks.some((l) => l.peerName === 'R1'), '防火墙应把路由器识别为上行');
  assert(byId.fw1.downlinks.some((l) => l.peerName === 'CORE'), '防火墙应把核心交换机识别为下行');
  assert(byId.acc1.downlinks.some((l) => l.peerName === '傻瓜交换机-1'), '接入交换机应把傻瓜交换机识别为下行');
  assert(byId.dumb1.endpoints.some((l) => l.peerName === 'PC1'), '傻瓜交换机应把 PC 识别为终端');
  assert(byId.acc1.derivedVlans.includes('10'), '经傻瓜交换机下挂的 PC VLAN 应被接入交换机反推');

  sb.__graph = {
    getNodes: function () { return topology.devices.map(function (d) { return { getModel: function () { return { id: d.id, type: d.type, label: d.name, data: d }; } }; }); },
    getEdges: function () { return topology.edges.map(function (e) { return { getModel: function () { return { source: e.source, target: e.target, data: e.data || {} }; } }; }); },
    findById: function (id) { var d = topology.devices.filter(function (x) { return x.id === id; })[0]; return d ? { getModel: function () { return { id: d.id, type: d.type, label: d.name, data: d }; } } : null; }
  };
  const parts = vm.runInContext('CmdTpl.generateAllParts(__graph)', sb);
  const names = parts.map((p) => p.name);
  assert(names.includes('FW1'), '防火墙应出现在批量配置中');
  assert(!names.some((n) => /傻瓜/.test(n)), '傻瓜交换机不应出现在配置清单中');
  assert.strictEqual(names.filter((n) => /PC/.test(n)).length, 0, 'PC 不应出现在配置清单中');
  const fwPart = parts.filter((p) => p.name === 'FW1')[0];
  assert(fwPart.deviceClass === 'firewall' && fwPart.vendor === 'huawei', 'FW1 应按防火墙模板生成');
  assert(fwPart.forward.includes('security-policy') && /firewall zone trust/.test(fwPart.forward), 'FW1 配置应含安全域与策略');
  assert(fwPart.rollback.includes('undo '), 'FW1 回滚应含 undo');
  const all = vm.runInContext('CmdTpl.generateAll(__graph)', sb);
  assert(/FW1/.test(all) && /安全域/.test(all) || /security-policy/.test(all), '批量文本应包含防火墙配置');
});

/* ============ 5. 体检与规划 ============ */
ok('2.12 体检与 IP 规划：防火墙纳入三层管理，傻瓜交换机不参与厂商/IP/VLAN 校验与地址分配', () => {
  const topo = {
    devices: [
      { id: 'r1', name: 'R1', type: 'router', vendor: 'huawei', ip: '10.10.100.1', mask: '255.255.255.0' },
      { id: 'fw1', name: 'FW1', type: 'firewall', vendor: 'huawei', ip: '', mask: '255.255.255.0' },
      { id: 'core', name: 'CORE', type: 'core_switch', vendor: 'huawei', switchLayer: 'l3', ip: '', mask: '255.255.255.0', vlan: '10', customVlans: [{ id: '10', name: 'Office', ip: '', mask: '255.255.255.0' }] },
      { id: 'dumb1', name: '傻瓜交换机-1', type: 'dumb_switch', vendor: 'unmanaged' },
      { id: 'pc1', name: 'PC1', type: 'pc', vlan: '10' }
    ],
    edges: [
      { source: 'r1', target: 'fw1', data: { fromPort: '2', toPort: '1' } },
      { source: 'fw1', target: 'core', data: { fromPort: '2', toPort: '48' } },
      { source: 'core', target: 'dumb1', data: { fromPort: '1', toPort: '1' } },
      { source: 'dumb1', target: 'pc1', data: { fromPort: '2', toPort: '1' } }
    ]
  };
  const t = SC.normalize(topo);
  const stats = SC.summarize(t);
  assert.strictEqual(stats.firewalls, 1, '统计应包含防火墙数量');
  assert.strictEqual(stats.unmanaged, 1, '统计应包含傻瓜交换机数量');
  assert.strictEqual(SC.needManagementIp({ type: 'firewall' }), true, '防火墙需要管理 IP');
  assert.strictEqual(SC.needManagementIp({ type: 'dumb_switch', switchLayer: 'l2' }), false, '傻瓜交换机不需要管理 IP');

  const plan = SC.planIP(topo, { prefixLen: 24 });
  const ipAssign = plan.assignments.filter((a) => a.field === 'ip').map((a) => a.device);
  assert(ipAssign.includes('FW1'), '规划应为防火墙分配管理 IP');
  assert(ipAssign.includes('CORE'), '规划应为三层核心分配管理 IP');
  assert(!ipAssign.includes('傻瓜交换机-1'), '规划不应给傻瓜交换机分配 IP');
  assert(plan.interconnects.length === 2, 'R1↔FW1 与 FW1↔CORE 应分配两条 /30 互联（实际 ' + plan.interconnects.length + '）');
  assert(plan.interconnects.every((i) => i.prefix === 30), '互联链路应为 /30');
  const planIssues = SC.verifyPlan(plan, topo);
  assert(!planIssues.some((i) => /^PLAN_/.test(i.code)), '规划结果不应有校验错误：' + planIssues.map((i) => i.code).join(','));

  const rep = SC.validateConfig(topo);
  const dumbIssues = rep.issues.filter((i) => i.device === '傻瓜交换机-1');
  assert.strictEqual(dumbIssues.length, 0, '傻瓜交换机不应产生体检告警（实际：' + dumbIssues.map((i) => i.code).join(',') + '）');
  assert(!rep.issues.some((i) => i.code === 'NO_VENDOR'), '不应误报未选厂商（防火墙/傻瓜交换机均已处理）');
  const l3noip = rep.issues.filter((i) => i.code === 'L3_NO_IP').map((i) => i.device);
  assert(l3noip.includes('FW1') || l3noip.includes('CORE'), '未填 IP 的三层设备（含防火墙）应提示 L3_NO_IP');
});

ok('2.12 导入别名：CSV 中「防火墙 / 傻瓜交换机」识别为正确设备类型', () => {
  const csv = ['name,type,vendor,ip', 'FW1,防火墙,huawei,10.0.0.1', 'SW-D,傻瓜交换机,, ', 'SW1,核心交换机,huawei,10.0.0.2'].join('\n');
  const topo = TC.importCsv(csv);
  const types = topo.devices.map((d) => d.type);
  assert(types.includes('firewall'), '防火墙别名应转换为 firewall');
  assert(types.includes('dumb_switch'), '傻瓜交换机别名应转换为 dumb_switch');
  assert(types.includes('core_switch'), '核心交换机别名仍应正常');
});

/* ============ 6. 静态检查 ============ */
ok('2.12 页面与脚本：设备面板含防火墙/傻瓜交换机、自动对齐按钮、layout.js 先于 g6-setup.js、网格背景与主题变量齐全', () => {
  const html = read('src/topology/index.html');
  const g6 = read('src/topology/js/g6-setup.js');
  const app = read('src/topology/js/app.js');
  const themeCss = read('src/topology/css/theme.css');
  const themeJs = read('src/topology/js/theme.js');
  assert(html.includes('data-device-type="firewall"') && /<span>防火墙<\/span>/.test(html), '设备面板应有防火墙');
  assert(html.includes('data-device-type="dumb_switch"') && /<span>傻瓜交换机<\/span>/.test(html), '设备面板应有傻瓜交换机');
  assert(html.includes('id="btn-auto-layout"') && /<span>自动对齐<\/span>/.test(html), '工具栏应有自动对齐按钮');
  assert(html.includes('id="net-params-section"'), '右侧网络参数区段应有可隐藏的 id');
  assert(html.indexOf('js/layout.js') > 0 && html.indexOf('js/layout.js') < html.indexOf('js/g6-setup.js'), 'layout.js 必须在 g6-setup.js 之前加载');
  assert(html.includes('吸附 24px 网格'), '状态栏应提示网格吸附');
  assert(/G6\.registerNode\('firewall'/.test(g6) && /G6\.registerNode\('dumb_switch'/.test(g6), '应注册防火墙与傻瓜交换机节点');
  assert(/node:dragend/.test(g6) && /TopoLayout\.snap/.test(g6), '节点拖动结束应吸附到网格');
  assert(/function setupTopoGrid/.test(g6) && /function drawTopoGrid/.test(g6) && /topo-grid-canvas/.test(g6), '应绘制随视口同步的网格背景');
  assert(/function autoLayoutGraph/.test(g6) && /computeLayeredLayout/.test(g6), '应实现分层自动对齐');
  assert(!/G6\.Grid\(/.test(g6), '不使用 G6 内置 Grid（颜色不可随主题）');
  assert(/btn-auto-layout/.test(app) && /autoLayoutGraph\(graph\)/.test(app), '自动对齐按钮应绑定 autoLayoutGraph');
  assert(/--grid-line-strong/.test(themeCss), '主题应定义主网格线颜色');
  const darkBlock = themeCss.slice(themeCss.indexOf('body[data-theme="dark"]'));
  assert(darkBlock.includes('--grid-line') && darkBlock.includes('--grid-line-strong'), '石墨主题应单独定义网格颜色');
  assert(/refreshTopoGrid/.test(themeJs), '主题切换应重绘网格');
  assert(/appVersion = '2\.13\.1'/.test(themeJs), '拓扑主题脚本版本应为 2.13.1');
});

ok('2.12 预置拓扑：坐标对齐 24px 网格并展示防火墙与傻瓜交换机', () => {
  const sb = loadBrowserSandbox();
  const presets = vm.runInContext('PresetTopologies', sb);
  const allTypes = [];
  Object.keys(presets).forEach((k) => {
    presets[k].nodes.forEach((n) => {
      allTypes.push(n.type);
      assert.strictEqual(n.x % 24, 0, k + ' 节点 ' + n.name + ' x 未对齐网格');
      assert.strictEqual(n.y % 24, 0, k + ' 节点 ' + n.name + ' y 未对齐网格');
    });
    assert(presets[k].links.length > 0, k + ' 应有连线');
  });
  assert(allTypes.includes('firewall'), '预置拓扑应展示防火墙');
  assert(allTypes.includes('dumb_switch'), '预置拓扑应展示傻瓜交换机');
});

ok('2.12 版本与文案：package/main/index 同步 2.12，关于弹窗说明新能力', () => {
  const pkg = require('./package.json');
  assert.strictEqual(pkg.version, '2.13.1', 'package.json 版本应为 2.13.1');
  assert(/test-enhance-212\.js/.test(pkg.scripts.test), 'npm test 应包含 2.12 测试');
  const main = read('src/main.js');
  assert(/ipcMain\.handle\('app:version', \(\) => '2\.13\.1'\)/.test(main), 'app:version 应为 2.13');
  assert(/title: 'openshell 2\.13\.1 · 网络拓扑配置工具'/.test(main), '拓扑窗口标题应为 2.13');
  const topoHtml = read('src/topology/index.html');
  assert(topoHtml.includes('openshell 2.13'), '拓扑页面标题应为 2.13');
  assert(/2\.13 新增/.test(topoHtml) && /防火墙/.test(topoHtml) && /傻瓜交换机/.test(topoHtml) && /24px 网格/.test(topoHtml), '关于弹窗应说明 2.12 新能力');
});

console.log('\n共 ' + passed.length + ' 项通过');
console.log('ENHANCE_212_ALL_PASS — 2.12 网格画布 / 自动对齐 / 防火墙 / 傻瓜交换机回归通过');
