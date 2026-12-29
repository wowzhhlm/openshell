/* ============================================================
   data.js — 设备类型定义、厂商列表、功能选项、统一数据结构
   所有拓扑节点的数据模型定义，预留命令生成所需字段
   ============================================================ */

/**
 * 设备类型定义表
 *
 * 统一节点数据模型 (每个节点包含以下字段):
 *   key       — 唯一 ID (自动生成)
 *   category  — 模板键 (对应 GoJS nodeTemplateMap)
 *   type      — 设备类型标识
 *   name      — 自定义设备名称
 *   vendor    — 厂商 (huawei | h3c | cisco | ruijie)
 *   ip        — 管理 IP
 *   gateway   — 网关地址
 *   mask      — 子网掩码
 *   vlan      — VLAN ID
 *   ports     — 端口总数
 *   usedPorts — 已占用端口列表 (由连线自动维护)
 */
const DeviceTypeDefs = {
  router: {
    slug:      'router',
    label:     '路由器',
    category:  'networking',
    defaultPorts: 8,
  },
  firewall: {
    slug:      'firewall',
    label:     '防火墙',
    category:  'security',
    defaultPorts: 8,
  },
  core_switch: {
    slug:      'core_switch',
    label:     '核心交换机',
    category:  'networking',
    defaultPorts: 48,
  },
  agg_switch: {
    slug:      'agg_switch',
    label:     '汇聚交换机',
    category:  'networking',
    defaultPorts: 24,
  },
  acc_switch: {
    slug:      'acc_switch',
    label:     '接入交换机',
    category:  'networking',
    defaultPorts: 24,
  },
  dumb_switch: {
    slug:      'dumb_switch',
    label:     '傻瓜交换机',
    category:  'networking',
    defaultPorts: 8,
    unmanaged: true,
  },
  pc: {
    slug:      'pc',
    label:     'PC',
    category:  'endpoint',
    defaultPorts: 1,
  },
  server: {
    slug:      'server',
    label:     '服务器',
    category:  'endpoint',
    defaultPorts: 2,
  },
  camera: {
    slug:      'camera',
    label:     '摄像头',
    category:  'surveillance',
    defaultPorts: 1,
  },
  nvr: {
    slug:      'nvr',
    label:     'NVR',
    category:  'surveillance',
    defaultPorts: 2,
  },
};

/** 左侧设备栏分类结构 (HTML 分组渲染) */
const DeviceCategories = [
  {
    name:  '网络设备',
    types: ['router', 'firewall', 'core_switch', 'agg_switch', 'acc_switch', 'dumb_switch'],
  },
  {
    name:  '终端设备',
    types: ['pc', 'server'],
  },
  {
    name:  '监控设备',
    types: ['camera', 'nvr'],
  },
];

/** 厂商列表 (slug 与模板文件名一一对应) */
const VendorList = [
  { slug: '',         label: '-- 请选择厂商 --' },
  { slug: 'huawei',   label: '华为 (Huawei)' },
  { slug: 'h3c',      label: 'H3C' },
  { slug: 'cisco',    label: '思科 (Cisco)' },
  { slug: 'ruijie',   label: '锐捷 (Ruijie)' },
  { slug: 'tplink',   label: 'TP-Link' },
  { slug: 'endpoint',  label: '终端/监控设备 (免CLI)' },
  { slug: 'unmanaged', label: '非网管设备（免CLI）' },
];

/** 终端/监控设备默认使用 'endpoint' 厂商(免CLI) */
function isEndpointDevice(type) {
  return ['pc','server','camera','nvr'].indexOf(type) >= 0;
}

/** 非网管设备（傻瓜交换机）：即插即用，无 CLI / 无管理 IP */
function isUnmanagedDevice(type) {
  return type === 'dumb_switch';
}

/** 免 CLI 配置的设备（终端/监控 + 非网管交换机） */
function isCliFreeDevice(type) {
  return isEndpointDevice(type) || isUnmanagedDevice(type);
}

/** 防火墙：三层安全设备（需要管理 IP 与安全策略） */
function isFirewallDevice(type) {
  return type === 'firewall';
}

/**
 * 构建拓扑画布上节点的显示标签
 * 格式: [厂商] 设备名称 VLAN:x
 * 终端设备不显示厂商标签
 */
function buildNodeDisplayLabel(data) {
  // 仅返回设备名, 厂商和 VLAN 由 g6-setup 的 _addNodeLabels 分别渲染
  return data.name || data.type || '';
}

/** 设备类别 → 模板类别映射 (路由类 / 交换类 / 终端类) */
const DeviceClassMap = {
  router:       'router',
  firewall:     'firewall',
  core_switch:  'switch',
  agg_switch:   'switch',
  acc_switch:   'switch',
  dumb_switch:  'unmanaged',
  pc:           'endpoint',
  server:       'endpoint',
  camera:       'endpoint',
  nvr:          'endpoint',
};

