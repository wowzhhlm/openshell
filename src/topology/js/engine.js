/* ============================================================
   engine.js — openshell 自研声明式多厂商配置渲染器（clean-room）
   ------------------------------------------------------------
   · 不复制任何第三方模板实现；按「厂商能力表 + 渲染器」输出配置
   · 覆盖 5 家厂商（华为 / H3C / 思科 / 锐捷 / TP-Link）× 路由 / 交换
   · 每个设备同时生成正向配置与反向回滚脚本（undo / no）
   · 安全默认值：不生成 community public；SNMP 团体名未设置时输出占位符
   · 路由与冗余：静态明细路由、OSPF 单区域、VRRP（华为/H3C/锐捷）/ HSRP（思科）
   · 可在浏览器 <script> 直接引用，也可在 Node 中 require 单测
   ============================================================ */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TopoEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var VERSION = '2.1.0';
  var COMMUNITY_PLACEHOLDER = 'CHANGE_ME_RO_COMMUNITY';
  var PASSWORD_PLACEHOLDER = 'CHANGE_ME_STRONG_PASSWORD';
  var NTP_PLACEHOLDER = 'ntp.example.internal';
  var LOG_PLACEHOLDER = 'log.example.internal';
  var WEAK_COMMUNITIES = ['public', 'private', '123456', 'admin', 'snmp', 'cisco', 'huawei', 'ro', 'read'];

  /* ---------------- 厂商能力矩阵 ---------------- */
  var CAPABILITIES = {
    huawei: { label: '华为 VRP', family: 'vrp', fwStyle: 'usg', ospf: true, vrrp: true, hsrp: false, snmp: true, aaa: true, ntp: true, logging: true, portSecurity: true, isolate: true, lacp: true, dhcpRelay: true, nat: true, acl: true, loopback: true, saveCmd: 'save', enter: 'system-view', exit: 'return', showCmd: 'display current-configuration' },
    h3c:    { label: 'H3C Comware', family: 'vrp', fwStyle: 'comware', ospf: true, vrrp: true, hsrp: false, snmp: true, aaa: true, ntp: true, logging: true, portSecurity: true, isolate: true, lacp: true, dhcpRelay: true, nat: true, acl: true, loopback: true, saveCmd: 'save', enter: 'system-view', exit: 'return', showCmd: 'display current-configuration' },
    cisco:  { label: '思科 IOS', family: 'ios', fwStyle: '', ospf: true, vrrp: false, hsrp: true, snmp: true, aaa: true, ntp: true, logging: true, portSecurity: true, isolate: true, lacp: true, dhcpRelay: true, nat: true, acl: true, loopback: true, saveCmd: 'write memory', enter: 'configure terminal', exit: 'end', showCmd: 'show running-config' },
    ruijie: { label: '锐捷 RGOS', family: 'ios', fwStyle: '', ospf: true, vrrp: true, hsrp: false, snmp: true, aaa: true, ntp: true, logging: true, portSecurity: true, isolate: true, lacp: true, dhcpRelay: true, nat: true, acl: true, loopback: true, saveCmd: 'write memory', enter: 'configure terminal', exit: 'end', showCmd: 'show running-config' },
    tplink: { label: 'TP-Link', family: 'ios', fwStyle: '', ospf: false, vrrp: false, hsrp: false, snmp: true, aaa: true, ntp: true, logging: true, portSecurity: false, isolate: false, lacp: false, dhcpRelay: false, nat: false, acl: false, loopback: true, saveCmd: 'write memory', enter: 'configure', exit: 'end', showCmd: 'show running-config' }
  };

  /* ---------------- 基础工具 ---------------- */
  function clean(v) {
    return String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function isValidIpv4(s) {
    if (typeof s !== 'string') return false;
    var p = s.trim().split('.');
    if (p.length !== 4) return false;
    for (var i = 0; i < 4; i++) {
      if (!/^\d{1,3}$/.test(p[i])) return false;
      var n = Number(p[i]);
      if (n < 0 || n > 255) return false;
      if (p[i].length > 1 && p[i].charAt(0) === '0') return false;
    }
    return true;
  }
  function ipToInt(ip) {
    var p = String(ip).trim().split('.');
    return ((Number(p[0]) << 24) | (Number(p[1]) << 16) | (Number(p[2]) << 8) | Number(p[3])) >>> 0;
  }
  function intToIp(n) {
    n = n >>> 0;
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  function maskToPrefix(mask) {
    if (!isValidIpv4(mask)) return 24;
    var n = ipToInt(mask), c = 0;
    while (n & 0x80000000) { c++; n = (n << 1) >>> 0; }
    return c;
  }
  function prefixToMask(p) {
    p = Math.max(0, Math.min(32, Number(p) || 0));
    return intToIp(p === 0 ? 0 : (0xFFFFFFFF << (32 - p)) >>> 0);
  }
  function networkOf(ip, mask) {
    if (!isValidIpv4(ip) || !isValidIpv4(mask)) return '';
    return intToIp((ipToInt(ip) & ipToInt(mask)) >>> 0);
  }
  function wildcardOf(mask) {
    if (!isValidIpv4(mask)) return '0.0.0.255';
    return intToIp((~ipToInt(mask)) >>> 0);
  }
  function sameSubnet(a, b, mask) {
    if (!isValidIpv4(a) || !isValidIpv4(b) || !isValidIpv4(mask)) return false;
    return ((ipToInt(a) & ipToInt(mask)) >>> 0) === ((ipToInt(b) & ipToInt(mask)) >>> 0);
  }
  function localGet(key) {
    try { if (typeof localStorage !== 'undefined' && localStorage) return localStorage.getItem(key); } catch (_) {}
    return null;
  }

  /* ---------------- 读取设备配置（与浏览器侧保持一致） ---------------- */
  function customVlansOf(cfg) {
    var saved = null;
    try { if (cfg.id) { var raw = localGet('vlan_' + cfg.id); if (raw) saved = JSON.parse(raw); } } catch (_) {}
    if (saved && saved.length) return saved.map(function (v) { return { id: String(v.id || ''), name: clean(v.name), desc: clean(v.desc), ip: clean(v.ip), mask: clean(v.mask) }; });
    if (cfg.customVlans && cfg.customVlans.length) return cfg.customVlans.map(function (v) { return { id: String(v.id || ''), name: clean(v.name), desc: clean(v.desc), ip: clean(v.ip), mask: clean(v.mask) }; });
    var g = (root && root.__savedCustomVlans) || null;
    if (g && g.length) return g.map(function (v) { return { id: String(v.id || ''), name: clean(v.name), desc: clean(v.desc), ip: clean(v.ip), mask: clean(v.mask) }; });
    return [];
  }
  function vlanIdsOf(cfg) {
    var cv = customVlansOf(cfg);
    var ids;
    if (cfg.switchLayer === 'l2') {
      ids = (cfg.allTopologyVlans && cfg.allTopologyVlans.length > 0) ? cfg.allTopologyVlans.slice() : (cfg.derivedVlans || []).slice();
      cv.forEach(function (v) { if (ids.indexOf(v.id) < 0) ids.push(v.id); });
    } else if (cv.length > 0) ids = cv.map(function (v) { return v.id; });
    else if (cfg.derivedVlans && cfg.derivedVlans.length > 0) ids = cfg.derivedVlans.slice();
    else if (cfg.vlansOnDevice && cfg.vlansOnDevice.length > 0) ids = cfg.vlansOnDevice.slice();
    else if (cfg.vlan) ids = String(cfg.vlan).split(',').map(function (v) { return v.trim(); }).filter(Boolean);
    else ids = ['1'];
    ids = ids.map(function (v) { return parseInt(v, 10); }).filter(function (v) { return v >= 1 && v <= 4094; });
    ids.sort(function (a, b) { return a - b; });
    if (ids.indexOf(1) < 0) ids.unshift(1);
    return ids.map(String);
  }
  function findCustomIp(cfg, vlanId) {
    var cv = customVlansOf(cfg);
    for (var i = 0; i < cv.length; i++) {
      if (String(cv[i].id) === String(vlanId) && isValidIpv4(cv[i].ip)) return cv[i].ip;
    }
    return '';
  }
  function findCustomMask(cfg, vlanId) {
    var cv = customVlansOf(cfg);
    for (var i = 0; i < cv.length; i++) {
      if (String(cv[i].id) === String(vlanId) && isValidIpv4(cv[i].mask)) return cv[i].mask;
    }
    return '';
  }
  function gatewayForVlan(ip, vlanId) {
    var vid = parseInt(vlanId, 10);
    if (isNaN(vid) || vid < 1 || vid > 4094) vid = 1;
    var seg3 = Math.floor(vid / 256), seg4 = vid % 256;
    if (isValidIpv4(ip)) {
      var p = ip.split('.');
      var third = Number(p[2]) + seg3;
      if (third <= 255) return p[0] + '.' + p[1] + '.' + third + '.' + seg4;
    }
    return '192.168.' + seg3 + '.' + seg4;
  }
  function epVlanOf(cfg, link) {
    if (link && link.peerVlan) return String(link.peerVlan);
    var cv = customVlansOf(cfg);
    if (cv.length > 0 && cv[0].id) return String(cv[0].id);
    if ((link && (link.peerType === 'camera' || link.peerType === 'nvr')) && cfg.vlansOnDevice && cfg.vlansOnDevice.length > 1) return String(cfg.vlansOnDevice[1]);
    return String(cfg.vlan || '1');
  }
  function snmpCommunityOf(cfg) {
    var c = clean(cfg.snmpCommunity || '');
    if (!c || WEAK_COMMUNITIES.indexOf(c.toLowerCase()) >= 0) return COMMUNITY_PLACEHOLDER;
    return c;
  }

  /** 仅本设备接口上的三层网段（管理 IP / 业务 VLANIF / Loopback） */
  function ownSubnets(cfg) {
    var list = [], seen = {};
    function add(ip, mask) {
      if (!isValidIpv4(ip) || !isValidIpv4(mask)) return;
      var net = networkOf(ip, mask), key = net + '/' + mask;
      if (seen[key]) return;
      seen[key] = 1;
      list.push({ net: net, mask: mask, wildcard: wildcardOf(mask) });
    }
    add(cfg.ip, cfg.mask || '255.255.255.0');
    customVlansOf(cfg).forEach(function (v) {
      if (v.ip) add(v.ip, v.mask || cfg.mask || '255.255.255.0');
    });
    if (cfg.loopback) add(cfg.loopback, '255.255.255.255');
    return list;
  }
  /** 本设备网段 + 全拓扑网段（静态明细路由候选） */
  function collectSubnets(cfg) {
    var list = ownSubnets(cfg), seen = {};
    list.forEach(function (s) { seen[s.net + '/' + s.mask] = 1; });
    (cfg.allSubnets || []).forEach(function (s) {
      if (!s || !s.net || !s.mask) return;
      var mask = isValidIpv4(s.mask) ? s.mask : '255.255.255.0';
      var net = isValidIpv4(s.net) ? networkOf(s.net, mask) : '';
      if (!net) return;
      var key = net + '/' + mask;
      if (seen[key]) return;
      seen[key] = 1;
      list.push({ net: net, mask: mask, wildcard: wildcardOf(mask) });
    });
    return list;
  }

  /* ---------------- Emitter：正向行 + 反向组 ---------------- */
  function Emitter(d) {
    this.d = d; this.lines = []; this.groups = []; this.ctx = null;
  }
  Emitter.prototype.note = function (t) { this.lines.push('! ' + t); };
  Emitter.prototype.blank = function () { this.lines.push(''); };
  Emitter.prototype.line = function (l) { this.lines.push((this.ctx ? ' ' : '') + l); };
  Emitter.prototype.raw = function (l) { this.lines.push(l); };
  Emitter.prototype.section = function (ctx) { this.ctx = ctx; this.lines.push(ctx); };
  Emitter.prototype.root = function () { this.ctx = null; };
  Emitter.prototype.inv = function (ctx, cmds) {
    var arr = (Array.isArray(cmds) ? cmds : [cmds]).filter(Boolean);
    if (arr.length) this.groups.push({ ctx: ctx || null, cmds: arr });
  };

  function buildRollback(d, em) {
    var out = [];
    d.enter.forEach(function (l) { out.push(l); });
    if (!em.groups.length) out.push('! 无需回滚的命令');
    for (var i = em.groups.length - 1; i >= 0; i--) {
      var g = em.groups[i];
      if (g.ctx) { out.push(g.ctx); g.cmds.forEach(function (c) { out.push(' ' + c); }); }
      else g.cmds.forEach(function (c) { out.push(c); });
    }
    out.push(d.exit);
    out.push('');
    return out.join('\n');
  }

  /* ============================================================
     方言 1：VRP 家族（华为 / H3C）
     ============================================================ */
  var VRP = {
    huawei: {
      family: 'vrp', enter: ['system-view'], exit: 'return',
      host: function (n) { return 'sysname ' + n; },
      phys: function (p) { return 'interface GigabitEthernet0/0/' + p; },
      svi: function (v) { return 'interface Vlanif ' + v; },
      loopback: 'interface LoopBack 0',
      vlanBatch: true,
      vlanBatchCmd: function (ids) { return 'vlan batch ' + ids.join(' '); },
      vlanBatchUndo: function (ids) { return 'undo vlan batch ' + ids.join(' '); },
      vlanCtx: function (v) { return 'vlan ' + v; },
      vlanRemove: function (v) { return 'undo vlan ' + v; },
      trunkAllow: function (ids) { return 'port trunk allow-pass vlan ' + ids; },
      trunkAllowUndo: function (ids) { return 'undo port trunk allow-pass vlan ' + ids; },
      accessVlan: function (v) { return 'port default vlan ' + v; },
      accessVlanUndo: function (v) { return 'undo port default vlan ' + v; },
      modeTrunk: 'port link-type trunk', modeTrunkUndo: 'undo port link-type',
      modeAccess: 'port link-type access', modeAccessUndo: 'undo port link-type',
      edgeOn: 'stp edged-port enable', edgeUndo: 'undo stp edged-port',
      shut: 'undo shutdown',
      aggIface: 'interface Eth-Trunk 1', aggExtra: 'mode lacp-static', aggUndo: 'undo interface Eth-Trunk 1',
      portSecOn: ['port-security enable', 'port-security max-mac-num 1'], portSecUndo: 'undo port-security enable',
      isolateOn: 'port-isolate enable', isolateUndo: 'undo port-isolate enable',
      stpEnable: 'stp enable', stpEnableUndo: 'undo stp enable',
      stpCore: 'stp root primary', stpCoreUndo: 'undo stp root primary',
      stpEdge: 'stp bpdu-protection',
      sshOn: 'stelnet server enable', sshUndo: 'undo stelnet server enable', telnetOff: 'undo telnet server enable',
      vtyCtx: 'user-interface vty 0 4', vtyAuth: 'authentication-mode aaa', vtyIn: 'protocol inbound ssh',
      snmpOn: 'snmp-agent', snmpVer: 'snmp-agent sys-info version v2c',
      snmpCommunity: function (c) { return 'snmp-agent community read ' + c; },
      snmpCommunityUndo: function (c) { return 'undo snmp-agent community read ' + c; },
      snmpUndo: 'undo snmp-agent',
      dhcpRelayEnable: 'dhcp enable', dhcpRelayUndo: 'undo dhcp enable',
      relaySelect: 'dhcp select relay', relayServer: function (ip) { return 'dhcp relay server-ip ' + ip; },
      dhcpPoolCtx: function (name) { return 'ip pool ' + name; },
      dhcpPoolUndo: function (name) { return 'undo ip pool ' + name; },
      dhcpMode: 'dhcp select global',
      ntp: function (s) { return 'ntp-service unicast-server ' + s; }, ntpUndo: function (s) { return 'undo ntp-service unicast-server ' + s; },
      loghost: function (h) { return 'info-center loghost ' + h; }, loghostUndo: function (h) { return 'undo info-center loghost ' + h; },
      ospfCtx: 'ospf 1', ospfUndo: 'undo ospf 1', ospfArea: 'area 0.0.0.0', ospfNet: function (n, w) { return 'network ' + n + ' ' + w; }, ospfRid: function (r) { return 'router-id ' + r; },
      vrrpOn: function (g, vip) { return 'vrrp vrid ' + g + ' virtual-ip ' + vip; },
      vrrpPrio: function (g, p) { return 'vrrp vrid ' + g + ' priority ' + p; },
      vrrpUndo: function (g) { return 'undo vrrp vrid ' + g; },
      aclNat: ['acl number 2000', ' rule 5 permit source %NET% %WC%'],
      natOut: 'nat outbound 2000', natOutUndo: 'undo nat outbound 2000', aclNatUndo: 'undo acl number 2000',
      aclCtx: ['acl number 3000', ' rule 5 permit ip source %NET% %WC%', ' rule 100 deny ip'], aclUndo: 'undo acl number 3000',
      defaultRoute: function (gw) { return 'ip route-static 0.0.0.0 0.0.0.0 ' + gw; },
      staticRoute: function (net, mask, gw) { return 'ip route-static ' + net + ' ' + mask + ' ' + gw; },
      staticRouteUndo: function (net, mask, gw) { return 'undo ip route-static ' + net + ' ' + mask + ' ' + gw; },
      l2gw: function (gw) { return 'ip route-static 0.0.0.0 0.0.0.0 ' + gw; },
      undo: function (l) { return 'undo ' + l; }
    },
    h3c: {
      family: 'vrp', enter: ['system-view'], exit: 'return',
      host: function (n) { return 'sysname ' + n; },
      phys: function (p) { return 'interface GigabitEthernet1/0/' + p; },
      svi: function (v) { return 'interface Vlan-interface ' + v; },
      loopback: 'interface LoopBack 0',
      vlanBatch: true,
      vlanBatchCmd: function (ids) { return 'vlan ' + ids.join(' '); },
      vlanBatchUndo: function (ids) { return 'undo vlan ' + ids.join(' '); },
      vlanCtx: function (v) { return 'vlan ' + v; },
      vlanRemove: function (v) { return 'undo vlan ' + v; },
      trunkAllow: function (ids) { return 'port trunk permit vlan ' + ids; },
      trunkAllowUndo: function (ids) { return 'undo port trunk permit vlan ' + ids; },
      accessVlan: function (v) { return 'port access vlan ' + v; },
      accessVlanUndo: function () { return 'undo port access vlan'; },
      modeTrunk: 'port link-type trunk', modeTrunkUndo: 'undo port link-type',
      modeAccess: 'port link-type access', modeAccessUndo: 'undo port link-type',
      edgeOn: 'stp edged-port enable', edgeUndo: 'undo stp edged-port',
      shut: 'undo shutdown',
      aggIface: 'interface Bridge-Aggregation 1', aggExtra: 'link-aggregation mode dynamic', aggUndo: 'undo interface Bridge-Aggregation 1',
      portSecOn: ['port-security enable', 'port-security max-mac-count 1'], portSecUndo: 'undo port-security enable',
      isolateOn: 'port-isolate enable group 1', isolateUndo: 'undo port-isolate enable group 1',
      stpEnable: 'stp global enable', stpEnableUndo: 'undo stp global enable',
      stpCore: 'stp root primary', stpCoreUndo: 'undo stp root primary',
      stpEdge: 'stp edged-port',
      sshOn: 'ssh server enable', sshUndo: 'undo ssh server enable', telnetOff: 'undo telnet server enable',
      vtyCtx: 'line vty 0 4', vtyAuth: 'authentication-mode scheme', vtyIn: 'protocol inbound ssh',
      snmpOn: 'snmp-agent', snmpVer: 'snmp-agent sys-info version v2c',
      snmpCommunity: function (c) { return 'snmp-agent community read ' + c; },
      snmpCommunityUndo: function (c) { return 'undo snmp-agent community read ' + c; },
      snmpUndo: 'undo snmp-agent',
      dhcpRelayEnable: 'dhcp enable', dhcpRelayUndo: 'undo dhcp enable',
      relaySelect: 'dhcp select relay', relayServer: function (ip) { return 'dhcp relay server-address ' + ip; },
      dhcpPoolCtx: function (name) { return 'dhcp server ip-pool ' + name; },
      dhcpPoolUndo: function (name) { return 'undo dhcp server ip-pool ' + name; },
      dhcpMode: '',
      ntp: function (s) { return 'ntp-service unicast-server ' + s; }, ntpUndo: function (s) { return 'undo ntp-service unicast-server ' + s; },
      loghost: function (h) { return 'info-center loghost ' + h; }, loghostUndo: function (h) { return 'undo info-center loghost ' + h; },
      ospfCtx: 'ospf 1', ospfUndo: 'undo ospf 1', ospfArea: 'area 0.0.0.0', ospfNet: function (n, w) { return 'network ' + n + ' ' + w; }, ospfRid: function (r) { return 'router-id ' + r; },
      vrrpOn: function (g, vip) { return 'vrrp vrid ' + g + ' virtual-ip ' + vip; },
      vrrpPrio: function (g, p) { return 'vrrp vrid ' + g + ' priority ' + p; },
      vrrpUndo: function (g) { return 'undo vrrp vrid ' + g; },
      aclNat: ['acl basic 2000', ' rule 0 permit source %NET% %WC%'],
      natOut: 'nat outbound 2000', natOutUndo: 'undo nat outbound 2000', aclNatUndo: 'undo acl basic 2000',
      aclCtx: ['acl advanced 3000', ' rule 5 permit ip source %NET% %WC%', ' rule 100 deny ip'], aclUndo: 'undo acl advanced 3000',
      defaultRoute: function (gw) { return 'ip route-static 0.0.0.0 0.0.0.0 ' + gw; },
      staticRoute: function (net, mask, gw) { return 'ip route-static ' + net + ' ' + mask + ' ' + gw; },
      staticRouteUndo: function (net, mask, gw) { return 'undo ip route-static ' + net + ' ' + mask + ' ' + gw; },
      l2gw: function (gw) { return 'ip route-static 0.0.0.0 0.0.0.0 ' + gw; },
      undo: function (l) { return 'undo ' + l; }
    }
  };

  /* ============================================================
     方言 2：IOS 家族（思科 / 锐捷 / TP-Link）
     ============================================================ */
  var IOS = {
    cisco: {
      family: 'ios', enter: ['enable', 'configure terminal'], exit: 'end',
      host: function (n) { return 'hostname ' + n; },
      phys: function (p) { return 'interface GigabitEthernet0/' + p; },
      svi: function (v) { return 'interface Vlan ' + v; },
      loopback: 'interface Loopback0',
      vlanBatch: false,
      vlanCtx: function (v) { return 'vlan ' + v; }, vlanRemove: function (v) { return 'no vlan ' + v; },
      modeTrunk: 'switchport mode trunk', modeTrunkUndo: 'switchport mode access',
      modeAccess: 'switchport mode access', modeAccessUndo: null,
      trunkEncapsulation: 'switchport trunk encapsulation dot1q',
      trunkAllow: function (ids) { return 'switchport trunk allowed vlan ' + ids; },
      trunkAllowUndo: function (ids) { return 'no switchport trunk allowed vlan ' + ids; },
      accessVlan: function (v) { return 'switchport access vlan ' + v; },
      accessVlanUndo: function (v) { return 'no switchport access vlan ' + v; },
      edgeOn: 'spanning-tree portfast', edgeUndo: 'no spanning-tree portfast',
      shut: 'no shutdown',
      aggIface: 'interface Port-channel1', aggExtra: '', aggUndo: 'no interface Port-channel1',
      portSecOn: ['switchport port-security', 'switchport port-security maximum 1', 'switchport port-security violation restrict'], portSecUndo: 'no switchport port-security',
      isolateOn: 'switchport protected', isolateUndo: 'no switchport protected',
      stpEnable: 'spanning-tree mode rapid-pvst', stpEnableUndo: 'no spanning-tree mode rapid-pvst',
      stpCore: 'spanning-tree vlan %VLAN% root primary', stpCoreUndo: 'no spanning-tree vlan %VLAN% root primary',
      stpEdge: 'spanning-tree portfast bpduguard default',
      sshOn: '', sshUndo: '', telnetOff: '',
      vtyCtx: 'line vty 0 4', vtyAuth: 'login local', vtyIn: 'transport input ssh',
      snmpOn: '', snmpVer: '',
      snmpCommunity: function (c) { return 'snmp-server community ' + c + ' RO'; },
      snmpCommunityUndo: function (c) { return 'no snmp-server community ' + c + ' RO'; },
      snmpUndo: '',
      dhcpPoolCtx: function (name) { return 'ip dhcp pool ' + name; },
      dhcpPoolUndo: function (name) { return 'no ip dhcp pool ' + name; },
      dhcpMode: '', dhcpEnableGlobal: 'service dhcp',
      relaySelect: '', relayServer: function (ip) { return 'ip helper-address ' + ip; },
      ntp: function (s) { return 'ntp server ' + s; }, ntpUndo: function (s) { return 'no ntp server ' + s; },
      loghost: function (h) { return 'logging host ' + h; }, loghostUndo: function (h) { return 'no logging host ' + h; },
      ospfCtx: 'router ospf 1', ospfUndo: 'no router ospf 1', ospfArea: '', ospfNet: function (n, w) { return 'network ' + n + ' ' + w + ' area 0'; }, ospfRid: function (r) { return 'router-id ' + r; },
      hsrp: true,
      hsrpOn: function (g, vip) { return 'standby ' + g + ' ip ' + vip; },
      hsrpPrio: function (g, p) { return 'standby ' + g + ' priority ' + p; },
      hsrpPreempt: function (g) { return 'standby ' + g + ' preempt'; },
      hsrpUndo: function (g) { return 'no standby ' + g; },
      aclNat: ['access-list 1 permit %NET% %WC%'],
      natOut: 'ip nat outside', natOutUndo: 'no ip nat outside', aclNatUndo: 'no access-list 1',
      aclCtx: ['access-list 100 permit ip %NET% %WC% any', 'access-list 100 deny ip any any'], aclUndo: 'no access-list 100',
      defaultRoute: function (gw) { return 'ip route 0.0.0.0 0.0.0.0 ' + gw; },
      staticRoute: function (net, mask, gw) { return 'ip route ' + net + ' ' + mask + ' ' + gw; },
      staticRouteUndo: function (net, mask, gw) { return 'no ip route ' + net + ' ' + mask + ' ' + gw; },
      l2gw: function (gw) { return 'ip default-gateway ' + gw; },
      undo: function (l) { return 'no ' + l; }
    },
    ruijie: {
      family: 'ios', enter: ['enable', 'configure terminal'], exit: 'end',
      host: function (n) { return 'hostname ' + n; },
      phys: function (p) { return 'interface GigabitEthernet0/' + p; },
      svi: function (v) { return 'interface Vlan ' + v; },
      loopback: 'interface Loopback0',
      vlanBatch: false,
      vlanCtx: function (v) { return 'vlan ' + v; }, vlanRemove: function (v) { return 'no vlan ' + v; },
      modeTrunk: 'switchport mode trunk', modeTrunkUndo: 'switchport mode access',
      modeAccess: 'switchport mode access', modeAccessUndo: null,
      trunkEncapsulation: '',
      trunkAllow: function (ids) { return 'switchport trunk allowed vlan add ' + ids; },
      trunkAllowUndo: function (ids) { return 'no switchport trunk allowed vlan ' + ids; },
      accessVlan: function (v) { return 'switchport access vlan ' + v; },
      accessVlanUndo: function (v) { return 'no switchport access vlan ' + v; },
      edgeOn: 'spanning-tree portfast enable', edgeUndo: 'no spanning-tree portfast enable',
      shut: 'no shutdown',
      aggIface: 'interface AggregatePort 1', aggExtra: '', aggUndo: 'no interface AggregatePort 1',
      portSecOn: ['switchport port-security', 'switchport port-security maximum 1'], portSecUndo: 'no switchport port-security',
      isolateOn: 'switchport protected', isolateUndo: 'no switchport protected',
      stpEnable: 'spanning-tree', stpEnableUndo: 'no spanning-tree',
      stpCore: 'spanning-tree priority 0', stpCoreUndo: 'no spanning-tree priority 0',
      stpEdge: 'spanning-tree portfast bpduguard default',
      sshOn: 'enable service ssh-server', sshUndo: 'no enable service ssh-server', telnetOff: 'no enable service telnet-server',
      vtyCtx: 'line vty 0 4', vtyAuth: 'login local', vtyIn: 'transport input ssh',
      snmpOn: '', snmpVer: '',
      snmpCommunity: function (c) { return 'snmp-server community ' + c + ' ro'; },
      snmpCommunityUndo: function (c) { return 'no snmp-server community ' + c + ' ro'; },
      snmpUndo: '',
      dhcpPoolCtx: function (name) { return 'ip dhcp pool ' + name; },
      dhcpPoolUndo: function (name) { return 'no ip dhcp pool ' + name; },
      dhcpMode: '', dhcpEnableGlobal: 'service dhcp',
      relaySelect: '', relayServer: function (ip) { return 'ip helper-address ' + ip; },
      ntp: function (s) { return 'ntp server ' + s; }, ntpUndo: function (s) { return 'no ntp server ' + s; },
      loghost: function (h) { return 'logging server ' + h; }, loghostUndo: function (h) { return 'no logging server ' + h; },
      ospfCtx: 'router ospf 1', ospfUndo: 'no router ospf 1', ospfArea: '', ospfNet: function (n, w) { return 'network ' + n + ' ' + w + ' area 0'; }, ospfRid: function (r) { return 'router-id ' + r; },
      vrrp: true,
      vrrpOn: function (g, vip) { return 'vrrp ' + g + ' ip ' + vip; },
      vrrpPrio: function (g, p) { return 'vrrp ' + g + ' priority ' + p; },
      vrrpUndo: function (g) { return 'no vrrp ' + g; },
      aclNat: ['ip access-list standard 1', ' permit %NET% %WC%'],
      natOut: 'ip nat outside', natOutUndo: 'no ip nat outside', aclNatUndo: 'no ip access-list standard 1',
      aclCtx: ['ip access-list extended 100', ' permit ip %NET% %WC% any', ' deny ip any any'], aclUndo: 'no ip access-list extended 100',
      defaultRoute: function (gw) { return 'ip route 0.0.0.0 0.0.0.0 ' + gw; },
      staticRoute: function (net, mask, gw) { return 'ip route ' + net + ' ' + mask + ' ' + gw; },
      staticRouteUndo: function (net, mask, gw) { return 'no ip route ' + net + ' ' + mask + ' ' + gw; },
      l2gw: function (gw) { return 'ip default-gateway ' + gw; },
      undo: function (l) { return 'no ' + l; }
    },
    tplink: {
      family: 'ios', enter: ['enable', 'configure'], exit: 'end',
      host: function (n) { return 'hostname ' + n; },
      phys: function (p) { return 'interface gigabitEthernet 1/0/' + p; },
      svi: function (v) { return 'interface vlan ' + v; },
      loopback: 'interface loopback 0',
      vlanBatch: false,
      vlanCtx: function (v) { return 'vlan ' + v; }, vlanRemove: function (v) { return 'no vlan ' + v; },
      modeTrunk: 'switchport mode trunk', modeTrunkUndo: 'switchport mode access',
      modeAccess: 'switchport mode access', modeAccessUndo: null,
      trunkEncapsulation: '',
      trunkAllow: function (ids) { return 'switchport trunk allowed vlan ' + ids; },
      trunkAllowUndo: function (ids) { return 'no switchport trunk allowed vlan ' + ids; },
      accessVlan: function (v) { return 'switchport access vlan ' + v; },
      accessVlanUndo: function (v) { return 'no switchport access vlan ' + v; },
      edgeOn: '', edgeUndo: '',
      shut: '',
      aggIface: '', aggExtra: '', aggUndo: '',
      portSecOn: [], portSecUndo: '',
      isolateOn: '', isolateUndo: '',
      stpEnable: 'spanning-tree enable', stpEnableUndo: 'no spanning-tree enable',
      stpCore: '', stpCoreUndo: '', stpEdge: '',
      sshOn: 'ip ssh server', sshUndo: 'no ip ssh server', telnetOff: '',
      vtyCtx: 'line vty 0 4', vtyAuth: 'login local', vtyIn: 'transport input ssh',
      snmpOn: '', snmpVer: '',
      snmpCommunity: function (c) { return 'snmp-server community ' + c + ' ro'; },
      snmpCommunityUndo: function (c) { return 'no snmp-server community ' + c + ' ro'; },
      snmpUndo: '',
      dhcpPoolCtx: function (name) { return 'ip dhcp server pool ' + name; },
      dhcpPoolUndo: function (name) { return 'no ip dhcp server pool ' + name; },
      dhcpMode: '', dhcpEnableGlobal: '',
      relaySelect: '', relayServer: function () { return ''; },
      ntp: function (s) { return 'ntp server ' + s; }, ntpUndo: function (s) { return 'no ntp server ' + s; },
      loghost: function (h) { return 'logging host ' + h; }, loghostUndo: function (h) { return 'no logging host ' + h; },
      ospfCtx: '', ospfUndo: '', ospfArea: '', ospfNet: function () { return ''; }, ospfRid: function () { return ''; },
      aclNat: [], natOut: '', natOutUndo: '', aclNatUndo: '',
      aclCtx: [], aclUndo: '',
      defaultRoute: function (gw) { return 'ip route 0.0.0.0 0.0.0.0 ' + gw; },
      staticRoute: function (net, mask, gw) { return 'ip route ' + net + ' ' + mask + ' ' + gw; },
      staticRouteUndo: function (net, mask, gw) { return 'no ip route ' + net + ' ' + mask + ' ' + gw; },
      l2gw: function (gw) { return 'ip default-gateway ' + gw; },
      undo: function (l) { return 'no ' + l; }
    }
  };

  function dialectOf(vendor) {
    return VRP[vendor] || IOS[vendor] || null;
  }

  /* ============================================================
     渲染器（VRP / IOS 两个家族共用一套流程，差异在方言字段）
     ============================================================ */

  function pickRid(cfg, loopback) {
    if (isValidIpv4(cfg.routerId)) return cfg.routerId;
    if (isValidIpv4(loopback)) return loopback;
    if (isValidIpv4(cfg.ip)) return cfg.ip;
    if (cfg.customVlans) {
      for (var i = 0; i < cfg.customVlans.length; i++) if (isValidIpv4(cfg.customVlans[i].ip)) return cfg.customVlans[i].ip;
    }
    return '1.1.1.1';
  }
  function vrrpInfo(cfg, vid, ip, mask) {
    var vip = '';
    if (isValidIpv4(cfg.gateway) && isValidIpv4(mask) && sameSubnet(cfg.gateway, ip, mask) && cfg.gateway !== ip) vip = cfg.gateway;
    if (!vip && isValidIpv4(ip) && isValidIpv4(mask)) {
      var netInt = ipToInt(networkOf(ip, mask));
      var cand = intToIp((netInt + 1) >>> 0);
      if (cand === ip) cand = intToIp((netInt + 2) >>> 0);
      vip = cand;
    }
    var n = parseInt(vid, 10) || 1;
    var group = n > 255 ? ((n % 255) || 1) : n;
    var prio = (cfg.isCore || cfg.type === 'router') ? 120 : 100;
    return { group: String(group), vip: vip || ip, priority: String(prio) };
  }
  function validLinkPort(p) { return String(p == null ? '' : p).trim(); }

  /* ---------------- 防火墙安全域与策略（华为 USG / H3C SecPath） ---------------- */
  function fwIfaceOf(d, link) {
    var p = validLinkPort(link && link.localPort) || '1';
    return String(d.phys(p)).replace(/^interface\s+/i, '');
  }
  function emitFirewallPolicy(vendor, caps, d, em, cfg) {
    var style = caps.fwStyle || '';
    em.root();
    if (!style) {
      em.note('防火墙：' + (caps.label || vendor) + ' 的安全域/策略命令与路由器不同，请按具体型号配置；以上为接口、路由与基线部分');
      return;
    }
    var untrust = [], trust = [];
    function push(arr, v) { if (v && arr.indexOf(v) < 0) arr.push(v); }
    (cfg.uplinks || []).forEach(function (l) { push(untrust, fwIfaceOf(d, l)); });
    (cfg.downlinks || []).forEach(function (l) { push(trust, fwIfaceOf(d, l)); });
    (cfg.peerDevices || []).forEach(function (l) { push(l.peerType === 'router' ? untrust : trust, fwIfaceOf(d, l)); });
    if (!untrust.length && !trust.length) {
      em.note('防火墙：未检测到上下行物理链路，未生成安全域绑定（请连线后重新生成）');
      return;
    }
    em.note('防火墙安全域与安全策略：默认拒绝，仅放行 trust → untrust' + (style === 'usg' ? '（华为 USG 语法）' : '（H3C SecPath 语法）'));
    em.root();
    if (style === 'usg') {
      if (trust.length) {
        em.section('firewall zone trust');
        trust.forEach(function (i) { em.line('add interface ' + i); });
        em.inv('firewall zone trust', trust.map(function (i) { return 'undo add interface ' + i; }));
        em.root();
      }
      if (untrust.length) {
        em.section('firewall zone untrust');
        untrust.forEach(function (i) { em.line('add interface ' + i); });
        em.inv('firewall zone untrust', untrust.map(function (i) { return 'undo add interface ' + i; }));
        em.root();
      }
      if (trust.length) {
        em.section('security-policy');
        em.line('rule name trust_to_untrust');
        em.line(' source-zone trust');
        em.line(' destination-zone untrust');
        em.line(' action permit');
        em.inv('security-policy', ['undo rule name trust_to_untrust']);
        em.root();
      }
      if (!untrust.length) em.note('提示：未检测到通向路由器的上行链路，策略仅绑定 trust 域，请核对 untrust 接口');
    } else if (style === 'comware') {
      if (trust.length) {
        em.section('security-zone trust');
        trust.forEach(function (i) { em.line('import interface ' + i); });
        em.inv('security-zone trust', trust.map(function (i) { return 'undo import interface ' + i; }));
        em.root();
      }
      if (untrust.length) {
        em.section('security-zone untrust');
        untrust.forEach(function (i) { em.line('import interface ' + i); });
        em.inv('security-zone untrust', untrust.map(function (i) { return 'undo import interface ' + i; }));
        em.root();
      }
      if (trust.length) {
        em.section('security-policy ip');
        em.line('rule name trust_to_untrust');
        em.line(' source-zone trust');
        em.line(' destination-zone untrust');
        em.line(' action pass');
        em.inv('security-policy ip', ['undo rule name trust_to_untrust']);
        em.root();
      }
      if (!untrust.length) em.note('提示：未检测到通向路由器的上行链路，策略仅绑定 trust 域，请核对 untrust 接口');
    }
  }

  function renderDevice(vendor, kind, cfg) {
    var d = dialectOf(vendor);
    if (!d) {
      return { forward: '', rollback: '' };
    }
    var caps = CAPABILITIES[vendor] || {};
    var em = new Emitter(d);
    var isSwitch = kind === 'switch';
    var isFirewall = kind === 'firewall';
    var isL3 = isSwitch ? ((cfg.switchLayer || 'l3') === 'l3') : true;
    var f = cfg.features || {};
    var ip = clean(cfg.ip), mask = isValidIpv4(cfg.mask) ? cfg.mask : '255.255.255.0';
    var vlans = vlanIdsOf(cfg);
    var custom = customVlansOf(cfg);
    var allV = (cfg.allTopologyVlans && cfg.allTopologyVlans.length) ? cfg.allTopologyVlans.map(String) : vlans;
    var trunkVlans = allV.filter(function (v) { return String(v) !== '1'; });
    var trunkArg = trunkVlans.length ? (d.family === 'ios' ? trunkVlans.join(',') : trunkVlans.join(' ')) : '1';
    var mgmtVlan = isSwitch ? '1' : String(cfg.vlan || '1').split(',')[0].trim() || '1';
    var community = snmpCommunityOf(cfg);
    var usedPorts = {};
    var loopIp = isValidIpv4(cfg.loopback) ? cfg.loopback : '';

    function portFree(ctx, port) {
      var k = String(port);
      if (usedPorts[k]) return false;
      usedPorts[k] = ctx || 1;
      return true;
    }

    /* ---- 头部 ---- */
    d.enter.forEach(function (l) { em.line(l); });
    em.line(d.host(cfg.name || (isSwitch ? 'Switch' : 'Router')));
    em.root();

    /* ---- VLAN 创建 ---- */
    var batchVlans = vlans.filter(function (v) { return String(v) !== '1'; });
    em.blank();
    em.root();
    if (batchVlans.length) {
      if (d.vlanBatch) {
        em.root();
        em.line(d.vlanBatchCmd(batchVlans));
        em.inv(null, [d.vlanBatchUndo(batchVlans)]);
        custom.forEach(function (v) {
          if (String(v.id) === '1' || !v.name) return;
          em.section(d.vlanCtx(v.id));
          em.line('name ' + clean(v.name));
        });
        em.root();
      } else {
        batchVlans.forEach(function (v) {
          var cv = custom.filter(function (c) { return String(c.id) === String(v); })[0];
          em.section(d.vlanCtx(v));
          if (cv && cv.name) em.line('name ' + clean(cv.name));
          em.inv(null, [d.vlanRemove(v)]);
          em.root();
        });
      }
    }

    /* ---- 三层接口：管理 / 业务 VLANIF ---- */
    function emitVlanif(vid, vlanIp, vmask, opts) {
      opts = opts || {};
      if (!isValidIpv4(vlanIp)) vlanIp = gatewayForVlan(ip, vid);
      if (!isValidIpv4(vmask)) vmask = mask;
      var iface = d.svi(vid);
      em.section(iface);
      em.line('ip address ' + vlanIp + ' ' + vmask);
      if (d.shut) em.line(d.shut);
      var inv = [d.undo('ip address')];
      if (opts.relay) {
        if (d.relaySelect) { em.line(d.relaySelect); inv.push(d.undo(d.relaySelect)); }
        var srv = d.relayServer(opts.relay);
        if (srv) { em.line(srv); inv.push(d.undo(srv)); }
      }
      if (opts.dhcpMode && d.dhcpMode) {
        em.line(d.dhcpMode);
        inv.push(d.undo(d.dhcpMode));
      }
      if (opts.vrrp) {
        if (caps.vrrp && d.vrrpOn) {
          em.line(d.vrrpOn(opts.vrrp.group, opts.vrrp.vip));
          em.line(d.vrrpPrio(opts.vrrp.group, opts.vrrp.priority));
          inv.push(d.vrrpUndo(opts.vrrp.group));
        } else if (caps.hsrp && d.hsrpOn) {
          em.line(d.hsrpOn(opts.vrrp.group, opts.vrrp.vip));
          em.line(d.hsrpPrio(opts.vrrp.group, opts.vrrp.priority));
          em.line(d.hsrpPreempt(opts.vrrp.group));
          inv.push(d.hsrpUndo(opts.vrrp.group));
        }
      }
      em.inv(iface, inv);
      em.root();
    }

    function relayTarget() {
      return clean(cfg.dhcpRelayServer || cfg.gateway || ip || '192.168.1.1');
    }

    if (isSwitch) {
      if (isL3) {
        em.note('管理接口（VLAN 1）');
        emitVlanif('1', ip || '192.168.1.1', mask, {
          vrrp: f.vrrp ? vrrpInfo(cfg, '1', ip || '192.168.1.1', mask) : null
        });
        var seenVl = {};
        custom.forEach(function (v) {
          if (String(v.id) === '1' || seenVl[String(v.id)]) return;
          seenVl[String(v.id)] = 1;
          var vip = v.ip || findCustomIp(cfg, v.id) || gatewayForVlan(ip, v.id);
          var vm = v.mask || findCustomMask(cfg, v.id) || mask;
          emitVlanif(v.id, vip, vm, {
            relay: (f.dhcp && caps.dhcpRelay) ? relayTarget() : null,
            vrrp: f.vrrp ? vrrpInfo(cfg, v.id, vip, vm) : null
          });
        });
        if (custom.length === 0) {
          vlans.forEach(function (v) {
            if (String(v) === '1') return;
            var vip = findCustomIp(cfg, v) || gatewayForVlan(ip, v);
            var vm = findCustomMask(cfg, v) || mask;
            emitVlanif(v, vip, vm, {
              relay: (f.dhcp && caps.dhcpRelay) ? relayTarget() : null,
              vrrp: f.vrrp ? vrrpInfo(cfg, v, vip, vm) : null
            });
          });
        }
        if (f.dhcp && caps.dhcpRelay) {
          em.root();
          em.line(d.dhcpRelayEnable);
          em.inv(null, [d.dhcpRelayUndo]);
        }
        if (d.family === 'ios' && vendor !== 'tplink') {
          // 思科 / 锐捷三层交换机需要显式开启路由
          em.root();
          em.line('ip routing');
          em.inv(null, ['no ip routing']);
          em.root();
        }
        em.root();
        // 三层交换机默认路由：仅在勾选静态明细路由且填写了网关时输出
        if (f.static_route && isValidIpv4(cfg.gateway)) {
          em.line(d.defaultRoute(cfg.gateway));
          em.inv(null, [d.staticRouteUndo('0.0.0.0', '0.0.0.0', cfg.gateway)]);
        }
      } else {
        em.note('二层交换机管理地址');
        emitVlanif('1', ip || '192.168.1.254', mask, {});
        var l2gw = clean(cfg.gateway || cfg.derivedGateway || '');
        if (isValidIpv4(l2gw)) {
          em.root();
          em.line(d.l2gw(l2gw));
          em.inv(null, [d.undo(d.l2gw(l2gw))]);
        }
      }
    } else {
      /* 路由器：管理接口 + 下行三层接口 */
      if (mgmtVlan !== '1' && d.family === 'vrp') {
        em.section(d.vlanCtx(mgmtVlan));
        em.inv(null, [d.vlanRemove(mgmtVlan)]);
        em.root();
      }
      emitVlanif(mgmtVlan, ip || (d.family === 'vrp' ? '' : ''), mask, {
        relay: (f.dhcp && caps.dhcpRelay) ? relayTarget() : null,
        dhcpMode: '',
        vrrp: f.vrrp ? vrrpInfo(cfg, mgmtVlan, ip || gatewayForVlan('192.168.1.1', mgmtVlan), mask) : null
      });
      // 业务 VLANIF（路由器上用户自定义的 VLAN）
      custom.forEach(function (v) {
        if (String(v.id) === mgmtVlan || !isValidIpv4(v.ip)) return;
        emitVlanif(v.id, v.ip, v.mask || mask, {
          relay: (f.dhcp && caps.dhcpRelay) ? relayTarget() : null,
          vrrp: f.vrrp ? vrrpInfo(cfg, v.id, v.ip, v.mask || mask) : null
        });
      });
    }

    /* ---- Loopback ---- */
    if (loopIp && caps.loopback) {
      em.section(d.loopback);
      em.line('ip address ' + loopIp + ' 255.255.255.255');
      em.inv(null, [d.undo(d.loopback)]);
      em.root();
    }

    /* ---- 路由器下行 / 交换机 Trunk / 接入端口 ---- */
    function emitDesc(label, peer) {
      if (d.family === 'vrp' || d.family === 'ios') em.line('description ' + label + '_to_' + clean(peer));
    }

    if (!isSwitch) {
      var downs = (cfg.downlinks || []).concat(cfg.peerDevices || []);
      downs.forEach(function (link) {
        var port = validLinkPort(link.localPort) || '1';
        if (!portFree('down', port)) return;
        em.section(d.phys(port));
        emitDesc('Downlink', link.peerName);
        var dip = ip ? addLastOctet(ip, parseInt(port, 10) || 1) : ('172.16.' + (parseInt(port, 10) || 1) + '.1');
        em.line('ip address ' + dip + ' ' + mask);
        if (d.shut) em.line(d.shut);
        if (f.nat && caps.nat && d.natOut) { em.line(d.natOut); em.inv(d.phys(port), [d.natOutUndo]); }
        em.inv(d.phys(port), [d.undo('ip address')]);
        em.root();
      });
    }

    var peerLinks = isSwitch ? (cfg.peerDevices || []) : [];
    function emitTrunk(link, label) {
      var port = validLinkPort(link.localPort) || '1';
      if (!portFree('trunk', port)) return;
      var iface = d.phys(port);
      em.section(iface);
      emitDesc(label, link.peerName);
      em.line(d.modeTrunk);
      if (d.trunkEncapsulation) em.line(d.trunkEncapsulation);
      em.line(d.trunkAllow(trunkArg));
      if (d.shut) em.line(d.shut);
      var inv = [];
      if (d.trunkAllowUndo) inv.push(d.trunkAllowUndo(trunkArg));
      if (d.modeTrunkUndo) inv.push(d.modeTrunkUndo);
      em.inv(iface, inv.length ? inv : [d.trunkAllowUndo(trunkArg)]);
      em.root();
    }
    (cfg.uplinks || []).forEach(function (l) { emitTrunk(l, 'Uplink'); });
    peerLinks.forEach(function (l) { emitTrunk(l, 'Peer'); });
    (cfg.downlinks || []).forEach(function (l) { emitTrunk(l, 'Downlink'); });

    (cfg.endpoints || []).forEach(function (link) {
      var port = validLinkPort(link.localPort) || '1';
      if (!portFree('access', port)) return;
      var iface = d.phys(port);
      var v = epVlanOf(cfg, link);
      em.section(iface);
      emitDesc('Access', link.peerName);
      em.line(d.modeAccess);
      em.line(d.accessVlan(v));
      if (d.edgeOn) em.line(d.edgeOn);
      if (d.shut) em.line(d.shut);
      var inv = [d.accessVlanUndo(v)];
      if (f.anti_private && caps.portSecurity && d.portSecOn.length) {
        d.portSecOn.forEach(function (l) { em.line(l); });
        inv.push(d.portSecUndo);
      }
      if (f.no_intercom && caps.isolate && d.isolateOn) {
        em.line(d.isolateOn);
        inv.push(d.isolateUndo);
      }
      em.inv(iface, inv);
      em.root();
    });

    /* ---- 端口聚合 ---- */
    if (f.port_agg && caps.lacp && d.aggIface) {
      em.note('端口聚合（LACP）');
      em.section(d.aggIface);
      em.line(d.modeTrunk);
      em.line(d.trunkAllow(trunkArg));
      if (d.aggExtra) em.line(d.aggExtra);
      em.inv(null, [d.aggUndo]);
      em.root();
    } else if (f.port_agg && !caps.lacp) {
      em.note('提示：当前厂商不支持本模板的端口聚合，已跳过');
    }

    /* ---- 生成树 ---- */
    if (f.stp) {
      em.note('生成树');
      em.root();
      if (d.stpEnable) { em.line(d.stpEnable); em.inv(null, [d.stpEnableUndo]); }
      if (isSwitch && isL3 && cfg.isCore && d.stpCore) {
        em.line(d.stpCore.replace('%VLAN%', trunkArg));
        em.inv(null, [d.stpCoreUndo.replace('%VLAN%', trunkArg)]);
      } else if (d.stpEdge) {
        em.line(d.stpEdge);
      }
      em.root();
    }

    /* ---- DHCP 服务（服务器池，路由器 / 三层网关）---- */
    if (f.dhcp && isL3) {
      var poolList = [];
      if (!isSwitch) {
        poolList.push({ name: 'vlan' + mgmtVlan, ip: ip || gatewayForVlan('192.168.1.1', mgmtVlan), mask: mask });
        custom.forEach(function (v) {
          if (String(v.id) === mgmtVlan || !isValidIpv4(v.ip)) return;
          poolList.push({ name: 'vlan' + v.id, ip: v.ip, mask: v.mask || mask });
        });
      }
      if (poolList.length && d.family === 'vrp') {
        em.note('DHCP 地址池');
        em.root();
        poolList.forEach(function (p) {
          var pool = d.dhcpPoolCtx(p.name);
          em.section(pool);
          em.line('gateway-list ' + p.ip);
          em.line('network ' + networkOf(p.ip, p.mask) + ' mask ' + p.mask);
          em.line('dns-list 114.114.114.114 8.8.8.8');
          em.inv(null, [d.dhcpPoolUndo(p.name)]);
          em.root();
        });
      } else if (poolList.length) {
        em.note('DHCP 地址池');
        em.root();
        if (d.dhcpEnableGlobal) { em.line(d.dhcpEnableGlobal); em.inv(null, [d.undo(d.dhcpEnableGlobal)]); }
        poolList.forEach(function (p) {
          var pool = d.dhcpPoolCtx(p.name);
          em.section(pool);
          em.line('network ' + networkOf(p.ip, p.mask) + ' ' + p.mask);
          em.line('default-router ' + p.ip);
          em.inv(null, [d.dhcpPoolUndo(p.name)]);
          em.root();
        });
      }
    }

    /* ---- NAT / ACL（路由器）---- */
    if (!isSwitch && f.nat && caps.nat && d.aclNat.length) {
      em.note('NAT 地址转换');
      em.root();
      var natNet = networkOf(ip || '192.168.1.1', mask), natWc = wildcardOf(mask);
      d.aclNat.forEach(function (l) { em.line(l.replace('%NET%', natNet).replace('%WC%', natWc)); });
      em.inv(null, [d.aclNatUndo]);
      em.root();
    }
    if (!isSwitch && f.acl && caps.acl && d.aclCtx.length) {
      em.note('ACL 访问控制');
      em.root();
      var aclNet = networkOf(ip || '192.168.1.1', mask), aclWc = wildcardOf(mask);
      d.aclCtx.forEach(function (l) { em.line(l.replace('%NET%', aclNet).replace('%WC%', aclWc)); });
      em.inv(null, [d.aclUndo]);
      em.root();
    }

    /* ---- 路由：默认路由 / 静态明细路由 ---- */
    var localSubnets = ownSubnets(cfg);
    var localKeys = {};
    localSubnets.forEach(function (s) { localKeys[s.net + '/' + s.mask] = 1; });

    if (!isSwitch && isValidIpv4(clean(cfg.gateway))) {
      em.note('默认路由');
      em.root();
      em.line(d.defaultRoute(cfg.gateway));
      em.inv(null, [d.staticRouteUndo('0.0.0.0', '0.0.0.0', cfg.gateway)]);
      em.root();
    }
    if (f.static_route && isValidIpv4(clean(cfg.gateway))) {
      var gw = clean(cfg.gateway);
      var extra = [];
      (cfg.allSubnets || []).forEach(function (s) {
        if (!s || !s.net || !s.mask) return;
        var key = s.net + '/' + s.mask;
        if (localKeys[key] || key === '0.0.0.0/0.0.0.0' || key === '0.0.0.0/0') return;
        if (extra.some(function (x) { return x.key === key; })) return;
        extra.push({ key: key, net: s.net, mask: s.mask });
      });
      if (extra.length) {
        em.note('静态明细路由');
        em.root();
        extra.forEach(function (r) {
          em.line(d.staticRoute(r.net, r.mask, gw));
          em.inv(null, [d.staticRouteUndo(r.net, r.mask, gw)]);
        });
        em.root();
      }
    }

    /* ---- OSPF 单区域 ---- */
    if (f.ospf) {
      if (!caps.ospf || !d.ospfCtx) {
        em.root();
        em.note('提示：当前厂商（' + (caps.label || vendor) + '）不支持 OSPF 模板，已跳过');
      } else {
        em.note('OSPF 单区域（Area 0）');
        em.root();
        var nets = ownSubnets(cfg).filter(function (s) { return s.mask !== '255.255.255.255'; });
        if (!nets.length && isValidIpv4(ip)) nets.push({ net: networkOf(ip, mask), mask: mask, wildcard: wildcardOf(mask) });
        var rid = pickRid(cfg, loopIp);
        em.section(d.ospfCtx);
        em.line(d.ospfRid(rid));
        if (d.ospfArea) {
          em.raw(' ' + d.ospfArea);
          nets.forEach(function (s) { em.raw('  ' + d.ospfNet(s.net, s.wildcard)); });
        } else {
          nets.forEach(function (s) { em.line(d.ospfNet(s.net, s.wildcard)); });
        }
        em.inv(null, [d.ospfUndo]);
        em.root();
      }
    }

    /* ---- 防火墙安全域与策略 ---- */
    if (isFirewall) emitFirewallPolicy(vendor, caps, d, em, cfg);

    /* ---- 安全基线 ---- */
    if (f.sec_baseline) {
      em.note('安全基线：本地管理员 / NTP / 日志 / 会话超时（占位口令请替换为强口令）');
      em.root();
      var user = clean(cfg.adminUser || 'admin');
      var pwd = clean(cfg.adminPassword || PASSWORD_PLACEHOLDER);
      var ntp = clean(cfg.ntpServer || NTP_PLACEHOLDER);
      var logh = clean(cfg.logHost || LOG_PLACEHOLDER);
      if (vendor === 'huawei') {
        em.section('aaa');
        em.line('local-user ' + user + ' password irreversible-cipher ' + pwd);
        em.line('local-user ' + user + ' privilege level 15');
        em.line('local-user ' + user + ' service-type ssh');
        em.inv('aaa', ['undo local-user ' + user]);
        em.root();
        em.line(d.ntp(ntp)); em.inv(null, [d.ntpUndo(ntp)]);
        em.line(d.loghost(logh)); em.inv(null, [d.loghostUndo(logh)]);
        em.section('user-interface vty 0 4');
        em.line('idle-timeout 10 0');
        em.root();
        em.section('user-interface console 0');
        em.line('idle-timeout 10 0');
        em.root();
      } else if (vendor === 'h3c') {
        em.section('local-user ' + user + ' class manage');
        em.line('password simple ' + pwd);
        em.line('service-type ssh');
        em.line('authorization-attribute user-role network-admin');
        em.inv(null, ['undo local-user ' + user + ' class manage']);
        em.root();
        em.line(d.ntp(ntp)); em.inv(null, [d.ntpUndo(ntp)]);
        em.line(d.loghost(logh)); em.inv(null, [d.loghostUndo(logh)]);
        em.section('line vty 0 4');
        em.line('idle-timeout 10 0');
        em.root();
      } else if (d.family === 'ios') {
        var secretWord = vendor === 'cisco' ? 'secret' : 'password';
        em.line('username ' + user + ' privilege 15 ' + secretWord + ' ' + pwd);
        em.inv(null, ['no username ' + user]);
        if (vendor === 'cisco') { em.line('service timestamps log datetime msec'); }
        em.line(d.ntp(ntp)); em.inv(null, [d.ntpUndo(ntp)]);
        em.line(d.loghost(logh)); em.inv(null, [d.loghostUndo(logh)]);
        em.section('line con 0');
        em.line('exec-timeout 10 0');
        em.root();
        em.section('line vty 0 4');
        em.line('exec-timeout 10 0');
        em.root();
      }
      em.root();
    }

    /* ---- 远程管理：仅 SSH + SNMP（占位团体名，禁用 public）---- */
    if (f.remote_mgmt) {
      em.note('远程管理：启用 SSH 并关闭 Telnet；SNMP 无明文弱团体名');
      em.root();
      if (d.sshOn) { em.line(d.sshOn); em.inv(null, [d.sshUndo]); }
      if (d.telnetOff) { em.line(d.telnetOff); }
      if (d.vtyCtx) {
        em.section(d.vtyCtx);
        em.line(d.vtyAuth);
        em.line(d.vtyIn);
        em.root();
      }
      if (caps.snmp) {
        if (d.snmpOn) em.line(d.snmpOn);
        if (d.snmpVer) em.line(d.snmpVer);
        em.line(d.snmpCommunity(community));
        em.line('! SNMP 团体名：未填写时使用占位符 ' + COMMUNITY_PLACEHOLDER + '，请在设备面板填写强团体名或改用 SNMPv3');
        em.inv(null, [d.snmpCommunityUndo(community)]);
        if (d.snmpUndo === 'undo snmp-agent' && community === COMMUNITY_PLACEHOLDER) {
          // 使用占位符时，回滚一并关闭 snmp-agent，避免留下占位团体名
          em.groups[em.groups.length - 1].cmds.push(d.snmpUndo);
        }
      }
      em.root();
    }

    /* ---- 收尾 ---- */
    em.root();
    em.blank();
    em.line(d.exit);
    em.blank();
    return { forward: em.lines.join('\n'), rollback: buildRollback(d, em) };
  }

  function addLastOctet(ip, offset) {
    if (!isValidIpv4(ip)) return '172.16.' + offset + '.1';
    var p = ip.split('.');
    var last = parseInt(p[3], 10) + (parseInt(offset, 10) || 0);
    if (last > 255) return p[0] + '.' + p[1] + '.1.' + ((offset % 250) + 1);
    p[3] = String(last);
    return p.join('.');
  }

  /* ---------------- 注册到 CmdTpl（若存在） ---------------- */
  function install() {
    var tpl = (typeof CmdTpl !== 'undefined' && CmdTpl && CmdTpl.register) ? CmdTpl : (root && root.CmdTpl);
    if (!tpl || !tpl.register) return false;
    Object.keys(CAPABILITIES).forEach(function (vendor) {
      ['router', 'switch', 'firewall'].forEach(function (kind) {
        var fn = function (cfg) { return renderDevice(vendor, kind, cfg).forward; };
        var rfn = function (cfg) { return renderDevice(vendor, kind, cfg).rollback; };
        tpl.register(vendor, kind, fn);
        if (tpl.registerRollback) tpl.registerRollback(vendor, kind, rfn);
      });
    });
    return true;
  }

  var api = {
    VERSION: VERSION,
    CAPABILITIES: CAPABILITIES,
    COMMUNITY_PLACEHOLDER: COMMUNITY_PLACEHOLDER,
    PASSWORD_PLACEHOLDER: PASSWORD_PLACEHOLDER,
    WEAK_COMMUNITIES: WEAK_COMMUNITIES,
    renderDevice: renderDevice,
    render: function (vendor, kind, cfg) {
      // 直接调用时也做一次字符串净化（与 CmdTpl 的 sanitizeConfig 等价的关键项）
      var c = {};
      Object.keys(cfg || {}).forEach(function (k) { c[k] = cfg[k]; });
      ['name', 'ip', 'gateway', 'mask', 'vlan', 'snmpCommunity', 'adminUser', 'adminPassword', 'ntpServer', 'logHost', 'loopback', 'routerId', 'dhcpRelayServer'].forEach(function (k) {
        if (typeof c[k] === 'string') c[k] = clean(c[k]);
      });
      return renderDevice(vendor, kind, c);
    },
    install: install,
    gatewayForVlan: gatewayForVlan,
    snmpCommunityOf: snmpCommunityOf,
    collectSubnets: collectSubnets,
    isValidIpv4: isValidIpv4,
    maskToPrefix: maskToPrefix,
    prefixToMask: prefixToMask,
    networkOf: networkOf,
    capabilitiesFor: function (vendor, kind) {
      return !!(CAPABILITIES[vendor] && (kind === 'router' || kind === 'switch' || kind === 'firewall'));
    }
  };

  // 浏览器加载时自动注册
  install();
  return api;
});
