/* ============================================================
   g6-setup.js — G6 图引擎 + 8 种设备节点 + 右键菜单 +
   端口选择弹窗 / 连线模式 / 删除 / 撤销栈
   ============================================================ */

/* ============================================================
   设备节点注册 — eNSP 风格机箱外观
   ============================================================ */

/** 读取主题 CSS 变量（画布内文字颜色随纸白/石墨切换） */
function _tpVar(name, fallback) {
  try {
    if (typeof getComputedStyle === 'function' && document.body) {
      var v = getComputedStyle(document.body).getPropertyValue(name);
      if (v && v.trim()) return v.trim();
    }
  } catch (e) {}
  return fallback;
}

/** 为节点添加统一的厂商/VLAN/名称标签 */
function _addNodeLabels(group, cfg, w, h, nameY) {
  var d = cfg.data || {};
  var labelColor = _tpVar('--node-label', '#1f2328');
  var subColor = _tpVar('--node-sub', '#57606a');
  var vendorColor = _tpVar('--danger', '#b42318');
  // 厂商标签 (图标上方, 小字)
  if (d.vendor && d.vendor !== 'endpoint') {
    var vl = d.vendor;
    for (var vi = 0; vi < VendorList.length; vi++) { if (VendorList[vi].slug === d.vendor) { vl = VendorList[vi].label.replace(/\(.*\)/, '').trim(); break; } }
    group.addShape('text', { attrs: { x: w/2, y: -4, text: '[' + vl + ']', fill: vendorColor, fontSize: 10, fontWeight: 'bold', fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign: 'center', textBaseline: 'bottom' }, name: 'vendor-text' });
  }
  // 设备名称 (图标下方)
  group.addShape('text', { attrs: { x: w/2, y: nameY || h + 6, text: cfg.label || '', fill: labelColor, fontSize: 11, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign: 'center', textBaseline: 'top' }, name: 'label-text' });
  // VLAN 信息 (名称下方, 次要色小字)
  if (d.vlan) {
    group.addShape('text', { attrs: { x: w/2, y: (nameY || h + 6) + 13, text: 'VLAN:' + d.vlan, fill: subColor, fontSize: 9, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign: 'center', textBaseline: 'top' }, name: 'vlan-text' });
  }
}

/** 把节点内所有图形平移到以图标中心为原点（模型 x/y 即图标中心，便于对齐与连线端点取中线） */
function _centerNodeShapes(group, w, h) {
  var dx = -w / 2, dy = -h / 2;
  var shapes = group.getChildren ? group.getChildren() : [];
  for (var i = 0; i < shapes.length; i++) {
    var sh = shapes[i];
    if (!sh || !sh.attr) continue;
    var attrs = sh.attr() || {};
    if (typeof attrs.x === 'number') sh.attr('x', attrs.x + dx);
    if (typeof attrs.y === 'number') sh.attr('y', attrs.y + dy);
    if (Array.isArray(attrs.points)) {
      sh.attr('points', attrs.points.map(function (pt) { return [pt[0] + dx, pt[1] + dy]; }));
    }
  }
}