/** 交换机默认层级: 核心/汇聚=L3, 接入=L2 */
const DefaultSwitchLayer = {
  core_switch: 'l3',
  agg_switch:  'l3',
  acc_switch:  'l2',
};

/** 交换机层级选项 */
const SwitchLayerOptions = [
  { slug: 'l3', label: '三层交换机 (L3) — VLANIF 网关 + 路由' },
  { slug: 'l2', label: '二层交换机 (L2) — 仅 VLAN + 管理 IP' },
];

/** 批量功能勾选框（已接入声明式渲染引擎 engine.js） */
const FeatureList = [
  { slug: 'dhcp',         label: 'DHCP 服务（三层设备启用地址池 / 中继）' },
  { slug: 'anti_private', label: '防私接（端口安全）' },
  { slug: 'port_agg',     label: '端口聚合（Eth-Trunk / Port-channel）' },
  { slug: 'stp',          label: '生成树' },
  { slug: 'remote_mgmt',  label: '远程管理（SSH + SNMP）' },
  { slug: 'no_intercom',  label: '禁止互通（端口隔离）' },
  { slug: 'sec_baseline', label: '安全基线（AAA 本地管理员 / 关闭 Telnet / NTP / 日志 / 超时）' },
  { slug: 'static_route', label: '静态明细路由' },
  { slug: 'ospf',         label: 'OSPF 单区域（Area 0）' },
  { slug: 'vrrp',         label: 'VRRP / HSRP 冗余网关' },
];

/** 连线类型 (影响链路样式) */
const LinkTypes = [
  { slug: 'copper', label: '网线', color: '#64748B', dash: false },
  { slug: 'fiber',  label: '光纤', color: '#F59E0B', dash: true  },
];
let _currentLinkType = 'copper';  // 默认网线

/** 设备端口定义 (RJ45 电口 + SFP 光口)
 *  每个设备类型有 rj45 / optical 两个区段,
 *  生成端口选择列表时使用 */
const DevicePorts = {
  router: {
    rj45:    { count: 8,  start: 1,  end: 8,  label: 'RJ45 电口' },
    optical: { count: 2,  start: 9,  end: 10, label: 'SFP 光口' },
  },
  core_switch: {
    rj45:    { count: 48, start: 1,  end: 48, label: 'RJ45 电口' },
    optical: { count: 4,  start: 49, end: 52, label: 'SFP+ 光口' },
  },
  agg_switch: {
    rj45:    { count: 24, start: 1,  end: 24, label: 'RJ45 电口' },
    optical: { count: 4,  start: 25, end: 28, label: 'SFP+ 光口' },
  },
  acc_switch: {
    rj45:    { count: 24, start: 1,  end: 24, label: 'RJ45 电口' },
    optical: { count: 2,  start: 25, end: 26, label: 'SFP 光口' },
  },
  firewall: {
    rj45:    { count: 8,  start: 1,  end: 8,  label: 'RJ45 电口' },
    optical: { count: 2,  start: 9,  end: 10, label: 'SFP 光口' },
  },
  dumb_switch: {
    rj45:    { count: 8,  start: 1,  end: 8,  label: 'RJ45 电口' },
  },
  pc: {
    rj45:    { count: 1,  start: 1,  end: 1,  label: 'RJ45' },
  },
  server: {
    rj45:    { count: 2,  start: 1,  end: 2,  label: 'RJ45 电口' },
    optical: { count: 2,  start: 3,  end: 4,  label: 'SFP+ 光口' },
  },
  camera: {
    rj45:    { count: 1,  start: 1,  end: 1,  label: 'PoE 电口' },
  },
  nvr: {
    rj45:    { count: 2,  start: 1,  end: 2,  label: 'RJ45 电口' },
  },
};

/**
 * 获取某个设备类型的端口选项列表 (用于端口选择弹窗)
 * @returns [{port, label, category}]  — category: 'rj45' | 'optical'
 */
function getPortOptions(deviceType) {
  var ports = DevicePorts[deviceType];
  if (!ports) return [{ port: 1, label: 'Port 1', category: 'rj45' }];
  var list = [];
  ['rj45','optical'].forEach(function(cat) {
    var p = ports[cat];
    if (!p) return;
    for (var i = p.start; i <= p.end; i++) {
      list.push({ port: i, label: p.label + ' ' + i, category: cat });
    }
  });
  return list;
}

