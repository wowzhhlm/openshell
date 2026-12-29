/* ============================================================
   analyzer.js — openshell 拓扑结构分析引擎（clean-room 重写）
   ------------------------------------------------------------
   输入 G6 图实例，输出每台设备的增强配置对象：
     uplinks / downlinks / endpoints / peerDevices 分类，
     L2 接入交换机 VLAN 反推，三层网关推导，全拓扑 VLAN / 网段汇总。
   与渲染器（engine.js）配合，不依赖任何第三方代码。
   ============================================================ */
(function (root) {
  'use strict';

  var LEVEL = { router: 0, firewall: 1, core_switch: 2, agg_switch: 3, acc_switch: 4, dumb_switch: 5, pc: 6, server: 6, camera: 6, nvr: 6 };
  var ENDPOINTS = ['pc', 'server', 'camera', 'nvr'];
  var SWITCHES = ['core_switch', 'agg_switch', 'acc_switch'];

  function levelOf(type) { return LEVEL[type] != null ? LEVEL[type] : 6; }

  // 浏览器里 data.js 用 const 声明的全局词法绑定不会挂到 window 上，
  // 因此这里优先读裸标识符，取不到再退回 root 属性（Node 单测可注入）。
  function getFeatureList() {
    if (typeof FeatureList !== 'undefined') return FeatureList;
    return (root && root.FeatureList) || [];
  }
  function getDefaultSwitchLayer(type) {
    var m = (typeof DefaultSwitchLayer !== 'undefined') ? DefaultSwitchLayer : (root && root.DefaultSwitchLayer);
    return (m && m[type]) || 'l2';
  }
  function getDeviceTypeDefs() {
    if (typeof DeviceTypeDefs !== 'undefined') return DeviceTypeDefs;
    return (root && root.DeviceTypeDefs) || null;
  }
  function getDeviceClassMap() {
    if (typeof DeviceClassMap !== 'undefined') return DeviceClassMap;
    return (root && root.DeviceClassMap) || null;
  }
  function networkOfIp(ip, mask) {
    if (typeof root.networkOf === 'function') return root.networkOf(ip, mask);
    if (typeof SmartConfig !== 'undefined' && SmartConfig && typeof SmartConfig.networkOf === 'function') return SmartConfig.networkOf(ip, mask);
    if (typeof TopoEngine !== 'undefined' && TopoEngine && typeof TopoEngine.networkOf === 'function') return TopoEngine.networkOf(ip, mask);
    return '';
  }
  function isEndpointType(type) { return ENDPOINTS.indexOf(type) >= 0; }
  function isSwitchType(type) { return SWITCHES.indexOf(type) >= 0; }
  function clean(v) { return String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim(); }

  /** 节点模型 → 分析对象 */
  function collectNodes(g) {
    var map = {};
    g.getNodes().forEach(function (node) {
      var m = node.getModel();
      var d = m.data || {};
      var type = m.type || d.type;
      var nd = {
        id: m.id,
        type: type,
        name: m.label || d.name || '',
        vendor: d.vendor || '',
        ip: d.ip || '',
        gateway: d.gateway || '',
        mask: d.mask || '255.255.255.0',
        vlan: d.vlan || '',
        switchLayer: d.switchLayer || getDefaultSwitchLayer(type),
        customVlans: (d.customVlans || []).map(function (v) {
          return { id: String(v.id || ''), name: v.name || '', desc: v.desc || '', ip: v.ip || '', mask: v.mask || '' };
        }),
        ports: d.ports || (function () { var defs = getDeviceTypeDefs(); return defs && defs[type] ? defs[type].defaultPorts : 0; })(),
        loopback: d.loopback || '',
        snmpCommunity: d.snmpCommunity || '',
        adminUser: d.adminUser || '',
        adminPassword: d.adminPassword || '',
        ntpServer: d.ntpServer || '',
        logHost: d.logHost || '',
        routerId: d.routerId || '',
        dhcpRelayServer: d.dhcpRelayServer || '',
        features: {},
        uplinks: [],
        downlinks: [],
        endpoints: [],
        peerDevices: []
      };
      var flist = getFeatureList();
      flist.forEach(function (f) { nd.features[f.slug] = !!d['feature_' + f.slug]; });
      map[m.id] = nd;
    });
    return map;
  }

  /** 把一条链路按层级关系归类到 self 节点 */
  function classify(self, peer, link) {
    if (isEndpointType(peer.type)) {
      self.endpoints.push(link);
    } else if (isEndpointType(self.type)) {
      self.uplinks.push(link);
    } else if (levelOf(self.type) > levelOf(peer.type)) {
      self.uplinks.push(link);          // 对方更靠近出口 → 本端上联
    } else if (levelOf(self.type) < levelOf(peer.type)) {
      self.downlinks.push(link);        // 对方层级更低 → 本端下联
    } else {
      self.peerDevices.push(link);      // 同层互联
    }
  }

  /** 节点当前的有效 VLAN 列表（customVlans + 反推 + 单 VLAN 字段） */
  function vlanListOf(nd) {
    var out = [];
    function add(v) { v = String(v == null ? '' : v).trim(); if (v && out.indexOf(v) < 0) out.push(v); }
    (nd.customVlans || []).forEach(function (v) { add(v.id); });
    (nd.vlansOnDevice || []).forEach(add);
    if (nd.vlan) add(nd.vlan);
    return out;
  }

  function analyzeTopology(g) {
    if (!g) return { devices: [], edges: [] };
    var nodeMap = collectNodes(g);

    // 1. 逐条连线分类（双向）
    g.getEdges().forEach(function (edge) {
      var ed = edge.getModel();
      var a = nodeMap[ed.source], b = nodeMap[ed.target];
      if (!a || !b) return;
      var pa = (ed.data && ed.data.fromPort) || 0;
      var pb = (ed.data && ed.data.toPort) || 0;
      var la = { localPort: pa, peerName: b.name, peerType: b.type, peerId: b.id, peerPort: pb, peerVlan: b.vlan || '' };
      var lb = { localPort: pb, peerName: a.name, peerType: a.type, peerId: a.id, peerPort: pa, peerVlan: a.vlan || '' };
      classify(a, b, la);
      classify(b, a, lb);
    });

    // 2. 基础派生字段
    Object.keys(nodeMap).forEach(function (id) {
      var nd = nodeMap[id];
      nd.isRoot = nd.uplinks.some(function (l) { return l.peerType === 'router'; });
      var vl = [];
      if (nd.vlan) vl.push(nd.vlan);
      nd.endpoints.forEach(function (ep) {
        var peer = nodeMap[ep.peerId];
        if (peer && peer.vlan && vl.indexOf(peer.vlan) < 0) vl.push(peer.vlan);
      });
      nd.downlinks.forEach(function (dl) {
        var peer = nodeMap[dl.peerId];
        if (peer && peer.vlan && vl.indexOf(peer.vlan) < 0) vl.push(peer.vlan);
      });
      nd.vlansOnDevice = vl;
    });

    // 3. 标记核心交换机（交换机中层级最高的一批）
    var swns = Object.keys(nodeMap).map(function (k) { return nodeMap[k]; }).filter(function (d) { return isSwitchType(d.type); });
    swns.sort(function (a, b) { return levelOf(a.type) - levelOf(b.type); });
    if (swns.length) {
      var top = levelOf(swns[0].type);
      swns.forEach(function (sw) { sw.isCore = levelOf(sw.type) === top; });
    }

    // 4. L2 接入交换机 VLAN 反推（终端 / 上层 / 同级 / 下级 / 手工定义）
    Object.keys(nodeMap).forEach(function (id) {
      var nd = nodeMap[id];
      if (!isSwitchType(nd.type) || nd.switchLayer !== 'l2') return;
      var derived = [];
      function push(v) { v = String(v == null ? '' : v).trim(); if (v && derived.indexOf(v) < 0) derived.push(v); }
      nd.endpoints.forEach(function (ep) { var p = nodeMap[ep.peerId]; if (p) push(p.vlan); });
      nd.uplinks.forEach(function (ul) { var p = nodeMap[ul.peerId]; if (p) vlanListOf(p).forEach(push); });
      nd.peerDevices.forEach(function (pd) { var p = nodeMap[pd.peerId]; if (p) vlanListOf(p).forEach(push); });
      nd.downlinks.forEach(function (dl) { var p = nodeMap[dl.peerId]; if (p) vlanListOf(p).forEach(push); });
      (nd.customVlans || []).forEach(function (v) { push(v.id); });
      (nd.vlansOnDevice || []).forEach(push);
      nd.derivedVlans = derived;
      nd.vlansOnDevice = derived;
    });

    // 5. 全拓扑 VLAN 汇总
    var allVlans = [];
    Object.keys(nodeMap).forEach(function (id) {
      vlanListOf(nodeMap[id]).forEach(function (v) { if (allVlans.indexOf(v) < 0) allVlans.push(v); });
    });
    allVlans.sort(function (a, b) { return (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0); });

    // 6. 全拓扑三层网段汇总（静态明细路由使用）
    var allSubnets = [], seenSub = {};
    Object.keys(nodeMap).forEach(function (id) {
      var nd = nodeMap[id];
      (nd.customVlans || []).forEach(function (v) {
        if (!v.ip || !v.mask) return;
        if (typeof root.networkOf === 'function' || typeof SmartConfig !== 'undefined' || typeof TopoEngine !== 'undefined') {
          var net = networkOfIp(v.ip, v.mask);
          var key = net + '/' + v.mask;
          if (net && !seenSub[key]) { seenSub[key] = 1; allSubnets.push({ net: net, mask: v.mask }); }
        }
      });
    });

    // 7. L2 交换机的默认网关：取上联三层设备的 IP
    Object.keys(nodeMap).forEach(function (id) {
      var nd = nodeMap[id];
      if (!isSwitchType(nd.type) || nd.switchLayer !== 'l2') return;
      for (var i = 0; i < nd.uplinks.length; i++) {
        var up = nodeMap[nd.uplinks[i].peerId];
        if (up && up.ip) { nd.derivedGateway = up.ip; break; }
      }
    });

    var devices = [];
    Object.keys(nodeMap).forEach(function (id) {
      nodeMap[id].allTopologyVlans = allVlans;
      nodeMap[id].allSubnets = allSubnets;
      devices.push(nodeMap[id]);
    });
    return {
      devices: devices,
      allTopologyVlans: allVlans,
      edges: g.getEdges().map(function (e) { return e.getModel(); })
    };
  }

  /** 分析结果 → 模板入参（标准配置对象） */
  function buildEnhancedConfig(a) {
    return {
      id: a.id,
      type: a.type,
      deviceClass: (function () { var m = getDeviceClassMap(); return (m && m[a.type]) || 'endpoint'; })(),
      name: a.name,
      vendor: a.vendor,
      ip: a.ip,
      gateway: a.gateway,
      mask: a.mask,
      vlan: a.vlan,
      switchLayer: a.switchLayer,
      customVlans: a.customVlans,
      derivedVlans: a.derivedVlans || [],
      allTopologyVlans: a.allTopologyVlans || [],
      allSubnets: a.allSubnets || [],
      derivedGateway: a.derivedGateway || '',
      ports: a.ports,
      loopback: a.loopback || '',
      snmpCommunity: a.snmpCommunity || '',
      adminUser: a.adminUser || '',
      adminPassword: a.adminPassword || '',
      ntpServer: a.ntpServer || '',
      logHost: a.logHost || '',
      routerId: a.routerId || '',
      dhcpRelayServer: a.dhcpRelayServer || '',
      features: a.features || {},
      uplinks: a.uplinks || [],
      downlinks: a.downlinks || [],
      endpoints: a.endpoints || [],
      peerDevices: a.peerDevices || [],
      isCore: !!a.isCore,
      isRoot: !!a.isRoot,
      vlansOnDevice: a.vlansOnDevice || []
    };
  }

  root.analyzeTopology = analyzeTopology;
  root.buildEnhancedConfig = buildEnhancedConfig;
  root._vlanListOfNode = vlanListOf;

  if (typeof module === 'object' && module.exports) {
    module.exports = { analyzeTopology: analyzeTopology, buildEnhancedConfig: buildEnhancedConfig };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
