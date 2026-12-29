/* ============================================================
   layout.js — 网格常量、吸附对齐与分层自动布局（openshell 自研）
   ------------------------------------------------------------
   · 画布网格 GRID = 24（世界坐标单位）
   · 节点移动 / 拖入 / 导入 / 自动对齐 均吸附到 GRID 整数倍
   · 分层布局：按设备角色分层，行距 ROW_GAP、列距 COL_GAP，
     同行节点按上一层邻居重心排序后居中排开（全部落在网格上）
   · 纯函数，可在浏览器 <script> 引用，也可在 Node 中 require 单测
   ============================================================ */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TopoLayout = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GRID = 24;
  var COL_GAP = 144;      // 6 格
  var ROW_GAP = 120;      // 5 格
  var CENTER_X = 600;     // 25 格

  // 设备类型 → 层级下标（0 最靠出口，越大越靠下）
  var LEVEL_INDEX = {
    router: 0,
    firewall: 1,
    core_switch: 2,
    agg_switch: 3,
    acc_switch: 4,
    switch: 4,
    dumb_switch: 5,
    pc: 6,
    server: 6,
    camera: 6,
    nvr: 6,
    endpoint: 6
  };
  var LEVEL_COUNT = 7;
  var TOP_Y = 72;         // 首行 y，3 格

  function layerOf(type) {
    var i = LEVEL_INDEX[String(type || '')];
    return i != null ? i : 6;
  }

  function layerY(index) {
    return TOP_Y + Math.max(0, Math.min(LEVEL_COUNT - 1, Number(index) || 0)) * ROW_GAP;
  }

  /** 吸附到网格（四舍五入，返回整数倍） */
  function snap(v) {
    var n = Number(v);
    if (!isFinite(n)) return 0;
    var r = Math.round(n / GRID) * GRID;
    return r === 0 ? 0 : r;   // 规避 -0
  }

  /**
   * 分层自动布局
   * @param {Array} nodes  [{ id, type }]
   * @param {Array} edges  [{ source, target }]
   * @param {object} [opts] { centerX }
   * @returns {{ positions: Object, layers: Array, grid: number }}
   *          positions[id] = { x, y }，x/y 均为 GRID 整数倍
   */
  function computeLayeredLayout(nodes, edges, opts) {
    var o = opts || {};
    var centerX = (o.centerX != null && isFinite(Number(o.centerX))) ? Number(o.centerX) : CENTER_X;
    var list = (nodes || []).filter(function (n) { return n && n.id != null; }).map(function (n, i) {
      return { id: String(n.id), type: String(n.type || 'pc'), order: i, layer: layerOf(n.type) };
    });
    var byId = {};
    list.forEach(function (n) { byId[n.id] = n; });

    // 邻居表（无向）
    var adj = {};
    list.forEach(function (n) { adj[n.id] = []; });
    (edges || []).forEach(function (e) {
      var a = e && byId[String(e.source)], b = e && byId[String(e.target)];
      if (!a || !b || a.id === b.id) return;
      adj[a.id].push(b.id);
      adj[b.id].push(a.id);
    });

    // 分组
    var layers = [];
    for (var li = 0; li < LEVEL_COUNT; li++) layers.push([]);
    list.forEach(function (n) { layers[n.layer].push(n); });

    // 已确定位置的节点记录（用于下一层重心）
    var placedIndex = {};   // id → 在该层的序号（按 x 从左到右 0..k-1）
    var positions = {};

    for (var lv = 0; lv < LEVEL_COUNT; lv++) {
      var row = layers[lv];
      if (!row.length) continue;
      // 重心：已放置邻居的序号均值；无邻居的排在后面（保持原始顺序）
      row.forEach(function (n) {
        var sum = 0, cnt = 0;
        (adj[n.id] || []).forEach(function (pid) {
          var p = byId[pid];
          if (p && p.layer < lv && placedIndex[pid] != null) { sum += placedIndex[pid]; cnt++; }
        });
        n._bary = cnt ? sum / cnt : null;
      });
      row.sort(function (a, b) {
        if (a._bary != null && b._bary != null && a._bary !== b._bary) return a._bary - b._bary;
        if ((a._bary != null) !== (b._bary != null)) return a._bary != null ? -1 : 1;
        return a.order - b.order;
      });
      var n = row.length;
      for (var i = 0; i < n; i++) {
        var item = row[i];
        var x = snap(centerX + (i - (n - 1) / 2) * COL_GAP);
        var y = layerY(lv);
        positions[item.id] = { x: x, y: y };
        placedIndex[item.id] = i;
      }
    }

    return {
      positions: positions,
      layers: layers.map(function (r) { return r.map(function (n) { return n.id; }); }),
      grid: GRID
    };
  }

  /**
   * 连线正交路由（横平竖直，端点落在设备图标的中线）
   * @param {{x:number,y:number,w:number,h:number}} a 起点设备中心与图标尺寸
   * @param {{x:number,y:number,w:number,h:number}} b 终点设备中心与图标尺寸
   * @returns {{ points: Array<[number,number]>, start: string, end: string }}
   *          start/end 表示接入图标的一侧：top / bottom / left / right
   */
  function orthoRoute(a, b) {
    var A = { x: Number(a.x) || 0, y: Number(a.y) || 0, w: Number(a.w) || 80, h: Number(a.h) || 48 };
    var B = { x: Number(b.x) || 0, y: Number(b.y) || 0, w: Number(b.w) || 80, h: Number(b.h) || 48 };
    var EPS = 0.5;
    var pts, side;

    // 1) 中心线对齐且上下不重叠：直上直下
    if (Math.abs(A.x - B.x) <= EPS) {
      if (B.y - A.y >= (A.h + B.h) / 2) {
        pts = [[A.x, A.y + A.h / 2], [B.x, B.y - B.h / 2]];
        return { points: normalizePath(pts), start: 'bottom', end: 'top' };
      }
      if (A.y - B.y >= (A.h + B.h) / 2) {
        pts = [[A.x, A.y - A.h / 2], [B.x, B.y + B.h / 2]];
        return { points: normalizePath(pts), start: 'top', end: 'bottom' };
      }
      // 垂直方向重叠：交给下方同心/重叠绕行分支处理
    }

    // 2) 上下分层：从上方设备底边中点 → 竖直 → 水平 → 竖直 → 下方设备顶边中点
    if (B.y - A.y >= (A.h + B.h) / 2) {
      var sy = A.y + A.h / 2, ey = B.y - B.h / 2;
      var midY = Math.round((sy + ey) / 2);
      pts = [[A.x, sy], [A.x, midY], [B.x, midY], [B.x, ey]];
      return { points: normalizePath(pts), start: 'bottom', end: 'top' };
    }
    if (A.y - B.y >= (A.h + B.h) / 2) {
      var sy2 = A.y - A.h / 2, ey2 = B.y + B.h / 2;
      var midY2 = Math.round((sy2 + ey2) / 2);
      pts = [[A.x, sy2], [A.x, midY2], [B.x, midY2], [B.x, ey2]];
      return { points: normalizePath(pts), start: 'top', end: 'bottom' };
    }

    // 3) 同一层 / 垂直方向有重叠：从侧边中点走水平—竖直—水平
    if (B.x > A.x + EPS) {
      var sx = A.x + A.w / 2, ex = B.x - B.w / 2;
      if (ex >= sx) {
        var midX = Math.round((sx + ex) / 2);
        pts = [[sx, A.y], [midX, A.y], [midX, B.y], [ex, B.y]];
        return { points: normalizePath(pts), start: 'right', end: 'left' };
      }
      // 水平方向重叠：从右侧绕出，仍从 B 的右边线中点进入
      var outR = Math.max(A.x + A.w / 2, B.x + B.w / 2) + 24;
      pts = [[A.x + A.w / 2, A.y], [outR, A.y], [outR, B.y], [B.x + B.w / 2, B.y]];
      return { points: normalizePath(pts), start: 'right', end: 'right' };
    }
    if (B.x < A.x - EPS) {
      var sxL = A.x - A.w / 2, exL = B.x + B.w / 2;
      if (exL <= sxL) {
        var midXL = Math.round((sxL + exL) / 2);
        pts = [[sxL, A.y], [midXL, A.y], [midXL, B.y], [exL, B.y]];
        return { points: normalizePath(pts), start: 'left', end: 'right' };
      }
      // 水平方向重叠：从左侧绕出，仍从 B 的左边线中点进入
      var outL = Math.min(A.x - A.w / 2, B.x - B.w / 2) - 24;
      pts = [[A.x - A.w / 2, A.y], [outL, A.y], [outL, B.y], [B.x - B.w / 2, B.y]];
      return { points: normalizePath(pts), start: 'left', end: 'left' };
    }

    // 4) 完全同心 / 垂直重叠：从右侧绕上方回到目标顶边中点
    var loopR = A.x + Math.max(A.w, B.w) / 2 + 24;
    var topY = Math.min(A.y - A.h / 2, B.y - B.h / 2) - 24;
    pts = [[A.x + A.w / 2, A.y], [loopR, A.y], [loopR, topY], [B.x, topY], [B.x, B.y - B.h / 2]];
    return { points: normalizePath(pts), start: 'right', end: 'top' };
  }

  /** 去掉连续重复点与同一方向上的冗余中间点 */
  function normalizePath(points) {
    var out = [];
    (points || []).forEach(function (p) {
      var last = out[out.length - 1];
      if (last && Math.abs(last[0] - p[0]) < 0.001 && Math.abs(last[1] - p[1]) < 0.001) return;
      out.push([p[0], p[1]]);
    });
    for (var i = out.length - 2; i >= 1; i--) {
      var a = out[i - 1], b = out[i], c = out[i + 1];
      var colX = Math.abs(a[0] - b[0]) < 0.001 && Math.abs(b[0] - c[0]) < 0.001;
      var colY = Math.abs(a[1] - b[1]) < 0.001 && Math.abs(b[1] - c[1]) < 0.001;
      if (colX || colY) out.splice(i, 1);
    }
    return out.length ? out : [[0, 0], [0, 0]];
  }

  /** 折线弧长中点（用于连线端口标签定位） */
  function polylineMidpoint(points) {
    var pts = points || [];
    if (!pts.length) return { x: 0, y: 0 };
    if (pts.length === 1) return { x: pts[0][0], y: pts[0][1] };
    var total = 0, segs = [];
    for (var i = 1; i < pts.length; i++) {
      var dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
      var len = Math.sqrt(dx * dx + dy * dy);
      segs.push({ i: i, len: len });
      total += len;
    }
    if (total <= 0.001) return { x: pts[0][0], y: pts[0][1] };
    var target = total / 2, acc = 0;
    for (var k = 0; k < segs.length; k++) {
      var s = segs[k];
      if (acc + s.len >= target) {
        var t = s.len > 0.001 ? (target - acc) / s.len : 0;
        var a = pts[s.i - 1], b = pts[s.i];
        return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t };
      }
      acc += s.len;
    }
    return { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] };
  }

  return {
    GRID: GRID,
    COL_GAP: COL_GAP,
    ROW_GAP: ROW_GAP,
    CENTER_X: CENTER_X,
    LEVEL_COUNT: LEVEL_COUNT,
    LEVEL_INDEX: LEVEL_INDEX,
    layerOf: layerOf,
    layerY: layerY,
    snap: snap,
    computeLayeredLayout: computeLayeredLayout,
    orthoRoute: orthoRoute,
    polylineMidpoint: polylineMidpoint
  };
});