/** 端口命名前缀 (按设备类型，预留命令生成使用) */
const PortPrefix = {
  router:       'G0/0',
  firewall:     'G0/0',
  core_switch:  'G0/0',
  agg_switch:   'G0/0',
  acc_switch:   'G0/0',
  dumb_switch:  '',
  pc:           'ETH',
  server:       'ETH',
  camera:       'PoE',
  nvr:          'ETH',
};

/**
 * 工厂函数: 为指定设备类型创建默认节点数据
 */
function createNodeData(type, key) {
  const def = DeviceTypeDefs[type] || DeviceTypeDefs['pc'];
  // 网络设备按类型自动编号: 核心交换机-1, 核心交换机-2, ...
  var label = def.label;
  if (type === 'router' || type === 'firewall' || type === 'core_switch' || type === 'agg_switch' || type === 'acc_switch' || type === 'dumb_switch') {
    label = def.label + '-' + _nextDeviceNum(type);
  }
  var data = {
    key:      key,
    category: type,
    type:     type,
    name:     label,
    vendor:   isUnmanagedDevice(type) ? 'unmanaged' : (isEndpointDevice(type) ? 'endpoint' : ''),
    ip:       '',
    gateway:  '',
    mask:     '255.255.255.0',
    vlan:     '',
    ports:    def.defaultPorts,
  };
  // 交换机默认层级
  if (DefaultSwitchLayer[type]) {
    data.switchLayer = DefaultSwitchLayer[type];
  }
  return data;
}

/**
 * 构建设备面板模型数据 (分类用)
 */
function buildPaletteData() {
  const result = [];
  DeviceCategories.forEach(function(cat) {
    cat.types.forEach(function(type) {
      result.push({
        key:      'pal_' + type,
        category: type,
        type:     type,
        name:     DeviceTypeDefs[type].label,
      });
    });
  });
  return result;
}

/**
 * 常用案例预设 (预置拓扑)
 * 每个预设包含 nodes 和 links 数组，坐标已排好
 */
const PresetTopologies = {
  'campus_small': {
    label: '中小型园区网络',
    desc: '路由器 + 防火墙 + 核心/汇聚/接入交换机 + 傻瓜交换机 + PC/服务器（坐标已对齐 24px 网格）',
    nodes: [
      { type: 'router',       x: 600, y: 72,  name: '出口路由器' },
      { type: 'firewall',     x: 600, y: 192, name: '边界防火墙' },
      { type: 'core_switch',  x: 600, y: 312, name: '核心交换机' },
      { type: 'agg_switch',   x: 456, y: 432, name: '汇聚交换机-A' },
      { type: 'agg_switch',   x: 744, y: 432, name: '汇聚交换机-B' },
      { type: 'acc_switch',   x: 384, y: 552, name: '接入交换机-1' },
      { type: 'acc_switch',   x: 528, y: 552, name: '接入交换机-2' },
      { type: 'acc_switch',   x: 672, y: 552, name: '接入交换机-3' },
      { type: 'acc_switch',   x: 816, y: 552, name: '接入交换机-4' },
      { type: 'dumb_switch',  x: 816, y: 672, name: '傻瓜交换机-1' },
      { type: 'pc',           x: 312, y: 792, name: 'PC-01' },
      { type: 'pc',           x: 456, y: 792, name: 'PC-02' },
      { type: 'pc',           x: 528, y: 792, name: 'PC-03' },
      { type: 'pc',           x: 672, y: 792, name: 'PC-04' },
      { type: 'pc',           x: 744, y: 792, name: 'PC-05' },
      { type: 'pc',           x: 888, y: 792, name: 'PC-06' },
      { type: 'server',       x: 600, y: 792, name: '文件服务器' },
    ],
    links: [
      { from: 0, to: 1 }, { from: 1, to: 2 },
      { from: 2, to: 3 }, { from: 2, to: 4 },
      { from: 3, to: 5 }, { from: 3, to: 6 },
      { from: 4, to: 7 }, { from: 4, to: 8 },
      { from: 5, to: 10 }, { from: 5, to: 11 },
      { from: 6, to: 12 }, { from: 6, to: 16 },
      { from: 7, to: 13 },
      { from: 8, to: 9 },
      { from: 9, to: 14 }, { from: 9, to: 15 },
    ],
  },
  'surveillance': {
    label: '监控网络',
    desc: '路由器 + 防火墙 + 接入交换机 + 傻瓜 PoE 交换机 + 摄像头 + NVR',
    nodes: [
      { type: 'router',      x: 600, y: 72,  name: '出口路由器' },
      { type: 'firewall',    x: 600, y: 192, name: '边界防火墙' },
      { type: 'acc_switch',  x: 600, y: 312, name: '监控交换机' },
      { type: 'nvr',         x: 456, y: 432, name: 'NVR-主控' },
      { type: 'dumb_switch', x: 744, y: 432, name: '傻瓜PoE交换机' },
      { type: 'camera',      x: 552, y: 552, name: '摄像头-01' },
      { type: 'camera',      x: 648, y: 552, name: '摄像头-02' },
      { type: 'camera',      x: 744, y: 552, name: '摄像头-03' },
      { type: 'camera',      x: 840, y: 552, name: '摄像头-04' },
      { type: 'camera',      x: 936, y: 552, name: '摄像头-05' },
      { type: 'camera',      x: 1032, y: 552, name: '摄像头-06' },
    ],
    links: [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 3 }, { from: 2, to: 4 },
      { from: 4, to: 5 }, { from: 4, to: 6 }, { from: 4, to: 7 },
      { from: 4, to: 8 }, { from: 4, to: 9 }, { from: 4, to: 10 },
    ],
  },
  'office': {
    label: '办公网络',
    desc: '路由器 + 防火墙 + 汇聚/接入交换机 + PC + 服务器',
    nodes: [
      { type: 'router',      x: 600, y: 72,  name: '出口路由器' },
      { type: 'firewall',    x: 600, y: 192, name: '边界防火墙' },
      { type: 'agg_switch',  x: 600, y: 312, name: '汇聚交换机' },
      { type: 'acc_switch',  x: 456, y: 432, name: '接入交换机-A' },
      { type: 'acc_switch',  x: 744, y: 432, name: '接入交换机-B' },
      { type: 'pc',          x: 312, y: 552, name: 'PC-01' },
      { type: 'pc',          x: 456, y: 552, name: 'PC-02' },
      { type: 'pc',          x: 600, y: 552, name: 'PC-03' },
      { type: 'pc',          x: 744, y: 552, name: 'PC-04' },
      { type: 'pc',          x: 888, y: 552, name: 'PC-05' },
      { type: 'server',      x: 1032, y: 552, name: '应用服务器' },
    ],
    links: [
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 3 }, { from: 2, to: 4 },
      { from: 3, to: 5 }, { from: 3, to: 6 }, { from: 3, to: 7 },
      { from: 4, to: 8 }, { from: 4, to: 9 }, { from: 4, to: 10 },
    ],
  },
};