// --- 路由器 (1U 机箱: 深蓝面板 + 接口槽位 + LED) ---
G6.registerNode('router', {
  draw: function(cfg, group) {
    var w = 88, h = 54, r = 4;
    // 机箱本体
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#1B3A5C', stroke: '#0D2137', lineWidth: 2, cursor: 'move' }, name: 'body' });
    // 前面板
    group.addShape('rect', { attrs: { x: 6, y: 6, width: w - 12, height: 22, radius: 2, fill: '#244566', stroke: '#1A334D', lineWidth: 1 }, name: 'panel' });
    // 接口槽位 (3 个)
    for (var i = 0; i < 3; i++) {
      group.addShape('rect', { attrs: { x: 12 + i * 24, y: 10, width: 16, height: 14, radius: 1, fill: '#0F1F30', stroke: '#2D5A8A', lineWidth: 1 }, name: 'slot' + i });
      group.addShape('rect', { attrs: { x: 14 + i * 24, y: 13, width: 12, height: 2, fill: '#4A90D9', stroke: null }, name: 'slot-pin' + i });
    }
    // LED 指示灯
    group.addShape('circle', { attrs: { x: w - 14, y: 8,  r: 2.5, fill: '#10B981', stroke: null }, name: 'led-sys' });
    group.addShape('circle', { attrs: { x: w - 14, y: 16, r: 2.5, fill: '#F59E0B', stroke: null }, name: 'led-act' });
    // 底部端口条
    group.addShape('rect', { attrs: { x: 6, y: 32, width: w - 12, height: 3, fill: '#2D5A8A', stroke: null }, name: 'port-bar' });
    for (var j = 0; j < 4; j++) {
      group.addShape('rect', { attrs: { x: 10 + j * 19, y: 37, width: 14, height: 3, radius: 1, fill: '#4A90D9', stroke: null }, name: 'p' + j });
    }
    // 标签
    _addNodeLabels(group, cfg, 88, 54);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.3,0],[0.5,0],[0.7,0],[0.3,1],[0.5,1],[0.7,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 核心交换机 (宽机箱: 双排端口网格 + LED 状态) ---
G6.registerNode('core_switch', {
  draw: function(cfg, group) {
    var w = 112, h = 64, r = 4;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#1E3A5F', stroke: '#0F172A', lineWidth: 2, cursor: 'move' }, name: 'body' });
    // 前面板
    group.addShape('rect', { attrs: { x: 5, y: 5, width: w - 10, height: h - 10, radius: 2, fill: '#253D5E', stroke: '#1A3048', lineWidth: 1 }, name: 'panel' });
    // 端口网格 (2 行 × 12 列)
    for (var row = 0; row < 2; row++) {
      for (var col = 0; col < 12; col++) {
        group.addShape('rect', { attrs: { x: 8 + col * 8.5, y: 8 + row * 13, width: 6, height: 9, radius: 1, fill: '#0F1F30', stroke: '#2D5A8A', lineWidth: 0.5 }, name: 'port-' + row + '-' + col });
      }
    }
    // LED 指示
    group.addShape('text', { attrs: { x: 10, y: h - 9, text: 'SYS', fill: '#60A5FA', fontSize: 7, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign: 'left', textBaseline: 'middle' }, name: 'led-label' });
    group.addShape('circle', { attrs: { x: 33, y: h - 9, r: 2.5, fill: '#10B981', stroke: null }, name: 'led1' });
    group.addShape('circle', { attrs: { x: 42, y: h - 9, r: 2.5, fill: '#F59E0B', stroke: null }, name: 'led2' });
    group.addShape('text', { attrs: { x: 52, y: h - 9, text: '1-24', fill: '#94A3B8', fontSize: 7, fontFamily: 'sans-serif', textAlign: 'left', textBaseline: 'middle' }, name: 'p1' });
    group.addShape('text', { attrs: { x: w - 36, y: h - 9, text: '25-48', fill: '#94A3B8', fontSize: 7, fontFamily: 'sans-serif', textAlign: 'left', textBaseline: 'middle' }, name: 'p2' });
    // 标签
    _addNodeLabels(group, cfg, 112, 64);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.25,0],[0.5,0],[0.75,0],[0.25,1],[0.5,1],[0.75,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 汇聚交换机 (中机箱: 单排端口 + LED) ---
G6.registerNode('agg_switch', {
  draw: function(cfg, group) {
    var w = 96, h = 52, r = 4;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#1E4785', stroke: '#15315E', lineWidth: 2, cursor: 'move' }, name: 'body' });
    // 前面板
    group.addShape('rect', { attrs: { x: 5, y: 5, width: w - 10, height: h - 20, radius: 2, fill: '#2559A0', stroke: '#1B4278', lineWidth: 1 }, name: 'panel' });
    // 端口 (1 行 × 12 列)
    for (var col = 0; col < 12; col++) {
      group.addShape('rect', { attrs: { x: 8 + col * 7.5, y: 8, width: 5.5, height: 16, radius: 1, fill: '#0D1F38', stroke: '#3B82F6', lineWidth: 0.5 }, name: 'port-' + col });
    }
    // LED
    group.addShape('circle', { attrs: { x: 10, y: h - 6, r: 2.5, fill: '#10B981', stroke: null }, name: 'led1' });
    group.addShape('circle', { attrs: { x: 20, y: h - 6, r: 2.5, fill: '#F59E0B', stroke: null }, name: 'led2' });
    group.addShape('text', { attrs: { x: 34, y: h - 7, text: '1-24', fill: '#94A3B8', fontSize: 7, fontFamily: 'sans-serif', textAlign: 'left', textBaseline: 'middle' }, name: 'port-label' });
    // 标签
    _addNodeLabels(group, cfg, 96, 52);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.25,0],[0.5,0],[0.75,0],[0.25,1],[0.5,1],[0.75,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 接入交换机 (小机箱: 紧凑端口 + LED) ---
G6.registerNode('acc_switch', {
  draw: function(cfg, group) {
    var w = 80, h = 46, r = 3;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#2563EB', stroke: '#1E40AF', lineWidth: 2, cursor: 'move' }, name: 'body' });
    // 前面板
    group.addShape('rect', { attrs: { x: 4, y: 4, width: w - 8, height: h - 18, radius: 2, fill: '#3B82F6', stroke: '#2563EB', lineWidth: 1 }, name: 'panel' });
    // 端口 (1 行 × 8)
    for (var col = 0; col < 8; col++) {
      group.addShape('rect', { attrs: { x: 7 + col * 9, y: 7, width: 6, height: 14, radius: 1, fill: '#0D1F38', stroke: '#60A5FA', lineWidth: 0.5 }, name: 'port-' + col });
    }
    // LED
    group.addShape('circle', { attrs: { x: w - 14, y: h - 8, r: 2.5, fill: '#10B981', stroke: null }, name: 'led1' });
    group.addShape('circle', { attrs: { x: w - 7,  y: h - 8, r: 2.5, fill: '#F59E0B', stroke: null }, name: 'led2' });
    // 标签
    _addNodeLabels(group, cfg, 80, 46);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.3,0],[0.5,0],[0.7,0],[0.3,1],[0.5,1],[0.7,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 防火墙 (安全机箱: 砖墙纹理 + 安全域指示) ---
G6.registerNode('firewall', {
  draw: function(cfg, group) {
    var w = 96, h = 56, r = 4;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#7F1D1D', stroke: '#450A0A', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('rect', { attrs: { x: 5, y: 5, width: w - 10, height: h - 10, radius: 2, fill: '#991B1B', stroke: '#6B1414', lineWidth: 1 }, name: 'panel' });
    // 砖墙纹理 (3 行, 交错砌缝)
    for (var row = 0; row < 3; row++) {
      var y = 9 + row * 13;
      var offset = (row % 2) ? 11 : 0;
      for (var col = 0; col < 5; col++) {
        var bx = 8 + offset + col * 16;
        if (bx + 13 > w - 6) continue;
        group.addShape('rect', { attrs: { x: bx, y: y, width: 13, height: 10, radius: 1, fill: '#B91C1C', stroke: '#5B1111', lineWidth: 0.8 }, name: 'brick-' + row + '-' + col });
      }
    }
    // 安全域指示 (绿灯=trust / 橙灯=untrust)
    group.addShape('circle', { attrs: { x: w - 12, y: 10, r: 2.5, fill: '#10B981', stroke: null }, name: 'led-trust' });
    group.addShape('circle', { attrs: { x: w - 12, y: 19, r: 2.5, fill: '#F59E0B', stroke: null }, name: 'led-untrust' });
    _addNodeLabels(group, cfg, 96, 56);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.25,0],[0.5,0],[0.75,0],[0.25,1],[0.5,1],[0.75,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 傻瓜交换机 (非网管: 灰壳 + 端口 + 无管理标识) ---
G6.registerNode('dumb_switch', {
  draw: function(cfg, group) {
    var w = 76, h = 42, r = 3;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: r, fill: '#475569', stroke: '#1E293B', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('rect', { attrs: { x: 4, y: 4, width: w - 8, height: h - 16, radius: 2, fill: '#64748B', stroke: '#475569', lineWidth: 1 }, name: 'panel' });
    // 固定端口 (1 行 × 8)
    for (var col = 0; col < 8; col++) {
      group.addShape('rect', { attrs: { x: 7 + col * 8.5, y: 7, width: 6, height: 12, radius: 1, fill: '#1E293B', stroke: '#94A3B8', lineWidth: 0.5 }, name: 'port-' + col });
    }
    // 仅电源灯, 无 SYS 管理灯
    group.addShape('circle', { attrs: { x: 10, y: h - 7, r: 2.2, fill: '#10B981', stroke: null }, name: 'led-pwr' });
    group.addShape('text', { attrs: { x: 18, y: h - 7, text: '非网管', fill: '#CBD5E1', fontSize: 7, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign: 'left', textBaseline: 'middle' }, name: 'dumb-tag' });
    _addNodeLabels(group, cfg, 76, 42);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.3,0],[0.5,0],[0.7,0],[0.3,1],[0.5,1],[0.7,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- PC ---
G6.registerNode('pc', {
  draw: function(cfg, group) {
    var w = 48, h = 32;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: 3, fill: '#10B981', stroke: '#059669', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('rect', { attrs: { x: 6, y: 5, width: w - 12, height: h - 10, radius: 1, fill: '#D1FAE5', stroke: null }, name: 'screen' });
    group.addShape('polygon', { attrs: { points: [[w/2-10,h],[w/2+10,h],[w/2+6,h+10],[w/2-6,h+10]], fill: '#6B7280', stroke: '#4B5563', lineWidth: 1 }, name: 'stand' });
    _addNodeLabels(group, cfg, w, h, h + 14);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.5,0],[0.5,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 服务器 ---
G6.registerNode('server', {
  draw: function(cfg, group) {
    var w = 60, h = 52;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: 3, fill: '#334155', stroke: '#0F172A', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('rect', { attrs: { x: 4, y: 8, width: w - 8, height: h - 16, radius: 2, fill: '#475569', stroke: null }, name: 'panel' });
    group.addShape('circle', { attrs: { x: w - 14, y: 14, r: 3, fill: '#10B981', stroke: null }, name: 'led1' });
    group.addShape('circle', { attrs: { x: w - 14, y: 24, r: 3, fill: '#10B981', stroke: null }, name: 'led2' });
    group.addShape('circle', { attrs: { x: w - 8,  y: 14, r: 3, fill: '#60A5FA', stroke: null }, name: 'led3' });
    _addNodeLabels(group, cfg, w, h);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.5,0],[0.5,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- 摄像头 ---
G6.registerNode('camera', {
  draw: function(cfg, group) {
    var w = 44, h = 30;
    var key = group.addShape('rect', { attrs: { x: 0, y: 6, width: w, height: h - 6, radius: [0,0,4,4], fill: '#F59E0B', stroke: '#D97706', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('ellipse', { attrs: { x: w/2, y: 6, rx: w/2, ry: 8, fill: '#FBBF24', stroke: '#D97706', lineWidth: 1 }, name: 'dome' });
    group.addShape('circle',  { attrs: { x: w/2, y: 18, r: 4, fill: '#1E293B', stroke: null }, name: 'lens' });
    group.addShape('rect',    { attrs: { x: w/2-12, y: h-4, width: 24, height: 4, radius: 1, fill: '#6B7280', stroke: '#4B5563', lineWidth: 1 }, name: 'bracket' });
    _addNodeLabels(group, cfg, w, h);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.5,0],[0.5,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

// --- NVR ---
G6.registerNode('nvr', {
  draw: function(cfg, group) {
    var w = 70, h = 48;
    var key = group.addShape('rect', { attrs: { x: 0, y: 0, width: w, height: h, radius: 4, fill: '#475569', stroke: '#1E293B', lineWidth: 2, cursor: 'move' }, name: 'body' });
    group.addShape('circle', { attrs: { x: w - 12, y: 10, r: 5, fill: '#EF4444', stroke: '#DC2626', lineWidth: 1 }, name: 'rec' });
    group.addShape('text',   { attrs: { x: w/2, y: h/2, text: 'NVR', fill: '#F1F5F9', fontSize: 12, fontWeight: 'bold', fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif', textAlign:'center', textBaseline:'middle' }, name: 'nvr' });
    _addNodeLabels(group, cfg, w, h);
    _centerNodeShapes(group, w, h);
    return key;
  },
  getAnchorPoints: function() { return [[0.5,0],[0.5,1],[0,0.5],[1,0.5]]; },
}, 'single-shape');

/* ============================================================
   连线注册 — 根据 _currentLinkType 切换铜缆/光纤样式
   ============================================================ */
/** 设备图标尺寸表（与节点绘制一致；连线正交路由据此取图标边线中点） */
var TOPO_NODE_SIZE = {
  router: [88, 54], firewall: [96, 56], core_switch: [112, 64],
  agg_switch: [96, 52], acc_switch: [80, 46], switch: [80, 46],
  dumb_switch: [76, 42], pc: [48, 32], server: [60, 52],
  camera: [44, 30], nvr: [70, 48]
};
function _nodeSizeOf(model) {
  var t = model && (model.type || (model.data && model.data.type));
  return TOPO_NODE_SIZE[t] || [80, 48];
}

/** 连线路径：取两端设备图标中心线与边线中点，横平竖直 */
function _edgeGeometry(cfg) {
  var pts = null, labelPos = null;
  var sm = null, tm = null;
  try {
    if (graph && graph.findById && cfg) {
      var si = graph.findById(cfg.source), ti = graph.findById(cfg.target);
      if (si) sm = si.getModel();
      if (ti) tm = ti.getModel();
    }
  } catch (e) {}
  if (sm && tm && typeof TopoLayout !== 'undefined' && TopoLayout.orthoRoute) {
    var sa = _nodeSizeOf(sm), ta = _nodeSizeOf(tm);
    var r = TopoLayout.orthoRoute(
      { x: Number(sm.x) || 0, y: Number(sm.y) || 0, w: sa[0], h: sa[1] },
      { x: Number(tm.x) || 0, y: Number(tm.y) || 0, w: ta[0], h: ta[1] }
    );
    pts = r.points;
  }
  if (!pts || !pts.length) {
    var sp = (cfg && cfg.startPoint) || { x: 0, y: 0 };
    var ep = (cfg && cfg.endPoint) || { x: 0, y: 0 };
    pts = [[sp.x, sp.y], [ep.x, ep.y]];
  }
  if (typeof TopoLayout !== 'undefined' && TopoLayout.polylineMidpoint) {
    labelPos = TopoLayout.polylineMidpoint(pts);
  } else {
    labelPos = { x: (pts[0][0] + pts[pts.length - 1][0]) / 2, y: (pts[0][1] + pts[pts.length - 1][1]) / 2 };
  }
  return { points: pts, label: labelPos };
}
function _edgePathOf(points) {
  return (points || []).map(function (p, i) { return [i === 0 ? 'M' : 'L', p[0], p[1]]; });
}
function _edgeStyleOf(cfg) {
  var lt = (cfg && cfg.data && cfg.data.linkType) || _currentLinkType || 'copper';
  return (lt === 'fiber')
    ? { stroke: '#F59E0B', lineWidth: 2.5, lineDash: [6, 3], endArrow: { path: G6.Arrow.triangle(8, 10, 0), fill: '#F59E0B' } }
    : { stroke: '#64748B', lineWidth: 2, lineDash: null, endArrow: { path: G6.Arrow.triangle(8, 10, 0), fill: '#64748B' } };
}

G6.registerEdge('topo-edge', {
  draw: function(cfg, group) {
    var geo = _edgeGeometry(cfg);
    var style = _edgeStyleOf(cfg);
    var attrs = { path: _edgePathOf(geo.points), cursor: 'move' };
    Object.keys(style).forEach(function(k) { attrs[k] = style[k]; });
    var key = group.addShape('path', { attrs: attrs, name: 'edge-path' });
    group.addShape('text', {
      attrs: {
        x: geo.label.x, y: geo.label.y, text: cfg.label || '',
        fill: '#0369A1', fontSize: 9, fontFamily: 'Cascadia Code,Consolas,monospace',
        textAlign: 'center', textBaseline: 'middle',
        background: { fill: '#EFF6FF', padding: [1, 3], radius: 2 }
      },
      name: 'port-label'
    });
    return key;
  },
  update: function(cfg, item) {
    if (!item) return;
    var group = item.getContainer ? item.getContainer() : null;
    var key = (item.getKeyShape && item.getKeyShape()) || null;
    if (!key && group) key = group.find(function(s) { return s.get && s.get('name') === 'edge-path'; });
    var geo = _edgeGeometry(cfg);
    if (key) {
      var style = _edgeStyleOf(cfg);
      key.attr('path', _edgePathOf(geo.points));
      Object.keys(style).forEach(function(k) { key.attr(k, style[k]); });
    }
    if (group) {
      var lbl = group.find(function(s) { return s.get && s.get('name') === 'port-label'; });
      if (lbl) {
        lbl.attr({ x: geo.label.x, y: geo.label.y, text: (cfg && cfg.label) || '' });
      }
    }
  }
}, 'line');

/* ============================================================
   全局状态
   ============================================================ */
let graph = null;
let undoStack = [];
var MAX_UNDO = 30;
var _connecting = null;      // { nodeId, nodeItem } — 连线模式下已选源节点
var _ctxTarget = null;       // 右键菜单触发节点
var _suppressUndo = false;   // 批量更新（自动对齐）时抑制逐次入栈

/* ============================================================
   画布网格背景 — 与 G6 视口缩放/平移同步 (theme.css 的 --grid-line)
   ============================================================ */
var _topoGridCanvas = null;
var _topoGridRaf = null;
var _topoGridRetry = 0;
var _topoGridRO = null;

function _gridSize() {
  return (typeof TopoLayout !== 'undefined' && TopoLayout.GRID) ? TopoLayout.GRID : 24;
}
function _snap(v) {
  return (typeof TopoLayout !== 'undefined' && TopoLayout.snap) ? TopoLayout.snap(v) : Math.round((Number(v) || 0) / 24) * 24;
}

function setupTopoGrid(g) {
  var container = document.getElementById('diagram-container');
  if (!container) return;
  try { if (getComputedStyle(container).position === 'static') container.style.position = 'relative'; } catch (e) {}
  var c = document.getElementById('topo-grid-canvas');
  if (!c) {
    c = document.createElement('canvas');
    c.id = 'topo-grid-canvas';
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none;';
    container.insertBefore(c, container.firstChild);
  }
  _topoGridCanvas = c;
  // G6 自己的画布层置于网格之上
  Array.prototype.forEach.call(container.children, function (ch) {
    if (ch === c) return;
    ch.style.position = 'relative';
    ch.style.zIndex = '1';
  });
  if (g && !g.__gridBound) {
    g.__gridBound = true;
    g.on('viewportchange', scheduleTopoGrid);
    g.on('afterrender', scheduleTopoGrid);
    g.on('afterlayout', scheduleTopoGrid);
  }
  // 容器尺寸变化（窗口首次显示 / 拖动窗口 / 面板折叠）时重绘网格
  if (!_topoGridRO && typeof ResizeObserver === 'function') {
    try {
      _topoGridRO = new ResizeObserver(function () { scheduleTopoGrid(); });
      _topoGridRO.observe(container);
    } catch (e2) { _topoGridRO = null; }
  }
  scheduleTopoGrid();
}

function scheduleTopoGrid() {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') { drawTopoGrid(); return; }
  if (_topoGridRaf) return;
  _topoGridRaf = window.requestAnimationFrame(function () { _topoGridRaf = null; drawTopoGrid(); });
}

function drawTopoGrid() {
  var g = graph;
  var c = _topoGridCanvas;
  if (!g || g.destroyed || !c) return;
  var container = document.getElementById('diagram-container');
  if (!container) return;
  var w = container.clientWidth || 0, h = container.clientHeight || 0;
  if (!w || !h) {
    // 首次加载时窗口可能尚未完成布局：短暂重试，避免网格背景空白
    if (_topoGridRetry < 20) {
      _topoGridRetry++;
      setTimeout(function () { scheduleTopoGrid(); }, 50);
    }
    return;
  }
  _topoGridRetry = 0;
  var dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  var ctx = c.getContext && c.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  var light = _tpVar('--grid-line', 'rgba(15,23,42,.07)');
  var strong = _tpVar('--grid-line-strong', 'rgba(15,23,42,.14)');
  var zoom = (g.getZoom ? g.getZoom() : 1) || 1;
  var step = _gridSize() * zoom;
  if (!isFinite(step) || step < 4) return;
  var origin = g.getCanvasByPoint ? g.getCanvasByPoint(0, 0) : { x: 0, y: 0 };
  var drawMinor = step >= 7;
  var majorEvery = 5;
  var k, px, isMajor;

  ctx.lineWidth = 1;
  var firstKx = Math.ceil(-origin.x / step), lastKx = Math.floor((w - origin.x) / step);
  for (k = firstKx; k <= lastKx; k++) {
    isMajor = (k % majorEvery === 0);
    if (!drawMinor && !isMajor) continue;
    px = Math.round(origin.x + k * step) + 0.5;
    ctx.strokeStyle = isMajor ? strong : light;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  }
  var firstKy = Math.ceil(-origin.y / step), lastKy = Math.floor((h - origin.y) / step);
  for (k = firstKy; k <= lastKy; k++) {
    isMajor = (k % majorEvery === 0);
    if (!drawMinor && !isMajor) continue;
    px = Math.round(origin.y + k * step) + 0.5;
    ctx.strokeStyle = isMajor ? strong : light;
    ctx.beginPath(); ctx.moveTo(0, px); ctx.lineTo(w, px); ctx.stroke();
  }
}

function refreshTopoGrid() {
  if (typeof window !== 'undefined' && window.requestAnimationFrame) scheduleTopoGrid();
  else drawTopoGrid();
}

/* ============================================================
   自动对齐 — 按设备角色分层并把所有节点吸附到网格
   ============================================================ */
function autoLayoutGraph(g) {
  if (!g || g.destroyed || typeof TopoLayout === 'undefined') return null;
  var nodes = g.getNodes().map(function (n) {
    var m = n.getModel();
    return { id: m.id, type: (m.data && m.data.type) || m.type };
  });
  if (!nodes.length) return null;
  var edges = g.getEdges().map(function (e) { var m = e.getModel(); return { source: m.source, target: m.target }; });
  var layout = TopoLayout.computeLayeredLayout(nodes, edges);
  _suppressUndo = true;
  try {
    nodes.forEach(function (n) {
      var p = layout.positions[n.id];
      if (!p) return;
      var item = g.findById(n.id);
      if (item) g.updateItem(item, { x: p.x, y: p.y });
    });
  } finally { _suppressUndo = false; }
  // 保持当前缩放与视口不变（不调用 fitView，避免对齐时画布被放大）
  try { updateStatusBarG6(g); } catch (e2) {}
  pushUndo(g);
  scheduleTopoGrid();
  return layout;
}

/* ============================================================
   导出拓扑图为 PNG 图片（整图导出：含全部设备、连线与标签）
   ============================================================ */
function exportTopologyImage(g, cb) {
  var done = (typeof cb === 'function') ? cb : function () {};
  if (!g || g.destroyed || !g.getNodes || !g.getNodes().length) {
    done({ ok: false, error: '画布为空，没有可导出的拓扑图' });
    return;
  }
  var api = (typeof window !== 'undefined' && window.topoApi) ? window.topoApi : null;
  if (!api || typeof api.exportImage !== 'function') {
    done({ ok: false, error: '主程序未提供图片保存接口' });
    return;
  }
  var data, bbox;
  try {
    data = JSON.parse(JSON.stringify(g.save()));
    bbox = g.get('group').getBBox();
  } catch (e) {
    done({ ok: false, error: '读取拓扑数据失败：' + ((e && e.message) || String(e)) });
    return;
  }
  if (!data || !Array.isArray(data.nodes) || !data.nodes.length || !bbox ||
      !isFinite(bbox.width) || !isFinite(bbox.height) || bbox.width <= 0 || bbox.height <= 0) {
    done({ ok: false, error: '拓扑图为空，无法导出' });
    return;
  }
  // 在屏幕外容器里用副本图渲染整张拓扑（约 2 倍尺寸），完全不改动主画布缩放与视口
  var maxSide = 4200;
  var scale = Math.min(2, maxSide / Math.max(bbox.width, bbox.height));
  if (!(scale > 0.2)) scale = 0.2;
  // 以拓扑内容包围盒为主体紧密裁剪，仅保留 16px 外边距（不再导出整张画布/大片空白）
  var margin = 16;
  var bgColor = _tpVar('--bg-canvas', '#f3f4f6');
  var W = Math.max(48, Math.ceil(bbox.width * scale));
  var H = Math.max(48, Math.ceil(bbox.height * scale));
  var host = document.createElement('div');
  host.className = 'topo-export-host';
  host.style.cssText = 'position:fixed;left:-30000px;top:0;width:' + W + 'px;height:' + H + 'px;overflow:hidden;';
  document.body.appendChild(host);
  var tg = null, finished = false, timer = null;
  var cleanup = function () {
    if (timer) { clearTimeout(timer); timer = null; }
    try { if (tg && !tg.destroyed) tg.destroy(); } catch (e1) {}
    try { if (host && host.parentNode) host.parentNode.removeChild(host); } catch (e2) {}
  };
  var finish = function (res) {
    if (finished) return;
    finished = true;
    cleanup();
    done(res);
  };
  try {
    tg = new G6.Graph({
      container: host, width: W, height: H,
      fitView: true, fitViewPadding: 0, animate: false,
      modes: { default: [] },
      defaultNode: {
        type: 'router', size: [56, 56],
        labelCfg: { style: { fill: _tpVar('--node-label', '#1f2328'), fontSize: 12, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif' } },
        anchorPoints: [[0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]],
      },
      defaultEdge: { type: 'topo-edge' },
    });
    tg.data(data);
    tg.render();
  } catch (e3) {
    finish({ ok: false, error: '渲染导出图失败：' + ((e3 && e3.message) || String(e3)) });
    return;
  }
  timer = setTimeout(function () { finish({ ok: false, error: '生成图片超时' }); }, 15000);
  var grab = function () {
    // 等副本图完成绘制（两帧 + 短暂延时）
    setTimeout(function () {
      if (finished) return;
      try {
        if (typeof tg.toFullDataURL !== 'function') { finish({ ok: false, error: '当前图表引擎不支持导出图片' }); return; }
        tg.toFullDataURL(function (dataUrl) {
          if (finished) return;
          if (!dataUrl || String(dataUrl).indexOf('data:image/png') !== 0) {
            finish({ ok: false, error: '生成 PNG 图片失败' });
            return;
          }
          // 整图按 4:3 画幅输出：拓扑内容作为主体居中，四周补当前主题的纯色背景（不画网格）
          var img = new Image();
          img.onerror = function () { finish({ ok: false, error: '生成 PNG 图片失败' }); };
          img.onload = function () {
            if (finished) return;
            try {
              var iw = img.naturalWidth || img.width;
              var ih = img.naturalHeight || img.height;
              if (!(iw > 0) || !(ih > 0)) { finish({ ok: false, error: '生成 PNG 图片失败' }); return; }
              // 画幅宽:高 = 4:3；宽为 4 的倍数，保证比例精确且能容纳拓扑内容
              var FW = Math.ceil(Math.max(iw, ih * 4 / 3) / 4) * 4;
              var FH = FW * 3 / 4;
              if (FH < ih) { FH = Math.ceil(ih / 3) * 3; FW = FH * 4 / 3; }
              var cv = document.createElement('canvas');
              cv.width = FW; cv.height = FH;
              var ctx = cv.getContext('2d');
              ctx.fillStyle = bgColor;
              ctx.fillRect(0, 0, FW, FH);
              ctx.drawImage(img, Math.round((FW - iw) / 2), Math.round((FH - ih) / 2), iw, ih);
              var outUrl = cv.toDataURL('image/png');
              if (!outUrl || outUrl.indexOf('data:image/png') !== 0) { finish({ ok: false, error: '生成 PNG 图片失败' }); return; }
              // 进入「另存为」对话框后不计超时：用户可能停留任意时间再选择目录
              if (timer) { clearTimeout(timer); timer = null; }
              Promise.resolve(api.exportImage({ dataUrl: outUrl })).then(function (res) {
                finish(res || { ok: false, error: '保存图片失败' });
              }).catch(function (err) {
                finish({ ok: false, error: (err && err.message) || String(err) });
              });
            } catch (e5) {
              finish({ ok: false, error: '生成图片失败：' + ((e5 && e5.message) || String(e5)) });
            }
          };
          img.src = dataUrl;
        }, 'image/png', { backgroundColor: bgColor, padding: margin });
      } catch (e4) {
        finish({ ok: false, error: '生成图片失败：' + ((e4 && e4.message) || String(e4)) });
      }
    }, 220);
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () { requestAnimationFrame(grab); });
  } else {
    grab();
  }
}

/* ============================================================
   G6 Graph 实例
   ============================================================ */
function createGraph(divId) {
  var container = document.getElementById(divId);
  if (!container) return null;
  var width = container.offsetWidth || 1200;
  var height = container.offsetHeight || 800;

  var grid = null;
  var minimap = new G6.Minimap({ size: [160, 120], className: 'g6-minimap' });

  var g = new G6.Graph({
    container: divId, width: width, height: height,
    fitView: true, fitViewPadding: 40, animate: true,
    modes: { default: [
      { type: 'drag-node', shouldBegin: function() { return true; }, shouldUpdate: function() { return true; } },
      'click-select',
      { type: 'brush-select', trigger: 'shift' },
      'drag-canvas',
      'zoom-canvas',
    ] },
    plugins: [minimap],
    defaultNode: {
      type: 'router', size: [56, 56],
      labelCfg: { style: { fill: _tpVar('--node-label', '#1f2328'), fontSize: 12, fontFamily: 'Segoe UI,PingFang SC,Microsoft YaHei,sans-serif' } },
      anchorPoints: [[0.5,0],[0.5,1],[0,0.5],[1,0.5]],
    },
    defaultEdge: { type: 'topo-edge' },
    nodeStateStyles: {
      selected:    { lineWidth: 3, stroke: '#3B82F6', shadowColor: '#93C5FD', shadowBlur: 8 },
      hover:       { lineWidth: 2.5, stroke: '#60A5FA' },
      connecting:  { lineWidth: 3, stroke: '#F59E0B', shadowColor: '#FDE68A', shadowBlur: 10 },
    },
    edgeStateStyles: {
      selected:   { stroke: '#3B82F6', lineWidth: 3 },
      highlight:  { stroke: '#F59E0B', lineWidth: 3 },
    },
  });

  // --- 网格背景与视口同步 ---
  setupTopoGrid(g);

  // --- 事件 ---
  g.on('node:click',      function(evt) { _onNodeClick(evt.item, evt); });
  g.on('node:dragend',    function(evt) {
    var item = evt.item;
    if (!item) return;
    var m = item.getModel();
    var sx = _snap(m.x), sy = _snap(m.y);
    if (sx !== m.x || sy !== m.y) {
      try { g.updateItem(item, { x: sx, y: sy }); } catch (e) {}
    }
  });
  g.on('node:dblclick',   function(evt) { evt.preventDefault(); if (_connecting && _connecting.nodeItem === evt.item) { _exitConnectingMode(); } else { _enterConnectingMode(evt.item); } });
  g.on('canvas:click',    function()     { _exitConnectingMode(); _clearAllSelection(); onNodeClick(null); });
  g.on('node:contextmenu',function(evt) { _showCtxMenu(evt); });
  g.on('canvas:contextmenu', function(evt) { evt.preventDefault(); _hideCtxMenu(); });
  g.on('edge:click',      function(evt) { _onEdgeClick(evt.item); });
  g.on('edge:dblclick',   function(evt) { evt.preventDefault(); if (evt.item) graph.removeItem(evt.item); });
  g.on('edge:contextmenu',function(evt) { evt.preventDefault(); if (evt.item) { graph.setItemState(evt.item, 'selected', true); if (confirm('删除此连线？')) graph.removeItem(evt.item); } });
  g.on('afteradditem',    function()     { afterChange(g); });
  g.on('afterremoveitem', function()     { afterChange(g); });
  g.on('afterupdateitem', function()     { afterChange(g); });

  window.addEventListener('resize', function() {
    if (!g || g.destroyed) return;
    var c = document.getElementById(divId);
    if (c) { g.changeSize(c.offsetWidth, c.offsetHeight); scheduleTopoGrid(); }
  });

  return g;
}

/* ============================================================
   节点点击 — 连线模式 vs 普通选择
   ============================================================ */
function _onNodeClick(nodeItem, evt) {
  if (!nodeItem) return;

  // 连线模式: 已有源节点, 点击目标节点 → 弹出端口选择
  if (_connecting && _connecting.nodeItem !== nodeItem) {
    var srcId = _connecting.nodeId, tgtId = nodeItem.getModel().id;
    var srcNode = _connecting.nodeItem;
    _showPortModal(srcNode, nodeItem);
    _exitConnectingMode();
    return;
  }

  // 普通选择
  if (graph) {
    graph.getNodes().forEach(function(n) { graph.setItemState(n, 'selected', false); });
    graph.setItemState(nodeItem, 'selected', true);
  }
  onNodeClick(nodeItem);
}

function _clearAllSelection() {
  if (!graph) return;
  graph.getNodes().forEach(function(n) { graph.setItemState(n, 'selected', false); });
  graph.getEdges().forEach(function(e) { graph.setItemState(e, 'selected', false); });
}

function _onEdgeClick(edgeItem) {
  if (!graph) return;
  graph.getEdges().forEach(function(e) { graph.setItemState(e, 'selected', false); });
  graph.setItemState(edgeItem, 'selected', true);
}

/* ============================================================
   右键菜单
   ============================================================ */
function _showCtxMenu(evt) {
  evt.preventDefault();
  var nodeItem = evt.item;
  if (!nodeItem) return;
  _ctxTarget = nodeItem;

  // 选中该节点
  if (graph) {
    graph.getNodes().forEach(function(n) { graph.setItemState(n, 'selected', false); });
    graph.setItemState(nodeItem, 'selected', true);
    onNodeClick(nodeItem);
  }

  var menu = document.getElementById('ctx-menu');
  if (!menu) return;

  // 动态显隐菜单项
  var m = nodeItem.getModel();
  var d = m.data || {};
  var isSw = (d.type === 'core_switch' || d.type === 'agg_switch' || d.type === 'acc_switch');
  var isCliFree = (d.type === 'pc' || d.type === 'server' || d.type === 'camera' || d.type === 'nvr' || d.type === 'dumb_switch' || d.vendor === 'endpoint' || d.vendor === 'unmanaged');
  var isL3 = isSw && (d.switchLayer || DefaultSwitchLayer[d.type]) === 'l3';

  // L3 交换机显示"配置 VLAN"
  var vlanItem = document.getElementById('ctx-vlan');
  if (vlanItem) vlanItem.style.display = isL3 ? '' : 'none';

  // 终端 / 非网管设备隐藏"生成命令"
  var genItem = document.getElementById('ctx-generate');
  if (genItem) genItem.style.display = isCliFree ? 'none' : '';

  menu.style.display = 'block';
  menu.style.left = evt.clientX + 'px';
  menu.style.top  = evt.clientY + 'px';

  // 确保菜单不超出窗口
  var rect = menu.getBoundingClientRect();
  if (rect.right  > window.innerWidth)  menu.style.left = (evt.clientX - rect.width) + 'px';
  if (rect.bottom > window.innerHeight) menu.style.top  = (evt.clientY - rect.height) + 'px';
}

function _hideCtxMenu() {
  var menu = document.getElementById('ctx-menu');
  if (menu) menu.style.display = 'none';
  _ctxTarget = null;
}

/** 右键菜单操作 */
function ctxMenuAction(action) {
  // 先存引用再关菜单 (hideCtxMenu 会清 _ctxTarget)
  var target = _ctxTarget;
  _hideCtxMenu();
  if (!graph) return;

  switch (action) {
    case 'delete':
      if (target) {
        _deleteSingleNode(target);
      } else {
        deleteSelectedNodes();
      }
      onNodeClick(null);
      break;
    case 'connect':
      if (target) _enterConnectingMode(target);
      break;
    case 'vlan':
      // 菜单项仅在 L3 交换机时显示, 直接打开 VLAN 模态框
      if (typeof openVlanModal === 'function') openVlanModal();
      break;
    case 'generate':
      if (target) generateForNode(target);
      break;
    case 'properties':
      if (typeof openPropsModal === 'function') openPropsModal();
      break;
  }
}

/** 删除单个节点及其连线 */
function _deleteSingleNode(nodeItem) {
  if (!graph || !nodeItem) return;
  var nodeId = nodeItem.getModel().id;
  // 先删连线
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (ed.source === nodeId || ed.target === nodeId) graph.removeItem(e);
  });
  graph.removeItem(nodeItem);
}

/** 删除所有选中节点及其连线 (批量框选后使用) */
function deleteSelectedNodes() {
  if (!graph) return;
  var selNodes = graph.findAllByState('node', 'selected');
  if (selNodes.length === 0) return;

  var removeIds = {};
  selNodes.forEach(function(n) { removeIds[n.getModel().id] = true; });

  // 先删除所有关联连线
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (removeIds[ed.source] || removeIds[ed.target]) graph.removeItem(e);
  });

  // 再删除节点
  selNodes.forEach(function(n) { graph.removeItem(n); });
}

/** 快捷生成命令 — 通过拓扑分析器获取增强配置后调用模板 */
function generateForNode(nodeItem) {
  if (!nodeItem) { alert('请先选中一台设备。'); return; }
  var m = nodeItem.getModel();
  var data = m.data || {};
  if (!data.vendor) { alert('请先在右侧面板中为该设备选择厂商。'); return; }
  // 终端/监控设备无需命令
  if (data.vendor === 'endpoint' || isEndpointDevice(data.type)) {
    var ta = document.getElementById('cmd-output');
    if (ta) { ta.value = '# [跳过] ' + (data.name || m.label || '终端设备') + ' — 终端/监控设备无需生成 CLI 命令。\n'; }
    return;
  }
  // 非网管设备（傻瓜交换机）无需命令
  if (data.vendor === 'unmanaged' || isUnmanagedDevice(data.type)) {
    var ta2 = document.getElementById('cmd-output');
    if (ta2) { ta2.value = '# [跳过] ' + (data.name || m.label || '傻瓜交换机') + ' — 非网管设备（傻瓜交换机）即插即用，无需生成 CLI 命令。\n'; }
    return;
  }

  var dClass = DeviceClassMap[data.type] || 'endpoint';

  // 使用拓扑分析器获取增强配置 (含 uplink/downlink/endpoint 分类)
  var analysis = analyzeTopology(graph);
  var devAnalysis = null;
  for (var i = 0; i < analysis.devices.length; i++) {
    if (analysis.devices[i].id === m.id) { devAnalysis = analysis.devices[i]; break; }
  }
  var cfg = devAnalysis ? buildEnhancedConfig(devAnalysis) : buildDeviceConfig(data, _getNodeConns(m.id));
  if (!cfg.name) cfg.name = m.label || '';

  // 强制注入 customVlans: localStorage (用 m.id) > 模型数据
  var nodeKey = m.id;
  var savedVlans = null;
  try { if (nodeKey) { var raw = localStorage.getItem('vlan_' + nodeKey); if (raw) savedVlans = JSON.parse(raw); } } catch(e) {}
  if (!savedVlans || savedVlans.length === 0) savedVlans = data.customVlans;
  if (!savedVlans || savedVlans.length === 0) savedVlans = window.__savedCustomVlans;
  if (savedVlans && savedVlans.length > 0) cfg.customVlans = savedVlans;
  if (data.switchLayer) cfg.switchLayer = data.switchLayer;

  // 生成前校验 customVlans
  var cv = cfg.customVlans || [];
  for (var j = 0; j < cv.length; j++) {
    var entry = cv[j];
    var vid = parseInt(entry.id, 10);
    if (isNaN(vid) || vid < 1 || vid > 4094) { alert('VLAN ID 不合法: ' + entry.id + ' (须 1-4094), 请重新编辑 VLAN 配置。'); return; }
    if (entry.ip && typeof _isValidUnicastIP === 'function' && !_isValidUnicastIP(entry.ip)) { alert('IP 地址不合法: ' + entry.ip + ' (VLAN ' + entry.id + '), 单播 A/B/C 类 1.0.0.0~223.255.255.255。'); return; }
  }

  var header = '! ===== ' + (cfg.name || m.id) + ' =====\n' +
    '! 类型: ' + (DeviceTypeDefs[cfg.type] ? DeviceTypeDefs[cfg.type].label : cfg.type) +
    ' | 厂商: ' + cfg.vendor +
    ' | IP: ' + (cfg.ip || '未填') +
    ' | VLAN: ' + (cfg.vlan || '未填') + '\n';
  if (cfg.uplinks && cfg.uplinks.length > 0)
    header += '! 上行 Trunk: ' + cfg.uplinks.length + ' 条\n';
  if (cfg.downlinks && cfg.downlinks.length > 0)
    header += '! 下行 Trunk: ' + cfg.downlinks.length + ' 条\n';
  if (cfg.endpoints && cfg.endpoints.length > 0)
    header += '! 接入终端: ' + cfg.endpoints.length + ' 台\n';
  header += '\n';

  var result = header + CmdTpl.generate(cfg.vendor, dClass, cfg);
  if (typeof showTerminalModal === 'function') { showTerminalModal(result); }
  else { var ta = document.getElementById('cmd-output'); if (ta) { ta.value = result; } }
}

/** 获取指定节点的连线信息 */
function _getNodeConns(nodeId) {
  if (!graph) return [];
  var result = [];
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (ed.source === nodeId || ed.target === nodeId) {
      var otherId = ed.source === nodeId ? ed.target : ed.source;
      var otherNode = graph.findById(otherId);
      var otherModel = otherNode ? otherNode.getModel() : {};
      var otherData = otherModel.data || {};
      result.push({
        localPort: ed.source === nodeId ? (ed.data ? ed.data.fromPort : null) : (ed.data ? ed.data.toPort : null),
        peerName:  otherModel.label || otherData.name || '?',
        peerType:  otherData.type || otherModel.type || '?',
        peerPort:  ed.source === nodeId ? (ed.data ? ed.data.toPort : null) : (ed.data ? ed.data.fromPort : null),
        peerVlan:  otherData.vlan || '',
      });
    }
  });
  return result;
}

/* ============================================================
   连线模式
   ============================================================ */
function _enterConnectingMode(nodeItem) {
  if (!graph) return;
  _connecting = { nodeId: nodeItem.getModel().id, nodeItem: nodeItem };
  graph.setItemState(nodeItem, 'connecting', true);
  // 更新状态栏提示
  var el = document.getElementById('stat-hint');
  if (el) el.textContent = '连线模式: 已选源设备 [' + (nodeItem.getModel().label || '?') + ']，请点击目标设备';
}

function _exitConnectingMode() {
  if (_connecting && graph) {
    graph.setItemState(_connecting.nodeItem, 'connecting', false);
  }
  _connecting = null;
  var el = document.getElementById('stat-hint');
  if (el) el.textContent = '';
}

/** 工具栏 "连线模式" 按钮 — 先选中设备再点击 */
function toggleConnectMode() {
  if (_connecting) { _exitConnectingMode(); return; }
  if (!graph) return;
  var sel = graph.findAllByState('node', 'selected');
  if (sel.length === 0) { alert('请先在画布中选中一台设备作为连线起点。'); return; }
  _enterConnectingMode(sel[0]);
}

/* ============================================================
   端口选择弹窗
   ============================================================ */
function _showPortModal(srcItem, tgtItem) {
  var srcModel = srcItem.getModel();
  var tgtModel = tgtItem.getModel();
  var srcType = (srcModel.data && srcModel.data.type) || srcModel.type;
  var tgtType = (tgtModel.data && tgtModel.data.type) || tgtModel.type;
  var srcPorts = getPortOptions(srcType);
  var tgtPorts = getPortOptions(tgtType);

  // 先存临时引用, 再渲染 (渲染时需要判断端口占用)
  window.__pmSrc = srcItem;
  window.__pmTgt = tgtItem;

  document.getElementById('pm-src-name').textContent = srcModel.label || srcModel.id;
  document.getElementById('pm-tgt-name').textContent = tgtModel.label || tgtModel.id;
  _renderPortList('pm-src-ports', srcPorts, 'pm-src', srcModel.id);
  _renderPortList('pm-tgt-ports', tgtPorts, 'pm-tgt', tgtModel.id);

  document.getElementById('port-modal').style.display = 'flex';
}

function _renderPortList(containerId, ports, groupName, nodeId) {
  var el = document.getElementById(containerId);
  if (!el) return;
  var html = '';
  var curCat = '';
  ports.forEach(function(p) {
    if (p.category !== curCat) {
      curCat = p.category;
      html += '<div class="port-cat-label">' + (p.category === 'optical' ? 'SFP 光口' : 'RJ45 电口') + '</div>';
    }
    var used = _isPortUsed(nodeId, p.port);
    var usedClass = used ? ' port-used' : '';
    var disabled = used ? ' disabled' : '';
    html += '<label class="port-option' + usedClass + '">' +
      '<input type="radio" name="' + groupName + '" value="' + p.port + '"' + disabled + '> ' +
      p.label + (used ? ' (已占用)' : '') +
      '</label>';
  });
  el.innerHTML = html;
}

/** 检查某个端口是否已被该节点的其他连线占用 */
function _isPortUsed(nodeId, port) {
  if (!graph || !nodeId) return false;
  var used = false;
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (ed.source === nodeId && ed.data && ed.data.fromPort === port) used = true;
    if (ed.target === nodeId && ed.data && ed.data.toPort   === port) used = true;
  });
  return used;
}

/** 端口弹窗确认 */
function portModalConfirm() {
  var srcPortEl = document.querySelector('input[name="pm-src"]:checked');
  var tgtPortEl = document.querySelector('input[name="pm-tgt"]:checked');
  if (!srcPortEl || !tgtPortEl) { alert('请分别为两台设备各选择一个接口。'); return; }

  var srcPort = parseInt(srcPortEl.value, 10);
  var tgtPort = parseInt(tgtPortEl.value, 10);
  var srcItem = window.__pmSrc;
  var tgtItem = window.__pmTgt;
  if (!srcItem || !tgtItem || !graph) return;

  var srcModel = srcItem.getModel();
  var tgtModel = tgtItem.getModel();
  var lt = _currentLinkType || 'copper';

  var label = _portLabel(srcModel, srcPort) + ' → ' + _portLabel(tgtModel, tgtPort);

  graph.addItem('edge', {
    source: srcModel.id,
    target: tgtModel.id,
    label: label,
    data: { fromPort: srcPort, toPort: tgtPort, linkType: lt },
  });

  // 更新已占用的端口状态
  _updateAllEdgePortLabels();

  document.getElementById('port-modal').style.display = 'none';
  window.__pmSrc = null;
  window.__pmTgt = null;
}

function portModalCancel() {
  document.getElementById('port-modal').style.display = 'none';
  window.__pmSrc = null;
  window.__pmTgt = null;
}

function _portLabel(model, port) {
  if (port != null && /[A-Za-z]/.test(String(port))) return String(port); // 导入的命名端口（如 Gi0/0/1）直接显示
  var t = (model.data && model.data.type) || model.type;
  var pf = (t && PortPrefix[t]) ? PortPrefix[t] : '';
  return pf ? pf + '/' + port : 'Port' + port;
}

/** 全量同步所有 edge 的 port 标签 */
function _updateAllEdgePortLabels() {
  if (!graph) return;
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    var srcModel = graph.findById(ed.source);
    var tgtModel = graph.findById(ed.target);
    var label = '';
    if (ed.data && ed.data.fromPort && srcModel) {
      label = _portLabel(srcModel.getModel(), ed.data.fromPort) + ' → ' + _portLabel(tgtModel ? tgtModel.getModel() : {}, ed.data.toPort);
    }
    if (label && label !== ed.label) {
      graph.updateItem(e, { label: label });
    }
  });
}

/* ============================================================
   修改连线类型 (网线 ↔ 光纤) — 更新当前 edge 样式
   ============================================================ */
function setCurrentLinkType(typeSlug) {
  _currentLinkType = typeSlug;
  // 更新已存在 edge 的样式 (通过重新设置 data.linkType)
  if (!graph) return;
  graph.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (ed.data && ed.data.linkType !== typeSlug) {
      graph.updateItem(e, { data: Object.assign({}, ed.data, { linkType: typeSlug }) });
    }
  });
  // 更新按钮状态
  document.querySelectorAll('.link-type-btn').forEach(function(b) {
    b.classList.toggle('active', b.getAttribute('data-link-type') === typeSlug);
  });
}

/* ============================================================
   选中回调桥接
   ============================================================ */
function onNodeClick(nodeItem) {
  if (typeof onDiagramSelectionChanged === 'function') {
    var data = nodeItem ? mergeNodeData(nodeItem) : null;
    _onG6Selection(data, nodeItem);
  }
}

function mergeNodeData(nodeItem) {
  var m = nodeItem.getModel();
  var d = m.data || {};
  // name 取存储值, 不回退到显示标签 (m.label 含 [厂商] VLAN:x 装饰)
  return Object.assign({}, d, { id: m.id, type: m.type || d.type, name: d.name || m.label || '' });
}

function updateNodeFromPanel(prop, value) {
  if (!graph) return;
  var sel = graph.findAllByState('node', 'selected');
  if (sel.length === 0) return;
  var node = sel[0];
  var m = node.getModel();
  // 创建新对象确保 G6 识别变更 (避免同引用比较)
  var d = {};
  var oldData = m.data || {};
  Object.keys(oldData).forEach(function(k) { d[k] = oldData[k]; });
  d[prop] = value;

  // 名称/厂商/VLAN 变化时重建显示标签
  if (prop === 'name' || prop === 'vendor' || prop === 'vlan') {
    var displayLabel = buildNodeDisplayLabel(d);
    graph.updateItem(node, { label: displayLabel, data: d });
  } else {
    graph.updateItem(node, { data: d });
  }

  // 名称变更后刷新右侧面板
  if (prop === 'name' && typeof onDiagramSelectionChanged === 'function') {
    onDiagramSelectionChanged();
  }
}

/* ============================================================
   事务后回调
   ============================================================ */
function afterChange(g) {
  if (!g || g.destroyed) return;
  updateStatusBarG6(g);
  if (!_suppressUndo) pushUndo(g);
  if (typeof updateConnectionList === 'function') updateConnectionList();
}

/* ============================================================
   撤销栈
   ============================================================ */
function pushUndo(g) {
  var snap = { nodes: [], edges: [] };
  g.getNodes().forEach(function(n) { snap.nodes.push(Object.assign({}, n.getModel())); });
  g.getEdges().forEach(function(e) { snap.edges.push(Object.assign({}, e.getModel())); });
  undoStack.push(snap);
  if (undoStack.length > MAX_UNDO) undoStack.shift();
}
function undo(g) {
  if (undoStack.length <= 1) return;
  undoStack.pop();
  var prev = undoStack[undoStack.length - 1];
  if (!prev) return;
  g.changeData({ nodes: prev.nodes, edges: prev.edges });
  updateStatusBarG6(g);
}

/* ============================================================
   状态栏
   ============================================================ */
function updateStatusBarG6(g) {
  var nodes = g ? g.getNodes().length : 0;
  var edges = g ? g.getEdges().length : 0;
  var nEl = document.getElementById('stat-nodes');
  var lEl = document.getElementById('stat-links');
  if (nEl) nEl.textContent = '节点: ' + nodes;
  if (lEl) lEl.textContent = '连线: ' + edges;
}

/* ============================================================
   面板拖拽 (HTML5 Drag → G6)
   ============================================================ */
function initPaletteDrag() {
  document.querySelectorAll('.palette-item').forEach(function(el) {
    el.addEventListener('dragstart', function(e) {
      e.dataTransfer.setData('text/plain', el.getAttribute('data-device-type'));
      e.dataTransfer.effectAllowed = 'copy';
    });
  });

  var container = document.getElementById('diagram-container');
  if (!container) return;
  container.addEventListener('dragover', function(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  container.addEventListener('drop', function(e) {
    e.preventDefault();
    var devType = e.dataTransfer.getData('text/plain');
    if (!devType || !graph) return;
    var rect = container.getBoundingClientRect();
    var point = graph.getPointByCanvas(e.clientX - rect.left, e.clientY - rect.top);
    var id = nextId();
    var nd = createNodeData(devType, id);
    var label = buildNodeDisplayLabel(nd);
    graph.addItem('node', { id: id, type: devType, x: _snap(point.x), y: _snap(point.y), label: label, data: nd });
  });
}

/* ============================================================
   获取选中节点连线
   ============================================================ */
function getNodeConnectionsG6(g) {
  if (!g) return [];
  var sel = g.findAllByState('node', 'selected');
  if (sel.length === 0) return [];
  var nodeId = sel[0].getModel().id, result = [];
  g.getEdges().forEach(function(e) {
    var ed = e.getModel();
    if (ed.source === nodeId || ed.target === nodeId) {
      var otherId = ed.source === nodeId ? ed.target : ed.source;
      var otherNode = g.findById(otherId);
      var otherData = otherNode ? (otherNode.getModel().data || {}) : {};
      result.push({
        fromPort: ed.data ? ed.data.fromPort : null, toPort: ed.data ? ed.data.toPort : null,
        localPort: ed.source === nodeId ? (ed.data ? ed.data.fromPort : null) : (ed.data ? ed.data.toPort : null),
        peerName: otherNode ? (otherNode.getModel().label || '?') : '?',
        peerType: otherNode ? (otherData.type || '?') : '?',
        peerKey: otherId,
        peerVlan: otherData.vlan || '',
      });
    }
  });
  return result;
}
function getNodeConnections(g) { return getNodeConnectionsG6(g); }

function highlightConnectionsG6(g) {
  if (!g) return;
  var sel = g.findAllByState('node', 'selected');
  g.getEdges().forEach(function(e) { g.setItemState(e, 'highlight', false); });
  if (sel.length === 0) return;
  var nodeId = sel[0].getModel().id;
  g.getEdges().forEach(function(e) {
    if (e.getModel().source === nodeId || e.getModel().target === nodeId) g.setItemState(e, 'highlight', true);
  });
  setTimeout(function() { g.getEdges().forEach(function(e) { g.setItemState(e, 'highlight', false); }); }, 3000);
}
function highlightConnections(g) { highlightConnectionsG6(g); }

/* ============================================================
   模式切换
   ============================================================ */
function setGraphMode(g, mode) {
  if (!g) return;
  g.setMode(mode === 'readonly' ? 'readonly' : 'default');
}

/* ============================================================
   公开 API
   ============================================================ */
function getSelectedNode(g) {
  if (!g) return null;
  var sel = g.findAllByState('node', 'selected');
  return sel.length ? mergeNodeData(sel[0]) : null;
}
function updateSelectedNode(g, prop, value) { updateNodeFromPanel(prop, value); }

function clearDiagram(g) {
  if (!g) return;
  g.clear();
  resetIdCounter();
  undoStack = [];
  updateStatusBarG6(g);
}
function exportDiagram(g) {
  if (!g) return '{}';
  var out = {
    schemaVersion: 2,
    nodes: g.getNodes().map(function(n){return n.getModel();}),
    edges: g.getEdges().map(function(e){return e.getModel();})
  };
  try {
    if (typeof TopoModel !== 'undefined' && typeof SmartConfig !== 'undefined') {
      out.model = TopoModel.toModelV2(SmartConfig.fromGraph(g));
    }
  } catch (e) {}
  return JSON.stringify(out, null, 2);
}

/** 把规范化拓扑（devices / edges）渲染到画布：网格分层布局 + 字段回填 */
function applyTopologyToGraph(g, rawTopology) {
  if (!g) return null;
  var t = (typeof SmartConfig !== 'undefined' && SmartConfig.normalize) ? SmartConfig.normalize(rawTopology) : rawTopology;
  var devices = (t && t.devices) || [];
  var edgesIn = (t && (t.edges || t.links)) || [];
  var idMap = {}, nodes = [], layNodes = [];
  devices.forEach(function(d, i) {
    var id = String(d.id || ('n' + (i + 1)));
    while (idMap[id] && idMap[id] !== id) id = id + '_';
    idMap[d.id] = id; idMap[d.name] = id;
    layNodes.push({ id: id, type: d.type });
    var data = {
      key: id, category: d.type, type: d.type, name: d.name,
      vendor: d.vendor || ((typeof isUnmanagedDevice === 'function' && isUnmanagedDevice(d.type)) ? 'unmanaged' : ((typeof isEndpointDevice === 'function' && isEndpointDevice(d.type)) ? 'endpoint' : '')),
      ip: d.ip || '', gateway: d.gateway || '', mask: d.mask || '255.255.255.0',
      vlan: d.vlan || '', ports: d.ports || 0,
      switchLayer: d.switchLayer || '',
      customVlans: (d.customVlans || []).map(function(v) { return { id: String(v.id || ''), name: v.name || '', desc: v.desc || '', ip: v.ip || '', mask: v.mask || '' }; }),
      loopback: d.loopback || '', snmpCommunity: d.snmpCommunity || '',
      adminUser: d.adminUser || '', adminPassword: d.adminPassword || '',
      ntpServer: d.ntpServer || '', logHost: d.logHost || '', routerId: d.routerId || '',
      dhcpRelayServer: d.dhcpRelayServer || '', features: d.features || {}
    };
    if (typeof FeatureList !== 'undefined') {
      FeatureList.forEach(function(f) { data['feature_' + f.slug] = !!(d.features && d.features[f.slug]); });
    }
    nodes.push({ id: id, type: d.type, x: 0, y: 0, label: buildNodeDisplayLabel(data), data: data });
  });
  var edges = [];
  edgesIn.forEach(function(e, i) {
    var s = idMap[e.source] || e.source, tg = idMap[e.target] || e.target;
    if (!s || !tg) return;
    var dd = e.data || e;
    var lp = dd.fromPort != null ? dd.fromPort : dd.sourcePort;
    var rp = dd.toPort != null ? dd.toPort : dd.targetPort;
    edges.push({
      id: 'e' + (i + 1), source: s, target: tg,
      data: { fromPort: lp != null && lp !== '' ? lp : '', toPort: rp != null && rp !== '' ? rp : '', linkType: dd.linkType || dd.type || 'copper' }
    });
  });
  // 网格分层布局：设备按 路由器→防火墙→核心→汇聚→接入→傻瓜交换机→终端 分行，坐标全部落在 24px 网格上
  if (typeof TopoLayout !== 'undefined') {
    var layEdges = edges.map(function(e) { return { source: e.source, target: e.target }; });
    var layout = TopoLayout.computeLayeredLayout(layNodes, layEdges);
    nodes.forEach(function(n) {
      var p = layout.positions[n.id];
      if (p) { n.x = p.x; n.y = p.y; }
    });
  }
  g.changeData({ nodes: nodes, edges: edges });
  try { if (typeof setMaxId === 'function') setMaxId(nodes); } catch (e) {}
  try { g.fitView(40); } catch (e2) {}
  try { if (typeof updateStatusBarG6 === 'function') updateStatusBarG6(g); } catch (e3) {}
  undoStack = [];
  try { if (typeof pushUndo === 'function') pushUndo(g); } catch (e4) {}
  scheduleTopoGrid();
  return { nodes: nodes.length, edges: edges.length };
}

function importDiagram(g, json) {
  if (!g) return;
  try {
    var data = JSON.parse(json);
    if (data.nodeDataArray) { data.nodes = data.nodeDataArray; data.edges = data.linkDataArray || []; }
    // 模型 v2 / 拓扑 v1 / YAML·CSV 文本（当没有 G6 nodes 时走转换器）
    if (!data.nodes && (data.schemaVersion === 2 || data.devices || data.interfaces)) {
      var topo = null;
      if (typeof TopoModel !== 'undefined' && TopoModel.isV2 && TopoModel.isV2(data)) topo = TopoModel.fromModelV2(data);
      else if (typeof TopoConvert !== 'undefined' && data.devices) topo = data;
      if (topo) { applyTopologyToGraph(g, topo); return; }
    }
    g.changeData({ nodes: data.nodes || [], edges: data.edges || [] });
    if (data.nodes) setMaxId(data.nodes);
    updateStatusBarG6(g);
    undoStack = [];
    try { g.fitView(40); } catch (e5) {}
  } catch (err) { alert('导入失败：JSON 格式不正确。\n' + err.message); }
}
function loadPreset(g, presetKey) {
  if (!g) return;
  var preset = PresetTopologies[presetKey];
  if (!preset) return;
  g.clear(); resetIdCounter();
  var nd = [];
  preset.nodes.forEach(function(n) {
    var id = nextId(), def = DeviceTypeDefs[n.type] || DeviceTypeDefs['pc'];
    var nodeData = { type: n.type, name: n.name || def.label, vendor: isUnmanagedDevice(n.type) ? 'unmanaged' : (isEndpointDevice(n.type) ? 'endpoint' : ''), ip:'', gateway:'', mask:'255.255.255.0', vlan:'', ports: def.defaultPorts };
    if (DefaultSwitchLayer[n.type]) nodeData.switchLayer = DefaultSwitchLayer[n.type];
    nd.push({ id: id, type: n.type, x: _snap(n.x), y: _snap(n.y), label: buildNodeDisplayLabel(nodeData), data: nodeData });
  });
  var ed = [];
  preset.links.forEach(function(l) { ed.push({ source: nd[l.from].id, target: nd[l.to].id, data: { linkType: 'copper' } }); });
  g.data({ nodes: nd, edges: ed }); g.render(); g.fitView(40);
  updateStatusBarG6(g); undoStack = [];
}

var _onG6Selection = function(data, nodeItem) { if (typeof onDiagramSelectionChanged === 'function') onDiagramSelectionChanged(); };

function initG6(divId) {
  graph = createGraph(divId);
  if (!graph) return null;
  initPaletteDrag();
  graph.data({ nodes: [], edges: [] }); graph.render(); graph.fitView(40);
  // 右键菜单项绑定
  document.querySelectorAll('#ctx-menu .ctx-item').forEach(function(el) {
    el.addEventListener('click', function() { ctxMenuAction(el.getAttribute('data-action')); });
  });
  // 点击空白关闭菜单
  document.addEventListener('click', function(e) { if (!e.target.closest('#ctx-menu')) _hideCtxMenu(); });
  // 端口弹窗按钮
  var pmConfirm = document.getElementById('pm-confirm'), pmCancel = document.getElementById('pm-cancel');
  if (pmConfirm) pmConfirm.addEventListener('click', portModalConfirm);
  if (pmCancel)  pmCancel.addEventListener('click',  portModalCancel);
  // 连线类型按钮
  document.querySelectorAll('.link-type-btn').forEach(function(b) {
    b.addEventListener('click', function() { setCurrentLinkType(b.getAttribute('data-link-type')); });
  });
  // 画布自适应：窗口缩放时同步 G6 画布尺寸
  if (typeof window !== 'undefined' && !window.__topoResizeBound) {
    window.__topoResizeBound = true;
    var _resizeTimer = null;
    window.addEventListener('resize', function() {
      if (_resizeTimer) clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(function() {
        if (!graph || graph.destroyed) return;
        var c = document.getElementById(divId);
        if (!c) return;
        var w = c.clientWidth, h = c.clientHeight;
        if (w > 0 && h > 0) { try { graph.changeSize(w, h); } catch (e) {} scheduleTopoGrid(); }
      }, 80);
    });
  }
  return graph;
}


