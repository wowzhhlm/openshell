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
    computeLayeredLayout: computeLayeredLayout
  };
});
