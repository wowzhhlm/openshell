/* ============================================================
   app.js — 应用入口
   初始化 G6 图引擎 / 右侧面板 / 工具栏 / 快捷键
   ============================================================ */

(function() {
  'use strict';

  function bootstrap() {
    if (typeof G6 === 'undefined') {
      document.body.innerHTML =
        '<div style="padding:40px;text-align:center;color:#b42318;font-family:sans-serif;">' +
        '<h2>G6 加载失败</h2><p>请确认安装目录下 <code>src/topology/vendor/g6.min.js</code> 存在（本地离线加载，不依赖 CDN）。</p></div>';
      return;
    }

    // 1. 初始化 G6 图引擎 + 面板拖拽
    var g = initG6('diagram-container');
    if (!g) {
      document.body.innerHTML = '<div style="padding:40px;text-align:center;color:#EF4444;">未能初始化画布容器</div>';
      return;
    }

    // 2. 初始化右侧面板 (填充表单/功能勾选/按钮事件)
    initUIController();

    // 2.1 主题：按当前主题重绘画布文字颜色（纸白 / 石墨）
    if (typeof TopoTheme !== 'undefined') {
      TopoTheme.recolorGraph();
      if (TopoTheme.setTitle) TopoTheme.setTitle();
    }

    // 3. 工具栏绑定
    wireToolbar();

    // 4. 键盘快捷键
    wireKeyboard();

    // 调试全局引用

    window.__topoTool = {
      graph: graph,
      clear: toolbarClear,
      export: toolbarExport,
      import: toolbarImport,
      preset: toolbarPreset,
      mode: toolbarToggleMode,
      applyTopology: function (topo) { return applyTopologyToGraph(graph, topo); },
      autoLayout: function () { return autoLayoutGraph(graph); },
      exportImage: function (cb) { return exportTopologyImage(graph, cb); },
    };
  }

  // 导出成功等操作的非阻塞提示条：显示路径，可直接在文件夹中显示
  function showTopoToast(text, revealPath) {
    var box = document.getElementById('topo-toast');
    if (!box) return;
    var txt = document.getElementById('topo-toast-text');
    if (txt) txt.textContent = text || '';
    var rv = document.getElementById('topo-toast-reveal');
    if (rv) {
      rv.hidden = !revealPath;
      rv.onclick = function () {
        if (revealPath && window.topoApi && typeof window.topoApi.revealExport === 'function') {
          Promise.resolve(window.topoApi.revealExport(revealPath)).then(function (r) {
            if (r && r.ok === false) alert('打开文件夹失败：' + (r.error || '未知错误'));
          }).catch(function () {});
        }
      };
    }
    box.hidden = false;
    if (showTopoToast._t) clearTimeout(showTopoToast._t);
    showTopoToast._t = setTimeout(function () { box.hidden = true; }, 15000);
    var cl = document.getElementById('topo-toast-close');
    if (cl) cl.onclick = function () { box.hidden = true; };
  }

  function wireToolbar() {
    bind('btn-new',          'click', toolbarClear);
    bind('btn-open',         'click', toolbarImport);
    bind('btn-save',         'click', toolbarExport);
    bind('btn-mode-toggle',  'click', toolbarToggleMode);
    bind('btn-connect-mode', 'click', toggleConnectMode);
    bind('btn-auto-layout',  'click', function() {
      if (!graph) return;
      if (!graph.getNodes().length) { alert('画布中没有设备，请先拖入设备。'); return; }
      autoLayoutGraph(graph);
    });
    bind('btn-export-image', 'click', function() {
      if (!graph) return;
      if (!graph.getNodes().length) { alert('画布中没有设备，请先拖入设备。'); return; }
      exportTopologyImage(graph, function(res) {
        var hint = document.getElementById('stat-hint');
        if (res && res.ok) {
          var sizeTxt = (res.width && res.height) ? ('（' + res.width + '×' + res.height + '）') : '';
          if (hint) {
            hint.textContent = '图片已导出：' + res.path;
            setTimeout(function() {
              if (hint.textContent === '图片已导出：' + res.path) {
                hint.textContent = '拖动自动吸附 24px 网格 | 双击设备连线 | Shift+拖拽框选 | 右键删除/生成命令 | Ctrl+G 生成 | Delete 删除 | Ctrl+Z 撤销';
              }
            }, 10000);
          }
          showTopoToast('图片已导出' + sizeTxt + '：' + res.path, res.path);
        } else if (res && res.canceled) {
          // 用户在「另存为」对话框中取消，不提示错误
        } else {
          alert('导出图片失败：' + ((res && res.error) || '未知错误'));
        }
      });
    });
    bind('btn-delete',       'click', toolbarDelete);
    bind('btn-batch-gen',    'click', toolbarBatchGenerate);
    bind('btn-about',       'click', showAboutModal);

    // 常用案例下拉
    var presetBtn  = document.getElementById('btn-preset');
    var presetMenu = document.getElementById('preset-menu');
    if (presetBtn && presetMenu) {
      presetBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        presetMenu.style.display = presetMenu.style.display === 'block' ? 'none' : 'block';
      });
      document.addEventListener('click', function() { presetMenu.style.display = 'none'; });
      presetMenu.querySelectorAll('.preset-item').forEach(function(item) {
        item.addEventListener('click', function(e) {
          e.stopPropagation();
          var key = item.getAttribute('data-preset');
          if (key) toolbarPreset(key);
          presetMenu.style.display = 'none';
        });
      });
    }
  }

  function bind(id, event, fn) {
    var el = document.getElementById(id);
    if (el) el.addEventListener(event, fn);
  }

  function wireKeyboard() {
    document.addEventListener('keydown', function(e) {
      if (!graph) return;

      // Delete / Backspace — 删除选中连线 或 批量删除选中设备
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.target.closest('input,textarea,select')) {
        e.preventDefault();
        var selEdges = graph.findAllByState('edge', 'selected');
        if (selEdges.length > 0) {
          selEdges.forEach(function(edge) { graph.removeItem(edge); });
        } else {
          deleteSelectedNodes();
        }
        if (typeof onDiagramSelectionChanged === 'function') onDiagramSelectionChanged();
      }

      // Ctrl+G — 快捷生成当前设备命令
      if ((e.ctrlKey || e.metaKey) && e.key === 'g') {
        e.preventDefault();
        var sel = graph.findAllByState('node', 'selected');
        if (sel.length === 1) { generateForNode(sel[0]); }
        else if (sel.length > 1) { alert('请只选中一台设备来生成命令。'); }
        else { alert('请先选中一台设备。'); }
      }

      // 撤销
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        undo(graph);
      }

      // 保存
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        toolbarExport();
      }

      // Escape 取消选择 + 退出连线模式
      if (e.key === 'Escape') {
        _exitConnectingMode();
        graph.getNodes().forEach(function(n) { graph.setItemState(n, 'selected', false); });
        graph.getEdges().forEach(function(e) { graph.setItemState(e, 'selected', false); });
        if (typeof onDiagramSelectionChanged === 'function') onDiagramSelectionChanged();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
