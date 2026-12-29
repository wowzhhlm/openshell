/* ============================================================
   theme.js — 拓扑窗口主题（纸白 / 石墨）
   ------------------------------------------------------------
   · 与主程序 2.7+ 主题同步：preload 推送 onTheme / getAppInfo
   · 也支持在本窗口独立切换（btn-theme），选择存入 localStorage
   · 切换时同步重绘 G6 画布上的文字颜色，并更新标题版本号
   ============================================================ */
(function () {
  'use strict';

  var KEY = 'openshell.topo.theme';
  var current = 'light';
  var listeners = [];
  var appVersion = '2.13.0';

  function normalize(t) { return String(t || '').toLowerCase() === 'dark' ? 'dark' : 'light'; }
  function readSaved() {
    try { return normalize(localStorage.getItem(KEY) || 'light'); } catch (e) { return 'light'; }
  }
  function save(t) {
    try { localStorage.setItem(KEY, t); } catch (e) {}
  }

  function recolorGraph() {
    // 网格背景随主题切换重绘（纸白 / 石墨）
    try { if (typeof refreshTopoGrid === 'function') refreshTopoGrid(); } catch (e0) {}
    var g = window.__topoTool && window.__topoTool.graph;
    if (!g || g.destroyed || !g.getNodes) return;
    try {
      var cs = getComputedStyle(document.body);
      var labelColor = (cs.getPropertyValue('--node-label') || '#1f2328').trim() || '#1f2328';
      var subColor = (cs.getPropertyValue('--node-sub') || '#57606a').trim() || '#57606a';
      var vendorColor = (cs.getPropertyValue('--danger') || '#b42318').trim() || '#b42318';
      g.getNodes().forEach(function (n) {
        var group = n.getContainer && n.getContainer();
        if (!group || !group.getChildren) return;
        group.getChildren().forEach(function (shape) {
          var name = shape.get && shape.get('name');
          if (name === 'label-text') shape.attr('fill', labelColor);
          else if (name === 'vlan-text') shape.attr('fill', subColor);
          else if (name === 'vendor-text') shape.attr('fill', vendorColor);
        });
      });
    } catch (e) {}
  }

  function updateButton() {
    var btn = document.getElementById('btn-theme');
    if (!btn) return;
    var lbl = document.getElementById('theme-label');
    if (lbl) lbl.textContent = current === 'dark' ? '纸白' : '石墨';
    btn.title = current === 'dark' ? '切换到纸白（浅色）主题' : '切换到石墨（深色）主题';
    btn.setAttribute('aria-pressed', current === 'dark' ? 'true' : 'false');
  }

  function shortVersion(v) {
    var s = String(v || '').trim();
    if (!s) return '';
    var m = s.match(/^(\d+)\.(\d+)/);
    return m ? m[1] + '.' + m[2] : s;
  }

  function setTitle(ver) {
    if (ver) appVersion = ver;
    document.title = 'openshell ' + shortVersion(appVersion) + ' · 网络拓扑配置工具';
  }

  function apply(theme, opts) {
    current = normalize(theme);
    if (document.body) document.body.dataset.theme = current;
    document.documentElement.setAttribute('data-theme', current);
    if (!opts || opts.persist !== false) save(current);
    updateButton();
    recolorGraph();
    listeners.forEach(function (fn) { try { fn(current); } catch (e) {} });
    try { if (window.topoApi && window.topoApi.setTheme) window.topoApi.setTheme(current); } catch (e) {}
  }

  function toggle() {
    apply(current === 'dark' ? 'light' : 'dark');
    return current;
  }

  function onChange(fn) { if (typeof fn === 'function') listeners.push(fn); }
  function currentTheme() { return current; }

  /** 主程序窗口主题值 → 拓扑窗口主题值 */
  function fromMainTheme(t) {
    var v = String(t || '').toLowerCase();
    if (v === 'dark' || v === 'graphite' || v === 'night') return 'dark';
    return 'light';
  }

  function wire() {
    var btn = document.getElementById('btn-theme');
    if (btn && !btn.__bound) {
      btn.__bound = true;
      btn.addEventListener('click', toggle);
    }
    try {
      if (window.topoApi) {
        if (window.topoApi.onTheme) {
          window.topoApi.onTheme(function (t) { apply(fromMainTheme(t), { persist: true }); });
        }
        if (window.topoApi.getAppInfo) {
          Promise.resolve(window.topoApi.getAppInfo()).then(function (info) {
            if (!info) return;
            if (info.version) setTitle(info.version);
            if (info.theme) apply(fromMainTheme(info.theme), { persist: true });
          }).catch(function () {});
        }
      }
    } catch (e) {}
  }

  function boot() {
    apply(readSaved(), { persist: false });
    wire();
  }

  window.TopoTheme = {
    apply: apply,
    toggle: toggle,
    onChange: onChange,
    current: currentTheme,
    recolorGraph: recolorGraph,
    setTitle: setTitle,
    fromMainTheme: fromMainTheme
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
