/* ============================================================
   model.js — openshell 拓扑内部模型 v2（clean-room）
   ------------------------------------------------------------
   · 在 v1（devices + edges）基础上拆分为：
       devices / interfaces / links / prefixes / vlans
     JSON 顶层带 schemaVersion: 2，v1 文件仍可被 fromModelV2() 读取
   · 纯函数、零外部依赖：浏览器 <script> 挂 window.TopoModel，Node 中可 require
   ============================================================ */
(function (root, factory) {
  'use strict';
  var SC = (typeof module === 'object' && module.exports)
    ? require('./smart-config.js')
    : (root && root.SmartConfig);
  var api = factory(SC);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TopoModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (SC) {
  'use strict';

  var SCHEMA_VERSION = 2;

  function isV2(x) { return !!(x && Number(x.schemaVersion) === 2 && Array.isArray(x.devices)); }

  function uid(prefix, i) { return prefix + '-' + (i + 1); }

  function portNameOf(p) {
    if (p == null) return '';
    if (typeof p === 'string') return p;
    if (typeof p === 'object') return String(p.name || p.label || p.id || '');
    return String(p);
  }

  /** 统一的接口 ID：设备 ID + 端口名 */
  function ifaceId(deviceId, port) { return deviceId + ':' + portNameOf(port); }

  /**
   * v1/原始拓扑 → 模型 v2
   * @param topology 原始拓扑（devices/edges 或已 normalize）
   */
  function toModelV2(topology) {
    var t = SC.normalize(topology);
    var now = new Date().toISOString();
    var devices = [], interfaces = [], links = [], prefixes = [], prefixMap = {};

    function ensurePrefix(network, mask) {
      if (!network || !SC.isValidIpv4(network)) return null;
      var key = network + '/' + mask;
      if (!prefixMap[key]) {
        prefixMap[key] = {
          id: uid('pfx', prefixes.length),
          network: network,
          prefixLen: SC.maskToPrefix(mask),
          mask: mask,
          cidr: network + '/' + SC.maskToPrefix(mask),
          purpose: 'service',
          vlanId: '',
          assignments: []
        };
        prefixes.push(prefixMap[key]);
      }
      return prefixMap[key];
    }

    function addAssignment(deviceId, iface, ip, mask, vlanId, purpose) {
      if (!ip || !SC.isValidIpv4(ip)) return;
      var m = (mask && SC.isValidIpv4(mask)) ? mask : '255.255.255.0';
      var network = SC.networkOf(ip, m);
      var p = ensurePrefix(network, m);
      if (!p) return;
      if (purpose === 'loopback') { p.purpose = 'loopback'; }
      if (purpose === 'mgmt' && p.purpose === 'service') { p.purpose = 'mgmt'; }
      if (vlanId != null && vlanId !== '' && !p.vlanId) p.vlanId = String(vlanId);
      p.assignments.push({
        deviceId: deviceId,
        interface: iface || (vlanId ? ('VLANIF ' + vlanId) : ''),
        ip: ip,
        vlanId: vlanId != null ? String(vlanId) : '',
        purpose: purpose || 'service'
      });
    }

    var devNameToId = {};

    t.devices.forEach(function (d) {
      devNameToId[d.name] = d.id;
      var dev = {
        id: d.id,
        name: d.name,
        type: d.type,
        role: (d.type === 'router') ? 'router'
          : (d.type === 'firewall') ? 'firewall'
          : (d.type === 'core_switch' || d.type === 'agg_switch' || d.type === 'acc_switch' || d.type === 'switch') ? 'switch'
          : 'endpoint',
        vendor: d.vendor,
        switchLayer: d.switchLayer,
        isCore: d.isCore,
        isRoot: d.isRoot,
        ports: d.ports,
        management: {
          ip: d.ip, mask: d.mask, gateway: d.gateway, vlan: d.vlan
        },
        customVlans: d.customVlans,
        vlansOnDevice: d.vlansOnDevice,
        derivedVlans: d.derivedVlans,
        features: d.features,
        loopback: d.loopback,
        snmpCommunity: d.snmpCommunity,
        adminUser: d.adminUser,
        adminPassword: d.adminPassword,
        ntpServer: d.ntpServer,
        logHost: d.logHost,
        routerId: d.routerId,
        dhcpRelayServer: d.dhcpRelayServer,
        telnetEnabled: d.telnetEnabled,
        // 保留生成器需要的拓扑邻居描述（v2 中另有 links 作为规范化视图）
        uplinks: d.uplinks,
        downlinks: d.downlinks,
        endpoints: d.endpoints,
        peerDevices: d.peerDevices
      };
      devices.push(dev);

      if (d.ip) {
        addAssignment(d.id, 'VLANIF ' + (d.vlan || '1'), d.ip, d.mask, d.vlan || '1', 'mgmt');
      }
      d.customVlans.forEach(function (v) {
        if (v.ip) addAssignment(d.id, 'VLANIF ' + v.id, v.ip, v.mask || d.mask, v.id, 'service');
      });
      if (d.loopback) addAssignment(d.id, 'Loopback0', d.loopback, '255.255.255.255', '', 'loopback');
    });

    // 链路：优先 edges（含端口），其次设备侧邻居列表
    var linkSeen = {};
    function addLink(srcId, tgtId, srcPort, tgtPort, type) {
      if (!srcId || !tgtId) return;
      var a = String(srcPort || ''), b = String(tgtPort || '');
      // 同端点的重复链路（多物理链路聚合）保留但按 sort 键区分
      var key = [srcId, a, tgtId, b].join('|');
      var revKey = [tgtId, b, srcId, a].join('|');
      if (linkSeen[key]) return;
      linkSeen[key] = 1; linkSeen[revKey] = 1;
      links.push({
        id: uid('link', links.length),
        source: srcId,
        target: tgtId,
        sourcePort: a,
        targetPort: b,
        type: String(type || 'copper')
      });
    }

    if (t.edges && t.edges.length) {
      t.edges.forEach(function (e) {
        addLink(e.source, e.target, e.fromPort, e.toPort, e.linkType);
      });
    } else {
      t.devices.forEach(function (d) {
        function pushList(list) {
          (list || []).forEach(function (n) {
            if (!n) return;
            var peerId = n.peerId || n.peerDeviceId || devNameToId[n.peerName] || n.peerName;
            if (!peerId) return;
            addLink(d.id, peerId, n.localPort, n.peerPort, n.linkType);
          });
        }
        pushList(d.uplinks);
        pushList(d.downlinks);
        pushList(d.endpoints);
        pushList(d.peerDevices);
      });
    }

    // 接口：由链路端点和三层地址派生
    var ifaceSeen = {}, ifaceMap = {};
    function addIface(deviceId, port, extra) {
      var name = portNameOf(port);
      if (!deviceId || !name) return null;
      var id = ifaceId(deviceId, name);
      if (!ifaceMap[id]) {
        ifaceMap[id] = {
          id: id, deviceId: deviceId, name: name,
          mode: 'access', vlan: '', trunkVlans: [], ip: '', mask: '',
          role: 'access', peerDeviceId: '', peerPort: ''
        };
        interfaces.push(ifaceMap[id]);
      }
      if (extra) {
        Object.keys(extra).forEach(function (k) {
          if (extra[k] !== '' && extra[k] != null) ifaceMap[id][k] = extra[k];
        });
      }
      return ifaceMap[id];
    }

    links.forEach(function (l) {
      var isSwitchLink = function (id) {
        var dev = devices.filter(function (x) { return x.id === id; })[0];
        return dev && (dev.role === 'switch' || dev.role === 'router' || dev.role === 'firewall');
      };
      var trunk = isSwitchLink(l.source) && isSwitchLink(l.target);
      addIface(l.source, l.sourcePort, {
        mode: trunk ? 'trunk' : 'access',
        role: trunk ? 'uplink' : 'access',
        peerDeviceId: l.target, peerPort: l.targetPort,
        trunkVlans: t.allTopologyVlans.filter(function (v) { return String(v) !== '1'; })
      });
      addIface(l.target, l.targetPort, {
        mode: trunk ? 'trunk' : 'access',
        role: trunk ? 'uplink' : 'access',
        peerDeviceId: l.source, peerPort: l.sourcePort,
        trunkVlans: t.allTopologyVlans.filter(function (v) { return String(v) !== '1'; })
      });
    });

    prefixes.forEach(function (p) {
      p.assignments.forEach(function (a) {
        if (/^VLANIF/i.test(a.interface)) {
          var mName = a.interface.replace(/^VLANIF\s*/i, '');
          var id = ifaceId(a.deviceId, 'Vlanif ' + mName);
          var f = addIface(a.deviceId, 'Vlanif ' + mName, { ip: a.ip, mask: p.mask, mode: 'svi', role: 'svi', vlan: a.vlanId });
          if (f) { f.ip = a.ip; f.mask = p.mask; }
        } else if (/^Loopback/i.test(a.interface)) {
          var lb = addIface(a.deviceId, 'Loopback0', { ip: a.ip, mask: '255.255.255.255', mode: 'loopback', role: 'loopback' });
          if (lb) { lb.ip = a.ip; lb.mask = '255.255.255.255'; }
        }
      });
    });

    // VLAN 汇总
    var vmap = t.vlanMap || SC.collectVlanMap(t);
    var vlans = Object.keys(vmap).map(function (id) {
      var e = vmap[id];
      var devIds = [];
      devices.forEach(function (d) {
        if (e.devices.indexOf(d.name) >= 0) devIds.push(d.id);
      });
      return {
        id: String(id),
        name: (e.names && e.names[0]) || ('VLAN' + id),
        devices: devIds,
        ips: e.ips || [],
        subnets: (e.subnetKeys || [])
      };
    }).sort(function (a, b) { return Number(a.id) - Number(b.id); });

    return {
      schemaVersion: SCHEMA_VERSION,
      meta: {
        generator: 'openshell',
        exportedAt: now,
        sourceSchemaVersion: t.schemaVersion || 1,
        counts: {
          devices: devices.length, interfaces: interfaces.length,
          links: links.length, prefixes: prefixes.length, vlans: vlans.length
        }
      },
      devices: devices,
      interfaces: interfaces,
      links: links,
      prefixes: prefixes,
      vlans: vlans,
      allTopologyVlans: t.allTopologyVlans
    };
  }

  /** 模型 v2（或 v1）→ 拓扑结构（可交给 SmartConfig.normalize / planIP / validateConfig / engine） */
  function fromModelV2(model) {
    if (!model) return SC.normalize(null);
    if (!isV2(model)) return SC.normalize(model);
    var devices = (model.devices || []).map(function (d) {
      var mg = d.management || {};
      return {
        id: d.id, name: d.name, type: d.type, vendor: d.vendor,
        ip: d.ip != null ? d.ip : (mg.ip || ''),
        mask: d.mask != null ? d.mask : (mg.mask || '255.255.255.0'),
        gateway: d.gateway != null ? d.gateway : (mg.gateway || ''),
        vlan: d.vlan != null ? d.vlan : (mg.vlan || ''),
        switchLayer: d.switchLayer, ports: d.ports,
        customVlans: d.customVlans || [],
        vlansOnDevice: d.vlansOnDevice || [],
        derivedVlans: d.derivedVlans || [],
        features: d.features || {},
        loopback: d.loopback || '',
        snmpCommunity: d.snmpCommunity || '',
        adminUser: d.adminUser || '',
        adminPassword: d.adminPassword || '',
        ntpServer: d.ntpServer || '',
        logHost: d.logHost || '',
        routerId: d.routerId || '',
        dhcpRelayServer: d.dhcpRelayServer || '',
        telnetEnabled: !!d.telnetEnabled,
        trunkVlans: d.trunkVlans || [],
        uplinks: d.uplinks || [],
        downlinks: d.downlinks || [],
        endpoints: d.endpoints || [],
        peerDevices: d.peerDevices || [],
        isCore: !!d.isCore, isRoot: !!d.isRoot
      };
    });
    var edges = (model.links || []).map(function (l) {
      return {
        source: l.source, target: l.target,
        fromPort: l.sourcePort, toPort: l.targetPort, linkType: l.type || 'copper'
      };
    });
    // 兼容仅有 interfaces 没有 links 的 v2
    if (!edges.length && model.interfaces && model.interfaces.length) {
      var done = {};
      model.interfaces.forEach(function (f) {
        if (!f.peerDeviceId) return;
        var k = [f.deviceId, f.name, f.peerDeviceId, f.peerPort].join('|');
        var rk = [f.peerDeviceId, f.peerPort, f.deviceId, f.name].join('|');
        if (done[k] || done[rk]) return;
        done[k] = 1; done[rk] = 1;
        edges.push({ source: f.deviceId, target: f.peerDeviceId, fromPort: f.name, toPort: f.peerPort, linkType: 'copper' });
      });
    }
    return SC.normalize({
      schemaVersion: 2,
      devices: devices,
      edges: edges,
      allTopologyVlans: model.allTopologyVlans || []
    });
  }

  /** 基础结构校验：返回错误列表（空数组 = 通过） */
  function validateModelV2(model) {
    var errs = [];
    if (!model || typeof model !== 'object') { errs.push({ code: 'MODEL_NOT_OBJECT', message: '模型不是对象' }); return errs; }
    if (Number(model.schemaVersion) !== SCHEMA_VERSION) {
      errs.push({ code: 'MODEL_SCHEMA', message: 'schemaVersion 应为 ' + SCHEMA_VERSION });
    }
    ['devices', 'interfaces', 'links', 'prefixes', 'vlans'].forEach(function (k) {
      if (!Array.isArray(model[k])) errs.push({ code: 'MODEL_SECTION', message: '缺少数组字段 ' + k });
    });
    var ids = {};
    (Array.isArray(model.devices) ? model.devices : []).forEach(function (d) {
      if (!d || !d.id) { errs.push({ code: 'MODEL_DEVICE_NO_ID', message: '设备缺少 id' }); return; }
      if (ids[d.id]) errs.push({ code: 'MODEL_DEVICE_DUP', message: '设备 id 重复: ' + d.id });
      ids[d.id] = 1;
    });
    (Array.isArray(model.links) ? model.links : []).forEach(function (l) {
      if (!ids[l.source] || !ids[l.target]) {
        errs.push({ code: 'MODEL_LINK_DANGLING', message: '链路指向不存在的设备: ' + l.source + ' → ' + l.target });
      }
    });
    return errs;
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    VERSION: '1.0.0',
    isV2: isV2,
    toModelV2: toModelV2,
    fromModelV2: fromModelV2,
    validateModelV2: validateModelV2
  };
});
