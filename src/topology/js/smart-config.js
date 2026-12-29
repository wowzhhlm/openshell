/* ============================================================
   smart-config.js — openshell · 自研智能配置引擎
   ------------------------------------------------------------
   · 纯函数、零外部依赖：可在浏览器 <script> 直接引用，也可在 Node 中 require 单测
   · 不复制第三方引擎的实现，仅通过 analyzeTopology() / CmdTpl 的公开输出协作
   · 能力：拓扑规范化 / IPv4 工具 / 自动 IP 规划 / IP+VLAN 冲突检测 /
           配置体检与评分 / 规划回填补丁 / 命令中文解释 / 批量脚本拆分与导出
   ============================================================ */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SmartConfig = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var VERSION = '1.1.0';

  /* ==========================================================
     1. IPv4 工具
     ========================================================== */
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
    return [ (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255 ].join('.');
  }

  function isValidMask(mask) {
    if (!isValidIpv4(mask)) return false;
    var n = ipToInt(mask), seenZero = false, bits = 0;
    for (var i = 31; i >= 0; i--) {
      var b = (n >>> i) & 1;
      if (b) { if (seenZero) return false; bits++; }
      else seenZero = true;
    }
    return bits >= 1 && bits <= 32;
  }

  function maskToPrefix(mask) {
    if (!isValidMask(mask)) return 24;
    var n = ipToInt(mask), c = 0;
    while (n & 0x80000000) { c++; n = (n << 1) >>> 0; }
    return c;
  }

  function prefixToMask(p) {
    p = Math.max(0, Math.min(32, Number(p) || 0));
    return intToIp(p === 0 ? 0 : (0xFFFFFFFF << (32 - p)) >>> 0);
  }

  function networkOf(ip, mask) {
    if (!isValidIpv4(ip) || !isValidMask(mask)) return '';
    return intToIp((ipToInt(ip) & ipToInt(mask)) >>> 0);
  }

  function broadcastOf(ip, mask) {
    if (!isValidIpv4(ip) || !isValidMask(mask)) return '';
    return intToIp(((ipToInt(ip) & ipToInt(mask)) | ((~ipToInt(mask)) >>> 0)) >>> 0);
  }

  function sameSubnet(a, b, mask) {
    if (!isValidIpv4(a) || !isValidIpv4(b) || !isValidMask(mask)) return false;
    return ((ipToInt(a) & ipToInt(mask)) >>> 0) === ((ipToInt(b) & ipToInt(mask)) >>> 0);
  }

  /* ==========================================================
     2. 拓扑采集与规范化
     ========================================================== */
  function isEndpoint(type) {
    return ['pc', 'server', 'camera', 'nvr', 'endpoint'].indexOf(String(type)) >= 0;
  }
  function isUnmanaged(type) {
    return String(type) === 'dumb_switch';
  }
  /** 免配置/不参与三层与链路一致性检查的设备（终端/监控 + 非网管傻瓜交换机） */
  function isPassive(type) {
    return isEndpoint(type) || isUnmanaged(type);
  }
  function isSwitch(type) {
    return ['core_switch', 'agg_switch', 'acc_switch', 'switch'].indexOf(String(type)) >= 0;
  }
  function needManagementIp(d) {
    if (!d || isPassive(d.type)) return false;
    return d.type === 'router' || d.type === 'firewall' || d.type === 'core_switch' || d.switchLayer === 'l3' || d.isCore || d.isRoot;
  }

  function normalize(topology) {
    var t = topology || {};
    var devices = (t.devices || []).map(function (d, i) {
      var dv = d || {};
      return {
        id:           String(dv.id || ('dev-' + (i + 1))),
        name:         String(dv.name || dv.label || dv.id || ('设备' + (i + 1))),
        type:         String(dv.type || 'acc_switch'),
        vendor:       String(dv.vendor || ''),
        ip:           String(dv.ip || '').trim(),
        gateway:      String(dv.gateway || '').trim(),
        mask:         String(dv.mask || '255.255.255.0').trim(),
        vlan:         String(dv.vlan || '').trim(),
        switchLayer:  String(dv.switchLayer || 'l2'),
        ports:        Number(dv.ports || 0),
        customVlans:  (dv.customVlans || []).map(function (v) {
          var vv = v || {};
          return {
            id: String(vv.id || '').trim(), name: String(vv.name || ''),
            desc: String(vv.desc || ''), ip: String(vv.ip || '').trim(),
            mask: String(vv.mask || '').trim()
          };
        }),
        vlansOnDevice: (dv.vlansOnDevice || []).map(String),
        derivedVlans:  (dv.derivedVlans || []).map(String),
        loopback:      String(dv.loopback || '').trim(),
        snmpCommunity: String(dv.snmpCommunity || '').trim(),
        adminUser:     String(dv.adminUser || '').trim(),
        adminPassword: String(dv.adminPassword || '').trim(),
        ntpServer:     String(dv.ntpServer || '').trim(),
        logHost:       String(dv.logHost || '').trim(),
        routerId:      String(dv.routerId || '').trim(),
        dhcpRelayServer: String(dv.dhcpRelayServer || '').trim(),
        telnetEnabled: !!dv.telnetEnabled,
        trunkVlans:    (dv.trunkVlans || []).map(String),
        features:      dv.features || {},
        uplinks:       dv.uplinks || [],
        downlinks:     dv.downlinks || [],
        endpoints:     dv.endpoints || [],
        peerDevices:   dv.peerDevices || [],
        isCore:        !!dv.isCore,
        isRoot:        !!dv.isRoot
      };
    });
    var edges = (t.edges || t.links || []).map(function (e) {
      var ee = e || {}, data = ee.data || ee;
      return {
        source: String(ee.source || ''), target: String(ee.target || ''),
        fromPort: data.fromPort || data.sourcePort || ee.sourcePort,
        toPort: data.toPort || data.targetPort || ee.targetPort,
        linkType: String(data.linkType || data.type || ee.linkType || 'copper')
      };
    });
    return {
      devices: devices, edges: edges,
      allTopologyVlans: (t.allTopologyVlans || []).map(String),
      schemaVersion: t.schemaVersion || 1,
      meta: t.meta || null
    };
  }

  /** 浏览器内从 G6 graph 采集；优先复用引擎的 analyzeTopology()，失败则直接读 model */
  function fromGraph(g) {
    if (!g) return normalize(null);
    var base = null;
    try {
      if (typeof root.analyzeTopology === 'function') base = root.analyzeTopology(g);
    } catch (e) { base = null; }
    if (base && base.devices) {
      if (!base.edges && g.getEdges) {
        base.edges = g.getEdges().map(function (e) { return e.getModel(); });
      }
      return normalize(base);
    }
    // 兜底：直接读 G6 model.data
    var devices = [], edges = [];
    if (g.getNodes) g.getNodes().forEach(function (n) {
      var m = n.getModel(), d = m.data || {};
      devices.push({
        id: m.id, name: m.label || d.name || m.id, type: m.type || d.type,
        vendor: d.vendor, ip: d.ip, gateway: d.gateway, mask: d.mask,
        vlan: d.vlan, switchLayer: d.switchLayer, ports: d.ports,
        customVlans: d.customVlans || [], features: d.features || {}
      });
    });
    if (g.getEdges) g.getEdges().forEach(function (e) { edges.push(e.getModel()); });
    return normalize({ devices: devices, edges: edges });
  }

  function summarize(topology) {
    var t = normalize(topology);
    var s = { devices: t.devices.length, switches: 0, routers: 0, firewalls: 0, unmanaged: 0, endpoints: 0,
              edges: t.edges.length, vlans: 0, withIp: 0, withoutVendor: 0 };
    var vlans = {};
    t.devices.forEach(function (d) {
      if (isSwitch(d.type)) s.switches++;
      else if (d.type === 'router') s.routers++;
      else if (d.type === 'firewall') s.firewalls++;
      if (isUnmanaged(d.type)) s.unmanaged++;
      if (isEndpoint(d.type)) s.endpoints++;
      if (d.ip) s.withIp++;
      if (!isPassive(d.type) && !d.vendor) s.withoutVendor++;
      if (d.vlan) vlans[d.vlan] = 1;
      d.customVlans.forEach(function (v) { if (v.id) vlans[v.id] = 1; });
      d.vlansOnDevice.forEach(function (v) { vlans[v] = 1; });
    });
    (t.allTopologyVlans || []).forEach(function (v) { vlans[v] = 1; });
    s.vlans = Object.keys(vlans).length;
    return s;
  }

  /** VLAN 汇总：{ id: { names, ips, devices, subnetKeys } } */
  function collectVlanMap(t) {
    var map = {};
    function touch(id) {
      var key = String(id);
      if (!map[key]) map[key] = { id: key, names: [], ips: [], devices: [], subnetKeys: [] };
      return map[key];
    }
    (t.allTopologyVlans || []).forEach(function (v) { if (v) touch(v); });
    t.devices.forEach(function (d) {
      if (d.vlan) { touch(d.vlan).devices.push(d.name); }
      d.customVlans.forEach(function (v) {
        if (!v.id) return;
        var e = touch(v.id);
        if (v.name) e.names.push(v.name);
        if (v.ip) {
          e.ips.push(v.ip);
          var net = networkOf(v.ip, v.mask || '255.255.255.0');
          if (net) e.subnetKeys.push(net);
        }
        e.devices.push(d.name);
      });
      d.vlansOnDevice.forEach(function (v) { if (v) touch(v); });
    });
    return map;
  }

  /* ==========================================================
     3. 自动 IP 规划（v1.1：可调前缀 / 角色分配 / 规划验证 / 表格导出）
     ========================================================== */
  function _clampPrefix(p, def, min, max) {
    p = Number(p);
    if (!isFinite(p) || p <= 0) return def;
    p = Math.round(p);
    return Math.max(min, Math.min(max, p));
  }

  /** 子网 n 是否落在 [net, broadcast] 内（/32 时等价于相等） */
  function _intInSubnet(ip, net, mask) {
    if (!isValidIpv4(ip) || !isValidIpv4(net) || !isValidMask(mask)) return false;
    return ((ipToInt(ip) & ipToInt(mask)) >>> 0) === ((ipToInt(net) & ipToInt(mask)) >>> 0);
  }

  /** 按 VLAN 号切分子网：默认 prefixLen=24 时 VLAN n → 10.<site>.<n-1>.0/24（与旧版一致）；
   *  /23 时每个站点段放 128 个槽位，放满自动溢出到下一站点段；/25 每段放 512 个。
   *  槽位按块大小对齐，因此同一规划内任意两个 VLAN 子网不会重叠。 */
  function _vlanSubnet(vid, site, prefixLen, gatewayHost) {
    var v = Math.max(1, Number(vid) || 1);
    var size = Math.pow(2, 32 - prefixLen);
    var perSite = Math.floor(65536 / size);
    var slot = (v - 1) % perSite;
    var siteIdx = Math.floor((v - 1) / perSite);
    var second = Math.min(254, site + siteIdx);
    var base = ipToInt('10.' + second + '.0.0');
    var netInt = (base + slot * size) >>> 0;
    var net = intToIp(netInt);
    var gwHost = Math.max(1, Math.min(size - 2, Number(gatewayHost) || 1));
    var mask = prefixToMask(prefixLen);
    var rangeStart = Math.min(size - 1, Math.max(gwHost + 1, Math.min(10, size - 1)));
    var rangeEnd = size - 2;
    return {
      vlan: v, network: net, mask: mask, prefix: prefixLen,
      gateway: intToIp((netInt + gwHost) >>> 0),
      suggestedRange: intToIp((netInt + rangeStart) >>> 0) + ' ~ ' + intToIp((netInt + rangeEnd) >>> 0),
      netInt: netInt, size: size, siteIndex: siteIdx,
      firstHost: gwHost, lastHost: rangeEnd
    };
  }

  /** 拓扑中已经出现的三层网段（用于规划校验 / 检测重叠） */
  function _planExistingSubnets(t) {
    var list = [], seen = {};
    function add(ip, mask, device, vlan) {
      if (!isValidIpv4(ip) || !isValidMask(mask)) return;
      var net = networkOf(ip, mask), key = net + '/' + mask;
      if (seen[key]) return;
      seen[key] = 1;
      list.push({ network: net, broadcast: broadcastOf(ip, mask), mask: mask,
                  prefix: maskToPrefix(mask), device: device, vlan: vlan });
    }
    t.devices.forEach(function (d) {
      add(d.ip, d.mask, d.name, '');
      d.customVlans.forEach(function (v) { if (v.ip) add(v.ip, v.mask || '255.255.255.0', d.name, v.id); });
      if (d.loopback) add(d.loopback, '255.255.255.255', d.name, 'loopback');
    });
    return list;
  }

  function _intOverlap(aNet, aMask, bNet, bMask) {
    if (!isValidIpv4(aNet) || !isValidIpv4(aMask) || !isValidIpv4(bNet) || !isValidIpv4(bMask)) return false;
    var aStart = ipToInt(networkOf(aNet, aMask)), aEnd = ipToInt(broadcastOf(aNet, aMask));
    var bStart = ipToInt(networkOf(bNet, bMask)), bEnd = ipToInt(broadcastOf(bNet, bMask));
    return aStart <= bEnd && bStart <= aEnd;
  }

  function planIP(topology, options) {
    var t = normalize(topology);
    var opt = Object.assign({
      site: 10, mgmtVlan: 100, gatewayHost: 1, hostStart: 10,
      prefixLen: 24, mgmtPrefix: null, interconnectPrefix: 30,
      allocateLoopback: true, allocateInterconnect: true
    }, options || {});
    var site = Math.max(0, Math.min(200, Number(opt.site) || 10));
    var prefixLen = _clampPrefix(opt.prefixLen, 24, 16, 30);
    var mgmtPrefix = opt.mgmtPrefix == null ? prefixLen : _clampPrefix(opt.mgmtPrefix, prefixLen, 16, 30);
    var interPrefix = _clampPrefix(opt.interconnectPrefix, 30, 30, 31);
    var used = {};
    function reserve(ip) { if (isValidIpv4(ip)) used[ip] = true; }

    t.devices.forEach(function (d) {
      reserve(d.ip); reserve(d.gateway); reserve(d.loopback);
      d.customVlans.forEach(function (v) { reserve(v.ip); });
    });

    var existing = _planExistingSubnets(t);
    var allocated = [];   // { network, mask, prefix, kind, vlan? }
    function overlapsExisting(net, mask) {
      for (var i = 0; i < existing.length; i++) {
        if (_intOverlap(net, mask, existing[i].network, existing[i].mask)) return true;
      }
      return false;
    }
    function overlapsAllocated(net, mask) {
      for (var i = 0; i < allocated.length; i++) {
        if (_intOverlap(net, mask, allocated[i].network, allocated[i].mask)) return true;
      }
      return false;
    }
    function ipInAnySubnet(ip) {
      if (used[ip]) return true;
      for (var i = 0; i < allocated.length; i++) {
        if (_intOverlap(ip, '255.255.255.255', allocated[i].network, allocated[i].mask)) return true;
      }
      return false;
    }
    function nextFree(sub, start) {
      var from = Math.max(sub.firstHost + 1, Math.min(sub.lastHost, Number(start) || sub.firstHost + 1));
      for (var h = from; h <= sub.lastHost; h++) {
        var ip = intToIp((sub.netInt + h) >>> 0);
        if (!used[ip] && ip !== sub.gateway) return ip;
      }
      return '';
    }

    var vlanMap = collectVlanMap(t);
    var ids = Object.keys(vlanMap)
      .filter(function (k) { return /^\d+$/.test(k) && Number(k) >= 1 && Number(k) <= 4094; })
      .sort(function (a, b) { return Number(a) - Number(b); });
    if (ids.indexOf(String(opt.mgmtVlan)) < 0) ids.push(String(opt.mgmtVlan));

    var mgmt = _vlanSubnet(opt.mgmtVlan, site, mgmtPrefix, opt.gatewayHost);
    var subnets = [], assignments = [];
    ids.forEach(function (vid) {
      var isMgmt = String(vid) === String(opt.mgmtVlan);
      var sub = isMgmt ? mgmt : _vlanSubnet(vid, site, prefixLen, opt.gatewayHost);
      reserve(sub.gateway);
      allocated.push({ network: sub.network, mask: sub.mask, prefix: sub.prefix, kind: isMgmt ? 'mgmt' : 'vlan', vlan: Number(vid) });
      subnets.push({
        vlan: Number(vid), network: sub.network, mask: sub.mask, prefix: sub.prefix,
        gateway: sub.gateway, suggestedRange: sub.suggestedRange
      });
      t.devices.forEach(function (d) {
        d.customVlans.forEach(function (v) {
          if (String(v.id) !== vid || v.ip) return;
          var ip = nextFree(sub, opt.hostStart);
          if (!ip) return;
          reserve(ip);
          assignments.push({
            device: d.name, deviceId: d.id, field: 'customVlan:' + vid + ':ip',
            value: ip, subnet: sub.network + '/' + sub.prefix,
            reason: 'VLAN ' + vid + ' 的 VLANIF 地址，按 ' + sub.network + '/' + sub.prefix + ' 自动分配'
          });
        });
      });
    });

    // 三层设备管理 IP
    var cursor = opt.hostStart;
    t.devices.forEach(function (d) {
      if (!needManagementIp(d) || d.ip || isPassive(d.type)) return;
      var ip = nextFree(mgmt, cursor);
      if (!ip) return;
      reserve(ip);
      cursor = Number(ip.split('.').pop()) + 1;
      assignments.push({
        device: d.name, deviceId: d.id, field: 'ip', value: ip,
        subnet: mgmt.network + '/' + mgmt.prefix,
        reason: '三层设备管理地址，自动分配自 ' + mgmt.network + '/' + mgmt.prefix
      });
      if (!d.gateway) assignments.push({
        device: d.name, deviceId: d.id, field: 'gateway', value: mgmt.gateway,
        subnet: mgmt.network + '/' + mgmt.prefix,
        reason: '与管理 IP 同网段的默认网关'
      });
    });

    // 已有 IP 但缺网关的设备：按自身网段推导
    t.devices.forEach(function (d) {
      if (d.gateway || !isValidIpv4(d.ip) || !isValidMask(d.mask)) return;
      var gw = intToIp(((ipToInt(networkOf(d.ip, d.mask)) >>> 0) + 1) >>> 0);
      if (gw === d.ip) return;
      if (used[gw] && used[gw] !== d.name) return;
      reserve(gw);
      assignments.push({
        device: d.name, deviceId: d.id, field: 'gateway', value: gw,
        subnet: networkOf(d.ip, d.mask) + '/' + maskToPrefix(d.mask),
        reason: '按设备 IP 所在网段 ' + networkOf(d.ip, d.mask) + ' 推导的默认网关'
      });
    });

    // 互联链路 /30（或 /31）：仅给两端都是三层网络设备的链路分配
    var interconnects = [];
    var byId = {}; t.devices.forEach(function (d) { byId[d.id] = d; });
    function isL3Device(d) {
      if (!d || isEndpoint(d.type)) return false;
      return d.type === 'router' || d.type === 'firewall' || d.type === 'l3_switch' ||
        (isSwitch(d.type) && (d.switchLayer === 'l3' || d.isCore || d.isRoot));
    }
    if (opt.allocateInterconnect) {
      var interSize = Math.pow(2, 32 - interPrefix);
      var interMask = prefixToMask(interPrefix);
      var poolBase = ipToInt('172.' + (16 + (site % 16)) + '.0.0');
      var slotIdx = 0;
      t.edges.forEach(function (ed, ei) {
        var a = byId[ed.source], b = byId[ed.target];
        if (!a || !b || !isL3Device(a) || !isL3Device(b)) return;
        if (String(ed.source) === String(ed.target)) return;
        var guard = 0, net = '', netInt = 0;
        while (guard < 60000) {
          netInt = (poolBase + slotIdx * interSize) >>> 0;
          net = intToIp(netInt);
          if (!overlapsExisting(net, interMask) && !overlapsAllocated(net, interMask)) break;
          slotIdx++; guard++;
        }
        slotIdx++;
        allocated.push({ network: net, mask: interMask, prefix: interPrefix, kind: 'interconnect' });
        var aIp = intToIp((netInt + (interPrefix === 31 ? 0 : 1)) >>> 0);
        var bIp = intToIp((netInt + (interPrefix === 31 ? 1 : 2)) >>> 0);
        interconnects.push({
          edgeIndex: ei, aId: a.id, aName: a.name, bId: b.id, bName: b.name,
          network: net, mask: interMask, prefix: interPrefix,
          aIp: aIp, bIp: bIp, suggestedRange: aIp + ' ~ ' + bIp
        });
      });
    }

    // Loopback /32：三层设备每台一个
    var loopbacks = [];
    if (opt.allocateLoopback) {
      var lbBase = ipToInt('10.255.0.0');
      var lbCursor = ((site % 256) * 256) + 1;
      t.devices.forEach(function (d) {
        if (!isL3Device(d) || d.loopback) return;
        var candidate = '';
        for (var guard = 0; guard < 65024; guard++) {
          var idx = (lbCursor + guard) % 65024;
          var ip = intToIp((lbBase + idx) >>> 0);
          if (!ipInAnySubnet(ip)) { candidate = ip; lbCursor = idx + 1; break; }
        }
        if (!candidate) return;
        allocated.push({ network: candidate, mask: '255.255.255.255', prefix: 32, kind: 'loopback' });
        loopbacks.push({ device: d.name, deviceId: d.id, ip: candidate, mask: '255.255.255.255' });
        // Loopback 记录在 plan.loopbacks（不并入 assignments，避免 autoApplyPlan 改写既有设备）
      });
    }

    return {
      site: site, mgmtVlan: Number(opt.mgmtVlan),
      prefixLen: prefixLen, mgmtPrefix: mgmtPrefix, interconnectPrefix: interPrefix,
      subnets: subnets, interconnects: interconnects, loopbacks: loopbacks,
      assignments: assignments, usedIps: Object.keys(used).sort(),
      mgmtSubnet: { vlan: Number(opt.mgmtVlan), network: mgmt.network, mask: mgmt.mask,
        prefix: mgmt.prefix, gateway: mgmt.gateway, suggestedRange: mgmt.suggestedRange }
    };
  }

  /** 规划校验：两两网段重叠 / 网关属于网段 / 地址落在自己网段 / 分配重复 */
  function verifyPlan(plan, topology) {
    var issues = [], p = plan || {};
    var subs = (p.subnets || []).slice();
    var all = subs.map(function (s) {
      return { network: s.network, mask: s.mask, label: 'VLAN ' + s.vlan };
    });
    (p.interconnects || []).forEach(function (i) {
      all.push({ network: i.network, mask: i.mask, label: '互联 ' + i.aName + '↔' + i.bName });
    });
    (p.loopbacks || []).forEach(function (l) {
      all.push({ network: l.ip, mask: '255.255.255.255', label: 'Loopback ' + l.device });
    });
    for (var i = 0; i < all.length; i++) {
      for (var j = i + 1; j < all.length; j++) {
        if (_intOverlap(all[i].network, all[i].mask, all[j].network, all[j].mask)) {
          issues.push({ severity: 'error', code: 'PLAN_SUBNET_OVERLAP', device: all[i].label,
            message: '规划网段重叠：' + all[i].label + '（' + all[i].network + '/' + maskToPrefix(all[i].mask) + '）与 ' +
              all[j].label + '（' + all[j].network + '/' + maskToPrefix(all[j].mask) + '）' });
        }
      }
    }
    subs.forEach(function (s) {
      if (!s.gateway) {
        issues.push({ severity: 'error', code: 'PLAN_GATEWAY_MISSING', device: 'VLAN ' + s.vlan,
          message: 'VLAN ' + s.vlan + ' 缺少网关地址' });
        return;
      }
      var ok = _intInSubnet(s.gateway, s.network, s.mask) &&
        s.gateway !== s.network && s.gateway !== broadcastOf(s.network, s.mask);
      if (!ok) issues.push({ severity: 'error', code: 'PLAN_GATEWAY_OUT_OF_SUBNET', device: 'VLAN ' + s.vlan,
        message: 'VLAN ' + s.vlan + ' 的网关 ' + s.gateway + ' 不属于网段 ' + s.network + '/' + maskToPrefix(s.mask) });
    });
    subs.forEach(function (s) {
      (p.assignments || []).forEach(function (a) {
        if (a.field === 'customVlan:' + s.vlan + ':ip' && a.value && !_intInSubnet(a.value, s.network, s.mask)) {
          issues.push({ severity: 'error', code: 'PLAN_IP_OUT_OF_SUBNET', device: a.device || ('VLAN ' + s.vlan),
            message: (a.device || '设备') + ' 在 VLAN ' + s.vlan + ' 上分到的地址 ' + a.value + ' 不在网段 ' +
              s.network + '/' + maskToPrefix(s.mask) + ' 内' });
        }
      });
    });
    if (p.mgmtSubnet) {
      (p.assignments || []).forEach(function (a) {
        if (a.field === 'ip' && a.value && !_intInSubnet(a.value, p.mgmtSubnet.network, p.mgmtSubnet.mask)) {
          issues.push({ severity: 'error', code: 'PLAN_IP_OUT_OF_SUBNET', device: a.device || a.deviceId,
            message: (a.device || '设备') + ' 的管理地址 ' + a.value + ' 不在管理网段 ' + p.mgmtSubnet.network + '/' +
              maskToPrefix(p.mgmtSubnet.mask) + ' 内' });
        }
      });
    }
    var seen = {};
    (p.assignments || []).forEach(function (a) {
      if (!a.value || a.field === 'gateway') return;   // 同网段多台设备共用网关是正常的
      if (seen[a.value]) issues.push({ severity: 'error', code: 'PLAN_IP_DUPLICATE', device: a.device,
        message: '规划结果中地址 ' + a.value + ' 被重复分配（' + seen[a.value] + ' 与 ' + (a.device || '') + '）' });
      else seen[a.value] = a.device || '';
    });
    if (topology) {
      var t = normalize(topology);
      var existing = _planExistingSubnets(t);
      subs.forEach(function (s) {
        existing.forEach(function (e) {
          if (!_intOverlap(s.network, s.mask, e.network, e.mask)) return;
          if (e.device && e.vlan && String(e.vlan) === String(s.vlan)) return;
          if (e.network === s.network && e.mask === s.mask) return;
          issues.push({ severity: 'warn', code: 'PLAN_OVERLAP_EXISTING', device: 'VLAN ' + s.vlan,
            message: '规划子网 ' + s.network + '/' + maskToPrefix(s.mask) + ' 与既有网段 ' +
              e.network + '/' + maskToPrefix(e.mask) + '（' + (e.device || '') + '）重叠' });
        });
      });
    }
    return issues;
  }

  function _csvCell(v) {
    var s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** 规划表导出为 CSV（带 BOM，Excel 可直接打开） */
  function planToCSV(plan) {
    var p = plan || {}, rows = [];
    rows.push(['类型', 'VLAN/链路', '网段', '掩码', '前缀', '网关/可用范围', '设备', '说明']);
    (p.subnets || []).forEach(function (s) {
      rows.push(['VLAN 子网', s.vlan, s.network, s.mask, '/' + s.prefix, s.gateway || '', '', '可用范围 ' + (s.suggestedRange || '')]);
    });
    (p.interconnects || []).forEach(function (i) {
      rows.push(['互联链路', i.aName + ' ↔ ' + i.bName, i.network, i.mask, '/' + i.prefix,
        i.aIp + ' / ' + i.bIp, i.aName + ',' + i.bName, '']);
    });
    (p.loopbacks || []).forEach(function (l) {
      rows.push(['Loopback', 'Loopback0', l.ip, '255.255.255.255', '/32', l.ip, l.device, '']);
    });
    (p.assignments || []).forEach(function (a) {
      rows.push(['地址分配', a.field, '', '', '', a.value, a.device || '', a.reason || '']);
    });
    return '\ufeff' + rows.map(function (r) { return r.map(_csvCell).join(','); }).join('\r\n') + '\r\n';
  }

  /** 规划表导出为 Markdown */
  function planToMarkdown(plan) {
    var p = plan || {}, lines = [];
    lines.push('# openshell IP 规划表');
    lines.push('');
    lines.push('- 站点编号: ' + (p.site != null ? p.site : '—') +
      ' | 业务前缀: /' + (p.prefixLen || 24) + ' | 管理 VLAN: ' + p.mgmtVlan +
      ' | 互联前缀: /' + (p.interconnectPrefix || 30));
    lines.push('');
    lines.push('## VLAN 子网');
    lines.push('');
    lines.push('| VLAN | 网段 | 掩码 | 前缀 | 网关 | 可用范围 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    (p.subnets || []).forEach(function (s) {
      lines.push('| ' + s.vlan + ' | ' + s.network + ' | ' + s.mask + ' | /' + s.prefix + ' | ' +
        (s.gateway || '') + ' | ' + (s.suggestedRange || '') + ' |');
    });
    if ((p.interconnects || []).length) {
      lines.push('');
      lines.push('## 互联链路（/' + (p.interconnectPrefix || 30) + '）');
      lines.push('');
      lines.push('| 链路 | 网段 | 掩码 | A 端 | B 端 |');
      lines.push('| --- | --- | --- | --- | --- |');
      p.interconnects.forEach(function (i) {
        lines.push('| ' + i.aName + ' ↔ ' + i.bName + ' | ' + i.network + ' | ' + i.mask + ' | ' +
          i.aName + ': ' + i.aIp + ' | ' + i.bName + ': ' + i.bIp + ' |');
      });
    }
    if ((p.loopbacks || []).length) {
      lines.push('');
      lines.push('## Loopback (/32)');
      lines.push('');
      lines.push('| 设备 | 地址 |');
      lines.push('| --- | --- |');
      p.loopbacks.forEach(function (l) { lines.push('| ' + l.device + ' | ' + l.ip + '/32 |'); });
    }
    if ((p.assignments || []).length) {
      lines.push('');
      lines.push('## 地址分配');
      lines.push('');
      lines.push('| 设备 | 字段 | 地址 | 说明 |');
      lines.push('| --- | --- | --- | --- |');
      p.assignments.forEach(function (a) {
        lines.push('| ' + (a.device || '') + ' | ' + a.field + ' | ' + a.value + ' | ' + (a.reason || '') + ' |');
      });
    }
    lines.push('');
    return lines.join('\n');
  }

  /** 把规划结果转成 { deviceId: { field: value } } 补丁，供 UI 写回 graph.updateItem */
  function autoApplyPlan(topology, plan) {
    var t = normalize(topology), byId = {}, patches = {};
    t.devices.forEach(function (d) { byId[d.id] = d; });
    ((plan && plan.assignments) || []).forEach(function (a) {
      if (!a || !a.deviceId || !a.value) return;
      var p = patches[a.deviceId] || (patches[a.deviceId] = {});
      if (String(a.field).indexOf('customVlan:') === 0) {
        var vid = String(a.field).split(':')[1];
        if (!p.customVlans) {
          p.customVlans = ((byId[a.deviceId] && byId[a.deviceId].customVlans) || [])
            .map(function (v) { return Object.assign({}, v); });
        }
        var found = null;
        p.customVlans.forEach(function (v) { if (String(v.id) === vid) found = v; });
        if (found) found.ip = a.value;
        else p.customVlans.push({ id: vid, name: '', desc: '', ip: a.value, mask: '255.255.255.0' });
        if (!p.mask) p.mask = '255.255.255.0';
      } else {
        p[a.field] = a.value;
      }
    });
    return patches;
  }

  /* ==========================================================
     4. 冲突检测
     ========================================================== */
  function detectIPConflicts(topology) {
    var t = normalize(topology), issues = [], seen = {};
    function addIp(ip, owner) {
      if (!ip) return;
      if (!isValidIpv4(ip)) {
        issues.push({ severity: 'error', code: 'IP_INVALID', device: owner,
          message: 'IP 地址格式非法：' + ip, suggestion: '填写合法 IPv4，例如 192.168.10.1' });
        return;
      }
      if (seen[ip]) issues.push({ severity: 'error', code: 'IP_DUPLICATE', device: owner,
        message: 'IP 地址 ' + ip + ' 与「' + seen[ip] + '」重复', suggestion: '为其中一台设备更换地址' });
      else seen[ip] = owner;
    }
    t.devices.forEach(function (d) {
      addIp(d.ip, d.name);
      addIp(d.gateway, d.name + '（网关）');
      if (d.mask && !isValidMask(d.mask)) issues.push({ severity: 'warn', code: 'MASK_INVALID', device: d.name,
        message: '子网掩码非法：' + d.mask, suggestion: '使用连续 1 的掩码，如 255.255.255.0' });
      d.customVlans.forEach(function (v) { addIp(v.ip, d.name + ' / VLAN ' + v.id); });
      if (d.ip && isValidIpv4(d.ip) && isValidMask(d.mask)) {
        if (d.ip === networkOf(d.ip, d.mask)) issues.push({ severity: 'error', code: 'IP_IS_NETWORK', device: d.name,
          message: d.ip + ' 是网段的网络号，不能分配给设备', suggestion: '改用同一网段内的主机地址' });
        if (d.ip === broadcastOf(d.ip, d.mask)) issues.push({ severity: 'error', code: 'IP_IS_BROADCAST', device: d.name,
          message: d.ip + ' 是网段的广播地址，不能分配给设备', suggestion: '改用同一网段内的主机地址' });
      }
      if (d.gateway && isValidIpv4(d.gateway) && d.ip && isValidIpv4(d.ip) && isValidMask(d.mask)
          && !sameSubnet(d.ip, d.gateway, d.mask)) {
        issues.push({ severity: 'warn', code: 'GW_OUT_OF_SUBNET', device: d.name,
          message: '网关 ' + d.gateway + ' 与设备 IP ' + d.ip + ' 不在同一网段',
          suggestion: '把网关改为 ' + networkOf(d.ip, d.mask) + ' 网段内的地址' });
      }
    });
    return issues;
  }

  function detectVlanConflicts(topology) {
    var t = normalize(topology), issues = [], vlanMap = collectVlanMap(t);
    Object.keys(vlanMap).forEach(function (vid) {
      var e = vlanMap[vid];
      if (!/^\d+$/.test(vid) || Number(vid) < 1 || Number(vid) > 4094) {
        issues.push({ severity: 'error', code: 'VLAN_RANGE', device: e.devices[0] || '—',
          message: 'VLAN ID「' + vid + '」非法', suggestion: '有效范围 1–4094；VLAN 1 为默认 VLAN，建议业务从 10 起编号' });
        return;
      }
      var nets = [];
      e.subnetKeys.forEach(function (n) { if (nets.indexOf(n) < 0) nets.push(n); });
      if (nets.length > 1) issues.push({ severity: 'warn', code: 'VLAN_MULTI_SUBNET', device: 'VLAN ' + vid,
        message: '同一 VLAN ' + vid + ' 在不同设备上使用了 ' + nets.length + ' 个不同网段（' + nets.join(', ') + '）',
        suggestion: '统一该 VLAN 的三层网段，或改用不同的 VLAN ID' });
      if (Number(vid) === 1) issues.push({ severity: 'info', code: 'VLAN_DEFAULT', device: 'VLAN 1',
        message: '使用了默认 VLAN 1', suggestion: '生产网络建议把业务流量迁出 VLAN 1' });
    });

    var definedVlans = {};
    t.devices.forEach(function (d) {
      d.customVlans.forEach(function (v) { if (v.id) definedVlans[String(v.id)] = true; });
    });
    var gatewaysByVlan = {};

    t.devices.forEach(function (d) {
      var local = {};
      d.customVlans.forEach(function (v) {
        if (!v.id) return;
        if (local[v.id]) issues.push({ severity: 'error', code: 'VLAN_DUP_IN_DEVICE', device: d.name,
          message: 'VLAN ' + v.id + ' 在该设备上重复定义', suggestion: '删除重复的 VLAN 行' });
        local[v.id] = true;
        if (v.ip && !isValidIpv4(v.ip)) issues.push({ severity: 'error', code: 'VLANIF_INVALID', device: d.name,
          message: 'VLAN ' + v.id + ' 的 VLANIF 地址非法：' + v.ip, suggestion: '填写合法 IPv4' });
        if (v.mask && !isValidMask(v.mask)) issues.push({ severity: 'warn', code: 'VLANIF_MASK', device: d.name,
          message: 'VLAN ' + v.id + ' 的掩码非法：' + v.mask, suggestion: '例如 255.255.255.0' });
        if (v.ip && isValidIpv4(v.ip)) {
          (gatewaysByVlan[v.id] = gatewaysByVlan[v.id] || []).push(d.name);
        }
      });

      // UNDEFINED_VLAN_REF：设备引用了从未定义的 VLAN
      var refs = [];
      if (d.vlan) refs.push(String(d.vlan));
      d.vlansOnDevice.forEach(function (v) { if (v) refs.push(String(v)); });
      var seenRef = {};
      refs.forEach(function (r) {
        if (r === '1' || seenRef[r]) return;
        seenRef[r] = 1;
        if (!definedVlans[r]) {
          issues.push({ severity: 'warn', code: 'UNDEFINED_VLAN_REF', device: d.name,
            message: '设备引用了未定义的 VLAN ' + r,
            suggestion: '在至少一台三层设备上用「批量编辑 VLAN」定义 VLAN ' + r + '（含 VLANIF 网关与网段）' });
        }
      });

      // TRUNK_ALLOW_VLAN1：Trunk 允许列表包含 VLAN 1
      if (d.trunkVlans.some(function (v) { return String(v) === '1'; })) {
        issues.push({ severity: 'warn', code: 'TRUNK_ALLOW_VLAN1', device: d.name,
          message: 'Trunk 允许通过的 VLAN 列表包含 VLAN 1（默认 VLAN）',
          suggestion: '从 trunk allow-pass 列表移除 VLAN 1，避免管理/广播流量串入业务 trunk' });
      }
    });

    // VLANIF_SINGLE_POINT：业务 VLAN 的 VLANIF 网关只配置在一台设备上，缺少冗余
    Object.keys(gatewaysByVlan).forEach(function (vid) {
      if (String(vid) === '1') return;
      var owners = gatewaysByVlan[vid];
      if (owners.length === 1 && t.devices.length > 1) {
        issues.push({ severity: 'warn', code: 'VLANIF_SINGLE_POINT', device: owners[0],
          message: 'VLAN ' + vid + ' 的 VLANIF 网关仅配置在「' + owners[0] + '」一台设备上，存在单点故障',
          suggestion: '双核心/双汇聚场景为 VLAN ' + vid + ' 配置 VRRP（华为/H3C/锐捷）或 HSRP（思科）冗余网关' });
      }
    });

    var byId = {}; t.devices.forEach(function (d) { byId[d.id] = d; });
    function vlanSet(d) {
      var s = {};
      if (d.vlan) s[d.vlan] = 1;
      d.customVlans.forEach(function (v) { if (v.id) s[v.id] = 1; });
      d.vlansOnDevice.forEach(function (v) { if (v) s[v] = 1; });
      return Object.keys(s).sort(function (a, b) { return Number(a) - Number(b); });
    }
    var seenLink = {};
    t.edges.forEach(function (ed) {
      var a = byId[ed.source], b = byId[ed.target];
      if (!a || !b || isPassive(a.type) || isPassive(b.type)) return;
      var key = [a.id, b.id].sort().join('|');
      if (seenLink[key]) return;
      seenLink[key] = 1;
      var sa = vlanSet(a), sb = vlanSet(b);
      if (sa.length && sb.length && sa.join(',') !== sb.join(',')) {
        var onlyA = sa.filter(function (v) { return sb.indexOf(v) < 0; });
        var onlyB = sb.filter(function (v) { return sa.indexOf(v) < 0; });
        issues.push({ severity: 'warn', code: 'TRUNK_VLAN_MISMATCH', device: a.name + ' ↔ ' + b.name,
          message: '链路两端允许通过的 VLAN 列表不匹配（' + a.name + ' 多出 ' + (onlyA.join('/') || '无') +
            '；' + b.name + ' 多出 ' + (onlyB.join('/') || '无') + '）',
          suggestion: '确认 trunk 两端放行同一组业务 VLAN，否则跨设备同 VLAN 无法互通' });
      }
    });
    return issues;
  }

  /* ---------- 结构类检测 ---------- */
  var TYPE_LEVEL = { router: 0, firewall: 1, core_switch: 2, agg_switch: 3, acc_switch: 4, switch: 4,
    l3_switch: 2, dumb_switch: 5, pc: 6, server: 6, camera: 6, nvr: 6, endpoint: 6 };
  function typeLevel(type) { return TYPE_LEVEL[type] != null ? TYPE_LEVEL[type] : 6; }

  function detectStructuralIssues(topology) {
    var t = normalize(topology), issues = [];
    if (!t.devices.length) return issues;
    var byId = {};
    t.devices.forEach(function (d) { byId[d.id] = d; });
    var adj = {};   // id → [{peerId, peer}]
    t.devices.forEach(function (d) { adj[d.id] = []; });
    var netEdges = [], pairCount = {};
    t.edges.forEach(function (ed) {
      var a = byId[ed.source], b = byId[ed.target];
      if (!a || !b || a.id === b.id) return;
      adj[a.id].push({ peerId: b.id, peer: b });
      adj[b.id].push({ peerId: a.id, peer: a });
      if (isPassive(a.type) || isPassive(b.type)) return;
      netEdges.push({ a: a, b: b });
      var k = [a.id, b.id].sort().join('|');
      pairCount[k] = (pairCount[k] || 0) + 1;
    });

    t.devices.forEach(function (d) {
      if (isPassive(d.type)) return;
      var neigh = adj[d.id] || [];
      var netNeigh = neigh.filter(function (n) { return !isPassive(n.peer.type); });
      var uplinks = netNeigh.filter(function (n) { return typeLevel(n.peer.type) < typeLevel(d.type); });

      // ACC_NO_UPLINK：接入交换机没有任何指向更高层设备的上联
      if (d.type === 'acc_switch' && neigh.length > 0 && uplinks.length === 0) {
        issues.push({ severity: 'warn', code: 'ACC_NO_UPLINK', device: d.name,
          message: '接入交换机没有上联到汇聚/核心/路由器（邻居层级均不低于自身）',
          suggestion: '把接入交换机上联到汇聚或核心交换机，否则业务 VLAN 无法出网' });
      }
      // SINGLE_HOMED：只有一条网络互联链路
      if (netNeigh.length === 1) {
        issues.push({ severity: 'warn', code: 'SINGLE_HOMED', device: d.name,
          message: '仅 1 条网络互联链路（→' + netNeigh[0].peer.name + '），无链路冗余',
          suggestion: '关键设备建议双上联到两台不同对端设备，配合 VRRP/HSRP 与生成树' });
      }
      // SAME_PEER_UPLINK：多条链路连到同一个对端设备
      var peers = {};
      netNeigh.forEach(function (n) { peers[n.peerId] = (peers[n.peerId] || 0) + 1; });
      Object.keys(peers).forEach(function (pid) {
        if (peers[pid] >= 2) {
          issues.push({ severity: 'warn', code: 'SAME_PEER_UPLINK', device: d.name,
            message: '有 ' + peers[pid] + ' 条链路连到同一对端「' + (byId[pid] ? byId[pid].name : pid) + '」，未形成设备级冗余',
            suggestion: '把第二条上联改接到另一台独立设备（或先做链路聚合，再另接一台设备）' });
        }
      });
    });

    // CORE_SPOF：核心层单点
    var switches = t.devices.filter(function (d) { return isSwitch(d.type); });
    var cores = switches.filter(function (d) { return d.type === 'core_switch' || d.isCore; });
    var netCount = t.devices.filter(function (d) { return !isPassive(d.type); }).length;
    if (switches.length > 0 && netCount >= 2 && cores.length <= 1) {
      issues.push({ severity: 'warn', code: 'CORE_SPOF', device: cores.length ? cores[0].name : '—',
        message: cores.length === 1
          ? '核心层只有 1 台核心交换机（' + cores[0].name + '），存在设备级单点故障'
          : '拓扑中有 ' + switches.length + ' 台交换机但没有核心交换机，层级不完整',
        suggestion: '双核心部署并配置 VRRP/HSRP 网关冗余，接入/汇聚双上联' });
    }

    // HIERARCHY_INVERTED：高层设备位于低层设备下游
    var roots = t.devices.filter(function (d) { return !isPassive(d.type) && d.type === 'router'; });
    if (!roots.length) {
      var netDevs = t.devices.filter(function (d) { return !isPassive(d.type); });
      if (netDevs.length) {
        var minLv = Math.min.apply(null, netDevs.map(function (d) { return typeLevel(d.type); }));
        roots = netDevs.filter(function (d) { return typeLevel(d.type) === minLv; });
      }
    }
    var dist = {};
    var queue = [];
    roots.forEach(function (r) { dist[r.id] = 0; queue.push(r.id); });
    while (queue.length) {
      var cur = queue.shift();
      (adj[cur] || []).forEach(function (n) {
        if (isPassive(n.peer.type)) return;
        if (dist[n.peerId] == null) { dist[n.peerId] = dist[cur] + 1; queue.push(n.peerId); }
      });
    }
    var seenInv = {};
    netEdges.forEach(function (e) {
      var la = typeLevel(e.a.type), lb = typeLevel(e.b.type);
      if (la === lb) return;
      var higher = la < lb ? e.a : e.b, lower = la < lb ? e.b : e.a;
      if (dist[higher.id] == null || dist[lower.id] == null) return;
      if (dist[higher.id] > dist[lower.id]) {
        var key = higher.id + '|' + lower.id;
        if (seenInv[key]) return;
        seenInv[key] = 1;
        issues.push({ severity: 'warn', code: 'HIERARCHY_INVERTED', device: higher.name,
          message: higher.name + '（' + higher.type + '）位于 ' + lower.name + '（' + lower.type + '）的下游：距出口 ' +
            dist[higher.id] + ' 跳 > ' + dist[lower.id] + ' 跳，层级倒挂',
          suggestion: '检查连线方向与设备角色：核心/汇聚应直接上联路由器，不应挂在接入交换机下方' });
      }
    });

    // LOOP_DETECTED：去掉 STP 保护后的物理环路
    var parent = {};
    t.devices.forEach(function (d) { parent[d.id] = d.id; });
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    var loopEdges = [];
    netEdges.forEach(function (e) {
      var ra = find(e.a.id), rb = find(e.b.id);
      if (ra === rb) loopEdges.push(e);
      else parent[ra] = rb;
    });
    if (loopEdges.length) {
      var stpAll = switches.length > 0 && switches.every(function (s) { return s.features && s.features.stp; });
      loopEdges.forEach(function (e) {
        issues.push({ severity: stpAll ? 'warn' : 'error', code: 'LOOP_DETECTED', device: e.a.name + ' ↔ ' + e.b.name,
          message: '检测到物理环路：' + e.a.name + ' ↔ ' + e.b.name + ' 两端已存在其他路径' +
            (stpAll ? '（已勾选 STP，仍建议清理冗余链路）' : '（未启用 STP 保护，广播风暴风险）'),
          suggestion: '删除冗余连线，或在全部相关交换机上启用 STP / 链路聚合' });
      });
    }
    return issues;
  }

  /* ---------- 地址类检测 ---------- */
  function _interfaceEntries(t) {
    var list = [];
    t.devices.forEach(function (d) {
      if (isValidIpv4(d.ip) && isValidMask(d.mask)) {
        list.push({ device: d.name, deviceId: d.id, kind: 'mgmt', vlan: String(d.vlan || ''),
          ip: d.ip, mask: d.mask, network: networkOf(d.ip, d.mask), broadcast: broadcastOf(d.ip, d.mask),
          prefix: maskToPrefix(d.mask) });
      }
      d.customVlans.forEach(function (v) {
        var m = v.mask || '255.255.255.0';
        if (isValidIpv4(v.ip) && isValidMask(m)) {
          list.push({ device: d.name, deviceId: d.id, kind: 'vlanif', vlan: String(v.id || ''),
            ip: v.ip, mask: m, network: networkOf(v.ip, m), broadcast: broadcastOf(v.ip, m),
            prefix: maskToPrefix(m) });
        }
      });
      if (isValidIpv4(d.loopback)) {
        list.push({ device: d.name, deviceId: d.id, kind: 'loopback', vlan: '',
          ip: d.loopback, mask: '255.255.255.255', network: d.loopback, broadcast: d.loopback, prefix: 32 });
      }
    });
    return list;
  }

  function detectAddressIssues(topology) {
    var t = normalize(topology), issues = [];
    var entries = _interfaceEntries(t);
    var seenPair = {};

    // SUBNET_OVERLAP：两两网段重叠
    for (var i = 0; i < entries.length; i++) {
      for (var j = i + 1; j < entries.length; j++) {
        var a = entries[i], b = entries[j];
        if (a.kind === 'loopback' || b.kind === 'loopback') continue;
        if (!_intOverlap(a.network, a.mask, b.network, b.mask)) continue;
        var same = a.network === b.network && a.mask === b.mask;
        var pairKey = a.network + '/' + a.mask + '|' + b.network + '/' + b.mask;
        if (seenPair[pairKey]) continue;
        if (same) {
          if (a.kind === 'vlanif' && b.kind === 'vlanif' && a.vlan !== b.vlan) {
            seenPair[pairKey] = 1;
            issues.push({ severity: 'warn', code: 'SUBNET_OVERLAP', device: a.device + ' / ' + b.device,
              message: 'VLAN ' + a.vlan + ' 与 VLAN ' + b.vlan + ' 使用了相同网段 ' + a.network + '/' + a.prefix,
              suggestion: '不同 VLAN 的三层网段不能相同，调整其中一个 VLAN 的 VLANIF 地址或掩码' });
          }
          continue;
        }
        if (a.kind === 'vlanif' && b.kind === 'vlanif' && a.vlan === b.vlan) continue; // 由 VLAN_MULTI_SUBNET 报告
        seenPair[pairKey] = 1;
        issues.push({ severity: 'error', code: 'SUBNET_OVERLAP', device: a.device + ' / ' + b.device,
          message: '网段 ' + a.network + '/' + a.prefix + ' 与 ' + b.network + '/' + b.prefix + ' 部分重叠',
          suggestion: '重新规划其中一个网段，使任意两个三层网段互不重叠' });
      }
    }

    // GW_CONFLICT：同一网段出现多个不同的网关
    var gwGroups = {};
    t.devices.forEach(function (d) {
      if (!isValidIpv4(d.gateway) || !isValidIpv4(d.ip) || !isValidMask(d.mask)) return;
      if (!sameSubnet(d.ip, d.gateway, d.mask)) return;
      var key = networkOf(d.ip, d.mask) + '/' + d.mask;
      var g = gwGroups[key] || (gwGroups[key] = { gws: [], devices: [] });
      if (g.gws.indexOf(d.gateway) < 0) g.gws.push(d.gateway);
      g.devices.push(d.name);
    });
    Object.keys(gwGroups).forEach(function (key) {
      var g = gwGroups[key];
      if (g.gws.length > 1) {
        issues.push({ severity: 'warn', code: 'GW_CONFLICT', device: g.devices.join(' / '),
          message: '网段 ' + key + ' 内配置了多个不同的网关：' + g.gws.join('、'),
          suggestion: '同一网段只能指定同一个网关（冗余网关用 VRRP/HSRP 虚拟 IP 统一）' });
      }
    });

    // GW_NOT_ON_DEVICE：设备网关不在本拓扑任何设备的接口上
    var allIps = {};
    entries.forEach(function (e) { allIps[e.ip] = 1; });
    t.devices.forEach(function (d) {
      if (!isValidIpv4(d.gateway)) return;
      if (allIps[d.gateway]) return;
      var sameSeg = entries.filter(function (e) { return sameSubnet(e.ip, d.gateway, e.mask); });
      if (sameSeg.length) {
        issues.push({ severity: 'warn', code: 'GW_NOT_ON_DEVICE', device: d.name,
          message: '网关 ' + d.gateway + ' 不在本拓扑任何设备上（同网段设备：' + sameSeg.map(function (e) { return e.device; }).join('、') + '）',
          suggestion: '把网关指向本拓扑内三层设备（核心交换机/路由器）的 VLANIF 地址' });
      } else {
        issues.push({ severity: 'info', code: 'GW_NOT_ON_DEVICE', device: d.name,
          message: '网关 ' + d.gateway + ' 未在本拓扑的设备上配置（如为外部出口可忽略）',
          suggestion: '确认该地址是上游出口设备接口，否则在核心/路由器上配置对应网关' });
      }
    });

    // LINK_SUBNET_MISMATCH：三层互联两端 IP 不在同一网段
    var byId = {}; t.devices.forEach(function (d) { byId[d.id] = d; });
    t.edges.forEach(function (ed) {
      var a = byId[ed.source], b = byId[ed.target];
      if (!a || !b || isPassive(a.type) || isPassive(b.type)) return;
      if (!(isValidIpv4(a.ip) && isValidMask(a.mask) && isValidIpv4(b.ip) && isValidMask(b.mask))) return;
      if (!sameSubnet(a.ip, b.ip, a.mask) || !sameSubnet(a.ip, b.ip, b.mask)) {
        issues.push({ severity: 'warn', code: 'LINK_SUBNET_MISMATCH', device: a.name + ' ↔ ' + b.name,
          message: '互联两端 IP 不在同一网段：' + a.name + ' ' + a.ip + '/' + maskToPrefix(a.mask) +
            ' vs ' + b.name + ' ' + b.ip + '/' + maskToPrefix(b.mask),
          suggestion: '三层互联两端地址须落在同一子网（或改用 /30 /31 点对点互联段）' });
      }
    });

    // SUBNET_FULL：子网过小，无法同时容纳网关与主机
    t.devices.forEach(function (d) {
      if (isValidIpv4(d.ip) && isValidMask(d.mask) && maskToPrefix(d.mask) >= 31) {
        issues.push({ severity: 'warn', code: 'SUBNET_FULL', device: d.name,
          message: '设备管理地址掩码为 /' + maskToPrefix(d.mask) + '，可用主机地址不足（无法同时容纳网关与主机）',
          suggestion: '管理网段至少使用 /30，通常 /24 更便于运维' });
      }
      d.customVlans.forEach(function (v) {
        var m = v.mask || '255.255.255.0';
        if (v.ip && isValidMask(m) && maskToPrefix(m) >= 31) {
          issues.push({ severity: 'warn', code: 'SUBNET_FULL', device: d.name,
            message: 'VLAN ' + v.id + ' 的网段 ' + networkOf(v.ip, m) + '/' + maskToPrefix(m) + ' 可用主机数为 0 或 1',
            suggestion: '业务 VLAN 网段建议 /25~/24，避免后续无法扩容' });
        }
      });
    });

    // MGMT_BIZ_OVERLAP：管理网与业务网段重叠
    t.devices.forEach(function (d) {
      if (!isValidIpv4(d.ip) || !isValidMask(d.mask)) return;
      var mgNet = networkOf(d.ip, d.mask), mgMask = d.mask;
      d.customVlans.forEach(function (v) {
        var m = v.mask || '255.255.255.0';
        if (!v.ip || !isValidIpv4(v.ip) || !isValidMask(m)) return;
        if (d.vlan && String(d.vlan) === String(v.id)) return; // 管理 VLAN 自身
        if (_intOverlap(mgNet, mgMask, v.ip, m)) {
          issues.push({ severity: 'warn', code: 'MGMT_BIZ_OVERLAP', device: d.name,
            message: '管理地址网段 ' + mgNet + '/' + maskToPrefix(mgMask) + ' 与业务 VLAN ' + v.id + ' 网段 ' +
              networkOf(v.ip, m) + '/' + maskToPrefix(m) + ' 重叠',
            suggestion: '管理网（带外/OOB 或独立管理 VLAN）应与业务网段分离，便于隔离与排障' });
        }
      });
    });

    return issues;
  }

  /* ---------- 安全类检测 ---------- */
  var WEAK_COMMUNITIES = ['public', 'private', '123456', 'admin', 'snmp', 'cisco', 'huawei', 'ruijie', 'ro', 'read'];
  var WEAK_PASSWORDS = ['admin', '123456', 'password', 'admin123', 'huawei', 'cisco', 'ruijie', '12345678', 'root', '888888', '111111'];

  function detectSecurityIssues(topology) {
    var t = normalize(topology), issues = [];
    t.devices.forEach(function (d) {
      if (isPassive(d.type) || d.vendor === 'endpoint' || d.vendor === 'unmanaged') return;
      var f = d.features || {};
      if (f.remote_mgmt || f.snmp) {
        var c = String(d.snmpCommunity || '').trim();
        if (!c) {
          issues.push({ severity: 'error', code: 'SNMP_WEAK_COMMUNITY', device: d.name,
            message: '启用了远程管理 / SNMP 但未设置 SNMP 团体名（生成配置只能写入占位符 CHANGE_ME_RO_COMMUNITY）',
            suggestion: '在设备面板填写 ≥12 位的随机只读团体名，或改用 SNMPv3' });
        } else if (WEAK_COMMUNITIES.indexOf(c.toLowerCase()) >= 0) {
          issues.push({ severity: 'error', code: 'SNMP_WEAK_COMMUNITY', device: d.name,
            message: 'SNMP 团体名为弱/默认值「' + c + '」，可被扫描直接读取设备信息',
            suggestion: '删除默认团体名，改用 ≥12 位随机只读团体名或 SNMPv3（authPriv）' });
        } else if (c.length < 8) {
          issues.push({ severity: 'warn', code: 'SNMP_WEAK_COMMUNITY', device: d.name,
            message: 'SNMP 团体名「' + c + '」过短（' + c.length + ' 位），易被暴力枚举',
            suggestion: '团体名至少 12 位，并限制 SNMP 访问源 ACL' });
        }
      }
      var pwd = String(d.adminPassword || '').trim();
      if (pwd && WEAK_PASSWORDS.indexOf(pwd.toLowerCase()) >= 0) {
        issues.push({ severity: 'error', code: 'DEFAULT_CREDENTIAL', device: d.name,
          message: '管理员口令为弱口令/默认口令，可被字典直接命中',
          suggestion: '改为 ≥12 位含大小写、数字与符号的强口令，并按周期轮换' });
      } else if (f.sec_baseline && !pwd) {
        issues.push({ severity: 'warn', code: 'DEFAULT_CREDENTIAL', device: d.name,
          message: '已勾选安全基线但未设置管理员口令（生成配置将写入占位符 CHANGE_ME_STRONG_PASSWORD）',
          suggestion: '在设备面板填写本地管理员口令，或下发前替换占位符' });
      }
      if (d.telnetEnabled || f.telnet) {
        issues.push({ severity: 'error', code: 'TELNET_ENABLED', device: d.name,
          message: '设备启用了 Telnet 明文管理协议',
          suggestion: '关闭 Telnet（华为/H3C：undo telnet server enable），改用 SSHv2' });
      }
    });
    return issues;
  }

  function validateConfig(topology) {
    var t = normalize(topology);
    var issues = detectIPConflicts(t).concat(detectVlanConflicts(t))
      .concat(detectStructuralIssues(t))
      .concat(detectAddressIssues(t))
      .concat(detectSecurityIssues(t));
    if (!t.devices.length) issues.push({ severity: 'info', code: 'EMPTY', device: '—',
      message: '画布中没有设备', suggestion: '从左侧拖入设备后再次体检' });
    if (t.devices.length > 1 && !t.edges.length) issues.push({ severity: 'warn', code: 'NO_LINKS', device: '—',
      message: '设备之间没有任何连线', suggestion: '用连线模式把交换机 / 路由器 / 终端连起来，模板才能推导 uplink' });
    var connected = {};
    t.edges.forEach(function (e) { connected[e.source] = 1; connected[e.target] = 1; });
    t.devices.forEach(function (d) {
      if (t.edges.length && !connected[d.id]) issues.push({ severity: 'info', code: 'ISOLATED', device: d.name,
        message: '该设备未连接任何其他设备', suggestion: '连线后生成的 trunk / access 配置才完整' });
      if (needManagementIp(d) && !d.ip && !isPassive(d.type)) issues.push({ severity: 'warn', code: 'L3_NO_IP', device: d.name,
        message: '三层设备未配置管理 IP', suggestion: '点击「自动规划 IP」一键回填，或手动填写' });
      if (!isPassive(d.type) && !d.vendor) issues.push({ severity: 'warn', code: 'NO_VENDOR', device: d.name,
        message: '未选择厂商，生成命令时会被跳过', suggestion: '在右侧面板为该设备选择厂商' });
      if (isSwitch(d.type) && !d.vlan && !d.customVlans.length) issues.push({ severity: 'info', code: 'NO_VLAN', device: d.name,
        message: '该交换机未定义业务 VLAN', suggestion: '用「批量编辑 VLAN」定义 VLAN 与 VLANIF 地址' });
    });
    var counts = { error: 0, warn: 0, info: 0 };
    issues.forEach(function (i) { if (counts[i.severity] != null) counts[i.severity]++; });
    var score = Math.max(0, 100 - counts.error * 15 - counts.warn * 5 - counts.info * 1);
    var level = counts.error > 0 ? 'error' : (counts.warn > 0 ? 'warn' : (counts.info > 0 ? 'info' : 'ok'));
    return { level: level, counts: counts, score: score, issues: issues, generatedAt: new Date().toISOString() };
  }

  function formatReport(report) {
    var r = report || {}, c = r.counts || { error: 0, warn: 0, info: 0 }, lines = [];
    var label = { error: '错误', warn: '警告', info: '提示' };
    lines.push('! ══════════════ OpenShell 智能体检 ══════════════');
    lines.push('! 评分: ' + (r.score == null ? '—' : r.score) + '/100  |  错误 ' + c.error + ' / 警告 ' + c.warn + ' / 提示 ' + c.info);
    lines.push('! 结论: ' + ({ error: '存在必须修复的错误，请勿直接下发', warn: '存在风险项，建议修复后下发', info: '配置基本可用，以下是优化建议', ok: '未发现问题' }[r.level] || '—'));
    lines.push('! ──────────────────────────────────────────────');
    (r.issues || []).forEach(function (it) {
      lines.push('! [' + (label[it.severity] || it.severity) + '] ' + (it.device || '—') + ' — ' + it.message);
      if (it.suggestion) lines.push('!        → ' + it.suggestion);
    });
    if (!(r.issues || []).length) lines.push('! 无问题项。');
    lines.push('! ══════════════════════════════════════════════');
    return lines.join('\n');
  }

  /* ==========================================================
     5. 命令中文解释
     ========================================================== */
  var EXPLAIN_RULES = {
    huawei: [
      { re: /^(system-view|sys)\s*$/i, note: '进入系统视图，之后的全局配置命令都在此视图下生效' },
      { re: /^sysname\s+\S+/i, note: '设置设备主机名' },
      { re: /^vlan\s+batch\s+/i, note: '批量创建多个 VLAN' },
      { re: /^vlan\s+\d+/i, note: '创建单个 VLAN 并进入 VLAN 视图' },
      { re: /^interface\s+Vlanif\s*\d+/i, note: '创建三层 VLANIF 接口，作为该 VLAN 的网关' },
      { re: /^interface\s+(GigabitEthernet|Eth-Trunk|XGigabitEthernet|LoopBack)/i, note: '进入物理/聚合/环回接口视图' },
      { re: /^ip\s+address\s+/i, note: '为当前接口配置 IPv4 地址与掩码' },
      { re: /^port\s+link-type\s+/i, note: '设置端口链路类型：access 接终端、trunk 接交换机、hybrid 混合' },
      { re: /^port\s+trunk\s+allow-pass\s+vlan\s+/i, note: '指定 trunk 允许通过的 VLAN 列表' },
      { re: /^port\s+(default|access)\s+vlan\s+/i, note: '把 access 端口划入指定 VLAN' },
      { re: /^port\s+trunk\s+pvid\s+vlan\s+/i, note: '设置 trunk 端口的缺省 VLAN（PVID）' },
      { re: /^ip\s+route-static\s+/i, note: '配置静态路由：目的网段 + 掩码 + 下一跳/出接口' },
      { re: /^undo\s+/i, note: '删除 / 取消某项配置（华为用 undo 而非 no）' },
      { re: /^save(\s|$)/i, note: '把当前配置保存到闪存，重启后不丢失' },
      { re: /^(quit|return)\s*$/i, note: '退出当前视图（return 可直接回到用户视图）' },
      { re: /^display\s+/i, note: '查看运行状态/配置，不修改设备' },
      { re: /^(stp|dhcp|ospf|lldp|ntp|snmp-agent)\s+(enable|disable)?/i, note: '启用/关闭对应协议或服务' },
      { re: /^#/, note: '' }
    ],
    cisco: [
      { re: /^enable\s*$/i, note: '进入特权 EXEC 模式' },
      { re: /^(configure\s+terminal|conf\s+t)\s*$/i, note: '进入全局配置模式' },
      { re: /^hostname\s+\S+/i, note: '设置设备主机名' },
      { re: /^vlan\s+\d+/i, note: '创建 VLAN 并进入 VLAN 配置模式' },
      { re: /^name\s+\S+/i, note: '为当前 VLAN 命名' },
      { re: /^interface\s+(vlan|Vlan)\s*\d+/i, note: '创建三层 SVI 接口，作为该 VLAN 的网关' },
      { re: /^interface\s+(GigabitEthernet|FastEthernet|TenGigabitEthernet|Port-channel|Loopback)/i, note: '进入物理/聚合/环回接口配置模式' },
      { re: /^ip\s+address\s+/i, note: '为当前接口配置 IPv4 地址与掩码' },
      { re: /^switchport\s+mode\s+/i, note: '设置端口为 access / trunk 模式' },
      { re: /^switchport\s+trunk\s+allowed\s+vlan\s+/i, note: '指定 trunk 允许通过的 VLAN 列表' },
      { re: /^switchport\s+access\s+vlan\s+/i, note: '把 access 端口划入指定 VLAN' },
      { re: /^ip\s+route\s+/i, note: '配置静态路由' },
      { re: /^ip\s+routing\s*$/i, note: '启用三层路由转发' },
      { re: /^no\s+shutdown\s*$/i, note: '启用（打开）当前接口' },
      { re: /^no\s+/i, note: '删除 / 取消某项配置' },
      { re: /^(write\s+memory|copy\s+running-config\s+startup-config)/i, note: '保存当前配置到 NVRAM' },
      { re: /^exit\s*$/i, note: '退出当前配置模式' },
      { re: /^show\s+/i, note: '查看运行状态/配置，不修改设备' },
      { re: /^spanning-tree\s+/i, note: '配置生成树协议' }
    ],
    h3c: [
      { re: /^(system-view|sys)\s*$/i, note: '进入系统视图' },
      { re: /^sysname\s+\S+/i, note: '设置设备主机名' },
      { re: /^vlan\s+\d+/i, note: '创建 VLAN 并进入 VLAN 视图' },
      { re: /^interface\s+Vlan-interface\s*\d+/i, note: '创建三层 VLAN 接口（H3C 网关接口）' },
      { re: /^interface\s+(GigabitEthernet|Bridge-Aggregation)/i, note: '进入物理/聚合接口视图' },
      { re: /^ip\s+address\s+/i, note: '为当前接口配置 IPv4 地址' },
      { re: /^port\s+link-type\s+/i, note: '设置端口链路类型' },
      { re: /^port\s+trunk\s+permit\s+vlan\s+/i, note: '指定 trunk 允许通过的 VLAN 列表' },
      { re: /^port\s+access\s+vlan\s+/i, note: '把 access 端口划入指定 VLAN' },
      { re: /^ip\s+route-static\s+/i, note: '配置静态路由' },
      { re: /^undo\s+/i, note: '删除 / 取消某项配置' },
      { re: /^save\s+force/i, note: '强制保存当前配置' },
      { re: /^(quit|return)\s*$/i, note: '退出当前视图' },
      { re: /^display\s+/i, note: '查看运行状态/配置' }
    ],
    common: [
      { re: /^interface\s+\S+/i, note: '进入接口视图，后续命令作用于该接口' },
      { re: /^ip\s+address\s+/i, note: '配置接口 IPv4 地址与掩码' },
      { re: /^vlan\s+/i, note: '创建 / 进入 VLAN' },
      { re: /^ip\s+route(-static)?\s+/i, note: '配置静态路由' },
      { re: /^(quit|exit|return)\s*$/i, note: '退出当前视图' },
      { re: /^save|write\s+memory|copy\s+running-config/i, note: '保存配置，重启后不丢失' },
      { re: /^(no|undo)\s+/i, note: '删除 / 取消某项配置' },
      { re: /^(display|show)\s+/i, note: '查看类命令，不修改配置' },
      { re: /^#/, note: '' }
    ]
  };

  /* 路由与冗余 / 安全基线 / 远程管理的补充解释（v1.1） */
  var EXTRA_EXPLAIN_RULES = [
    { re: /^(stelnet\s+server\s+enable|ssh\s+server\s+enable|ip\s+ssh\s+server|enable\s+service\s+ssh-server)/i, note: '启用 SSH 服务端（加密远程管理）' },
    { re: /^(undo\s+)?telnet\s+server\s+enable/i, note: '关闭 Telnet 明文服务端，只保留 SSH' },
    { re: /^user-interface\s+(vty|console)/i, note: '进入 VTY（远程登录）/ Console（本地串口）线路视图' },
    { re: /^(line\s+(vty|con|console))/i, note: '进入 vty / console 线路配置模式' },
    { re: /^(authentication-mode|login\s+local|protocol\s+inbound|transport\s+input)/i, note: '限制登录认证方式与允许的协议（仅 SSH）' },
    { re: /^idle-timeout\s+|^exec-timeout\s+/i, note: '设置空闲会话超时，防止无人值守终端被利用' },
    { re: /^(aaa|local-user\s+|username\s+)/i, note: '配置本地管理员账号与认证（安全基线）' },
    { re: /^(ntp-service\s+unicast-server|ntp\s+server|ntp-service\s+source)/i, note: '配置 NTP 外部时间源，保证日志时间可追溯' },
    { re: /^(info-center\s+loghost|logging\s+(host|server))/i, note: '配置日志服务器，集中留存设备日志' },
    { re: /^(snmp-agent|snmp-server\s+community|snmp-agent\s+community)/i, note: '配置 SNMP 只读团体名（占位符及弱团体名必须替换/删除）' },
    { re: /^(ospf\s+\d+|router\s+ospf\s+\d+)/i, note: '进入 OSPF 进程视图' },
    { re: /^area\s+\d+/i, note: '进入 OSPF 区域视图（单区域为 Area 0）' },
    { re: /^network\s+\S+\s+\S+(\s+area\s+\d+)?/i, note: '把匹配网段宣告进 OSPF，参与动态路由' },
    { re: /^router-id\s+\S+/i, note: '设置 OSPF Router ID（通常取 Loopback 地址）' },
    { re: /^standby\s+\d+/i, note: '配置 HSRP 热备份路由（思科冗余网关）' },
    { re: /^vrrp(\s+vrid)?\s+\d+/i, note: '配置 VRRP 虚拟路由冗余（华为/H3C/锐捷冗余网关）' },
    { re: /^ip\s+routing\s*$/i, note: '启用三层路由转发（思科/锐捷三层交换机）' },
    { re: /^ip\s+default-gateway\s+/i, note: '二层交换机管理默认网关' },
    { re: /^ip\s+nat\s+outside/i, note: '把接口标记为 NAT 出口（Outside）' },
    { re: /^nat\s+outbound/i, note: '在外网出接口启用源地址转换' },
    { re: /^dhcp\s+select\s+(relay|global|server)/i, note: '设置接口的 DHCP 工作模式（中继/全局池/服务器）' },
    { re: /^dhcp\s+relay\s+server-(ip|address)/i, note: '指定 DHCP 中继服务器地址' },
    { re: /^ip\s+helper-address\s+/i, note: '指定 DHCP 中继服务器地址（思科）' },
    { re: /^(ip\s+pool|ip\s+dhcp\s+pool|dhcp\s+server\s+ip-pool|ip\s+dhcp\s+server\s+pool)\s+/i, note: '建立 DHCP 地址池' },
    { re: /^(network\s+\S+\s+mask\s+|network\s+\S+\s+\S+\s*$|default-router\s+|gateway-list\s+|dns-list\s+)/i, note: '配置 DHCP 池的网段 / 网关 / DNS' },
    { re: /^(stp|spanning-tree)\s+/i, note: '配置生成树协议（防环）' },
    { re: /^(loopback|interface\s+loopback)/i, note: '进入 Loopback 环回接口（/32 常用作 Router ID 与设备标识）' },
    { re: /^(mode\s+lacp-static|link-aggregation\s+mode|port-security|port-isolate|switchport\s+protected)/i, note: '端口聚合 / 端口安全 / 端口隔离配置' }
  ];

  function explainLines(text, vendor) {
    var v = String(vendor || '').toLowerCase();
    var rules = (EXPLAIN_RULES[v] || []).concat(EXTRA_EXPLAIN_RULES, EXPLAIN_RULES.common);
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed) { out.push({ cmd: '', note: '', kind: 'blank' }); return; }
      if (/^[!#]/.test(trimmed) || /^[═=]{5,}/.test(trimmed)) {
        out.push({ cmd: line, note: '', kind: 'comment' }); return;
      }
      var note = '';
      for (var i = 0; i < rules.length; i++) {
        if (rules[i].re.test(trimmed)) { note = rules[i].note; break; }
      }
      out.push({ cmd: line, note: note, kind: note ? 'cmd' : 'plain' });
    });
    return out;
  }

  function explainCommands(text, vendor) {
    var lines = explainLines(text, vendor), out = [];
    out.push('! ══════════ OpenShell 命令解释（阅读版，请勿直接下发）══════════');
    out.push('! 说明: 每个命令行下方以「!   →」给出中文解释；下发前请删除所有 ! 开头的注释行。');
    out.push('! 厂商: ' + (vendor || '自动') + '  |  生成时间: ' + new Date().toLocaleString('zh-CN'));
    out.push('! ══════════════════════════════════════════════════════════');
    lines.forEach(function (l) {
      if (l.kind === 'blank') { out.push(''); return; }
      if (l.kind === 'comment') { out.push(l.cmd); return; }
      out.push(l.cmd);
      if (l.note) out.push('!   → ' + l.note);
    });
    return out.join('\n');
  }

  /* ==========================================================
     6. 批量脚本拆分与导出
     ========================================================== */
  function safeFileName(name) {
    var s = String(name || 'device').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim();
    s = s.replace(/\s+/g, '_').replace(/^_+|_+$/g, '');
    return (s || 'device').slice(0, 60);
  }

  /** 把 CmdTpl.generateAll() 的合并文本拆成每台设备一段 */
  function splitDeviceScripts(text) {
    var lines = String(text || '').split(/\r?\n/);
    var blocks = [], cur = null;
    var SEP = /^!\s*═{10,}/;                 // 设备块分隔（全角 ═）
    var ENDTEXT = /^!\s*批量配置命令结束/;
    var HEADER = /批量配置命令|设备总数|连线总数|分析引擎/;
    for (var i = 0; i < lines.length; i++) {
      var trimmed = lines[i].trim();
      if (SEP.test(trimmed)) {
        if (cur && cur.sepSeen) { blocks.push(cur); cur = null; }
        else if (cur) { cur.sepSeen = true; }
        continue;
      }
      if (ENDTEXT.test(trimmed)) { if (cur) { blocks.push(cur); cur = null; } continue; }
      if (!cur) {
        if (/^!\s{2}\S/.test(lines[i]) && !HEADER.test(trimmed)) {
          cur = { name: trimmed.replace(/^!\s+/, ''), lines: [], sepSeen: false };
        }
        continue;
      }
      cur.lines.push(lines[i]);
    }
    if (cur) blocks.push(cur);

    return blocks.map(function (b, idx) {
      var arr = b.lines.slice();
      while (arr.length && !arr[arr.length - 1].trim()) arr.pop();
      // 去掉尾部残留的半角总横幅
      while (arr.length && /^!\s*=+\s*$/.test(arr[arr.length - 1].trim())) arr.pop();
      while (arr.length && !arr[arr.length - 1].trim()) arr.pop();
      return { index: idx + 1, name: b.name, content: arr.join('\n').trim() + '\n' };
    }).filter(function (b) {
      return b.content.replace(/[!\s═=]/g, '').length > 0;
    });
  }

  function deviceFileHeader(b, opt) {
    var lines = [];
    lines.push('! ══════════════════════════════════════════');
    lines.push('! openshell · 设备配置脚本');
    lines.push('! 设备: ' + b.name);
    lines.push('! 序号: ' + b.index + '  |  生成时间: ' + (opt && opt.generatedAt || new Date().toLocaleString('zh-CN')));
    if (opt && opt.score != null) lines.push('! 拓扑体检评分: ' + opt.score + '/100');
    lines.push('! 注意：请人工复核后再下发；「!」开头为阅读注释，部分设备不接受注释行，可整行删除。');
    lines.push('! ══════════════════════════════════════════');
    lines.push('');
    return lines.join('\n');
  }

  function buildPackage(files, meta) {
    var m = meta || {}, out = [];
    out.push('! ============================================================');
    out.push('!  openshell · 批量配置包');
    out.push('!  生成时间: ' + (m.generatedAt || new Date().toLocaleString('zh-CN')));
    out.push('!  设备文件数: ' + ((files || []).length));
    if (m.score != null) out.push('!  拓扑体检评分: ' + m.score + '/100');
    out.push('! ============================================================');
    out.push('');
    (files || []).forEach(function (f) {
      out.push('! ── ' + f.name + ' ──');
      out.push(f.content);
      out.push('');
    });
    return out.join('\n');
  }

  function batchExport(text, options) {
    var opt = options || {};
    var generatedAt = opt.generatedAt || new Date().toLocaleString('zh-CN');
    var files = splitDeviceScripts(text).map(function (b) {
      return {
        name: ('0' + b.index).slice(-2) + '_' + safeFileName(b.name) + '.cfg',
        device: b.name,
        content: deviceFileHeader(b, { generatedAt: generatedAt, score: opt.score }) + b.content
      };
    });
    var packageText = buildPackage(files, { generatedAt: generatedAt, score: opt.score });
    return {
      files: files, packageText: packageText,
      packageName: 'openshell-配置包.txt', count: files.length, generatedAt: generatedAt
    };
  }

  /* ==========================================================
     7. 组合入口
     ========================================================== */
  function analyzeAll(graphOrTopology) {
    var t = (graphOrTopology && typeof graphOrTopology.getNodes === 'function')
      ? fromGraph(graphOrTopology) : normalize(graphOrTopology);
    return {
      topology: t,
      stats: summarize(t),
      report: validateConfig(t),
      plan: planIP(t)
    };
  }

  return {
    VERSION: VERSION,
    // IP 工具
    isValidIpv4: isValidIpv4, ipToInt: ipToInt, intToIp: intToIp,
    isValidMask: isValidMask, maskToPrefix: maskToPrefix, prefixToMask: prefixToMask,
    networkOf: networkOf, broadcastOf: broadcastOf, sameSubnet: sameSubnet,
    // 采集 / 规划 / 检测
    normalize: normalize, fromGraph: fromGraph, summarize: summarize, collectVlanMap: collectVlanMap,
    isUnmanaged: isUnmanaged, isPassive: isPassive, needManagementIp: needManagementIp,
    planIP: planIP, autoApplyPlan: autoApplyPlan,
    verifyPlan: verifyPlan, planToCSV: planToCSV, planToMarkdown: planToMarkdown,
    detectIPConflicts: detectIPConflicts, detectVlanConflicts: detectVlanConflicts,
    detectStructuralIssues: detectStructuralIssues, detectAddressIssues: detectAddressIssues,
    detectSecurityIssues: detectSecurityIssues,
    validateConfig: validateConfig, formatReport: formatReport,
    // 解释 / 导出
    explainLines: explainLines, explainCommands: explainCommands,
    safeFileName: safeFileName, splitDeviceScripts: splitDeviceScripts,
    deviceFileHeader: deviceFileHeader, buildPackage: buildPackage, batchExport: batchExport,
    // 组合
    analyzeAll: analyzeAll
  };
});
