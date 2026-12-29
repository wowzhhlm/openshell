/* ============================================================
   smart-panel.js — 智能配置分析面板（openshell 自研 UI 接入层）
   ------------------------------------------------------------
   · 主题跟随纸白 / 石墨（使用 CSS 变量，不写死颜色）
   · 依赖：SmartConfig、ConfigDiff、TopoConvert、TopoModel、TopoLive、CmdTpl
   · 可选依赖：window.topoApi（桌面端：保存配置包、主题同步、现网采集、Batfish 检测）
   ============================================================ */
(function () {
  'use strict';

  var SC = window.SmartConfig;
  if (!SC) { console.error('[SmartPanel] SmartConfig 未加载'); return; }

  var last = null;
  var currentTab = 'issues';
  var TABS = [
    ['issues',  '体检报告'],
    ['plan',    'IP / VLAN 规划'],
    ['explain', '命令解释'],
    ['export',  '导出与回滚'],
    ['convert', '导入与转换'],
    ['diff',    '配置差异'],
    ['live',    '设计 vs 现网']
  ];

  var planPrefix = 24;
  try { planPrefix = Number(localStorage.getItem('openshell.topo.planPrefix')) || 24; } catch (e) {}
  var liveStore = {};
  var lastLiveResult = null;
  var diffState = null;

  function getGraph() { return window.__topoTool && window.__topoTool.graph; }
  function store(key, val) { try { localStorage.setItem(key, String(val)); } catch (e) {} }

  function generateAllText() {
    try {
      if (typeof CmdTpl !== 'undefined' && CmdTpl && CmdTpl.generateAll) {
        var g = getGraph();
        return g ? CmdTpl.generateAll(g) : '';
      }
    } catch (e) { console.error('[SmartPanel] generateAll 失败', e); }
    return '';
  }

  function generateRollbackText() {
    try {
      if (typeof CmdTpl !== 'undefined' && CmdTpl && CmdTpl.generateAllRollback) {
        var g = getGraph();
        return g ? CmdTpl.generateAllRollback(g) : '';
      }
    } catch (e) { console.error('[SmartPanel] generateAllRollback 失败', e); }
    return '';
  }

  function generateParts() {
    try {
      if (typeof CmdTpl !== 'undefined' && CmdTpl && CmdTpl.generateAllParts) {
        var g = getGraph();
        return g ? CmdTpl.generateAllParts(g) : [];
      }
    } catch (e) { console.error('[SmartPanel] generateAllParts 失败', e); }
    return [];
  }

  function currentVendor() {
    var t = last && last.topology;
    if (!t) return '';
    for (var i = 0; i < t.devices.length; i++) if (t.devices[i].vendor) return t.devices[i].vendor;
    return '';
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function button(label, cls, fn) {
    var b = el('button', 'sp-btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (fn) b.onclick = fn;
    return b;
  }
  function row(tr, cells, tag) {
    cells.forEach(function (c) {
      var td = el(tag || 'td');
      if (c && c.nodeType) td.appendChild(c); else td.textContent = c == null ? '' : String(c);
      tr.appendChild(td);
    });
    return tr;
  }

  /* ---------------- 样式（主题变量，随纸白/石墨切换） ---------------- */
  function injectCss() {
    if (document.getElementById('smart-panel-css')) return;
    var css = [
      '.sp-overlay{position:fixed;inset:0;background:var(--overlay-bg);z-index:9000;display:flex;align-items:center;justify-content:center;}',
      '.sp-box{width:min(1120px,95vw);height:min(800px,93vh);background:var(--bg-sidebar);color:var(--text-primary);border:1px solid var(--border-light);border-radius:8px;box-shadow:var(--shadow-lg);display:flex;flex-direction:column;font-family:var(--font-family,"Microsoft YaHei",system-ui,sans-serif);}',
      '.sp-head{display:flex;align-items:center;justify-content:space-between;padding:13px 18px;border-bottom:1px solid var(--border-light);font-size:15px;font-weight:700;}',
      '.sp-head button{background:transparent;border:0;color:var(--text-muted);font-size:13px;cursor:pointer;padding:4px 8px;border-radius:4px;}',
      '.sp-head button:hover{background:var(--bg-hover);color:var(--text-primary);}',
      '.sp-stats{display:flex;flex-wrap:wrap;gap:8px;padding:10px 18px;background:var(--bg-section);border-bottom:1px solid var(--border-light);}',
      '.sp-stat{background:var(--bg-sidebar);border:1px solid var(--border-light);border-radius:5px;padding:5px 10px;font-size:12px;color:var(--text-secondary);}',
      '.sp-stat b{color:var(--text-primary);font-size:15px;margin-right:4px;font-variant-numeric:tabular-nums;}',
      '.sp-score{margin-left:auto;font-size:13px;padding:5px 12px;border-radius:5px;background:color-mix(in srgb,var(--success) 12%,var(--bg-sidebar));border:1px solid color-mix(in srgb,var(--success) 40%,var(--border-light));color:var(--text-primary);}',
      '.sp-score.bad{background:color-mix(in srgb,var(--danger) 12%,var(--bg-sidebar));border-color:color-mix(in srgb,var(--danger) 40%,var(--border-light));}',
      '.sp-score.mid{background:color-mix(in srgb,var(--warning) 12%,var(--bg-sidebar));border-color:color-mix(in srgb,var(--warning) 40%,var(--border-light));}',
      '.sp-tabs{display:flex;flex-wrap:wrap;gap:2px;padding:8px 18px 0;border-bottom:1px solid var(--border-light);background:var(--bg-sidebar);}',
      '.sp-tabs button{background:transparent;border:1px solid transparent;border-bottom:0;color:var(--text-secondary);padding:7px 13px;cursor:pointer;border-radius:5px 5px 0 0;font-size:13px;font-family:inherit;}',
      '.sp-tabs button:hover{color:var(--text-primary);background:var(--bg-hover);}',
      '.sp-tabs button.active{background:var(--bg-section);color:var(--accent);border-color:var(--border-light);font-weight:700;}',
      '.sp-body{flex:1;overflow:auto;padding:14px 18px;background:var(--bg-sidebar);}',
      '.sp-pane{display:none;} .sp-pane.active{display:block;}',
      '.sp-issue{border-left:3px solid var(--border-medium);background:var(--bg-section);margin:0 0 7px;padding:8px 11px;border-radius:0 4px 4px 0;font-size:13px;}',
      '.sp-issue.error{border-left-color:var(--danger);background:color-mix(in srgb,var(--danger) 7%,var(--bg-sidebar));}',
      '.sp-issue.warn{border-left-color:var(--warning);background:color-mix(in srgb,var(--warning) 8%,var(--bg-sidebar));}',
      '.sp-issue.info{border-left-color:var(--accent);}',
      '.sp-issue .sp-tag{display:inline-block;min-width:34px;font-weight:700;margin-right:8px;color:var(--text-secondary);}',
      '.sp-issue .sp-dev{color:var(--accent);margin-right:8px;font-weight:600;}',
      '.sp-issue .sp-code{color:var(--text-muted);font-family:Consolas,monospace;font-size:11px;margin-left:6px;}',
      '.sp-issue .sp-fix{display:block;margin-top:4px;color:var(--text-secondary);font-size:12px;}',
      '.sp-table{width:100%;border-collapse:collapse;font-size:12px;margin:6px 0 14px;}',
      '.sp-table th,.sp-table td{border:1px solid var(--border-light);padding:5px 8px;text-align:left;vertical-align:top;}',
      '.sp-table th{background:var(--bg-section);color:var(--text-secondary);white-space:nowrap;font-weight:600;}',
      '.sp-table td{color:var(--text-primary);}',
      '.sp-h3{font-size:13px;color:var(--text-primary);margin:14px 0 6px;font-weight:700;}',
      '.sp-btn{background:var(--bg-input);border:1px solid var(--border-medium);color:var(--text-primary);padding:6px 13px;border-radius:5px;cursor:pointer;font-size:12px;margin:4px 6px 4px 0;font-family:inherit;}',
      '.sp-btn:hover{background:var(--bg-hover);border-color:var(--accent);}',
      '.sp-btn.primary{background:var(--btn-bg);border-color:var(--btn-bg);color:var(--btn-fg);}',
      '.sp-btn.primary:hover{background:var(--btn-hover);border-color:var(--btn-hover);}',
      '.sp-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.sp-foot{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 18px;border-top:1px solid var(--border-light);background:var(--bg-section);font-size:12px;color:var(--text-secondary);}',
      '.sp-foot label{cursor:pointer;}',
      '.sp-foot .sp-right{margin-left:auto;display:flex;gap:6px;}',
      '.sp-note{color:var(--text-secondary);font-size:12px;line-height:1.7;margin-bottom:8px;}',
      '.sp-explain-row{display:flex;gap:12px;padding:3px 0;font-size:12px;font-family:Consolas,monospace;border-bottom:1px solid var(--border-light);}',
      '.sp-explain-row .cmd{color:var(--text-primary);min-width:46%;white-space:pre-wrap;word-break:break-all;}',
      '.sp-explain-row .note{color:var(--text-secondary);flex:1;}',
      '.sp-precheck-inline{display:block;color:var(--text-primary);background:var(--bg-section);border-left:3px solid var(--warning);padding:8px 10px;margin-bottom:10px;white-space:pre-wrap;font-family:Consolas,monospace;font-size:12px;}',
      '.sp-explain-note{display:block;color:var(--text-secondary);font-size:12px;padding-left:14px;}',
      '.sp-result{margin-top:10px;padding:8px 11px;background:color-mix(in srgb,var(--success) 10%,var(--bg-sidebar));border:1px solid color-mix(in srgb,var(--success) 35%,var(--border-light));border-radius:5px;color:var(--text-primary);font-size:12px;white-space:pre-wrap;}',
      '.sp-result.err{background:color-mix(in srgb,var(--danger) 10%,var(--bg-sidebar));border-color:color-mix(in srgb,var(--danger) 35%,var(--border-light));}',
      '.sp-textarea,.sp-input,.sp-select{width:100%;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-medium);border-radius:4px;padding:6px 8px;font-size:12px;font-family:Consolas,monospace;}',
      '.sp-textarea{min-height:110px;resize:vertical;line-height:1.5;white-space:pre;}',
      '.sp-field{margin-bottom:10px;}',
      '.sp-field label{display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px;}',
      '.sp-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;}',
      '.sp-inline label{font-size:12px;color:var(--text-secondary);}',
      '.sp-select{width:auto;font-family:inherit;min-width:150px;}',
      '.sp-input{width:auto;font-family:inherit;min-width:110px;}',
      '.sp-pre{margin:8px 0;padding:10px 12px;background:var(--term-bg);color:var(--term-fg);border:1px solid var(--border-light);border-radius:5px;font-family:Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;max-height:260px;overflow:auto;}',
      '.sp-kv{display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--text-secondary);margin:4px 0 8px;}',
      '.sp-kv b{color:var(--text-primary);}',
      '.sp-live-row{display:flex;align-items:center;gap:8px;font-size:12px;padding:4px 0;border-bottom:1px dashed var(--border-light);}',
      '.sp-cols{display:grid;grid-template-columns:1fr 1fr;gap:12px;}',
      '@media (max-width:900px){.sp-cols{grid-template-columns:1fr;}}'
    ].join('\n');
    var st = document.createElement('style');
    st.id = 'smart-panel-css';
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ---------------- 面板 DOM ---------------- */
  function buildPanel() {
    if (document.getElementById('smart-overlay')) return;
    var ov = el('div', 'sp-overlay');
    ov.id = 'smart-overlay';
    ov.style.display = 'none';
    var box = el('div', 'sp-box');

    var head = el('div', 'sp-head');
    head.appendChild(el('span', '', '智能配置分析 · openshell'));
    var close = el('button', '', '关闭'); close.id = 'sp-close'; close.title = '关闭';
    head.appendChild(close);
    box.appendChild(head);

    var stats = el('div', 'sp-stats'); stats.id = 'sp-stats';
    box.appendChild(stats);

    var tabs = el('div', 'sp-tabs');
    TABS.forEach(function (t) {
      var b = el('button', t[0] === currentTab ? 'active' : '', t[1]);
      b.type = 'button';
      b.setAttribute('data-tab', t[0]);
      tabs.appendChild(b);
    });
    box.appendChild(tabs);

    var body = el('div', 'sp-body');
    TABS.forEach(function (t) {
      var p = el('div', 'sp-pane' + (t[0] === currentTab ? ' active' : ''));
      p.id = 'sp-tab-' + t[0];
      body.appendChild(p);
    });
    box.appendChild(body);

    var foot = el('div', 'sp-foot');
    var lab1 = el('label'); var cb1 = document.createElement('input');
    cb1.type = 'checkbox'; cb1.id = 'sp-precheck'; cb1.checked = true;
    lab1.appendChild(cb1); lab1.appendChild(document.createTextNode(' 批量生成时附带体检'));
    var lab2 = el('label'); var cb2 = document.createElement('input');
    cb2.type = 'checkbox'; cb2.id = 'sp-explain-mode';
    lab2.appendChild(cb2); lab2.appendChild(document.createTextNode(' 批量生成时逐行解释'));
    foot.appendChild(lab1); foot.appendChild(lab2);
    var right = el('div', 'sp-right');
    var refresh = button('重新体检', '', function () { last = null; runAnalysis(true); });
    refresh.id = 'sp-refresh';
    var close2 = button('关闭', '', hidePanel);
    close2.id = 'sp-close2';
    right.appendChild(refresh); right.appendChild(close2);
    foot.appendChild(right);
    box.appendChild(foot);
    ov.appendChild(box);
    document.body.appendChild(ov);

    close.onclick = close2.onclick = hidePanel;
    ov.addEventListener('click', function (e) { if (e.target === ov) hidePanel(); });
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-tab]') : null;
      if (!b) return;
      switchTab(b.getAttribute('data-tab'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ov.style.display === 'flex') hidePanel();
    });
  }

  function switchTab(k) {
    currentTab = k;
    var tabs = document.querySelectorAll('#smart-overlay .sp-tabs button');
    Array.prototype.forEach.call(tabs, function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === k);
    });
    TABS.forEach(function (t) {
      var p = document.getElementById('sp-tab-' + t[0]);
      if (p) p.classList.toggle('active', t[0] === k);
    });
    renderTab(k);
  }

  function showPanel(tab) {
    buildPanel();
    var ov = document.getElementById('smart-overlay');
    ov.style.display = 'flex';
    runAnalysis(true);
    switchTab(tab || 'issues');
  }
  function hidePanel() {
    var ov = document.getElementById('smart-overlay');
    if (ov) ov.style.display = 'none';
  }

  /* ---------------- 分析 ---------------- */
  function ensureAnalysis() {
    if (!last) {
      var g = getGraph();
      last = SC.analyzeAll(g);
    }
    return last;
  }

  function runAnalysis(force) {
    if (force) last = null;
    var a = ensureAnalysis();
    renderStats(a);
    renderTab(currentTab);
    return a;
  }

  function renderStats(a) {
    var box = document.getElementById('sp-stats');
    if (!box) return;
    box.textContent = '';
    var s = a.stats;
    [['设备', s.devices], ['交换机', s.switches], ['路由器', s.routers], ['防火墙', s.firewalls || 0], ['终端', s.endpoints],
     ['VLAN', s.vlans], ['连线', s.edges], ['已配 IP', s.withIp], ['未选厂商', s.withoutVendor]]
      .forEach(function (p) {
        var d = el('div', 'sp-stat');
        d.appendChild(el('b', '', p[1]));
        d.appendChild(document.createTextNode(p[0]));
        box.appendChild(d);
      });
    var r = a.report;
    var cls = r.level === 'error' ? 'bad' : (r.level === 'warn' ? 'mid' : '');
    var score = el('div', 'sp-score ' + cls, '体检 ' + r.score + '/100 · 错误 ' + r.counts.error + ' / 警告 ' + r.counts.warn + ' / 提示 ' + r.counts.info);
    box.appendChild(score);
  }

  function renderTab(k) {
    if (k === 'issues') renderIssues();
    else if (k === 'plan') renderPlan();
    else if (k === 'explain') renderExplain();
    else if (k === 'export') renderExport();
    else if (k === 'convert') renderConvert();
    else if (k === 'diff') renderDiff();
    else if (k === 'live') renderLive();
  }

  function renderIssues() {
    var pane = document.getElementById('sp-tab-issues');
    if (!pane) return;
    pane.textContent = '';
    var a = ensureAnalysis(), r = a.report;
    var tip = el('div', 'sp-note');
    tip.textContent = ({ error: '存在必须修复的错误，修正后再生成并下发配置。', warn: '存在风险项，建议按下列建议修复后下发。',
      info: '配置基本可用，以下是优化建议。', ok: '未发现配置问题。' }[r.level] || '');
    pane.appendChild(tip);
    if (!r.issues.length) { pane.appendChild(el('div', 'sp-result', '未发现问题项')); return; }
    var label = { error: '错误', warn: '警告', info: '提示' };
    r.issues.forEach(function (it) {
      var d = el('div', 'sp-issue ' + it.severity);
      var line = el('div');
      line.appendChild(el('span', 'sp-tag', '[' + (label[it.severity] || it.severity) + ']'));
      line.appendChild(el('span', 'sp-dev', it.device || '—'));
      line.appendChild(document.createTextNode(it.message));
      if (it.code) line.appendChild(el('span', 'sp-code', it.code));
      d.appendChild(line);
      if (it.suggestion) d.appendChild(el('span', 'sp-fix', '建议: ' + it.suggestion));
      pane.appendChild(d);
    });
    pane.appendChild(button('复制体检报告', 'primary', function () { copyText(SC.formatReport(r), this); }));
  }

  /* ---------------- 规划 ---------------- */
  function renderPlan() {
    var pane = document.getElementById('sp-tab-plan');
    if (!pane) return;
    pane.textContent = '';
    var a = ensureAnalysis();
    var t = a.topology;
    var p = SC.planIP(t, { prefixLen: planPrefix });

    pane.appendChild(el('div', 'sp-note',
      '自动规划 10.<站点>.<VLAN>.0/<前缀> 网段，网关为子网第 1 个可用地址；默认 /24，可调整前缀长度。已填写的地址不会被覆盖。管理 VLAN = ' + p.mgmtVlan + '。'));

    var bar = el('div', 'sp-inline');
    bar.appendChild(el('label', '', '业务 VLAN 前缀长度'));
    var sel = document.createElement('select');
    sel.className = 'sp-select';
    [22, 23, 24, 25, 26, 27, 28].forEach(function (n) {
      var o = document.createElement('option');
      o.value = String(n); o.textContent = '/' + n + (n === 24 ? '（默认）' : '');
      if (n === planPrefix) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = function () {
      planPrefix = Number(sel.value) || 24;
      store('openshell.topo.planPrefix', planPrefix);
      renderPlan();
    };
    bar.appendChild(sel);
    bar.appendChild(button('重新规划', '', function () { last = null; runAnalysis(true); }));
    pane.appendChild(bar);

    var kv = el('div', 'sp-kv');
    [['VLAN 网段', p.subnets.length], ['互联链路', (p.interconnects || []).length],
     ['Loopback', (p.loopbacks || []).length], ['待回填', p.assignments.length]].forEach(function (x) {
      var s = el('span'); s.appendChild(el('b', '', x[1])); s.appendChild(document.createTextNode(' ' + x[0])); kv.appendChild(s);
    });
    pane.appendChild(kv);

    // 规划校验（两两重叠 / 网关归属 / 重复分配）
    var issues = SC.verifyPlan ? SC.verifyPlan(p, t) : [];
    if (issues.length) {
      pane.appendChild(el('div', 'sp-h3', '规划校验（' + issues.length + '）'));
      issues.slice(0, 30).forEach(function (it) {
        var d = el('div', 'sp-issue ' + (it.severity === 'error' ? 'error' : 'warn'));
        d.textContent = it.message + (it.code ? ' [' + it.code + ']' : '');
        pane.appendChild(d);
      });
    }

    pane.appendChild(el('div', 'sp-h3', 'VLAN 网段规划（' + p.subnets.length + ' 个）'));
    var t1 = el('table', 'sp-table');
    var h1 = el('tr');
    ['VLAN', '网段', '掩码', '网关', '建议主机范围'].forEach(function (x) { h1.appendChild(el('th', '', x)); });
    t1.appendChild(h1);
    p.subnets.forEach(function (s) {
      t1.appendChild(row(el('tr'), [s.vlan, s.network + '/' + s.prefix, s.mask, s.gateway, s.suggestedRange]));
    });
    pane.appendChild(t1);

    if ((p.interconnects || []).length) {
      pane.appendChild(el('div', 'sp-h3', '互联链路（/30 或 /31）'));
      var ti = el('table', 'sp-table');
      var hi = el('tr');
      ['A 端', 'A 地址', 'B 端', 'B 地址', '网段'].forEach(function (x) { hi.appendChild(el('th', '', x)); });
      ti.appendChild(hi);
      p.interconnects.forEach(function (i) {
        ti.appendChild(row(el('tr'), [i.aName, i.aIp, i.bName, i.bIp, i.network + '/' + i.prefix]));
      });
      pane.appendChild(ti);
    }

    if ((p.loopbacks || []).length) {
      pane.appendChild(el('div', 'sp-h3', 'Loopback /32（' + p.loopbacks.length + '）'));
      var tl = el('table', 'sp-table');
      var hl = el('tr');
      ['设备', 'Loopback', '用途'].forEach(function (x) { hl.appendChild(el('th', '', x)); });
      tl.appendChild(hl);
      p.loopbacks.forEach(function (l) { tl.appendChild(row(el('tr'), [l.device, l.ip, 'OSPF router-id / 设备标识'])); });
      pane.appendChild(tl);
    }

    pane.appendChild(el('div', 'sp-h3', '待回填项（' + p.assignments.length + ' 条）'));
    if (!p.assignments.length) {
      pane.appendChild(el('div', 'sp-note', '当前没有需要自动补齐的地址，所有设备已配置 IP / 网关。'));
    } else {
      var t2 = el('table', 'sp-table');
      var h2 = el('tr');
      ['设备', '字段', '建议值', '依据'].forEach(function (x) { h2.appendChild(el('th', '', x)); });
      t2.appendChild(h2);
      p.assignments.forEach(function (x) {
        t2.appendChild(row(el('tr'), [x.device, x.field, x.value, x.reason]));
      });
      pane.appendChild(t2);
    }

    var apply = button('应用规划到画布', 'primary', function () {
      var n = applyPatches(p);
      last = null; lastLiveResult = null;
      runAnalysis(true);
      switchTab('plan');
      var pane2 = document.getElementById('sp-tab-plan');
      pane2.appendChild(el('div', 'sp-result', '已写回 ' + n + ' 台设备的配置，请重新点击「批量生成」刷新命令。'));
    });
    apply.disabled = !p.assignments.length;
    pane.appendChild(apply);
    var csv = button('导出规划表 CSV', '', function () {
      downloadText(SC.planToCSV(p), 'openshell-IP规划表.csv');
    });
    pane.appendChild(csv);
    var md = button('导出规划表 Markdown', '', function () {
      downloadText(SC.planToMarkdown(p), 'openshell-IP规划表.md');
    });
    pane.appendChild(md);
  }

  function applyPatches(plan) {
    var g = getGraph();
    if (!g || !g.findById) return 0;
    var a = ensureAnalysis();
    var patches = SC.autoApplyPlan(a.topology, plan);
    var n = 0;
    Object.keys(patches).forEach(function (id) {
      var item = g.findById(id);
      if (!item) return;
      try {
        var model = item.getModel();
        var data = Object.assign({}, model.data || {}, patches[id]);
        g.updateItem(item, { data: data });
        n++;
      } catch (e) { console.error('[SmartPanel] updateItem 失败', id, e); }
    });
    return n;
  }

  function renderExplain() {
    var pane = document.getElementById('sp-tab-explain');
    if (!pane) return;
    pane.textContent = '';
    var vendor = currentVendor();
    pane.appendChild(el('div', 'sp-note', '命令逐行中文解释（厂商：' + (vendor || '自动') + '）。这是阅读版，请勿直接下发；下发前删除所有「!」注释行。'));
    var text = generateAllText();
    if (!text) { pane.appendChild(el('div', 'sp-result err', '未能生成命令，请先在画布中添加设备并连线。')); return; }
    var rows = SC.explainLines(text, vendor).filter(function (l) { return l.kind !== 'blank'; });
    var shown = 0;
    rows.forEach(function (l) {
      if (shown >= 500) return;
      if (l.kind === 'comment' && !l.note) return;
      var r = el('div', 'sp-explain-row');
      r.appendChild(el('div', 'cmd', l.cmd));
      r.appendChild(el('div', 'note', l.note || '—'));
      pane.appendChild(r);
      shown++;
    });
    pane.appendChild(button('复制解释版（阅读用）', 'primary', function () { copyText(SC.explainCommands(text, vendor), this); }));
  }

  /* ---------------- 导出与回滚 ---------------- */
  function renderExport() {
    var pane = document.getElementById('sp-tab-export');
    if (!pane) return;
    pane.textContent = '';
    var a = ensureAnalysis();
    pane.appendChild(el('div', 'sp-note',
      '把批量命令按设备拆成独立 .cfg 文件，并附 rollback.cfg（反向回滚命令：华为/H3C 使用 undo，思科/锐捷/TP-Link 使用 no）与合并配置包。' +
      '保存时写入 D:\\openshell\\导出\\配置包_<时间>\\。请务必人工复核后再下发。'));
    var text = generateAllText();
    if (!text) { pane.appendChild(el('div', 'sp-result err', '未能生成命令，请先在画布中添加设备并连线。')); return; }
    var pkg = SC.batchExport(text, { score: a.report.score });
    if (!pkg.count) {
      pane.appendChild(el('div', 'sp-result err',
        '未生成任何设备配置命令。请确认设备已选择厂商、类型为交换机/路由器（终端与监控设备不生成 CLI）。'));
      return;
    }
    var rbText = generateRollbackText();
    pane.appendChild(el('div', 'sp-h3', '配置文件清单（' + pkg.count + ' 个设备 + rollback.cfg）'));
    var t = el('table', 'sp-table');
    var h = el('tr'); ['文件名', '设备', '行数'].forEach(function (x) { h.appendChild(el('th', '', x)); });
    t.appendChild(h);
    pkg.files.forEach(function (f) {
      t.appendChild(row(el('tr'), [f.name, f.device, f.content.split('\n').length]));
    });
    if (rbText) t.appendChild(row(el('tr'), ['rollback.cfg', '全部设备（反向命令）', rbText.split('\n').length]));
    pane.appendChild(t);

    var files = pkg.files.map(function (f) { return { name: f.name, content: f.content, device: f.device }; });
    if (rbText) files.push({ name: 'rollback.cfg', content: rbText, device: '全部设备' });

    var saveBtn = button('保存全部到导出目录', 'primary', function () { doSave(pkg, files, pane); });
    pane.appendChild(saveBtn);
    pane.appendChild(button('下载合并配置包', '', function () { downloadText(pkg.packageText, pkg.packageName); }));
    if (rbText) {
      pane.appendChild(button('下载 rollback.cfg', '', function () { downloadText(rbText, 'rollback.cfg'); }));
      var rbPre = el('pre', 'sp-pre', rbText);
      pane.appendChild(el('div', 'sp-h3', 'rollback.cfg 预览'));
      pane.appendChild(rbPre);
    }
    var parts = generateParts();
    if (parts.length) {
      pane.appendChild(el('div', 'sp-h3', '逐设备正向 / 反向命令'));
      var tp = el('table', 'sp-table');
      var hp = el('tr'); ['设备', '厂商', '正向行数', '回滚行数'].forEach(function (x) { hp.appendChild(el('th', '', x)); });
      tp.appendChild(hp);
      parts.forEach(function (pt) {
        tp.appendChild(row(el('tr'), [pt.name, pt.vendor, (pt.forward || '').split('\n').length, (pt.rollback || '').split('\n').length]));
      });
      pane.appendChild(tp);
    }
  }

  function doSave(pkg, files, pane) {
    var old = pane.querySelector('.sp-result');
    if (old) old.parentNode.removeChild(old);
    var res = el('div', 'sp-result', '正在写入…');
    pane.appendChild(res);
    var payload = {
      files: files,
      packageName: pkg.packageName, packageText: pkg.packageText,
      generatedAt: pkg.generatedAt, score: null
    };
    var api = window.topoApi;
    if (!api || !api.saveConfigPackage) {
      res.className = 'sp-result err';
      res.textContent = '当前窗口未提供文件写入接口，已改为浏览器下载合并包。';
      downloadText(pkg.packageText, pkg.packageName);
      return;
    }
    Promise.resolve(api.saveConfigPackage(payload)).then(function (r) {
      if (r && r.ok) {
        res.className = 'sp-result';
        res.textContent = '已写入 ' + r.written.length + ' 个文件\n目录：' + r.dir + '\n文件：' + r.written.join('、');
      } else {
        res.className = 'sp-result err';
        res.textContent = '保存失败：' + ((r && r.error) || '未知错误');
      }
    }).catch(function (e) {
      res.className = 'sp-result err';
      res.textContent = '保存失败：' + (e && e.message ? e.message : e);
    });
  }

  /* ---------------- 导入与转换 ---------------- */
  function parseImportText(text) {
    var s = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!s) throw new Error('内容为空');
    if (s.charAt(0) === '{' || s.charAt(0) === '[') {
      var obj = JSON.parse(s);
      if (obj && typeof TopoModel !== 'undefined' && TopoModel.isV2(obj)) return TopoModel.fromModelV2(obj);
      if (obj && obj.nodes) {
        var g = getGraph();
        if (g) importDiagram(g, s);
        return null; // 已直接导入画布
      }
      if (typeof TopoConvert !== 'undefined') return TopoConvert.importAuto(s);
    }
    if (typeof TopoConvert === 'undefined') throw new Error('TopoConvert 未加载');
    return TopoConvert.importAuto(s);
  }

  function importTextToCanvas(text, pane) {
    try {
      var g = getGraph();
      if (!g) throw new Error('画布未初始化');
      var topo = parseImportText(text);
      if (topo) {
        if (typeof applyTopologyToGraph !== 'function') throw new Error('applyTopologyToGraph 不可用');
        var res = applyTopologyToGraph(g, topo);
        pane.appendChild(el('div', 'sp-result', '已导入 ' + res.nodes + ' 台设备 / ' + res.edges + ' 条链路到画布。'));
      } else {
        pane.appendChild(el('div', 'sp-result', '已按 G6 文件格式导入画布。'));
      }
      last = null; lastLiveResult = null;
      runAnalysis(true);
    } catch (e) {
      pane.appendChild(el('div', 'sp-result err', '导入失败：' + (e && e.message ? e.message : e)));
    }
  }

  function renderConvert() {
    var pane = document.getElementById('sp-tab-convert');
    if (!pane) return;
    pane.textContent = '';
    var a = ensureAnalysis();
    pane.appendChild(el('div', 'sp-note',
      '导入：YAML（netlab 风格子集：nodes / links / vlans）、CSV（设备表 + 链路表，支持中英文表头）、JSON（模型 v2 / 拓扑）。' +
      '导出：模型 v2 JSON、Containerlab .clab.yml、Mermaid、Graphviz DOT、NetBox JSON。'));

    pane.appendChild(el('div', 'sp-h3', '导入到画布'));
    var ta = document.createElement('textarea');
    ta.className = 'sp-textarea'; ta.id = 'sp-conv-input';
    ta.placeholder = '粘贴 YAML / CSV / JSON…\n\n示例 CSV：\nname,type,vendor,ip,mask,gateway,vlan\nR1,router,huawei,10.0.0.1,255.255.255.0,10.0.0.254,100\nCore,core_switch,huawei,10.0.0.2,255.255.255.0,,100\n\nsource,target,sourcePort,targetPort\nR1,Core,GE0/0/1,GE0/0/1';
    pane.appendChild(ta);
    var bar = el('div', 'sp-inline');
    bar.appendChild(button('导入文本到画布', 'primary', function () { importTextToCanvas(ta.value, pane); }));
    bar.appendChild(button('选择文件导入…', '', function () {
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json,.yaml,.yml,.csv,.txt';
      inp.onchange = function (ev) {
        var f = ev.target.files && ev.target.files[0];
        if (!f) return;
        var rd = new FileReader();
        rd.onload = function () { ta.value = String(rd.result || ''); importTextToCanvas(ta.value, pane); };
        rd.readAsText(f, 'utf-8');
      };
      inp.click();
    }));
    bar.appendChild(button('清空', '', function () { ta.value = ''; }));
    pane.appendChild(bar);

    pane.appendChild(el('div', 'sp-h3', '导出当前拓扑'));
    var g = getGraph();
    var expBar1 = el('div', 'sp-inline');
    expBar1.appendChild(button('模型 v2 JSON', '', function () {
      if (!g) return;
      try {
        var v2 = TopoModel.toModelV2(SC.fromGraph(g));
        ta.value = JSON.stringify(v2, null, 2);
        downloadText(ta.value, 'topology-model-v2.json');
      } catch (e) { alert('导出模型失败：' + e.message); }
    }));
    expBar1.appendChild(button('Containerlab .clab.yml', '', function () {
      if (!g) return;
      var y = TopoConvert.exportClabYml(SC.fromGraph(g));
      ta.value = y; downloadText(y, 'openshell.clab.yml');
    }));
    expBar1.appendChild(button('Mermaid', '', function () {
      if (!g) return;
      var m = TopoConvert.exportMermaid(SC.fromGraph(g));
      ta.value = m; downloadText(m, 'openshell-topology.mmd');
    }));
    expBar1.appendChild(button('Graphviz DOT', '', function () {
      if (!g) return;
      var d = TopoConvert.exportDot(SC.fromGraph(g));
      ta.value = d; downloadText(d, 'openshell-topology.dot');
    }));
    expBar1.appendChild(button('NetBox JSON', '', function () {
      if (!g) return;
      var nb = TopoConvert.exportNetBoxJson(SC.fromGraph(g));
      ta.value = nb; downloadText(nb, 'openshell-netbox.json');
    }));
    expBar1.appendChild(button('复制预览文本', '', function () { copyText(ta.value, this); }));
    pane.appendChild(expBar1);

    pane.appendChild(el('div', 'sp-h3', '当前模型摘要'));
    var kv = el('div', 'sp-kv');
    var s = a.stats;
    [['设备', s.devices], ['链路', s.edges], ['VLAN', s.vlans], ['schemaVersion', 2]].forEach(function (x) {
      var sp = el('span'); sp.appendChild(el('b', '', x[1])); sp.appendChild(document.createTextNode(' ' + x[0])); kv.appendChild(sp);
    });
    pane.appendChild(kv);
  }

  /* ---------------- 配置差异（最小增量 / 幂等 / 回滚） ---------------- */
  function renderDiff() {
    var pane = document.getElementById('sp-tab-diff');
    if (!pane) return;
    pane.textContent = '';
    var parts = generateParts().filter(function (p) { return p.vendor && p.forward && p.forward.indexOf('# 错误') !== 0; });
    pane.appendChild(el('div', 'sp-note',
      '按缩进层级解析配置树，顺序无关地求最小增量（dry-run）：只输出新增 / 删除项，忽略注释与会话包装命令；二次下发 diff 为空。' +
      '回滚命令按厂商生成（华为/H3C 用 undo，思科/锐捷/TP-Link 用 no）。'));
    if (!parts.length) {
      pane.appendChild(el('div', 'sp-result err', '暂无可比对的设备配置。请先为交换机 / 路由器选择厂商并连线。'));
      return;
    }
    var bar = el('div', 'sp-inline');
    bar.appendChild(el('label', '', '设备'));
    var devSel = document.createElement('select');
    devSel.className = 'sp-select'; devSel.id = 'sp-diff-device';
    parts.forEach(function (p, i) {
      var o = document.createElement('option'); o.value = String(i);
      o.textContent = p.name + '（' + p.vendor + ' / ' + p.deviceClass + '）';
      devSel.appendChild(o);
    });
    bar.appendChild(devSel);
    bar.appendChild(button('计算最小增量', 'primary', function () {
      var idx = Number(devSel.value) || 0;
      var part = parts[idx];
      var cur = ta.value;
      if (!cur.trim()) { showDiffResult(pane, '请先粘贴该设备的现网 running-config（display current-configuration / show running-config）。', true); return; }
      try {
        var d = (typeof ConfigDiff !== 'undefined' && ConfigDiff)
          ? ConfigDiff.diffConfig(part.forward, cur, part.vendor)
          : null;
        if (!d) throw new Error('ConfigDiff 未加载');
        diffState = { part: part, diff: d };
        renderDiffOutput(pane, part, d);
      } catch (e) { showDiffResult(pane, '计算失败：' + (e && e.message ? e.message : e), true); }
    }));
    bar.appendChild(button('清空', '', function () { ta.value = ''; diffState = null; renderDiff(); }));
    pane.appendChild(bar);

    pane.appendChild(el('div', 'sp-field'));
    var lab = el('label', '', '现网配置（粘贴 running-config / display current-configuration 输出）');
    pane.appendChild(lab);
    var ta = document.createElement('textarea');
    ta.className = 'sp-textarea'; ta.id = 'sp-diff-current'; ta.style.minHeight = '150px';
    ta.placeholder = '在此粘贴设备当前运行配置…';
    pane.appendChild(ta);

    var outBox = el('div'); outBox.id = 'sp-diff-output';
    pane.appendChild(outBox);
    if (diffState) renderDiffOutput(pane, diffState.part, diffState.diff);

    // 可选外部 Batfish 检测（默认关闭，纯本地）
    pane.appendChild(el('div', 'sp-h3', '外部 Batfish 校验（可选 · 默认关闭）'));
    var checkLab = el('label'); checkLab.style.fontSize = '12px'; checkLab.style.color = 'var(--text-secondary)';
    var chk = document.createElement('input'); chk.type = 'checkbox'; chk.id = 'sp-batfish-enable';
    try { chk.checked = localStorage.getItem('openshell.topo.batfish') === '1'; } catch (e) {}
    chk.onchange = function () { store('openshell.topo.batfish', chk.checked ? '1' : '0'); updateBatfishState(); };
    checkLab.appendChild(chk);
    checkLab.appendChild(document.createTextNode(' 启用本机 Batfish 检测（需要本机已安装 Docker 并拉取 batfish/allinone 镜像；不内嵌、不联网上传）'));
    pane.appendChild(checkLab);
    var bfBox = el('div'); bfBox.id = 'sp-batfish-state';
    bfBox.style.marginTop = '6px';
    pane.appendChild(bfBox);
    var bfBar = el('div', 'sp-inline');
    bfBar.appendChild(button('检测本机 Batfish', '', function () {
      if (!chk.checked) { bfBox.textContent = '未启用：请先勾选上方复选框。'; return; }
      var api = window.topoApi;
      if (!api || !api.batfishCheck) { bfBox.textContent = '当前环境不支持本机检测（仅桌面端提供）。'; return; }
      bfBox.textContent = '检测中…';
      Promise.resolve(api.batfishCheck()).then(function (r) {
        if (!r) { bfBox.textContent = '检测无返回。'; return; }
        var lines = [];
        lines.push('Docker：' + (r.docker ? '可用' : '未检测到'));
        lines.push('Batfish 镜像（batfish/allinone）：' + (r.image ? '已安装' : '未安装'));
        lines.push('结论：' + (r.available ? '可以用于离线校验（请在终端中按提示运行快照校验）' : (r.hint || '当前不可用，仍可使用本页离线 diff。')));
        bfBox.textContent = lines.join('\n');
        bfBox.className = 'sp-result' + (r.available ? '' : ' err');
      }).catch(function (e) { bfBox.textContent = '检测失败：' + (e && e.message ? e.message : e); });
    }));
    pane.appendChild(bfBar);
    if (chk.checked) updateBatfishState();

    function updateBatfishState() {
      if (!chk.checked) { bfBox.textContent = '已关闭（默认）。'; bfBox.className = ''; }
      else { bfBox.textContent = '已启用，点击「检测本机 Batfish」查看本机环境。'; bfBox.className = 'sp-note'; }
    }
  }

  function showDiffResult(pane, msg, isErr) {
    var box = document.getElementById('sp-diff-output');
    if (!box) { box = el('div'); box.id = 'sp-diff-output'; pane.appendChild(box); }
    box.textContent = '';
    box.appendChild(el('div', 'sp-result' + (isErr ? ' err' : ''), msg));
  }

  function renderDiffOutput(pane, part, d) {
    var box = document.getElementById('sp-diff-output');
    if (!box) { box = el('div'); box.id = 'sp-diff-output'; pane.appendChild(box); }
    box.textContent = '';
    var idem = false;
    try { idem = ConfigDiff.isIdempotent(part.forward, taValue('sp-diff-current'), part.vendor); } catch (e) {}
    var kv = el('div', 'sp-kv');
    [['设备', part.name], ['厂商', part.vendor], ['新增项', d.adds.length], ['删除项', d.removes.length],
     ['幂等（二次下发为空）', idem ? '是' : '否'], ['结果', d.empty ? '与现网一致（无需下发）' : '存在差异']].forEach(function (x) {
      var s = el('span'); s.appendChild(el('b', '', x[1])); s.appendChild(document.createTextNode(' ' + x[0])); kv.appendChild(s);
    });
    box.appendChild(kv);
    box.appendChild(el('div', 'sp-h3', '最小增量（remediation.cfg）'));
    box.appendChild(el('pre', 'sp-pre', d.patchText || '（无需变更）'));
    box.appendChild(el('div', 'sp-h3', '反向回滚（rollback.cfg）'));
    box.appendChild(el('pre', 'sp-pre', d.rollbackText || '（无需回滚）'));
    var bar = el('div', 'sp-inline');
    bar.appendChild(button('复制增量', 'primary', function () { copyText(d.patchText, this); }));
    bar.appendChild(button('复制回滚', '', function () { copyText(d.rollbackText, this); }));
    bar.appendChild(button('下载 remediation.cfg', '', function () { downloadText(d.patchText + '\n', 'remediation.cfg'); }));
    bar.appendChild(button('下载 rollback.cfg', '', function () { downloadText(d.rollbackText + '\n', 'rollback.cfg'); }));
    box.appendChild(bar);
  }

  function taValue(id) {
    var t = document.getElementById(id);
    return t ? t.value : '';
  }

  /* ---------------- 设计 vs 现网 ---------------- */
  function renderLive() {
    var pane = document.getElementById('sp-tab-live');
    if (!pane) return;
    pane.textContent = '';
    var a = ensureAnalysis();
    var devs = a.topology.devices.filter(function (d) { return d.vendor !== 'endpoint' && d.vendor !== 'unmanaged' && ['pc', 'server', 'camera', 'nvr', 'dumb_switch'].indexOf(d.type) < 0; });
    pane.appendChild(el('div', 'sp-note',
      '解析设备只读查询输出（LLDP/CDP 邻居、IP 接口简表、VLAN），与设计拓扑逐设备比对并高亮差异。' +
      '可直接粘贴文本，或在桌面端连接会话后点击「从会话采集」。'));

    if (!devs.length) {
      pane.appendChild(el('div', 'sp-result err', '画布中没有可采集的网络设备。'));
      return;
    }

    var bar = el('div', 'sp-inline');
    bar.appendChild(el('label', '', '设备'));
    var devSel = document.createElement('select');
    devSel.className = 'sp-select'; devSel.id = 'sp-live-device';
    devs.forEach(function (d) {
      var o = document.createElement('option'); o.value = d.name;
      o.textContent = d.name + '（' + (d.vendor || '未选厂商') + '）';
      devSel.appendChild(o);
    });
    bar.appendChild(devSel);
    bar.appendChild(button('记录该设备输出', 'primary', function () { recordLive(pane, devSel.value); }));
    bar.appendChild(button('清空已记录', '', function () { liveStore = {}; lastLiveResult = null; renderLive(); }));
    pane.appendChild(bar);

    // 会话采集（桌面端）
    var api = window.topoApi;
    if (api && api.listSessions) {
      var sBar = el('div', 'sp-inline');
      sBar.appendChild(el('label', '', '已保存会话'));
      var sesSel = document.createElement('select');
      sesSel.className = 'sp-select'; sesSel.id = 'sp-live-session';
      sBar.appendChild(sesSel);
      var collectBtn = button('从会话采集（只读命令）', '', function () {
        if (!api.collectLive) { pane.appendChild(el('div', 'sp-result err', '当前版本未提供采集接口。')); return; }
        var sid = sesSel.value;
        if (!sid) { pane.appendChild(el('div', 'sp-result err', '请选择已保存的会话。')); return; }
        var d = devs.filter(function (x) { return x.name === devSel.value; })[0] || {};
        var res = el('div', 'sp-result', '正在连接并采集（' + (d.name || '') + '）…');
        pane.appendChild(res);
        Promise.resolve(api.collectLive({ sessionId: sid, vendor: d.vendor || '' })).then(function (r) {
          if (!r || !r.ok) { res.className = 'sp-result err'; res.textContent = '采集失败：' + ((r && r.error) || '未知错误'); return; }
          res.className = 'sp-result';
          res.textContent = '采集成功，已填充到下方文本框；请点击「记录该设备输出」。';
          setTa('sp-live-neigh', [r.lldp, r.cdp].filter(Boolean).join('\n'));
          setTa('sp-live-ip', r.ipBrief || '');
          setTa('sp-live-vlan', r.vlan || '');
        }).catch(function (e) { res.className = 'sp-result err'; res.textContent = '采集失败：' + (e && e.message ? e.message : e); });
      });
      sBar.appendChild(collectBtn);
      pane.appendChild(sBar);
      Promise.resolve(api.listSessions()).then(function (list) {
        sesSel.textContent = '';
        var arr = Array.isArray(list) ? list : (list && list.sessions) || [];
        if (!arr.length) {
          var o = document.createElement('option'); o.value = ''; o.textContent = '（主窗口暂无已保存会话）'; sesSel.appendChild(o);
        } else {
          arr.forEach(function (s) {
            var o = document.createElement('option');
            o.value = s.id || s.name; o.textContent = (s.name || s.host || s.id) + (s.host ? ' · ' + s.host : '');
            sesSel.appendChild(o);
          });
        }
      }).catch(function () {});
    } else {
      pane.appendChild(el('div', 'sp-note', '提示：在桌面端打开本工具并连接会话后，可直接从设备采集上述只读输出。'));
    }

    // 记录列表
    var keys = Object.keys(liveStore);
    if (keys.length) {
      var listBox = el('div', 'sp-h3', '已记录设备（' + keys.length + '）');
      pane.appendChild(listBox);
      keys.forEach(function (k) {
        var r = el('div', 'sp-live-row');
        r.appendChild(el('span', '', k + '：邻居 ' + ((liveStore[k].lldp || '').split('\n').filter(Boolean).length) +
          ' 行 / IP ' + ((liveStore[k].ipBrief || '').split('\n').filter(Boolean).length) +
          ' 行 / VLAN ' + ((liveStore[k].vlan || '').split('\n').filter(Boolean).length) + ' 行'));
        var del = button('移除', '', function () { delete liveStore[k]; lastLiveResult = null; renderLive(); });
        r.appendChild(del);
        pane.appendChild(r);
      });
      pane.appendChild(button('开始比对', 'primary', function () {
        try {
          lastLiveResult = TopoLive.compare(a.topology, Object.keys(liveStore).map(function (k) { return liveStore[k]; }));
          renderLiveResult(pane, lastLiveResult);
        } catch (e) {
          pane.appendChild(el('div', 'sp-result err', '比对失败：' + (e && e.message ? e.message : e)));
        }
      }));
    }

    var ta1 = textareaWithLabel(pane, '邻居输出（display lldp neighbor brief / show lldp neighbors detail / show cdp neighbors detail）', 'sp-live-neigh', 90);
    var ta2 = textareaWithLabel(pane, 'IP 接口简表（display ip interface brief / show ip interface brief）', 'sp-live-ip', 90);
    var ta3 = textareaWithLabel(pane, 'VLAN（display vlan / show vlan brief）', 'sp-live-vlan', 90);
    void ta1; void ta2; void ta3;

    function recordLive(p, name) {
      if (!name) return;
      var d = devs.filter(function (x) { return x.name === name; })[0] || {};
      var n = taValue('sp-live-neigh'), ip = taValue('sp-live-ip'), vl = taValue('sp-live-vlan');
      if (!n.trim() && !ip.trim() && !vl.trim()) { p.appendChild(el('div', 'sp-result err', '请先粘贴或采集至少一项输出。')); return; }
      liveStore[name] = { name: name, vendor: d.vendor || '', lldp: n, ipBrief: ip, vlan: vl };
      lastLiveResult = null;
      renderLive();
    }

    var outBox = el('div'); outBox.id = 'sp-live-output';
    pane.appendChild(outBox);
    if (lastLiveResult) renderLiveResult(pane, lastLiveResult);
  }

  function textareaWithLabel(pane, label, id, rows) {
    var f = el('div', 'sp-field');
    f.appendChild(el('label', '', label));
    var ta = document.createElement('textarea');
    ta.className = 'sp-textarea'; ta.id = id; ta.style.minHeight = (rows || 80) + 'px';
    f.appendChild(ta);
    pane.appendChild(f);
    return ta;
  }

  function setTa(id, val) {
    var t = document.getElementById(id);
    if (t) t.value = val || '';
  }

  function renderLiveResult(pane, result) {
    var box = document.getElementById('sp-live-output');
    if (!box) { box = el('div'); box.id = 'sp-live-output'; pane.appendChild(box); }
    box.textContent = '';
    var s = result.summary;
    box.appendChild(el('div', 'sp-h3', '比对结果（差异 ' + s.total + '：错误 ' + (s.error || 0) + ' / 警告 ' + (s.warning || 0) + ' / 提示 ' + (s.info || 0) + '）'));
    if (!result.diffs.length) { box.appendChild(el('div', 'sp-result', '设计与现网一致，未发现差异。')); return; }
    var label = { error: '错误', warning: '警告', info: '提示' };
    var sevCls = { error: 'error', warning: 'warn', info: 'info' };
    result.diffs.forEach(function (d) {
      var item = el('div', 'sp-issue ' + (sevCls[d.severity] || 'info'));
      var line = el('div');
      line.appendChild(el('span', 'sp-tag', '[' + (label[d.severity] || d.severity) + ']'));
      line.appendChild(el('span', 'sp-dev', d.device || '—'));
      line.appendChild(document.createTextNode(d.message));
      line.appendChild(el('span', 'sp-code', d.code));
      item.appendChild(line);
      box.appendChild(item);
    });
    box.appendChild(button('复制比对报告', 'primary', function () { copyText(TopoLive.formatReport(result), this); }));
  }

  /* ---------------- 通用工具 ---------------- */
  function downloadText(text, name) {
    try {
      var blob = new Blob([String(text || '')], { type: 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name || 'openshell-配置包.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); if (a.parentNode) a.parentNode.removeChild(a); }, 2000);
    } catch (e) { alert('下载失败：' + e.message); }
  }

  function copyText(text, btn) {
    var old = btn && btn.textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text || '')).then(function () {
        if (btn) { btn.textContent = '已复制'; setTimeout(function () { btn.textContent = old; }, 1500); }
      }).catch(function () { alert('复制失败，请手动选择文本后 Ctrl+C 复制。'); });
    } else alert('当前环境不支持剪贴板，请手动选择文本后 Ctrl+C 复制。');
  }

  /* ---------------- 批量生成的后置增强 ---------------- */
  function enhanceBatchOutput() {
    var batchBtn = document.getElementById('btn-batch-gen');
    if (!batchBtn) return;
    batchBtn.addEventListener('click', function () {
      setTimeout(function () {
        var overlay = document.getElementById('terminal-modal');
        var body = document.getElementById('terminal-body');
        if (!overlay || overlay.style.display !== 'flex' || !body) return;
        var pre = document.getElementById('sp-precheck');
        if (pre && pre.checked && !body.querySelector('.sp-precheck-inline')) {
          var a = ensureAnalysis();
          var box = el('div', 'sp-precheck-inline', SC.formatReport(a.report));
          body.insertBefore(box, body.firstChild);
        }
        var ex = document.getElementById('sp-explain-mode');
        if (ex && ex.checked) {
          var vendor = currentVendor();
          Array.prototype.forEach.call(body.querySelectorAll('.t-cmd'), function (span) {
            var cmd = span.textContent.trim();
            var hit = SC.explainLines(cmd, vendor).filter(function (l) { return l.note; })[0];
            if (!hit) return;
            var note = el('span', 'sp-explain-note', '!   → ' + hit.note);
            if (span.insertAdjacentElement) span.insertAdjacentElement('afterend', note);
            else span.parentNode.insertBefore(note, span.nextSibling);
          });
        }
      }, 0);
    });
  }

  /* ---------------- 工具栏入口 ---------------- */
  function injectToolbarButtons() {
    var toolbar = document.getElementById('toolbar');
    if (!toolbar || document.getElementById('sp-btn-check')) return;
    var group = el('div', 'toolbar-group');
    var b1 = el('button', '', '');
    b1.id = 'sp-btn-check'; b1.title = '体检 / IP 规划 / 命令解释 / 导出回滚 / 导入转换 / 配置差异 / 现网比对';
    b1.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 3 4-6"/></svg><span>智能分析</span>';
    b1.onclick = function () { showPanel('issues'); };
    group.appendChild(b1);
    var batch = document.getElementById('btn-batch-gen');
    if (batch && batch.parentNode) batch.parentNode.insertBefore(group, batch);
    else toolbar.appendChild(group);
  }

  /* ---------------- 启动（等待 app.js 的 bootstrap 完成） ---------------- */
  function init() {
    injectCss();
    injectToolbarButtons();
    buildPanel();
    enhanceBatchOutput();
  }
  function waitAndInit(tries) {
    if (document.getElementById('toolbar') && (document.readyState === 'complete' || window.__topoTool)) {
      init(); return;
    }
    if (tries <= 0) { init(); return; }
    setTimeout(function () { waitAndInit(tries - 1); }, 100);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { waitAndInit(30); });
  } else {
    waitAndInit(30);
  }
})();