// 自增 ID 计数器
let _idCounter = 1;
// 设备序号计数器 (同类设备拖动多次自动编号)
var _deviceCounters = {};
function _nextDeviceNum(type) {
  if (!_deviceCounters[type]) _deviceCounters[type] = 0;
  return ++_deviceCounters[type];
}
function nextId() { return 'node_' + (_idCounter++); }
function resetIdCounter() { _idCounter = 1; _deviceCounters = {}; }
function setMaxId(arr) {
  let max = 0;
  arr.forEach(function(n) {
    const m = n.key && n.key.match(/node_(\d+)/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  _idCounter = max + 1;
}

/* ============================================================
   标准化配置对象 — 命令模板统一入参
   从节点数据和连线信息拼装，供所有厂商模板使用
   ============================================================ */
/**
 * 构建传给命令模板的标准化设备配置对象
 * @param {object} nodeData   — 节点的 model data
 * @param {array}  connections — getNodeConnections() 返回的连线数组
 * @returns {object} 标准配置对象
 *
 * 返回结构:
 *   type        — 设备类型标识 (router / core_switch / …)
 *   deviceClass — 模板类别 (router / switch / endpoint)
 *   name        — 自定义设备名称
 *   vendor      — 厂商标识 (huawei / h3c / cisco / …)
 *   ip          — 管理 IP
 *   gateway     — 网关地址
 *   mask        — 子网掩码
 *   vlan        — VLAN ID
 *   ports       — 端口总数
 *   connections — 互联端口列表 [{localPort, peerName, peerType, peerPort}, …]
 *   features    — 已勾选功能映射 {dhcp: true, stp: false, …}
 */
function buildDeviceConfig(nodeData, connections) {
  const dClass = DeviceClassMap[nodeData.type] || 'endpoint';

  // 收集功能勾选状态
  const features = {};
  FeatureList.forEach(function(f) {
    features[f.slug] = !!nodeData['feature_' + f.slug];
  });

  return {
    id:          nodeData.id || '',
    type:        nodeData.type,
    deviceClass: dClass,
    name:        nodeData.name || '',
    vendor:      nodeData.vendor || '',
    ip:          nodeData.ip || '',
    gateway:     nodeData.gateway || '',
    mask:        nodeData.mask || '255.255.255.0',
    vlan:        nodeData.vlan || '',
    switchLayer: nodeData.switchLayer || DefaultSwitchLayer[nodeData.type] || 'l2',
    customVlans: nodeData.customVlans || [],
    ports:       nodeData.ports || 0,
    connections: connections || [],
    features:    features,
  };
}
